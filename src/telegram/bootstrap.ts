import { MISSING_BOT_TOKEN_MESSAGE, resolveSecret } from '../middleware/auth';
import type { Env } from '../types';
import { TelegramClient } from './client';
import type { BotCommand } from './types';

const BOOTSTRAP_KV_KEY = 'system:telegram_bootstrap';
const BOOTSTRAP_SCHEMA_VERSION = 'v3';

export const BOT_COMMANDS: readonly BotCommand[] = [
  { command: 'start', description: 'Welcome & open Rich Studio' },
  { command: 'fastguide', description: 'Complete Fast Path (/fast) Markdown guide' },
  { command: 'mode', description: 'Switch Auto / Fast Path / Slow Path' },
  { command: 'model', description: 'Select Workers AI model & view quota' },
  { command: 'quota', description: 'Detailed daily Neuron usage & reset timer' },
  { command: 'status', description: 'Bot status & daily Neuron quota' },
  { command: 'fast', description: 'Convert Markdown instantly (0 Neurons) or view guide' },
  { command: 'slow', description: 'Structure raw text with Workers AI' },
  { command: 'help', description: 'Commands & formatting overview' },
];

export interface TelegramBootstrapState {
  fingerprint: string;
  origin: string;
  webhookUrl: string;
  menuButtonUrl: string;
  botUsername?: string;
  supportsInlineQueries?: boolean;
  configuredAt: string;
}

export type BootstrapResult =
  | {
      ok: true;
      alreadyConfigured: boolean;
      state: TelegramBootstrapState;
    }
  | {
      ok: false;
      skipped?: boolean;
      reason: string;
    };

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizeHttpsOrigin(raw?: string): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export async function computeBootstrapFingerprint(
  origin: string,
  botToken: string,
  webhookSecret?: string,
): Promise<string> {
  const raw = `${BOOTSTRAP_SCHEMA_VERSION}|${origin}|${botToken.trim()}|${webhookSecret?.trim() ?? ''}`;
  return (await sha256Hex(raw)).slice(0, 24);
}

export async function getBootstrapState(
  kv: KVNamespace,
): Promise<TelegramBootstrapState | null> {
  try {
    const raw = await kv.get(BOOTSTRAP_KV_KEY, 'json');
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as TelegramBootstrapState).fingerprint === 'string'
    ) {
      return raw as TelegramBootstrapState;
    }
  } catch {
    // Ignore KV read errors
  }
  return null;
}

export async function getCachedBotUsername(
  kv: KVNamespace,
): Promise<string | undefined> {
  const state = await getBootstrapState(kv);
  return state?.botUsername;
}

/**
 * Automatically configures Telegram Webhook, Bot Commands, and Mini App Menu Button
 * using the deployed Cloudflare Worker's HTTPS origin and Dashboard secrets.
 *
 * Idempotent: caches a SHA-256 fingerprint of `(origin, BOT_TOKEN, WEBHOOK_SECRET)`
 * in KV so it only calls Telegram on first boot or whenever Dashboard settings change.
 */
export async function ensureTelegramBootstrapped(
  env: Pick<Env, 'KV' | 'BOT_TOKEN' | 'WEBHOOK_SECRET' | 'WEBAPP_URL'>,
  requestOrigin?: string,
  options?: { force?: boolean; refreshBotInfo?: boolean; client?: TelegramClient },
): Promise<BootstrapResult> {
  const botToken = await resolveSecret(env.BOT_TOKEN);
  if (!botToken) {
    return {
      ok: false,
      skipped: true,
      reason: MISSING_BOT_TOKEN_MESSAGE,
    };
  }

  const origin =
    normalizeHttpsOrigin(env.WEBAPP_URL) ?? normalizeHttpsOrigin(requestOrigin);
  if (!origin) {
    return {
      ok: false,
      skipped: true,
      reason:
        'An HTTPS Worker URL is required to register the Telegram webhook and Mini App.',
    };
  }

  const webhookSecret = (await resolveSecret(env.WEBHOOK_SECRET)) || undefined;
  const fingerprint = await computeBootstrapFingerprint(
    origin,
    botToken,
    webhookSecret,
  );

  const client = options?.client ?? new TelegramClient(botToken);
  const existing = await getBootstrapState(env.KV);

  if (!options?.force && existing && existing.fingerprint === fingerprint) {
    // When explicitly checking /setup (or refreshBotInfo), always query live getMe()
    // so BotFather changes (like enabling Inline Mode) are reflected immediately.
    if (options?.refreshBotInfo) {
      try {
        const liveMe = await client.getMe();
        const liveInline = Boolean(liveMe.supports_inline_queries);
        const liveUsername = liveMe.username;

        if (
          liveInline !== Boolean(existing.supportsInlineQueries) ||
          liveUsername !== existing.botUsername
        ) {
          await client.setWebhook({
            url: `${origin}/webhook`,
            ...(webhookSecret ? { secret_token: webhookSecret } : {}),
            allowed_updates: ['message', 'callback_query', 'inline_query'],
          });
          const refreshed: TelegramBootstrapState = {
            ...existing,
            ...(liveUsername ? { botUsername: liveUsername } : {}),
            supportsInlineQueries: liveInline,
            configuredAt: new Date().toISOString(),
          };
          await env.KV.put(BOOTSTRAP_KV_KEY, JSON.stringify(refreshed));
          return { ok: true, alreadyConfigured: false, state: refreshed };
        }
      } catch {
        // Keep existing cached state if live getMe transiently fails
      }
    }

    return { ok: true, alreadyConfigured: true, state: existing };
  }

  const webhookUrl = `${origin}/webhook`;

  try {
    const me = await client.getMe();
    await client.setWebhook({
      url: webhookUrl,
      ...(webhookSecret ? { secret_token: webhookSecret } : {}),
      allowed_updates: ['message', 'callback_query', 'inline_query'],
    });
    await client.setMyCommands([...BOT_COMMANDS]);
    await client.setChatMenuButton({
      menu_button: {
        type: 'web_app',
        text: 'Rich Studio',
        web_app: { url: origin },
      },
    });

    const state: TelegramBootstrapState = {
      fingerprint,
      origin,
      webhookUrl,
      menuButtonUrl: origin,
      ...(me.username ? { botUsername: me.username } : {}),
      supportsInlineQueries: Boolean(me.supports_inline_queries),
      configuredAt: new Date().toISOString(),
    };

    await env.KV.put(BOOTSTRAP_KV_KEY, JSON.stringify(state));

    return {
      ok: true,
      alreadyConfigured: false,
      state,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Telegram bootstrap failed.';
    return {
      ok: false,
      reason: message,
    };
  }
}
