import { isAuthorizedId } from '../middleware/auth';
import {
  escapeHtml,
  parseInlineMarkdown,
  parseMarkdownToRichMessage,
  richHtmlToLegacyTelegramHtml,
  richHtmlToPlainText,
} from '../parsers/fastPath';
import { getDraft, saveDraft } from '../storage/kv';
import type { TelegramClient } from '../telegram/client';
import type {
  InlineQueryResultArticle,
  InlineQueryResultsButton,
  TelegramInlineQuery,
} from '../telegram/types';
import type { Env } from '../types';
import { resolveWebAppUrl } from './keyboards';

/** Telegram truncates/caps inline query text at 256 characters. */
export const TELEGRAM_INLINE_CHAR_LIMIT = 256;
/** Threshold at which we persist the user's partial query to KV and highlight the Mini App handoff. */
export const INLINE_STUDIO_HANDOFF_THRESHOLD = 180;
/** Threshold at which we display an explicit near-limit notice on results. */
export const INLINE_NEAR_LIMIT_WARNING_THRESHOLD = 235;

const DRAFT_TOKEN_REGEX = /^draft:([a-z0-9]{4,32})$/i;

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
 * Splits multi-line or comma/semicolon-separated text into checklist items when 2+ items exist.
 */
function extractListItems(raw: string): string[] {
  const byLines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*+•☐☑]\s+/, '').trim())
    .filter(Boolean);

  if (byLines.length >= 2) {
    return byLines.slice(0, 25);
  }

  const byDelim = raw
    .split(/[;،,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return byDelim.length >= 2 ? byDelim.slice(0, 25) : [];
}

/**
 * Detects `Key: Value` or `Key = Value` pairs (newline or semicolon separated) to build an instant table.
 */
function extractKeyValuePairs(raw: string): Array<[string, string]> {
  const segments = raw
    .split(/\r?\n|;/)
    .map((s) => s.trim())
    .filter(Boolean);

  const pairs: Array<[string, string]> = [];
  for (const seg of segments) {
    const match = seg.match(/^([^:=]{1,40})\s*[:=]\s*(.+)$/);
    if (match) {
      pairs.push([match[1]!.trim(), match[2]!.trim()]);
    }
  }

  return pairs.length >= 2 ? pairs.slice(0, 20) : [];
}

interface InlineOption {
  id: string;
  title: string;
  description: string;
  richHtml: string;
  legacyHtml: string;
  isRtl: boolean;
}

async function sendInlineOptionsWithFallback(
  client: TelegramClient,
  inlineQueryId: string,
  options: InlineOption[],
  cacheTime: number,
  button?: InlineQueryResultsButton,
): Promise<void> {
  const richResults: InlineQueryResultArticle[] = options.map((opt) => ({
    type: 'article',
    id: opt.id,
    title: opt.title,
    description: opt.description,
    input_message_content: {
      rich_message: {
        html: opt.richHtml,
        ...(opt.isRtl ? { is_rtl: true } : {}),
      },
    },
  }));

  try {
    await client.answerInlineQuery({
      inline_query_id: inlineQueryId,
      results: richResults,
      cache_time: cacheTime,
      is_personal: true,
      ...(button ? { button } : {}),
    });
  } catch {
    // Strict fallback to standard Telegram HTML InputTextMessageContent so Inline Mode never fails
    const legacyResults: InlineQueryResultArticle[] = options.map((opt) => ({
      type: 'article',
      id: `l_${opt.id}`.slice(0, 64),
      title: opt.title,
      description: opt.description,
      input_message_content: {
        message_text: opt.legacyHtml.slice(0, 4096) || opt.title,
        parse_mode: 'HTML',
      },
    }));

    await client.answerInlineQuery({
      inline_query_id: inlineQueryId,
      results: legacyResults,
      cache_time: cacheTime,
      is_personal: true,
      ...(button ? { button } : {}),
    });
  }
}

function buildEmptyQueryTemplates(): InlineOption[] {
  const templates: Array<{
    id: string;
    title: string;
    description: string;
    markdown: string;
  }> = [
    {
      id: 'tpl_quick_guide',
      title: '⚡ Type Markdown to convert (≤256 chars) or tap Studio above',
      description: 'Short text works inline; tap the Studio button above for up to 32,768 chars!',
      markdown:
        '# Quick RichMessage\n\nType **Markdown**, `code`, `||spoiler||`, or `Key: Value` pairs right after mentioning the bot — or tap **Compose Long RichMessage** for up to 32,768 chars!',
    },
    {
      id: 'tpl_table',
      title: '📊 Insert Sample Comparison Table',
      description: 'Sends a clean bordered & striped RichMessage table',
      markdown: [
        '## 📊 Comparison Summary',
        '',
        '| Feature | Option A | Option B |',
        '| :--- | :---: | :---: |',
        '| Speed | ⚡ Fast | 🚀 Turbo |',
        '| Cost | Free | Pro |',
      ].join('\n'),
    },
    {
      id: 'tpl_details',
      title: '📂 Insert Collapsible Announcement',
      description: 'Sends a clean announcement with expandable details',
      markdown: [
        '# 📢 Announcement',
        '',
        '> [!TIP]',
        '> Tap below to inspect the full details without cluttering the chat.',
        '',
        '<details>',
        '<summary>Read Full Details</summary>',
        '- Point 1: Everything is live',
        '- Point 2: Works on mobile & desktop',
        '</details>',
      ].join('\n'),
    },
    {
      id: 'tpl_persian_rtl',
      title: '🌐 نمونه پیام فارسی (RTL)',
      description: 'ارسال پیام غنی راست‌به‌چپ با جدول و بخش بازشونده',
      markdown: [
        '# ✨ پیام غنی فارسی',
        '',
        '> [!TIP]',
        '> جهت متن **راست‌به‌چپ (RTL)** به صورت خودکار تشخیص داده می‌شود.',
        '',
        '| بخش | وضعیت |',
        '| :--- | :---: |',
        '| حالت سریع | ✅ فعال |',
        '| مصرف نورون | `0` |',
      ].join('\n'),
    },
  ];

  return templates.map((tpl) => {
    const parsed = parseMarkdownToRichMessage(tpl.markdown);
    return {
      id: tpl.id,
      title: tpl.title,
      description: tpl.description,
      richHtml: parsed.html,
      legacyHtml: richHtmlToLegacyTelegramHtml(parsed.html),
      isRtl: parsed.isRtl,
    };
  });
}

function buildOptionsFromRichHtml(
  rawSource: string,
  richHtml: string,
  isRtl: boolean,
  qSuffix: string,
  opts?: { isLongDraft?: boolean; nearInlineLimit?: boolean },
): InlineOption[] {
  const plainPreview = richHtmlToPlainText(richHtml).slice(0, 120);
  const dirLabel = isRtl ? 'RTL' : 'LTR';
  const charCount = [...richHtml].length;
  const calloutBody = toInlineCalloutBody(richHtml) || escapeHtml(rawSource);
  const legacyStandard = richHtmlToLegacyTelegramHtml(richHtml) || escapeHtml(rawSource);
  const summaryTitle =
    plainPreview.split('\n')[0]?.slice(0, 48) || 'Tap to expand';

  const primaryTitle = opts?.isLongDraft
    ? `✨ Send Full Studio RichMessage (${charCount.toLocaleString('en-US')} ch · ${dirLabel})`
    : `✨ RichMessage (${dirLabel})`;
  const primaryDesc = opts?.nearInlineLimit
    ? `⚠️ Near 256-char inline cap — tap Studio button above for 32k chars! ${plainPreview}`
    : plainPreview || 'Formatted Telegram Bot API 10.1 RichMessage';

  const options: InlineOption[] = [
    // 1. Standard RichMessage
    {
      id: `std_${qSuffix}`,
      title: primaryTitle,
      description: primaryDesc.slice(0, 160),
      richHtml,
      legacyHtml: legacyStandard,
      isRtl,
    },
    // 2. Highlighted Callout Card
    {
      id: `cal_${qSuffix}`,
      title: `📌 Highlighted Callout Card (${dirLabel})`,
      description: 'Accented notice card for tips & announcements',
      richHtml: `<aside><b>💡 Highlight</b><br/>${calloutBody}</aside>`,
      legacyHtml: `<blockquote><b>💡 Highlight</b>\n${legacyStandard}</blockquote>`,
      isRtl,
    },
    // 3. Quoted Block
    {
      id: `quo_${qSuffix}`,
      title: `💬 Blockquote (${dirLabel})`,
      description: 'Clean quoted message style',
      richHtml: `<blockquote${rawSource.length > 140 ? ' expandable' : ''}>${calloutBody}</blockquote>`,
      legacyHtml: `<blockquote${rawSource.length > 140 ? ' expandable' : ''}>${legacyStandard}</blockquote>`,
      isRtl,
    },
    // 4. Collapsible Details Section
    {
      id: `det_${qSuffix}`,
      title: '📂 Collapsible Details Drawer',
      description: `Expandable section under "${summaryTitle}"`,
      richHtml: `<details><summary>${escapeHtml(summaryTitle)}</summary>${richHtml}</details>`,
      legacyHtml: `<b>▸ ${escapeHtml(summaryTitle)}</b>\n<blockquote expandable>${legacyStandard}</blockquote>`,
      isRtl,
    },
    // 5. Monospace Code Block
    {
      id: `cod_${qSuffix}`,
      title: '💻 Code / Monospace Block',
      description: 'Copyable fixed-width block for snippets, commands & logs',
      richHtml: `<pre><code>${escapeHtml(rawSource)}</code></pre>`,
      legacyHtml: `<pre><code>${escapeHtml(rawSource)}</code></pre>`,
      isRtl: false,
    },
    // 6. Tap-to-Reveal Spoiler
    {
      id: `spl_${qSuffix}`,
      title: `🙈 Hidden Spoiler (${dirLabel})`,
      description: 'Masks the message until the reader taps to reveal',
      richHtml: `<p><tg-spoiler>${calloutBody}</tg-spoiler></p>`,
      legacyHtml: `<tg-spoiler>${escapeHtml(plainPreview || rawSource)}</tg-spoiler>`,
      isRtl,
    },
  ];

  // 7. Contextual Key-Value Table (skip for already-long studio drafts with rich HTML tables)
  if (!opts?.isLongDraft) {
    const kvPairs = extractKeyValuePairs(rawSource);
    if (kvPairs.length >= 2) {
      const rowsHtml = kvPairs
        .map(
          ([k, v]) =>
            `<tr><td><b>${parseInlineMarkdown(k)}</b></td><td>${parseInlineMarkdown(v)}</td></tr>`,
        )
        .join('');
      const tableRichHtml = `<table bordered striped><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
      options.splice(1, 0, {
        id: `tbl_${qSuffix}`,
        title: `📊 Key-Value Table (${kvPairs.length} rows)`,
        description: kvPairs
          .map(([k, v]) => `${k}: ${v}`)
          .join(' · ')
          .slice(0, 120),
        richHtml: tableRichHtml,
        legacyHtml: richHtmlToLegacyTelegramHtml(tableRichHtml),
        isRtl,
      });
    }

    // 8. Contextual Action Checklist
    const listItems = extractListItems(rawSource);
    if (listItems.length >= 2) {
      const listRichHtml = `<ul>${listItems.map((item) => `<li>☐ ${parseInlineMarkdown(item)}</li>`).join('')}</ul>`;
      options.push({
        id: `chk_${qSuffix}`,
        title: `☑️ Action Checklist (${listItems.length} items)`,
        description: listItems.join(' · ').slice(0, 120),
        richHtml: listRichHtml,
        legacyHtml: listItems.map((item) => `☐ ${escapeHtml(item)}`).join('\n'),
        isRtl,
      });
    }
  }

  return options;
}

/**
 * Hybrid Inline Mode Handler (`@botname <markdown>` + Mini App bridge for >256 chars):
 *
 * 1. Short queries (<=256 chars): Instant 0-Neuron presets + top Mini App button
 *    to continue/expand in Rich Studio (up to 32,768 chars + Workers AI).
 * 2. Near/at Telegram's 256-char inline cap (>=180 chars): Automatically persists the
 *    partial query into KV and surfaces a prominent "Continue in Rich Studio (256+ chars)"
 *    `InlineQueryResultsButton` pre-loaded with the user's text.
 * 3. `draft:<id>` tokens (from Rich Studio `switchInlineQuery` or "Share Inline"):
 *    Loads the full up-to-32,768-character RichMessage from KV (owner-scoped) and serves
 *    it directly into any group, channel, or private chat!
 */
export async function handleInlineQuery(
  env: Env,
  client: TelegramClient,
  inlineQuery: TelegramInlineQuery,
  requestOrigin?: string,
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
  const qSuffix = inlineQuery.id.slice(0, 24);

  // --- Flow 1: Empty Query -> Templates + Compose Long RichMessage (>256 chars) button ---
  if (!rawQuery) {
    const studioUrl = resolveWebAppUrl(env, requestOrigin, { inlineMode: true });
    const button: InlineQueryResultsButton | undefined = studioUrl
      ? {
          text: '✨ Compose Long RichMessage (>256 chars)',
          web_app: { url: studioUrl },
        }
      : undefined;

    await sendInlineOptionsWithFallback(
      client,
      inlineQuery.id,
      buildEmptyQueryTemplates(),
      30,
      button,
    );
    return;
  }

  // --- Flow 2: Hybrid Studio Draft Token (`draft:<id>`) -> Full up-to-32,768-char RichMessage ---
  const draftMatch = rawQuery.match(DRAFT_TOKEN_REGEX);
  if (draftMatch) {
    const draftId = draftMatch[1]!;
    const draft = await getDraft(env, draftId, inlineQuery.from.id);

    if (!draft) {
      const studioUrl = resolveWebAppUrl(env, requestOrigin, { inlineMode: true });
      await client.answerInlineQuery({
        inline_query_id: inlineQuery.id,
        results: [],
        cache_time: 0,
        is_personal: true,
        ...(studioUrl
          ? {
              button: {
                text: '⚠️ Draft expired — Open Rich Studio',
                web_app: { url: studioUrl },
              },
            }
          : {}),
      });
      return;
    }

    const editUrl = resolveWebAppUrl(env, requestOrigin, {
      inlineMode: true,
      draftId: draft.id,
    });
    const button: InlineQueryResultsButton | undefined = editUrl
      ? {
          text: '✏️ Edit Full Message in Rich Studio',
          web_app: { url: editUrl },
        }
      : undefined;

    const options = buildOptionsFromRichHtml(
      draft.sourceText,
      draft.richHtml,
      draft.isRtl,
      qSuffix,
      { isLongDraft: true },
    );

    await sendInlineOptionsWithFallback(
      client,
      inlineQuery.id,
      options,
      0,
      button,
    );
    return;
  }

  // --- Flow 3: Direct Inline Text (with Hybrid 256+ char handoff to Rich Studio Mini App) ---
  const parsed = parseMarkdownToRichMessage(rawQuery);
  const queryLen = [...rawQuery].length;
  const approachingCap = queryLen >= INLINE_STUDIO_HANDOFF_THRESHOLD;
  const nearLimit = queryLen >= INLINE_NEAR_LIMIT_WARNING_THRESHOLD;

  let button: InlineQueryResultsButton | undefined;

  if (approachingCap) {
    // Save partial text into KV so tapping the Studio button pre-loads it seamlessly
    let studioUrl: string | null = null;
    try {
      const seedDraft = await saveDraft(env, {
        userId: inlineQuery.from.id,
        sourceText: rawQuery,
        richHtml: parsed.html,
        isRtl: parsed.isRtl,
        path: 'fast',
      });
      studioUrl = resolveWebAppUrl(env, requestOrigin, {
        inlineMode: true,
        draftId: seedDraft.id,
      });
    } catch {
      studioUrl = resolveWebAppUrl(env, requestOrigin, { inlineMode: true });
    }

    if (studioUrl) {
      button = {
        text: `📝 Continue in Studio (${queryLen}/${TELEGRAM_INLINE_CHAR_LIMIT} · up to 32k)`,
        web_app: { url: studioUrl },
      };
    }
  } else {
    // Short text: pre-fill directly via URL query param without extra KV writes
    const studioUrl = resolveWebAppUrl(env, requestOrigin, {
      inlineMode: true,
      prefillText: rawQuery,
    });
    if (studioUrl) {
      button = {
        text: '✨ Open in Studio (>256 chars + AI)',
        web_app: { url: studioUrl },
      };
    }
  }

  const options = buildOptionsFromRichHtml(
    rawQuery,
    parsed.html,
    parsed.isRtl,
    qSuffix,
    { nearInlineLimit: nearLimit },
  );

  await sendInlineOptionsWithFallback(
    client,
    inlineQuery.id,
    options,
    approachingCap ? 0 : 5,
    button,
  );
}
