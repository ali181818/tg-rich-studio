import { describe, expect, it, vi } from 'vitest';
import { handleInlineQuery } from '../../../src/bot/inline';
import { saveDraft } from '../../../src/storage/kv';
import type { TelegramClient } from '../../../src/telegram/client';
import type { TelegramInlineQuery } from '../../../src/telegram/types';
import type { Env } from '../../../src/types';

function createKvEnv(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>();
  return {
    KV: {
      get: async (k: string, t?: string) => {
        const v = store.get(k);
        if (v === undefined) return null;
        return t === 'json' ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
    } as unknown as KVNamespace,
    ALLOWED_CHAT_IDS: '',
    WEBAPP_URL: 'https://studio.example.workers.dev',
    ...overrides,
  } as Env;
}

describe('src/bot/inline.ts', () => {
  it('returns empty results for unauthorized users when ALLOWED_CHAT_IDS is set', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv({ ALLOWED_CHAT_IDS: '111' });

    const iq: TelegramInlineQuery = {
      id: 'iq_unauth',
      from: { id: 999, is_bot: false, first_name: 'Stranger' },
      query: '# Secret',
      offset: '',
    };

    await handleInlineQuery(env, client, iq);
    expect(answerInlineQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        inline_query_id: 'iq_unauth',
        results: [],
      }),
    );
  });

  it('returns 4 templates and a Mini App Compose (>256 chars) button when inline query is empty', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv();

    await handleInlineQuery(env, client, {
      id: 'iq_empty',
      from: { id: 1, is_bot: false, first_name: 'User' },
      query: '   ',
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    expect(call.results.length).toBe(4);
    expect(call.button?.text).toContain('>256 chars');
    expect(call.button?.web_app?.url).toContain('inline=1');
    expect(call.results[3].input_message_content.rich_message.is_rtl).toBe(true);
  });

  it('provides rich presets for short queries and pre-fills Studio URL with query text', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv();

    await handleInlineQuery(env, client, {
      id: 'iq_kv',
      from: { id: 1, is_bot: false, first_name: 'User' },
      query: 'Owner: Alice; Status: Ready; Release: Friday',
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    const titles: string[] = call.results.map((r: { title: string }) => r.title);
    expect(titles.some((t) => t.includes('RichMessage'))).toBe(true);
    expect(titles.some((t) => t.includes('Key-Value Table'))).toBe(true);
    expect(titles.some((t) => t.includes('Highlighted Callout'))).toBe(true);
    expect(titles.some((t) => t.includes('Blockquote'))).toBe(true);
    expect(titles.some((t) => t.includes('Collapsible Details'))).toBe(true);
    expect(titles.some((t) => t.includes('Code / Monospace'))).toBe(true);
    expect(titles.some((t) => t.includes('Hidden Spoiler'))).toBe(true);
    expect(titles.some((t) => t.includes('Action Checklist'))).toBe(true);
    expect(call.button?.web_app?.url).toContain('inline=1');
    expect(call.button?.web_app?.url).toContain('text=');
  });

  it('hands off near-256-char queries to Rich Studio via KV seed draft button', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv();

    const longInlineText = `Long announcement approaching Telegram inline limit: ${'word '.repeat(42)}`;
    expect(longInlineText.length).toBeGreaterThanOrEqual(240);

    await handleInlineQuery(env, client, {
      id: 'iq_near_cap',
      from: { id: 42, is_bot: false, first_name: 'User' },
      query: longInlineText,
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    expect(call.button?.text).toContain('Continue in Studio');
    expect(call.button?.text).toContain('/256');
    expect(call.button?.web_app?.url).toMatch(/inline=1&draft=[a-z0-9]+/);
    expect(call.results[0].description).toContain('Near 256-char inline cap');
  });

  it('resolves `draft:<id>` hybrid token from KV to deliver >256-char RichMessages inline', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv();

    const hugeMarkdown = `# Full Report\n\n${'Detailed paragraph content. '.repeat(40)}`;
    const draft = await saveDraft(env, {
      userId: 42,
      sourceText: hugeMarkdown,
      richHtml: `<h1>Full Report</h1><p>${'Detailed paragraph content. '.repeat(40)}</p>`,
      isRtl: false,
      path: 'fast',
    });

    await handleInlineQuery(env, client, {
      id: 'iq_draft',
      from: { id: 42, is_bot: false, first_name: 'User' },
      query: `draft:${draft.id}`,
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    expect(call.results[0].title).toContain('Full Studio RichMessage');
    expect(call.results[0].input_message_content.rich_message.html.length).toBeGreaterThan(
      1000,
    );
    expect(call.button?.text).toContain('Edit Full Message in Rich Studio');
    expect(call.button?.web_app?.url).toContain(`draft=${draft.id}`);
  });

  it('falls back to standard Telegram HTML if InputRichMessageContent is rejected', async () => {
    const answerInlineQuery = vi
      .fn()
      .mockRejectedValueOnce(new Error('Bad Request: rich_message invalid'))
      .mockResolvedValueOnce(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = createKvEnv();

    await handleInlineQuery(env, client, {
      id: 'iq_fallback',
      from: { id: 1, is_bot: false, first_name: 'User' },
      query: '# عنوان مهم\n\nاین یک متن **فارسی** است.',
      offset: '',
    });

    expect(answerInlineQuery).toHaveBeenCalledTimes(2);
    const fallbackCall = answerInlineQuery.mock.calls[1]![0];
    expect(fallbackCall.results[0].input_message_content.parse_mode).toBe('HTML');
    expect(fallbackCall.results[0].input_message_content.message_text).toContain(
      '<b>فارسی</b>',
    );
  });
});
