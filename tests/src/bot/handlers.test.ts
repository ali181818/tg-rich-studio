import { describe, expect, it, vi } from 'vitest';
import { handleTelegramUpdate } from '../../../src/bot/handlers';
import { UNAUTHORIZED_MESSAGE } from '../../../src/middleware/auth';
import type { TelegramClient } from '../../../src/telegram/client';
import type { Env } from '../../../src/types';

function createEnv(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>();
  return {
    AI: { run: vi.fn() } as unknown as Ai,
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
    DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    ...overrides,
  } as Env;
}

describe('src/bot/handlers.ts', () => {
  it('blocks unauthorized private messages immediately with zero AI usage', async () => {
    const env = createEnv({ ALLOWED_CHAT_IDS: '111' });
    const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
    const client = { sendMessage } as unknown as TelegramClient;

    await handleTelegramUpdate(env, client, {
      update_id: 1,
      message: {
        message_id: 10,
        date: 1,
        from: { id: 999, is_bot: false, first_name: 'Stranger' },
        chat: { id: 999, type: 'private' },
        text: '/start',
      },
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: 999,
        text: UNAUTHORIZED_MESSAGE,
      }),
    );
  });

  it('dispatches /start, /fast, and .md document uploads cleanly', async () => {
    const env = createEnv();
    const client = {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
      sendRichMessageWithFallback: vi.fn().mockResolvedValue({
        message: { message_id: 2 },
        usedFallback: false,
      }),
      getFile: vi.fn().mockResolvedValue({
        file_id: 'f1',
        file_unique_id: 'u1',
        file_path: 'docs/readme.md',
      }),
      downloadFileText: vi.fn().mockResolvedValue('# Uploaded Doc\n\nContent here.'),
    } as unknown as TelegramClient;

    await handleTelegramUpdate(env, client, {
      update_id: 2,
      message: {
        message_id: 11,
        date: 1,
        from: { id: 111, is_bot: false, first_name: 'Owner' },
        chat: { id: 111, type: 'private' },
        text: '/fast # Quick **Fast**',
      },
    });

    expect(client.sendRichMessageWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: '<h1>Quick <b>Fast</b></h1>',
        }),
      }),
    );

    await handleTelegramUpdate(env, client, {
      update_id: 3,
      message: {
        message_id: 12,
        date: 1,
        from: { id: 111, is_bot: false, first_name: 'Owner' },
        chat: { id: 111, type: 'private' },
        document: {
          file_id: 'f1',
          file_unique_id: 'u1',
          file_name: 'notes.md',
          mime_type: 'text/markdown',
        },
      },
    });

    expect(client.getFile).toHaveBeenCalledWith('f1');
    expect(client.downloadFileText).toHaveBeenCalledWith('docs/readme.md');
    expect(client.sendRichMessageWithFallback).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: expect.stringContaining('<h1>Uploaded Doc</h1>'),
        }),
      }),
    );

    // Sending /fast without args opens the complete Fast Path guide in chat
    await handleTelegramUpdate(env, client, {
      update_id: 4,
      message: {
        message_id: 13,
        date: 1,
        from: { id: 111, is_bot: false, first_name: 'Owner' },
        chat: { id: 111, type: 'private' },
        text: '/fast',
      },
    });
    expect(client.sendRichMessageWithFallback).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: expect.stringContaining('Complete Fast Path (/fast) User Guide'),
        }),
      }),
    );

    // Sending /slow without args shows interactive Slow Path instructions
    await handleTelegramUpdate(env, client, {
      update_id: 5,
      message: {
        message_id: 14,
        date: 1,
        from: { id: 111, is_bot: false, first_name: 'Owner' },
        chat: { id: 111, type: 'private' },
        text: '/slow',
      },
    });
    expect(client.sendRichMessageWithFallback).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: expect.stringContaining('Slow Path (Workers AI) Usage'),
        }),
      }),
    );
  });
});
