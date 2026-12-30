import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramApiError, TelegramClient } from '../../../src/telegram/client';

describe('src/telegram/client.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends native Bot API 10.1 sendRichMessage when valid', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: 101, chat: { id: 1, type: 'private' }, date: 1 },
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new TelegramClient('123:TOKEN');
    const res = await client.sendRichMessageWithFallback({
      chat_id: 1,
      rich_message: { html: '<h1>Hello</h1><p>World</p>' },
    });

    expect(res.usedFallback).toBe(false);
    expect(res.message.message_id).toBe(101);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/sendRichMessage');
  });

  it('falls back cleanly to sendMessage HTML if sendRichMessage fails', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/sendRichMessage')) {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: rich_message parse error',
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: 202, chat: { id: 1, type: 'private' }, date: 1 },
        }),
        { status: 200 },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new TelegramClient('123:TOKEN');
    const res = await client.sendRichMessageWithFallback({
      chat_id: 1,
      rich_message: { html: '<h1>Fallback</h1><p>Safe text</p>' },
    });

    expect(res.usedFallback).toBe(true);
    expect(res.message.message_id).toBe(202);
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/sendMessage');
  });

  it('returns false gracefully on unsupported sendRichMessageDraft and throws TelegramApiError on sendMessage failure', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error_code: 400,
          description: 'Bad Request: drafts unsupported',
        }),
        { status: 400 },
      ),
    ) as unknown as typeof fetch;

    const client = new TelegramClient('123:TOKEN');
    const draftOk = await client.sendRichMessageDraft({
      chat_id: 1,
      draft_id: 5,
      rich_message: { blocks: [{ type: 'thinking', text: 'Working…' }] },
    });
    expect(draftOk).toBe(false);

    await expect(
      client.sendMessage({ chat_id: 1, text: 'hello' }),
    ).rejects.toBeInstanceOf(TelegramApiError);
  });

  it('downloads UTF-8 text documents and rejects oversized files', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('# Markdown File\n\nBody', {
        status: 200,
        headers: { 'content-length': '21' },
      }),
    ) as unknown as typeof fetch;

    const client = new TelegramClient('123:TOKEN');
    const text = await client.downloadFileText('documents/doc.md');
    expect(text).toContain('# Markdown File');

    await expect(
      client.downloadFileText('documents/doc.md', 5),
    ).rejects.toThrow(/maximum allowed size/i);
  });

  it('supports getMe, setWebhook, setMyCommands, and setChatMenuButton setup methods', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 1, is_bot: true, first_name: 'Bot', username: 'my_bot' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new TelegramClient('123:TOKEN');
    const me = await client.getMe();
    expect(me.username).toBe('my_bot');
    expect(
      await client.setWebhook({
        url: 'https://bot.workers.dev/webhook',
        secret_token: 'sec',
      }),
    ).toBe(true);
    expect(
      await client.setMyCommands([{ command: 'start', description: 'Start' }]),
    ).toBe(true);
    expect(
      await client.setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: 'Rich Studio',
          web_app: { url: 'https://bot.workers.dev' },
        },
      }),
    ).toBe(true);
  });
});
