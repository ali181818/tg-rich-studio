import type { MiddlewareHandler } from 'hono';
import type { AppVariables, Env, SecretBinding, WebAppUser } from '../types';

export const UNAUTHORIZED_MESSAGE =
  '⛔ Unauthorized access. This bot is private.';

export const MISSING_BOT_TOKEN_MESSAGE =
  'Server BOT_TOKEN is not configured at runtime. Add BOT_TOKEN under Cloudflare Worker → Settings → Variables and Secrets (not Build → Variables and secrets) and deploy.';

const DEFAULT_INIT_DATA_MAX_AGE_SECONDS = 86_400; // 24 hours

/**
 * Resolves either a standard Cloudflare Worker secret string or a Secrets Store binding (`{ get() }`).
 */
export async function resolveSecret(
  value?: SecretBinding,
): Promise<string> {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object' && typeof value.get === 'function') {
    try {
      const resolved = await value.get();
      return typeof resolved === 'string' ? resolved.trim() : '';
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Parses comma-separated Telegram user/chat IDs from ALLOWED_CHAT_IDS.
 * Returns an empty Set when unset, empty, or whitespace-only (Public Mode).
 */
export function parseAllowedChatIds(raw?: string): Set<string> {
  const result = new Set<string>();
  if (!raw || !raw.trim()) {
    return result;
  }

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length > 0 && /^-?\d+$/.test(trimmed)) {
      result.add(trimmed);
    }
  }

  return result;
}

/**
 * Returns true when no valid IDs are configured in ALLOWED_CHAT_IDS.
 */
export function isPublicMode(raw?: string): boolean {
  return parseAllowedChatIds(raw).size === 0;
}

/**
 * Checks whether any of the provided Telegram user/chat IDs is permitted.
 * In Public Mode (empty ALLOWED_CHAT_IDS), always returns true.
 */
export function isAuthorizedId(
  allowedRaw: string | undefined,
  ids: Array<number | string | undefined | null>,
): boolean {
  const allowlist = parseAllowedChatIds(allowedRaw);
  if (allowlist.size === 0) {
    return true;
  }

  for (const id of ids) {
    if (id === undefined || id === null) continue;
    const normalized = String(id).trim();
    if (normalized && allowlist.has(normalized)) {
      return true;
    }
  }

  return false;
}

/**
 * Constant-time string comparison to avoid timing side-channels.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.length !== bufB.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Verifies Telegram's X-Telegram-Bot-Api-Secret-Token header on webhook calls.
 * If WEBHOOK_SECRET is unset/empty, returns true.
 */
export function verifyWebhookSecret(
  headerValue: string | null | undefined,
  expectedSecret?: string,
): boolean {
  if (!expectedSecret || !expectedSecret.trim()) {
    return true;
  }
  if (!headerValue) {
    return false;
  }
  return timingSafeEqual(headerValue, expectedSecret.trim());
}

async function hmacSha256(
  keyBytes: BufferSource,
  data: string,
): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export type InitDataVerificationResult =
  | {
      ok: true;
      user: WebAppUser;
      authDate: number;
      startParam?: string;
      raw: string;
    }
  | {
      ok: false;
      reason: string;
    };

/**
 * Cryptographically verifies Telegram Mini App `initData` using Web Crypto HMAC-SHA256.
 * Follows the official Telegram Mini App validation algorithm:
 *   secret_key = HMAC_SHA256("WebAppData", BOT_TOKEN)
 *   hash = hex(HMAC_SHA256(secret_key, sorted_data_check_string))
 */
