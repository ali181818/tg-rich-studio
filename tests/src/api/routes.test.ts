import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRoutes } from '../../../src/api/routes';
import type { AppVariables, Env } from '../../../src/types';

async function signInitData(userId: number, botToken: string): Promise<string> {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000) - 10),
    user: JSON.stringify({ id: userId, first_name: 'StudioUser' }),
  };
  const dataCheckString = Object.entries(fields)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const enc = new TextEncoder();
  const k1 = await crypto.subtle.importKey(
    'raw',
    enc.encode('WebAppData'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const secret = await crypto.subtle.sign('HMAC', k1, enc.encode(botToken));
  const k2 = await crypto.subtle.importKey(
    'raw',
    secret,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', k2, enc.encode(dataCheckString));
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return new URLSearchParams({ ...fields, hash }).toString();
}

describe('src/api/routes.ts', () => {
  const BOT_TOKEN = '12345:API_TEST_TOKEN';
  const originalFetch = globalThis.fetch;
  let aiRunMock: ReturnType<typeof vi.fn>;
  let store: Map<string, string>;

  const createApp = () => {
    const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
    app.route('/api', apiRoutes);
    return app;
  };

  const createEnv = (overrides: Partial<Env> = {}): Env => ({
    AI: {
      run: aiRunMock,
      models: vi.fn().mockResolvedValue([
        {
          id: 'u1',
          name: '@cf/google/gemma-4-26b-a4b-it',
          description: 'Gemma 4',
          task: { id: 't', name: 'Text Generation', description: '' },
          tags: [],
          properties: [],
        },
        {
          id: 'u2',
          name: '@cf/zai-org/glm-4.7-flash',
          description: 'GLM 4.7 Flash',
          task: { id: 't', name: 'Text Generation', description: '' },
          tags: [],
          properties: [],
        },
      ]),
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
    ASSETS: { fetch: vi.fn() } as unknown as Fetcher,
    BOT_TOKEN,
    ALLOWED_CHAT_IDS: '111',
    WEBAPP_URL: 'https://studio.example.com',
    ...overrides,
  });

  beforeEach(() => {
    store = new Map();
    aiRunMock = vi.fn().mockResolvedValue({
      response: '<h1>Structured</h1><p>AI output</p>',
      usage: { prompt_tokens: 300, completion_tokens: 120 },
    });
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 1, is_bot: true, first_name: 'Studio', username: 'studio_bot' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/savePreparedInlineMessage')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 'prep_msg_001', expiration_date: 1900000000 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: 88, chat: { id: 111, type: 'private' }, date: 1 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('rejects unauthenticated (401) and non-allowlisted (403) requests across /api/*', async () => {
    const app = createApp();
    const env = createEnv();

    expect((await app.request('/api/bootstrap', {}, env)).status).toBe(401);

    const blockedHeader = await signInitData(999, BOT_TOKEN);
    expect(
      (
        await app.request(
          '/api/bootstrap',
          { headers: { 'X-Telegram-Init-Data': blockedHeader } },
          env,
        )
      ).status,
    ).toBe(403);
  });

  it('handles bootstrap, preview, preferences, quota, AI transform, draft fetch, and send', async () => {
    const app = createApp();
    const env = createEnv();
    const initData = await signInitData(111, BOT_TOKEN);
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Telegram-Init-Data': initData,
    };

    const boot = await app.request('/api/bootstrap', { headers: authHeaders }, env);
    expect(boot.status).toBe(200);
    expect((await boot.json()) as { accessMode: string }).toMatchObject({
      accessMode: 'private',
    });

    const preview = await app.request(
      '/api/preview',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: '# Hello **World**' }),
      },
      env,
    );
    expect(preview.status).toBe(200);
    expect((await preview.json()) as { html: string }).toMatchObject({
      html: '<h1>Hello <b>World</b></h1>',
    });

    const modelsRes = await app.request(
      '/api/models?refresh=1',
      { headers: authHeaders },
      env,
    );
    expect(modelsRes.status).toBe(200);
    expect(((await modelsRes.json()) as { models: unknown[] }).models.length).toBe(2);

    const prefRes = await app.request(
      '/api/preferences',
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          model: '@cf/zai-org/glm-4.7-flash',
          mode: 'fast',
        }),
      },
      env,
    );
    expect(prefRes.status).toBe(200);

    const aiRes = await app.request(
      '/api/ai/transform',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: 'raw meeting notes', action: 'structure' }),
      },
      env,
    );
    expect(aiRes.status).toBe(200);
    const aiBody = (await aiRes.json()) as { html: string; neuronsConsumed: number };
    expect(aiBody.html).toContain('<h1>Structured</h1>');
    expect(aiBody.neuronsConsumed).toBeGreaterThan(0);

    const quotaRes = await app.request('/api/quota', { headers: authHeaders }, env);
    expect(quotaRes.status).toBe(200);

    const sendRes = await app.request(
      '/api/send',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: '# Title',
          html: aiBody.html,
          direction: 'auto',
        }),
      },
      env,
    );
    expect(sendRes.status).toBe(200);
    const sendBody = (await sendRes.json()) as { draftId: string; messageId: number };
    expect(sendBody.messageId).toBe(88);

    const draftRes = await app.request(
      `/api/draft/${sendBody.draftId}`,
      { headers: authHeaders },
      env,
    );
    expect(draftRes.status).toBe(200);

    // Hybrid Inline Prepare (>256 chars)
    const longContent = `# Long Document\n\n${'Detailed content line. '.repeat(30)}`;
    const prepRes = await app.request(
      '/api/inline/prepare',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: longContent,
          direction: 'auto',
        }),
      },
      env,
    );
    expect(prepRes.status).toBe(200);
    const prepBody = (await prepRes.json()) as {
      ok: boolean;
      draftId: string;
      inlineQuery: string;
      preparedMessageId: string | null;
    };
    expect(prepBody.ok).toBe(true);
    expect(prepBody.inlineQuery).toBe(`draft:${prepBody.draftId}`);
    expect(prepBody.inlineQuery.length).toBeLessThan(32);
    expect(prepBody.preparedMessageId).toBe('prep_msg_001');
  });
});
