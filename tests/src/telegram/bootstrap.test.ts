import { describe, expect, it, vi } from 'vitest';
import {
  BOT_COMMANDS,
  computeBootstrapFingerprint,
  ensureTelegramBootstrapped,
  getBootstrapState,
  getCachedBotUsername,
  normalizeHttpsOrigin,
} from '../../../src/telegram/bootstrap';
import type { TelegramClient } from '../../../src/telegram/client';
import type { Env } from '../../../src/types';

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (k: string, t?: string) => {
      const v = store.get(k);
      if (v === undefined) return null;
      return t === 'json' ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
  } as unknown as KVNamespace;
}

describe('src/telegram/bootstrap.ts', () => {
  it('validates HTTPS origins and produces stable fingerprints that rotate on config change', async () => {
    expect(normalizeHttpsOrigin('https://bot.workers.dev/setup')).toBe(
      'https://bot.workers.dev',
    );
    expect(normalizeHttpsOrigin('http://insecure.example.com')).toBeNull();
    expect(normalizeHttpsOrigin('')).toBeNull();

    const fp1 = await computeBootstrapFingerprint(
      'https://bot.workers.dev',
      'tok1',
      'sec1',
    );
    const fp2 = await computeBootstrapFingerprint(
      'https://bot.workers.dev',
      'tok1',
      'sec2',
    );
    expect(fp1).not.toBe(fp2);
  });

  it('skips cleanly when BOT_TOKEN or HTTPS origin is missing', async () => {
    const kv = createMemoryKv();

    const noToken = await ensureTelegramBootstrapped(
      { KV: kv, BOT_TOKEN: '' } as Pick<
        Env,
        'KV' | 'BOT_TOKEN' | 'WEBHOOK_SECRET' | 'WEBAPP_URL'
      >,
      'https://bot.workers.dev',
    );
    expect(noToken.ok).toBe(false);

    const noHttps = await ensureTelegramBootstrapped(
      { KV: kv, BOT_TOKEN: '123:ABC' } as Pick<
        Env,
        'KV' | 'BOT_TOKEN' | 'WEBHOOK_SECRET' | 'WEBAPP_URL'
      >,
      'http://localhost:8787',
    );
    expect(noHttps.ok).toBe(false);
  });

  it('registers webhook, commands, menu button once, caches username in KV, and re-runs only when config changes', async () => {
    const kv = createMemoryKv();
    const client = {
      getMe: vi.fn().mockResolvedValue({
        id: 1,
        is_bot: true,
        first_name: 'Rich Studio',
        username: 'rich_studio_bot',
      }),
      setWebhook: vi.fn().mockResolvedValue(true),
      setMyCommands: vi.fn().mockResolvedValue(true),
      setChatMenuButton: vi.fn().mockResolvedValue(true),
    } as unknown as TelegramClient;

    const env = {
      KV: kv,
      BOT_TOKEN: '123:ABC',
      WEBHOOK_SECRET: 'secret-1',
    };

    const first = await ensureTelegramBootstrapped(
      env,
      'https://tg-rich-studio.example.workers.dev',
      { client },
    );
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.alreadyConfigured).toBe(false);
      expect(first.state.botUsername).toBe('rich_studio_bot');
      expect(first.state.webhookUrl).toBe(
        'https://tg-rich-studio.example.workers.dev/webhook',
      );
    }
    expect(client.setMyCommands).toHaveBeenCalledWith([...BOT_COMMANDS]);
    expect(await getCachedBotUsername(kv)).toBe('rich_studio_bot');
    expect((await getBootstrapState(kv))?.menuButtonUrl).toBe(
      'https://tg-rich-studio.example.workers.dev',
    );

    // Second call with unchanged settings should hit KV cache without calling Telegram API again
    const second = await ensureTelegramBootstrapped(
      env,
      'https://tg-rich-studio.example.workers.dev',
      { client },
    );
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.alreadyConfigured).toBe(true);
    }
    expect(client.setWebhook).toHaveBeenCalledTimes(1);

    // Changing WEBHOOK_SECRET in Dashboard automatically triggers re-sync
    const rotated = await ensureTelegramBootstrapped(
      { ...env, WEBHOOK_SECRET: 'secret-2' },
      'https://tg-rich-studio.example.workers.dev',
      { client },
    );
    expect(rotated.ok).toBe(true);
    if (rotated.ok) {
      expect(rotated.alreadyConfigured).toBe(false);
    }
    expect(client.setWebhook).toHaveBeenCalledTimes(2);

    // Enabling Inline Mode in BotFather is immediately picked up when refreshBotInfo is true (/setup)
    (client.getMe as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 1,
      is_bot: true,
      first_name: 'Rich Studio',
      username: 'rich_studio_bot',
      supports_inline_queries: true,
    });
    const refreshed = await ensureTelegramBootstrapped(
      { ...env, WEBHOOK_SECRET: 'secret-2' },
      'https://tg-rich-studio.example.workers.dev',
      { client, refreshBotInfo: true },
    );
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.alreadyConfigured).toBe(false);
      expect(refreshed.state.supportsInlineQueries).toBe(true);
    }
  });
});
