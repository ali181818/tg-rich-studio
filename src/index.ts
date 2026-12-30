import { Hono } from 'hono';
import { PREFERRED_DEFAULT_MODEL_ID } from './ai/models';
import { apiRoutes } from './api/routes';
import { handleTelegramUpdate } from './bot/handlers';
import {
  MISSING_BOT_TOKEN_MESSAGE,
  isPublicMode,
  resolveSecret,
  verifyWebhookSecret,
} from './middleware/auth';
import { ensureTelegramBootstrapped } from './telegram/bootstrap';
import { TelegramClient } from './telegram/client';
import type { TelegramUpdate } from './telegram/types';
import type { AppVariables, Env } from './types';

const app = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

function runInBackground(
  ctx: { executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void } },
  promise: Promise<unknown>,
): boolean {
  try {
    if (ctx.executionCtx && typeof ctx.executionCtx.waitUntil === 'function') {
      ctx.executionCtx.waitUntil(promise);
      return true;
    }
  } catch {
    // ExecutionContext unavailable in unit tests
  }
  return false;
}

function extractSetupSecret(req: Request, querySecret?: string): string | null {
  const headerSecret = req.headers.get('X-Setup-Secret');
  if (headerSecret) return headerSecret;

  const auth = req.headers.get('Authorization');
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }

  return querySecret ?? null;
}

// Health check endpoint — also performs idempotent auto-bootstrap on first HTTPS call
app.get('/health', async (c) => {
  const requestOrigin = new URL(c.req.url).origin;
  const refreshBotInfo = c.req.query('refresh') === '1';
  const [botToken, webhookSecret, bootstrap] = await Promise.all([
    resolveSecret(c.env.BOT_TOKEN),
    resolveSecret(c.env.WEBHOOK_SECRET),
    ensureTelegramBootstrapped(c.env, requestOrigin, { refreshBotInfo }),
  ]);

  return c.json({
    status: 'ok',
    service: 'tg-rich-studio',
    accessMode: isPublicMode(c.env.ALLOWED_CHAT_IDS) ? 'public' : 'private',
    defaultModel: c.env.DEFAULT_MODEL?.trim() || PREFERRED_DEFAULT_MODEL_ID,
    config: {
      hasBotToken: Boolean(botToken),
      hasWebhookSecret: Boolean(webhookSecret),
      hasAllowedChatIds: !isPublicMode(c.env.ALLOWED_CHAT_IDS),
      hasKv: Boolean(c.env.KV),
      hasAi: Boolean(c.env.AI),
    },
    telegram: bootstrap.ok
      ? {
          configured: true,
          alreadyConfigured: bootstrap.alreadyConfigured,
          botUsername: bootstrap.state.botUsername ?? null,
          supportsInlineQueries: Boolean(bootstrap.state.supportsInlineQueries),
          webhookUrl: bootstrap.state.webhookUrl,
          menuButtonUrl: bootstrap.state.menuButtonUrl,
          configuredAt: bootstrap.state.configuredAt,
        }
      : {
          configured: false,
          reason: bootstrap.reason,
        },
    timestamp: new Date().toISOString(),
  });
});

// Zero-touch Telegram setup endpoint (auto-registers Webhook, Commands & Rich Studio Menu Button)
app.on(['GET', 'POST'], '/setup', async (c) => {
  const force = c.req.method === 'POST' || c.req.query('force') === '1';
  const expectedWebhookSecret = await resolveSecret(c.env.WEBHOOK_SECRET);

  // Require WEBHOOK_SECRET when forcing a re-sync if WEBHOOK_SECRET is configured
  if (force && expectedWebhookSecret) {
    const provided = extractSetupSecret(c.req.raw, c.req.query('secret'));
    if (!verifyWebhookSecret(provided, expectedWebhookSecret)) {
      return c.json(
        {
          error:
            'Invalid setup secret. Pass WEBHOOK_SECRET via X-Setup-Secret header.',
        },
        401,
      );
    }
  }

  const requestOrigin = new URL(c.req.url).origin;
  const result = await ensureTelegramBootstrapped(c.env, requestOrigin, {
    force,
    refreshBotInfo: true,
  });

  if (!result.ok) {
    return c.json(
      {
        ok: false,
        configured: false,
        reason: result.reason,
      },
      result.skipped ? 400 : 502,
    );
  }

  return c.json({
    ok: true,
    configured: true,
    alreadyConfigured: result.alreadyConfigured,
    accessMode: isPublicMode(c.env.ALLOWED_CHAT_IDS) ? 'public' : 'private',
    defaultModel: c.env.DEFAULT_MODEL?.trim() || PREFERRED_DEFAULT_MODEL_ID,
    botUsername: result.state.botUsername ?? null,
    supportsInlineQueries: Boolean(result.state.supportsInlineQueries),
    webhookUrl: result.state.webhookUrl,
    menuButtonUrl: result.state.menuButtonUrl,
    configuredAt: result.state.configuredAt,
  });
});

// Telegram Bot Webhook endpoint (verifies optional WEBHOOK_SECRET header)
app.post('/webhook', async (c) => {
  const expectedWebhookSecret = await resolveSecret(c.env.WEBHOOK_SECRET);
  const secretHeader = c.req.header('X-Telegram-Bot-Api-Secret-Token');
  if (!verifyWebhookSecret(secretHeader, expectedWebhookSecret)) {
    return c.json({ error: 'Invalid webhook secret token.' }, 401);
  }

  const botToken = await resolveSecret(c.env.BOT_TOKEN);
  if (!botToken) {
    console.error(MISSING_BOT_TOKEN_MESSAGE);
    return c.json({ error: MISSING_BOT_TOKEN_MESSAGE }, 500);
  }

  let update: TelegramUpdate;
  try {
    update = (await c.req.json()) as TelegramUpdate;
  } catch {
    return c.json({ error: 'Invalid JSON update payload.' }, 400);
  }

  const client = new TelegramClient(botToken);
  const requestOrigin = new URL(c.req.url).origin;

  const task = handleTelegramUpdate(c.env, client, update, requestOrigin).catch(
    (err) => {
      console.error('Unhandled Telegram update error:', err);
    },
  );

  // Use Cloudflare Workers waitUntil so Telegram gets an instant 200 OK
  // without timing out or retrying duplicate webhooks during Slow Path AI inference.
  if (!runInBackground(c, task)) {
    await task;
  }

  return c.json({ ok: true });
});

// Mini App Backend API routes (HMAC-SHA256 initData + ALLOWED_CHAT_IDS protected)
app.route('/api', apiRoutes);

// Serve Telegram Mini App static assets (built from webapp/ into public/)
app.all('*', async (c) => {
  if (c.req.method === 'GET' && c.req.path === '/') {
    const requestOrigin = new URL(c.req.url).origin;
    const bootstrapTask = ensureTelegramBootstrapped(c.env, requestOrigin).catch(
      () => {},
    );
    runInBackground(c, bootstrapTask);
  }

  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('Static assets binding (ASSETS) not configured.', 404);
});

export default app;
