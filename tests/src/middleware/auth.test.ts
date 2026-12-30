import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  UNAUTHORIZED_MESSAGE,
  extractInitDataHeader,
  isAuthorizedId,
  isPublicMode,
  parseAllowedChatIds,
  requireWebAppAuth,
  resolveSecret,
  timingSafeEqual,
  verifyTelegramInitData,
  verifyWebhookSecret,
} from '../../../src/middleware/auth';
import type { AppVariables, Env } from '../../../src/types';

async function signInitData(
  fields: Record<string, string>,
  botToken: string,
): Promise<string> {
  const entries = Object.entries(fields).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const enc = new TextEncoder();
  const secretKeyMat = await crypto.subtle.importKey(
    'raw',
    enc.encode('WebAppData'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const secretKey = await crypto.subtle.sign(
    'HMAC',
    secretKeyMat,
    enc.encode(botToken),
  );

  const dataKey = await crypto.subtle.importKey(
    'raw',
    secretKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    dataKey,
    enc.encode(dataCheckString),
  );
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return new URLSearchParams({ ...fields, hash }).toString();
}

describe('src/middleware/auth.ts', () => {
  const botToken = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
  const nowSec = 1_750_000_000;

  it('defaults to Public Mode when ALLOWED_CHAT_IDS is undefined, empty, or whitespace-only', () => {
    expect(isPublicMode(undefined)).toBe(true);
    expect(isPublicMode('')).toBe(true);
    expect(isPublicMode('   \t\n  ')).toBe(true);
    expect(isAuthorizedId(undefined, [999999])).toBe(true);
    expect(isAuthorizedId('   ', [999999])).toBe(true);
  });

  it('parses positive user IDs and negative chat IDs and enforces Restricted Mode', () => {
    const parsed = parseAllowedChatIds(' 123456789 , -100987654321, , invalid ');
    expect(parsed.size).toBe(2);
    expect(parsed.has('123456789')).toBe(true);
    expect(parsed.has('-100987654321')).toBe(true);
    expect(isPublicMode('123456789,-100987654321')).toBe(false);

    const allowlist = '123456789,-100987654321';
    expect(isAuthorizedId(allowlist, [123456789])).toBe(true);
    expect(isAuthorizedId(allowlist, [555555, -100987654321])).toBe(true);
    expect(isAuthorizedId(allowlist, [555555, 666666])).toBe(false);
    expect(isAuthorizedId(allowlist, [undefined, null])).toBe(false);
  });

  it('performs constant-time comparison, webhook secret verification, and secret resolution', async () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);

    expect(verifyWebhookSecret(null, undefined)).toBe(true);
    expect(verifyWebhookSecret(null, '   ')).toBe(true);
    expect(verifyWebhookSecret('my-secret-token', 'my-secret-token')).toBe(true);
    expect(verifyWebhookSecret('wrong-token', 'my-secret-token')).toBe(false);
    expect(verifyWebhookSecret(null, 'my-secret-token')).toBe(false);

    expect(await resolveSecret('  raw-token  ')).toBe('raw-token');
    expect(await resolveSecret({ get: async () => 'store-secret' })).toBe(
      'store-secret',
    );
    expect(await resolveSecret(undefined)).toBe('');
  });

  it('extracts initData from X-Telegram-Init-Data or Authorization tma header', () => {
    const r1 = new Request('https://example.com', {
      headers: { 'X-Telegram-Init-Data': '  foo=bar  ' },
    });
    expect(extractInitDataHeader(r1)).toBe('foo=bar');

    const r2 = new Request('https://example.com', {
      headers: { Authorization: 'tma auth_date=123&hash=abc' },
    });
    expect(extractInitDataHeader(r2)).toBe('auth_date=123&hash=abc');

    const r3 = new Request('https://example.com');
    expect(extractInitDataHeader(r3)).toBe('');
  });

  it('verifies valid initData and rejects tampered, wrong-token, or expired payloads', async () => {
    const initData = await signInitData(
      {
        auth_date: String(nowSec - 60),
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: JSON.stringify({ id: 123456789, first_name: 'Ali', username: 'ali_dev' }),
        start_param: 'draft_abc123',
      },
      botToken,
    );

    const valid = await verifyTelegramInitData(initData, botToken, { nowSeconds: nowSec });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.user.id).toBe(123456789);
      expect(valid.startParam).toBe('draft_abc123');
    }

    const wrongToken = await verifyTelegramInitData(initData, '999:wrong', {
      nowSeconds: nowSec,
    });
    expect(wrongToken.ok).toBe(false);

    const tampered = await verifyTelegramInitData(
      initData.replace('123456789', '987654321'),
      botToken,
      { nowSeconds: nowSec },
    );
    expect(tampered.ok).toBe(false);

    const expiredData = await signInitData(
      {
        auth_date: String(nowSec - 100_000),
        user: JSON.stringify({ id: 123456789, first_name: 'Ali' }),
      },
      botToken,
    );
    const expired = await verifyTelegramInitData(expiredData, botToken, {
      nowSeconds: nowSec,
      maxAgeSeconds: 86_400,
    });
    expect(expired.ok).toBe(false);
  });

  it('enforces 401 and 403 in requireWebAppAuth Hono middleware', async () => {
    const testApp = new Hono<{ Bindings: Env; Variables: AppVariables }>();
    testApp.use('*', requireWebAppAuth);
    testApp.get('/me', (c) => c.json({ id: c.get('telegramUser').id }));

    const env = {
      BOT_TOKEN: botToken,
      ALLOWED_CHAT_IDS: '111',
    } as Env;

    const missing = await testApp.request('/me', {}, env);
    expect(missing.status).toBe(401);

    const blockedInit = await signInitData(
      {
        auth_date: String(Math.floor(Date.now() / 1000) - 5),
        user: JSON.stringify({ id: 222, first_name: 'Blocked' }),
      },
      botToken,
    );
    const forbidden = await testApp.request(
      '/me',
      { headers: { 'X-Telegram-Init-Data': blockedInit } },
      env,
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      error: UNAUTHORIZED_MESSAGE,
      code: 'FORBIDDEN',
    });

    const okInit = await signInitData(
      {
        auth_date: String(Math.floor(Date.now() / 1000) - 5),
        user: JSON.stringify({ id: 111, first_name: 'Allowed' }),
      },
      botToken,
    );
    const ok = await testApp.request(
      '/me',
      { headers: { 'X-Telegram-Init-Data': okInit } },
      env,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ id: 111 });
  });
});
