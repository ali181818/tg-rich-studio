import { isAuthorizedId } from '../middleware/auth';
import {
  escapeHtml,
  parseMarkdownToRichMessage,
  richHtmlToLegacyTelegramHtml,
  richHtmlToPlainText,
} from '../parsers/fastPath';
import type { TelegramClient } from '../telegram/client';
import type {
  InlineQueryResultArticle,
  TelegramInlineQuery,
} from '../telegram/types';
import type { Env } from '../types';

/**
 * Converts Rich HTML into clean inline-only content safe to nest inside `<aside>`.
 * Telegram RichMessage disallows nesting block tags (`<p>`, `<h1>`, `<table>`) inside `<aside>`.
 */
function toInlineCalloutBody(richHtml: string): string {
  return richHtml
    .replace(/<\/(p|h[1-6]|li|tr|blockquote|aside|footer)>/gi, '<br/>')
    .replace(
      /<\/?(p|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|th|td|blockquote|aside|details|summary|pre|footer|hr)\b[^>]*>/gi,
      '',
    )
    .replace(/(<br\/>){3,}/g, '<br/><br/>')
    .replace(/^(<br\/>)+|(<br\/>)+$/g, '')
    .trim();
}

/**
 * Handles Telegram Inline Mode (`@botname <markdown>`).
 * Uses Fast Path exclusively for instant zero-latency, zero-Neuron rich formatting,
 * with automatic fallback to standard Telegram HTML if `InputRichMessageContent` is rejected.
 */
export async function handleInlineQuery(
  env: Env,
  client: TelegramClient,
  inlineQuery: TelegramInlineQuery,
): Promise<void> {
  // Enforce ALLOWED_CHAT_IDS before any processing
  if (!isAuthorizedId(env.ALLOWED_CHAT_IDS, [inlineQuery.from.id])) {
    await client.answerInlineQuery({
      inline_query_id: inlineQuery.id,
      results: [],
      cache_time: 10,
      is_personal: true,
    });
    return;
  }

  const rawQuery = inlineQuery.query.trim();

  if (!rawQuery) {
    const sample = parseMarkdownToRichMessage(
      '# Quick RichMessage\n\nType **Markdown**, `code`, or `| Col A | Col B |` right after the bot mention!',
    );

    const richResults: InlineQueryResultArticle[] = [
      {
        type: 'article',
        id: 'rich_help_tip',
        title: '⚡ Type Markdown to convert instantly',
        description:
          'Example: # Heading **bold** ||spoiler|| > [!TIP] note (0 Neurons)',
        input_message_content: {
          rich_message: sample.richMessage,
        },
      },
    ];

    try {
      await client.answerInlineQuery({
        inline_query_id: inlineQuery.id,
        results: richResults,
        cache_time: 30,
        is_personal: true,
      });
    } catch {
      await client.answerInlineQuery({
        inline_query_id: inlineQuery.id,
        results: [
          {
            type: 'article',
            id: 'rich_help_tip',
            title: '⚡ Type Markdown to convert instantly',
            description:
              'Example: # Heading **bold** ||spoiler|| > [!TIP] note (0 Neurons)',
            input_message_content: {
              message_text: richHtmlToLegacyTelegramHtml(sample.html),
              parse_mode: 'HTML',
            },
          },
        ],
        cache_time: 30,
        is_personal: true,
      });
    }
    return;
  }

  const parsed = parseMarkdownToRichMessage(rawQuery);
  const plainPreview = richHtmlToPlainText(parsed.html).slice(0, 120);
  const dirLabel = parsed.isRtl ? 'RTL' : 'LTR';
  const calloutBody = toInlineCalloutBody(parsed.html);
  const summaryTitle =
    plainPreview.split('\n')[0]?.slice(0, 48) || 'Expand details';

  const richResults: InlineQueryResultArticle[] = [
    {
      type: 'article',
      id: `rich_std_${inlineQuery.id}`,
      title: `✨ Send as RichMessage (${dirLabel})`,
      description: plainPreview || 'Formatted Telegram Bot API 10.1 RichMessage',
      input_message_content: {
        rich_message: parsed.richMessage,
      },
    },
    {
      type: 'article',
      id: `rich_callout_${inlineQuery.id}`,
      title: `📌 Send as Highlighted Callout (${dirLabel})`,
      description: 'Wraps content in a native Telegram callout card',
      input_message_content: {
        rich_message: {
          html: `<aside>${calloutBody || escapeHtml(rawQuery)}</aside>`,
          ...(parsed.isRtl ? { is_rtl: true } : {}),
        },
      },
    },
  ];

  // Add a collapsible details option for longer inline queries
  if (rawQuery.length >= 40) {
    richResults.push({
      type: 'article',
      id: `rich_details_${inlineQuery.id}`,
      title: '📂 Send as Collapsible Section',
      description: `Collapsed under "${summaryTitle}"`,
      input_message_content: {
        rich_message: {
          html: `<details><summary>${escapeHtml(summaryTitle)}</summary>${parsed.html}</details>`,
          ...(parsed.isRtl ? { is_rtl: true } : {}),
        },
      },
    });
  }

  try {
    await client.answerInlineQuery({
      inline_query_id: inlineQuery.id,
      results: richResults,
      cache_time: 5,
      is_personal: true,
    });
  } catch {
    // Strict fallback to standard Telegram HTML InputTextMessageContent so Inline Mode never fails
    const legacyHtml = richHtmlToLegacyTelegramHtml(parsed.html).slice(0, 4096);
    const fallbackResults: InlineQueryResultArticle[] = [
      {
        type: 'article',
        id: `legacy_std_${inlineQuery.id}`,
        title: `✨ Send Formatted Message (${dirLabel})`,
        description: plainPreview || 'Formatted Telegram message',
        input_message_content: {
          message_text: legacyHtml || rawQuery,
          parse_mode: 'HTML',
        },
      },
      {
        type: 'article',
        id: `legacy_quote_${inlineQuery.id}`,
        title: `📌 Send as Quoted Callout (${dirLabel})`,
        description: 'Wraps formatted text in a Telegram quote card',
        input_message_content: {
          message_text: `<blockquote>${legacyHtml || escapeHtml(rawQuery)}</blockquote>`.slice(
            0,
            4096,
          ),
          parse_mode: 'HTML',
        },
      },
    ];

    if (rawQuery.length >= 40) {
      fallbackResults.push({
        type: 'article',
        id: `legacy_details_${inlineQuery.id}`,
        title: '📂 Send as Expandable Block',
        description: `Collapsed under "${summaryTitle}"`,
        input_message_content: {
          message_text:
            `<b>▸ ${escapeHtml(summaryTitle)}</b>\n<blockquote expandable>${legacyHtml || escapeHtml(rawQuery)}</blockquote>`.slice(
              0,
              4096,
            ),
          parse_mode: 'HTML',
        },
      });
    }

    await client.answerInlineQuery({
      inline_query_id: inlineQuery.id,
      results: fallbackResults,
      cache_time: 5,
      is_personal: true,
    });
  }
}
