import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import type { Env } from '../../src/types';

function createBaseEnv(overrides: Partial<Env> = {}): Env {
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
    ASSETS: {
      fetch: async () => new Response('<html>Mini App</html>', { status: 200 }),
    } as unknown as Fetcher,
    BOT_TOKEN: '12345:TEST_TOKEN',
    WEBHOOK_SECRET: 'secret-xyz',
    ALLOWED_CHAT_IDS: '',
    DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    ...overrides,
  };
}

describe('src/index.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('serves /health and auto-bootstraps Telegram over HTTPS', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 1, is_bot: true, first_name: 'Rich', username: 'rich_bot' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await app.request(
      'https://tg-rich-studio.example.workers.dev/health',
      {},
      createBaseEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      accessMode: string;
      defaultModel: string;
      config: { hasBotToken: boolean; hasKv: boolean; hasAi: boolean };
      telegram: { configured: boolean; botUsername: string };
    };
    expect(body.status).toBe('ok');
    expect(body.accessMode).toBe('public');
    expect(body.defaultModel).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(body.config.hasBotToken).toBe(true);
    expect(body.config.hasKv).toBe(true);
    expect(body.telegram.configured).toBe(true);
    expect(body.telegram.botUsername).toBe('rich_bot');
  });

  it('serves /setup and requires WEBHOOK_SECRET when forcing re-sync', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 1, is_bot: true, first_name: 'Rich', username: 'rich_bot' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const env = createBaseEnv();

    const deniedForce = await app.request(
      'https://tg-rich-studio.example.workers.dev/setup',
      { method: 'POST' },
      env,
    );
    expect(deniedForce.status).toBe(401);

    const okForce = await app.request(
      'https://tg-rich-studio.example.workers.dev/setup',
      {
        method: 'POST',
        headers: { 'X-Setup-Secret': 'secret-xyz' },
      },
      env,
    );
    expect(okForce.status).toBe(200);
    expect(await okForce.json()).toMatchObject({
      ok: true,
      configured: true,
      botUsername: 'rich_bot',
      webhookUrl: 'https://tg-rich-studio.example.workers.dev/webhook',
    });
  });

  it('validates X-Telegram-Bot-Api-Secret-Token and JSON body on /webhook', async () => {
    const env = createBaseEnv();

    const unauth = await app.request(
      '/webhook',
      { method: 'POST', body: '{}' },
      env,
    );
    expect(unauth.status).toBe(401);

    const badJson = await app.request(
      '/webhook',
      {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'secret-xyz' },
        body: 'not-json',
      },
      env,
    );
    expect(badJson.status).toBe(400);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
    ) as unknown as typeof fetch;

    const valid = await app.request(
      '/webhook',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'secret-xyz',
        },
        body: JSON.stringify({ update_id: 100 }),
      },
      env,
    );
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ ok: true });
  });

  it('falls back to Cloudflare Static Assets binding for frontend paths', async () => {
    const env = createBaseEnv({ BOT_TOKEN: '' });
    const res = await app.request('https://tg-rich-studio.example.workers.dev/', {}, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Mini App');
  });
});
