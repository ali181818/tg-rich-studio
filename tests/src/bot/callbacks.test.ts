import { describe, expect, it, vi } from 'vitest';
import { makeModelKey } from '../../../src/ai/models';
import { handleCallbackQuery } from '../../../src/bot/callbacks';
import { getUserPreferences, saveDraft } from '../../../src/storage/kv';
import type { TelegramClient } from '../../../src/telegram/client';
import type { TelegramCallbackQuery } from '../../../src/telegram/types';
import type { Env } from '../../../src/types';

const MOCK_MODELS = [
  {
    id: 'u1',
    name: '@cf/google/gemma-4-26b-a4b-it',
    description: 'Default',
    task: { id: 't', name: 'Text Generation', description: '' },
    tags: [],
    properties: [],
  },
  {
    id: 'u2',
    name: '@cf/zai-org/glm-4.7-flash',
    description: 'Fast model',
    task: { id: 't', name: 'Text Generation', description: '' },
    tags: [],
    properties: [],
  },
];

function createEnv(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>();
  return {
    AI: {
      run: vi.fn().mockResolvedValue({
        response: '<h1>Regenerated</h1><p>Done</p>',
      }),
      models: vi.fn().mockResolvedValue(MOCK_MODELS),
    } as unknown as Ai,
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

describe('src/bot/callbacks.ts', () => {
  it('blocks unauthorized callback queries with an alert and zero mutations', async () => {
    const env = createEnv({ ALLOWED_CHAT_IDS: '111' });
    const answerCallbackQuery = vi.fn().mockResolvedValue(true);
    const client = { answerCallbackQuery } as unknown as TelegramClient;

    const cb: TelegramCallbackQuery = {
      id: 'cb_1',
      from: { id: 999, is_bot: false, first_name: 'Stranger' },
      chat_instance: 'inst',
      data: 'mode:fast',
    };

    await handleCallbackQuery(env, client, cb);
    expect(answerCallbackQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        callback_query_id: 'cb_1',
        show_alert: true,
      }),
    );
    expect((await getUserPreferences(env, 999)).mode).toBe('auto');
  });

  it('switches processing mode, switches live Cloudflare model, and re-parses draft via Fast Path', async () => {
    const env = createEnv();
    const client = {
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      editMessageText: vi.fn().mockResolvedValue(true),
      sendRichMessageWithFallback: vi.fn().mockResolvedValue({
        message: { message_id: 50 },
        usedFallback: false,
      }),
    } as unknown as TelegramClient;

    const baseMessage = {
      message_id: 10,
      date: 1,
      chat: { id: 111, type: 'private' as const },
    };

    await handleCallbackQuery(env, client, {
      id: 'cb_mode',
      from: { id: 111, is_bot: false, first_name: 'Owner' },
      message: baseMessage,
      chat_instance: 'inst',
      data: 'mode:fast',
    });
    expect((await getUserPreferences(env, 111)).mode).toBe('fast');

    const glmKey = makeModelKey('@cf/zai-org/glm-4.7-flash');
    await handleCallbackQuery(env, client, {
      id: 'cb_model',
      from: { id: 111, is_bot: false, first_name: 'Owner' },
      message: baseMessage,
      chat_instance: 'inst',
      data: `model:${glmKey}`,
    });
    expect((await getUserPreferences(env, 111)).model).toBe(
      '@cf/zai-org/glm-4.7-flash',
    );

    const draft = await saveDraft(env, {
      userId: 111,
      sourceText: '# Re-parsed',
      richHtml: '<h1>Re-parsed</h1>',
      isRtl: false,
      path: 'slow',
    });

    await handleCallbackQuery(env, client, {
      id: 'cb_fast',
      from: { id: 111, is_bot: false, first_name: 'Owner' },
      message: baseMessage,
      chat_instance: 'inst',
      data: `fast:${draft.id}`,
    });

    expect(client.sendRichMessageWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: 111,
        rich_message: expect.objectContaining({
          html: '<h1>Re-parsed</h1>',
        }),
      }),
    );
  });
});
