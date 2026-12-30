import { describe, expect, it, vi } from 'vitest';
import { handleInlineQuery } from '../../../src/bot/inline';
import type { TelegramClient } from '../../../src/telegram/client';
import type { TelegramInlineQuery } from '../../../src/telegram/types';
import type { Env } from '../../../src/types';

describe('src/bot/inline.ts', () => {
  it('returns empty results for unauthorized users when ALLOWED_CHAT_IDS is set', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = { ALLOWED_CHAT_IDS: '111' } as Env;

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

  it('returns a helpful prompt card when inline query is empty', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = { ALLOWED_CHAT_IDS: '' } as Env;

    await handleInlineQuery(env, client, {
      id: 'iq_empty',
      from: { id: 1, is_bot: false, first_name: 'User' },
      query: '   ',
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    expect(call.results.length).toBe(1);
    expect(call.results[0].id).toBe('rich_help_tip');
  });

  it('converts Markdown inline queries into InputRichMessageContent with RTL support', async () => {
    const answerInlineQuery = vi.fn().mockResolvedValue(true);
    const client = { answerInlineQuery } as unknown as TelegramClient;
    const env = { ALLOWED_CHAT_IDS: '' } as Env;

    await handleInlineQuery(env, client, {
      id: 'iq_fa',
      from: { id: 1, is_bot: false, first_name: 'User' },
      query: '# عنوان مهم\n\nاین یک متن **فارسی** نسبتاً طولانی برای تست بخش بازشونده در حالت اینلاین است.',
      offset: '',
    });

    const call = answerInlineQuery.mock.calls[0]![0];
    expect(call.results.length).toBe(3); // standard, callout, collapsible details
    expect(call.results[0].input_message_content.rich_message.is_rtl).toBe(true);
    expect(call.results[0].input_message_content.rich_message.html).toContain(
      '<h1>عنوان مهم</h1>',
    );
  });
});
