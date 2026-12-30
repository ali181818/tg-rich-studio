import type { AiModelConfig } from '../ai/models';
import type { InlineKeyboardButton, InlineKeyboardMarkup } from '../telegram/types';
import type { Env, ProcessingMode } from '../types';

export interface WebAppUrlOptions {
  draftId?: string;
  inlineMode?: boolean;
  prefillText?: string;
}

/**
 * Resolves the HTTPS URL for the Telegram Mini App.
 * Telegram requires HTTPS URLs for `web_app` buttons.
 */
export function resolveWebAppUrl(
  env: Pick<Env, 'WEBAPP_URL'>,
  requestOrigin?: string,
  draftIdOrOptions?: string | WebAppUrlOptions,
): string | null {
  const configured = env.WEBAPP_URL?.trim();
  const base = configured || requestOrigin?.trim() || '';
  if (!base || !base.startsWith('https://')) {
    return null;
  }

  const opts: WebAppUrlOptions =
    typeof draftIdOrOptions === 'string'
      ? { draftId: draftIdOrOptions }
      : (draftIdOrOptions ?? {});

  try {
    const url = new URL(base);
    if (opts.inlineMode) {
      url.searchParams.set('inline', '1');
    }
    if (opts.draftId) {
      url.searchParams.set('draft', opts.draftId);
    }
    if (opts.prefillText && !opts.draftId) {
      url.searchParams.set('text', opts.prefillText);
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function buildStartKeyboard(
  webAppUrl: string | null,
  supportsInlineQueries = false,
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [];

  if (webAppUrl) {
    rows.push([
      {
        text: '✨ Open Rich Studio WebApp',
        web_app: { url: webAppUrl },
      },
    ]);
  }

  rows.push([
    { text: '⚙️ Processing Mode', callback_data: 'menu:mode' },
    { text: '🤖 AI Model', callback_data: 'menu:models' },
  ]);

  rows.push([
    { text: '⚡ Fast Path Guide', callback_data: 'menu:fastguide' },
    { text: '📊 Daily Neuron Quota', callback_data: 'menu:quota' },
  ]);

  if (supportsInlineQueries) {
    rows.push([
      {
        text: '🔎 Try Inline Mode',
        switch_inline_query_current_chat: '# Hello **Telegram**!',
      },
    ]);
  }

  return { inline_keyboard: rows };
}

export function buildFastGuideKeyboard(
  supportsInlineQueries = false,
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      { text: '🧪 Send Live Example', callback_data: 'demo:fast' },
      { text: '⚡ Set Default: Fast Path', callback_data: 'mode:fast' },
    ],
  ];

  if (supportsInlineQueries) {
    rows.push([
      {
        text: '🔎 Try Inline Mode Now',
        switch_inline_query_current_chat: '# Quick Note\n**Bold** & `code`',
      },
    ]);
  }

  return { inline_keyboard: rows };
}

export function buildModeKeyboard(activeMode: ProcessingMode): InlineKeyboardMarkup {
  const mark = (mode: ProcessingMode, label: string) =>
    activeMode === mode ? `✅ ${label}` : label;

  return {
    inline_keyboard: [
      [
        {
          text: mark('auto', '🔀 Auto (Markdown → Fast, Plain → AI)'),
          callback_data: 'mode:auto',
        },
      ],
      [
        {
          text: mark('fast', '⚡ Always Fast Path (0 Neurons)'),
          callback_data: 'mode:fast',
        },
      ],
      [
        {
          text: mark('slow', '🤖 Always Slow Path (Workers AI)'),
          callback_data: 'mode:slow',
        },
      ],
    ],
  };
}

export function buildModelKeyboard(
  activeModelId: string,
  models: readonly AiModelConfig[],
): InlineKeyboardMarkup {
  // Show top 8 active models from Cloudflare's live catalog (full searchable list available in Studio)
  const visible = models.slice(0, 8);
  const rows: InlineKeyboardButton[][] = visible.map((model) => {
    const active = model.id === activeModelId;
    const prefix = active ? '✅ ' : '';
    return [
      {
        text: `${prefix}${model.name} · ${model.tier}`,
        callback_data: `model:${model.key}`,
      },
    ];
  });

  rows.push([
    { text: '🔄 Refresh Catalog & Quota', callback_data: 'menu:refresh_models' },
    { text: '📊 Full Quota', callback_data: 'menu:quota' },
  ]);

  return { inline_keyboard: rows };
}

export function buildQuotaKeyboard(
  webAppUrl: string | null,
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      { text: '🔄 Refresh Quota', callback_data: 'menu:refresh_quota' },
      { text: '🤖 Switch Model', callback_data: 'menu:models' },
    ],
  ];

  if (webAppUrl) {
    rows.push([
      { text: '✨ Open Rich Studio', web_app: { url: webAppUrl } },
    ]);
  }

  return { inline_keyboard: rows };
}

export function buildMessageActionKeyboard(
  draftId: string,
  path: 'fast' | 'slow',
  webAppUrl: string | null,
  supportsInlineQueries = false,
): InlineKeyboardMarkup {
  const row: InlineKeyboardButton[] = [];

  if (webAppUrl) {
    row.push({
      text: '✏️ Edit in Studio',
      web_app: { url: webAppUrl },
    });
  }

  row.push({
    text: path === 'slow' ? '🔄 Regenerate with AI' : '🤖 Enhance with AI',
    callback_data: `regen:${draftId}`,
  });

  const rows: InlineKeyboardButton[][] = [row];
  const secondaryRow: InlineKeyboardButton[] = [];

  if (supportsInlineQueries) {
    secondaryRow.push({
      text: '📤 Share Inline',
      switch_inline_query: `draft:${draftId}`,
    });
  }

  if (path === 'slow') {
    secondaryRow.push({
      text: '⚡ Fast Re-parse (0 N)',
      callback_data: `fast:${draftId}`,
    });
  }

  if (secondaryRow.length > 0) {
    rows.push(secondaryRow);
  }

  return { inline_keyboard: rows };
}
