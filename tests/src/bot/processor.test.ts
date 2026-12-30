import { describe, expect, it, vi } from 'vitest';
import { processAndReplyContent } from '../../../src/bot/processor';
import type { TelegramClient } from '../../../src/telegram/client';
import type { Env } from '../../../src/types';

function createEnv(aiRunImpl: ReturnType<typeof vi.fn>): Env {
  const store = new Map<string, string>();
  return {
    AI: { run: aiRunImpl } as unknown as Ai,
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
    DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    WEBAPP_URL: 'https://studio.workers.dev',
  } as Env;
}

describe('src/bot/processor.ts', () => {
  it('routes Markdown input in Auto mode to Fast Path with zero AI calls', async () => {
    const aiRun = vi.fn();
    const env = createEnv(aiRun);
    const sendRichMessageWithFallback = vi.fn().mockResolvedValue({
      message: { message_id: 1 },
      usedFallback: false,
    });
    const client = {
      sendRichMessageWithFallback,
    } as unknown as TelegramClient;

    await processAndReplyContent(env, client, {
      chatId: 111,
      userId: 111,
      chatType: 'private',
      text: '# Heading\n\nSome **bold** text.',
    });

    expect(aiRun).not.toHaveBeenCalled();
    expect(sendRichMessageWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: expect.stringContaining('<h1>Heading</h1>'),
        }),
      }),
    );
  });

  it('routes plain prose to Slow Path with sendRichMessageDraft thinking block', async () => {
    const aiRun = vi.fn().mockResolvedValue({
      response: '<h1>Meeting Notes</h1><p>Launch on Friday.</p>',
      usage: { prompt_tokens: 120, completion_tokens: 45 },
    });
    const env = createEnv(aiRun);

    const client = {
      sendRichMessageDraft: vi.fn().mockResolvedValue(true),
      sendRichMessageWithFallback: vi.fn().mockResolvedValue({
        message: { message_id: 2 },
        usedFallback: false,
      }),
      sendChatAction: vi.fn(),
      sendMessage: vi.fn(),
      deleteMessage: vi.fn(),
    } as unknown as TelegramClient;

    await processAndReplyContent(env, client, {
      chatId: 111,
      userId: 111,
      chatType: 'private',
      text: 'we met today and agreed to launch on Friday after QA signs off',
    });

    expect(client.sendRichMessageDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: 111,
        rich_message: {
          blocks: [expect.objectContaining({ type: 'thinking' })],
        },
      }),
    );
    expect(aiRun).toHaveBeenCalledTimes(1);
    expect(client.sendRichMessageWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: '<h1>Meeting Notes</h1><p>Launch on Friday.</p>',
        }),
      }),
    );
  });

  it('gracefully falls back to Fast Path with a footer note if Workers AI throws', async () => {
    const aiRun = vi.fn().mockRejectedValue(new Error('Daily quota exceeded'));
    const env = createEnv(aiRun);

    const client = {
      sendRichMessageDraft: vi.fn().mockResolvedValue(false),
      sendChatAction: vi.fn().mockResolvedValue(true),
      sendMessage: vi.fn().mockResolvedValue({ message_id: 99 }),
      deleteMessage: vi.fn().mockResolvedValue(true),
      sendRichMessageWithFallback: vi.fn().mockResolvedValue({
        message: { message_id: 3 },
        usedFallback: false,
      }),
    } as unknown as TelegramClient;

    await processAndReplyContent(env, client, {
      chatId: 111,
      userId: 111,
      chatType: 'group',
      text: 'plain note needing structure',
      forcePath: 'slow',
    });

    expect(client.deleteMessage).toHaveBeenCalledWith(111, 99);
    expect(client.sendRichMessageWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        rich_message: expect.objectContaining({
          html: expect.stringContaining('Workers AI unavailable'),
        }),
      }),
    );
  });
});
