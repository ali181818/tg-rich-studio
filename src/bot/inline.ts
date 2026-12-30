import { isAuthorizedId } from '../middleware/auth';
import {
  escapeHtml,
  parseMarkdownToRichMessage,
  richHtmlToPlainText,
} from '../parsers/fastPath';
import type { TelegramClient } from '../telegram/client';
import type {
  InlineQueryResultArticle,
  TelegramInlineQuery,
} from '../telegram/types';
import type { Env } from '../types';

/**
 * Handles Telegram Inline Mode (`@botname <markdown>`).
 * Uses Fast Path exclusively for instant zero-latency, zero-Neuron rich formatting.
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

    const results: InlineQueryResultArticle[] = [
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

    await client.answerInlineQuery({
      inline_query_id: inlineQuery.id,
      results,
      cache_time: 30,
      is_personal: true,
    });
    return;
  }

  const parsed = parseMarkdownToRichMessage(rawQuery);
  const plainPreview = richHtmlToPlainText(parsed.html).slice(0, 120);
  const dirLabel = parsed.isRtl ? 'RTL' : 'LTR';

  const results: InlineQueryResultArticle[] = [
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
      description: `Wraps content in a native Telegram callout card`,
      input_message_content: {
        rich_message: {
          html: `<aside>${parsed.html}</aside>`,
          ...(parsed.isRtl ? { is_rtl: true } : {}),
        },
      },
    },
  ];

  // Add a collapsible details option for longer inline queries
  if (rawQuery.length >= 40) {
    const summaryTitle = plainPreview.split('\n')[0]?.slice(0, 48) || 'Expand details';
    results.push({
      type: 'article',
      id: `rich_details_${inlineQuery.id}`,
      title: `📂 Send as Collapsible Section`,
      description: `Collapsed under "${summaryTitle}"`,
      input_message_content: {
        rich_message: {
          html: `<details><summary>${escapeHtml(summaryTitle)}</summary>${parsed.html}</details>`,
          ...(parsed.isRtl ? { is_rtl: true } : {}),
        },
      },
    });
  }

  await client.answerInlineQuery({
    inline_query_id: inlineQuery.id,
    results,
    cache_time: 5,
    is_personal: true,
  });
}
