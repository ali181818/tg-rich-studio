// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, studioApi } from '../../../webapp/src/api';

describe('webapp/src/api.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete window.Telegram;
    vi.restoreAllMocks();
  });

  it('attaches X-Telegram-Init-Data header on authenticated requests', async () => {
    window.Telegram = {
      WebApp: {
        initData: 'auth_date=12345&hash=deadbeef',
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          quota: { remaining: 8450, limit: 10000, remainingPercent: 84.5 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await studioApi.refreshQuota();
    expect(res.quota.remaining).toBe(8450);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/quota?refresh=1');
    const headers = new Headers(init.headers);
    expect(headers.get('X-Telegram-Init-Data')).toBe('auth_date=12345&hash=deadbeef');
  });

  it('encodes draftId in bootstrap URL and throws ApiError on 403 Forbidden', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessMode: 'public', models: [] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: '⛔ Unauthorized access. This bot is private.',
            code: 'FORBIDDEN',
          }),
          { status: 403 },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await studioApi.bootstrap('draft_99');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/bootstrap?draft=draft_99');

    await expect(
      studioApi.transformWithAi({ text: 'hello', action: 'structure' }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'FORBIDDEN',
    });

    const err = new ApiError(401, 'UNAUTHORIZED', 'Missing initData');
    expect(err.status).toBe(401);
  });

  it('calls POST /api/inline/prepare for hybrid >256-char inline sharing', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          draftId: 'abc12345',
          inlineQuery: 'draft:abc12345',
          preparedMessageId: 'prep_99',
          usedFallback: false,
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await studioApi.prepareInlineShare({
      text: '# Long RichMessage',
      html: '<h1>Long RichMessage</h1>',
      direction: 'auto',
    });

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/inline/prepare');
    expect(res.inlineQuery).toBe('draft:abc12345');
    expect(res.preparedMessageId).toBe('prep_99');
  });

  it('calls GET /api/models?refresh=1 to sync Cloudflare live model catalog', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [{ key: 'm1', id: '@cf/google/gemma-4-26b-a4b-it', name: 'Gemma 4 26B A4B' }],
          source: 'cloudflare_binding',
          fetchedAt: '2026-12-30T00:00:00Z',
          cached: false,
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await studioApi.refreshModels();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/models?refresh=1');
    expect(res.models.length).toBe(1);
  });
});