export async function verifyTelegramInitData(
  initData: string,
  botToken: string,
  options?: { maxAgeSeconds?: number; nowSeconds?: number },
): Promise<InitDataVerificationResult> {
  if (!initData || !initData.trim()) {
    return { ok: false, reason: 'Missing Telegram initData.' };
  }
  if (!botToken || !botToken.trim()) {
    return { ok: false, reason: MISSING_BOT_TOKEN_MESSAGE };
  }

  const params = new URLSearchParams(initData);
  const providedHash = params.get('hash');
  if (!providedHash || !/^[a-f0-9]{64}$/i.test(providedHash)) {
    return { ok: false, reason: 'Invalid or missing initData signature hash.' };
  }

  const pairs: Array<[string, string]> = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push([key, value]);
    }
  });

  if (pairs.length === 0) {
    return { ok: false, reason: 'Empty initData payload.' };
  }

  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const encoder = new TextEncoder();
  const secretKey = await hmacSha256(encoder.encode('WebAppData'), botToken);
  const computedBuffer = await hmacSha256(secretKey, dataCheckString);
  const computedHash = bufferToHex(computedBuffer);

  if (!timingSafeEqual(computedHash, providedHash.toLowerCase())) {
    return { ok: false, reason: 'Telegram initData signature verification failed.' };
  }

  const authDateRaw = params.get('auth_date');
  const authDate = authDateRaw ? Number.parseInt(authDateRaw, 10) : NaN;
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { ok: false, reason: 'Invalid auth_date in initData.' };
  }

  const maxAge = options?.maxAgeSeconds ?? DEFAULT_INIT_DATA_MAX_AGE_SECONDS;
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (nowSeconds - authDate > maxAge) {
    return { ok: false, reason: 'Telegram session expired. Please reopen the Mini App.' };
  }
  // Allow slight clock skew up to 5 minutes into the future
  if (authDate - nowSeconds > 300) {
    return { ok: false, reason: 'Invalid future auth_date in initData.' };
  }

  const userRaw = params.get('user');
  if (!userRaw) {
    return { ok: false, reason: 'Missing Telegram user payload in initData.' };
  }

  let parsedUser: unknown;
  try {
    parsedUser = JSON.parse(userRaw);
  } catch {
    return { ok: false, reason: 'Malformed user JSON in initData.' };
  }

  if (
    !parsedUser ||
    typeof parsedUser !== 'object' ||
    typeof (parsedUser as WebAppUser).id !== 'number' ||
    !Number.isInteger((parsedUser as WebAppUser).id)
  ) {
    return { ok: false, reason: 'Invalid Telegram user object in initData.' };
  }

  const startParam = params.get('start_param') ?? undefined;

  return {
    ok: true,
    user: parsedUser as WebAppUser,
    authDate,
    startParam,
    raw: initData,
  };
}

/**
 * Extracts raw Telegram initData from request headers.
 * Supports `X-Telegram-Init-Data: <initData>` and `Authorization: tma <initData>`.
 */
export function extractInitDataHeader(request: Request): string {
  const direct = request.headers.get('X-Telegram-Init-Data');
  if (direct && direct.trim()) {
    return direct.trim();
  }

  const auth = request.headers.get('Authorization');
  if (auth && /^tma\s+/i.test(auth)) {
    return auth.replace(/^tma\s+/i, '').trim();
  }

  return '';
}

/**
 * Hono middleware protecting all Mini App `/api/*` endpoints:
 * 1. Cryptographically verifies Telegram WebApp `initData` (HMAC-SHA256).
 * 2. Extracts the Telegram user ID and enforces `ALLOWED_CHAT_IDS` (returning 403 Forbidden if unauthorized).
 */
export const requireWebAppAuth: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const initData = extractInitDataHeader(c.req.raw);
  const botToken = await resolveSecret(c.env.BOT_TOKEN);
  const verified = await verifyTelegramInitData(initData, botToken);

  if (!verified.ok) {
    return c.json(
      {
        error: verified.reason,
        code: 'UNAUTHORIZED',
      },
      401,
    );
  }

  if (!isAuthorizedId(c.env.ALLOWED_CHAT_IDS, [verified.user.id])) {
    return c.json(
      {
        error: UNAUTHORIZED_MESSAGE,
        code: 'FORBIDDEN',
        userId: verified.user.id,
      },
      403,
    );
  }

  c.set('telegramUser', verified.user);
  c.set('initDataRaw', verified.raw);
  c.set('authDate', verified.authDate);
  if (verified.startParam) {
    c.set('startParam', verified.startParam);
  }

  await next();
};
