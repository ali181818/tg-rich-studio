import { describe, expect, it, vi } from 'vitest';
import {
  buildFastGuideRichHtml,
  buildModeRichHtml,
  buildModelRichHtml,
  buildQuotaRichHtml,
  buildStartRichHtml,
  handleFastGuideCommand,
  handleHelpCommand,
  handleModeCommand,
  handleModelCommand,
  handleQuotaCommand,
  handleStartCommand,
} from '../../../src/bot/commands';
import type { TelegramClient } from '../../../src/telegram/client';
import type { Env } from '../../../src/types';

function createEnv(): Env {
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
    DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    DAILY_NEURON_LIMIT: '10000',
    WEBAPP_URL: 'https://studio.workers.dev',
    BOT_USERNAME: 'rich_studio_bot',
  } as Env;
}

describe('src/bot/commands.ts', () => {
  it('generates valid RichMessage HTML for /start, /mode, /model, and /quota', async () => {
    const env = createEnv();

    const startHtml = await buildStartRichHtml(env, 42);
    expect(startHtml).toContain('RichMessage Studio');
    expect(startHtml).toContain('@rich_studio_bot');
    expect(startHtml).toContain('Remaining Quota:');

    const modeRes = await buildModeRichHtml(env, 42);
    expect(modeRes.mode).toBe('auto');
    expect(modeRes.html).toContain('Processing Mode');

    const modelRes = await buildModelRichHtml(env, 42);
    expect(modelRes.activeModelId).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(modelRes.html).toContain('Gemma 4 26B MoE');

    const quotaHtml = await buildQuotaRichHtml(env, 42);
    expect(quotaHtml).toContain('Daily Neuron Quota');
    expect(quotaHtml).toContain('Public Mode');

    const fastGuideHtml = await buildFastGuideRichHtml(env);
    expect(fastGuideHtml).toContain('Complete Fast Path (/fast) User Guide');
    expect(fastGuideHtml).toContain('@rich_studio_bot');
    expect(fastGuideHtml).toContain('Copy-Paste Ready Example');
  });

  it('dispatches /start, /mode, /model, /quota, /fastguide, and /help via sendRichMessageWithFallback', async () => {
    const env = createEnv();
    const sendRichMessageWithFallback = vi.fn().mockResolvedValue({
      message: { message_id: 1 },
      usedFallback: false,
    });
    const client = { sendRichMessageWithFallback } as unknown as TelegramClient;

    await handleStartCommand(env, client, 10, 42);
    await handleModeCommand(env, client, 10, 42);
    await handleModelCommand(env, client, 10, 42);
    await handleQuotaCommand(env, client, 10, 42);
    await handleFastGuideCommand(env, client, 10);
    await handleHelpCommand(env, client, 10);

    expect(sendRichMessageWithFallback).toHaveBeenCalledTimes(6);
  });
});
