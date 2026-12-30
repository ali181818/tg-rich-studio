import { Hono } from 'hono';
import { fetchAvailableModels } from '../ai/models';
import { runSlowPath } from '../ai/slowPath';
import { buildMessageActionKeyboard, resolveWebAppUrl } from '../bot/keyboards';
import { isPublicMode, requireWebAppAuth, resolveSecret } from '../middleware/auth';
import {
  detectRtl,
  parseMarkdownToRichMessage,
  richHtmlToLegacyTelegramHtml,
  richHtmlToPlainText,
  sanitizeRichHtml,
  validateRichHtml,
} from '../parsers/fastPath';
import { getQuotaSnapshot } from '../quota/neuronTracker';
import {
  getDraft,
  getUserPreferences,
  saveDraft,
  updateUserPreferences,
} from '../storage/kv';
import { ensureTelegramBootstrapped } from '../telegram/bootstrap';
import { TelegramClient } from '../telegram/client';
import type { AiAction, AppVariables, Env, ProcessingMode } from '../types';

const VALID_ACTIONS = new Set<AiAction>([
  'structure',
  'table',
  'summarize_details',
  'fix_formatting',
]);

const VALID_DIRECTIONS = new Set(['auto', 'rtl', 'ltr']);

export const apiRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

// Protect every `/api/*` endpoint with Telegram initData HMAC-SHA256 verification + ALLOWED_CHAT_IDS check
apiRoutes.use('*', requireWebAppAuth);

/**
 * GET /api/bootstrap
 * Loads user profile, KV preferences, available models, live Neuron quota, and optional pre-loaded draft.
 */
apiRoutes.get('/bootstrap', async (c) => {
  const user = c.get('telegramUser');
  const startParam = c.get('startParam');
  const draftQuery = c.req.query('draft')?.trim();
  const draftId =
    draftQuery ||
    (startParam && startParam.startsWith('draft_')
      ? startParam.slice(6)
      : undefined);

  const requestOrigin = new URL(c.req.url).origin;
  const [catalog, quota, draft, bootstrapResult] = await Promise.all([
    fetchAvailableModels(c.env),
    getQuotaSnapshot(c.env),
    draftId ? getDraft(c.env, draftId, user.id) : Promise.resolve(null),
    ensureTelegramBootstrapped(c.env, requestOrigin).catch(() => null),
  ]);
  const preferences = await getUserPreferences(c.env, user.id, catalog.models);

  return c.json({
    user,
    preferences,
    models: catalog.models,
    catalogSource: catalog.source,
    catalogFetchedAt: catalog.fetchedAt,
    quota,
    accessMode: isPublicMode(c.env.ALLOWED_CHAT_IDS) ? 'public' : 'private',
    draft,
    telegramBot:
      bootstrapResult && bootstrapResult.ok
        ? {
            configured: true,
            botUsername: bootstrapResult.state.botUsername ?? null,
            webhookUrl: bootstrapResult.state.webhookUrl,
          }
        : {
            configured: false,
            botUsername: null,
            webhookUrl: null,
          },
  });
});

/**
 * GET /api/models
 * Fetches the live list of active Cloudflare Workers AI Text Generation models & Neuron rates.
 */
apiRoutes.get('/models', async (c) => {
  const forceRefresh = c.req.query('refresh') === '1';
  const catalog = await fetchAvailableModels(c.env, { forceRefresh });
  return c.json({
    models: catalog.models,
    source: catalog.source,
    fetchedAt: catalog.fetchedAt,
    cached: catalog.cached,
  });
});

/**
 * GET /api/quota
 * Returns live daily Neuron consumption & reset countdown.
 */
apiRoutes.get('/quota', async (c) => {
  const bypass = c.req.query('refresh') === '1';
  const quota = await getQuotaSnapshot(c.env, { bypassAnalyticsCache: bypass });
  return c.json({ quota });
});

/**
 * GET /api/draft/:id
 * Fetches a draft stored in KV (strictly scoped to the authenticated user).
 */
apiRoutes.get('/draft/:id', async (c) => {
  const user = c.get('telegramUser');
  const draft = await getDraft(c.env, c.req.param('id'), user.id);
  if (!draft) {
    return c.json({ error: 'Draft not found or expired.' }, 404);
  }
  return c.json({ draft });
});

/**
 * PUT /api/preferences
 * Updates user's preferred Workers AI model and/or default chat processing mode.
 */
apiRoutes.put('/preferences', async (c) => {
  const user = c.get('telegramUser');
  const body = (await c.req.json().catch(() => null)) as {
    model?: string;
    mode?: ProcessingMode;
  } | null;

  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Invalid JSON request body.' }, 400);
  }

  const catalog = await fetchAvailableModels(c.env);

  if (
    body.model !== undefined &&
    !catalog.models.some((m) => m.id === body.model)
  ) {
    return c.json(
      { error: `Model is not active in Cloudflare's catalog: ${body.model}` },
      400,
    );
  }

  if (
    body.mode !== undefined &&
    body.mode !== 'auto' &&
    body.mode !== 'fast' &&
    body.mode !== 'slow'
  ) {
    return c.json({ error: `Invalid mode: ${String(body.mode)}` }, 400);
  }

  const preferences = await updateUserPreferences(
    c.env,
    user.id,
    {
      model: body.model,
      mode: body.mode,
    },
    catalog.models,
  );

  return c.json({ preferences });
});

/**
 * POST /api/preview
 * Runs deterministic Fast Path conversion (0 Neurons) and returns sanitized Rich HTML + Telegram limit telemetry.
 */
apiRoutes.post('/preview', async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    text?: string;
    direction?: 'auto' | 'rtl' | 'ltr';
  } | null;

  if (!body || typeof body.text !== 'string') {
    return c.json({ error: 'Field "text" (string) is required.' }, 400);
  }

  const direction = VALID_DIRECTIONS.has(body.direction ?? '')
    ? (body.direction as 'auto' | 'rtl' | 'ltr')
    : 'auto';

  const result = parseMarkdownToRichMessage(body.text, {
    direction,
    enforceLimits: false,
  });

  return c.json({
    html: result.html,
    isRtl: result.isRtl,
    validation: result.validation,
  });
});

/**
 * POST /api/ai/transform
 * Invokes Workers AI Slow Path for Studio AI Assistant actions:
 * - structure
 * - table
 * - summarize_details
 * - fix_formatting
 */
apiRoutes.post('/ai/transform', async (c) => {
  const user = c.get('telegramUser');
  const body = (await c.req.json().catch(() => null)) as {
    text?: string;
    action?: AiAction;
    model?: string;
    direction?: 'auto' | 'rtl' | 'ltr';
  } | null;

  if (!body || typeof body.text !== 'string' || !body.text.trim()) {
    return c.json({ error: 'Please enter some text before running AI Assistant.' }, 400);
  }

  if (body.text.length > 24_000) {
    return c.json(
      { error: 'Input exceeds 24,000 characters for AI transformation.' },
      400,
    );
  }

  const action: AiAction =
    body.action && VALID_ACTIONS.has(body.action) ? body.action : 'structure';

  const direction = VALID_DIRECTIONS.has(body.direction ?? '')
    ? (body.direction as 'auto' | 'rtl' | 'ltr')
    : 'auto';

  const catalog = await fetchAvailableModels(c.env);
  const prefs = await getUserPreferences(c.env, user.id, catalog.models);
  const modelId =
    body.model && catalog.models.some((m) => m.id === body.model)
      ? body.model
      : prefs.model;

  try {
    const result = await runSlowPath(c.env, body.text.trim(), {
      modelId,
      models: catalog.models,
      action,
      direction,
    });

    return c.json({
      html: result.html,
      isRtl: result.isRtl,
      modelId: result.modelId,
      modelName: result.modelName,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      neuronsConsumed: result.neuronsConsumed,
      validation: result.validation,
      quota: result.quota,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Workers AI request failed.';
    return c.json(
      {
        error: `AI transformation failed: ${message}`,
        code: 'AI_ERROR',
      },
      502,
    );
  }
});

/**
 * POST /api/send
 * Validates and publishes the RichMessage directly to the authenticated user's Telegram chat.
 */
apiRoutes.post('/send', async (c) => {
  const user = c.get('telegramUser');
  const body = (await c.req.json().catch(() => null)) as {
    text?: string;
    html?: string;
    direction?: 'auto' | 'rtl' | 'ltr';
    attachStudioButton?: boolean;
  } | null;

  if (!body || (!body.text?.trim() && !body.html?.trim())) {
    return c.json({ error: 'Cannot send an empty RichMessage.' }, 400);
  }

  const direction = VALID_DIRECTIONS.has(body.direction ?? '')
    ? (body.direction as 'auto' | 'rtl' | 'ltr')
    : 'auto';

  let richHtml: string;
  let isRtl: boolean;
  let validation;

  if (body.html && body.html.trim()) {
    richHtml = sanitizeRichHtml(body.html);
    isRtl =
      direction === 'rtl'
        ? true
        : direction === 'ltr'
          ? false
          : detectRtl(richHtml);
    validation = validateRichHtml(richHtml);
  } else {
    const parsed = parseMarkdownToRichMessage(body.text ?? '', { direction });
    richHtml = parsed.html;
    isRtl = parsed.isRtl;
    validation = parsed.validation;
  }

  if (!validation.valid) {
    return c.json(
      {
        error: validation.errors.join(' '),
        validation,
      },
      400,
    );
  }

  const sourceText = body.text?.trim() || richHtml;
  const draft = await saveDraft(c.env, {
    userId: user.id,
    sourceText,
    richHtml,
    isRtl,
    path: 'fast',
  });

  const requestOrigin = new URL(c.req.url).origin;
  const studioUrl = resolveWebAppUrl(c.env, requestOrigin, draft.id);
  const replyMarkup =
    body.attachStudioButton !== false
      ? buildMessageActionKeyboard(draft.id, 'fast', studioUrl)
      : undefined;

  const botToken = await resolveSecret(c.env.BOT_TOKEN);
  const client = new TelegramClient(botToken);
  try {
    const sent = await client.sendRichMessageWithFallback({
      chat_id: user.id,
      rich_message: {
        html: richHtml,
        ...(isRtl ? { is_rtl: true } : {}),
      },
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });

    return c.json({
      ok: true,
      messageId: sent.message.message_id,
      usedFallback: sent.usedFallback,
      fallbackReason: sent.fallbackReason,
      draftId: draft.id,
      validation,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Telegram delivery failed.';
    return c.json(
      {
        error: `Failed to send message to Telegram: ${message}`,
        code: 'TELEGRAM_SEND_ERROR',
      },
      502,
    );
  }
});

/**
 * POST /api/inline/prepare
 * Hybrid Inline + Mini App bridge for content exceeding Telegram's 256-character inline query limit.
 * Persists the full up-to-32,768-char RichMessage in KV (referenced by a 14-char `draft:<id>` token)
 * and registers a native PreparedInlineMessage (`savePreparedInlineMessage`) for 1-tap `shareMessage`.
 */
apiRoutes.post('/inline/prepare', async (c) => {
  const user = c.get('telegramUser');
  const body = (await c.req.json().catch(() => null)) as {
    text?: string;
    html?: string;
    direction?: 'auto' | 'rtl' | 'ltr';
  } | null;

  if (!body || (!body.text?.trim() && !body.html?.trim())) {
    return c.json({ error: 'Cannot share an empty RichMessage.' }, 400);
  }

  const direction = VALID_DIRECTIONS.has(body.direction ?? '')
    ? (body.direction as 'auto' | 'rtl' | 'ltr')
    : 'auto';

  let richHtml: string;
  let isRtl: boolean;
  let validation;

  if (body.html && body.html.trim()) {
    richHtml = sanitizeRichHtml(body.html);
    isRtl =
      direction === 'rtl'
        ? true
        : direction === 'ltr'
          ? false
          : detectRtl(richHtml);
    validation = validateRichHtml(richHtml);
  } else {
    const parsed = parseMarkdownToRichMessage(body.text ?? '', { direction });
    richHtml = parsed.html;
    isRtl = parsed.isRtl;
    validation = parsed.validation;
  }

  if (!validation.valid) {
    return c.json(
      {
        error: validation.errors.join(' '),
        validation,
      },
      400,
    );
  }

  const sourceText = body.text?.trim() || richHtml;
  const draft = await saveDraft(c.env, {
    userId: user.id,
    sourceText,
    richHtml,
    isRtl,
    path: 'fast',
  });

  const inlineQuery = `draft:${draft.id}`;
  const plainPreview = richHtmlToPlainText(richHtml).slice(0, 120);
  const title =
    plainPreview.split('\n')[0]?.slice(0, 60) || 'RichMessage Studio';

  let preparedMessageId: string | null = null;
  let usedFallback = false;

  const botToken = await resolveSecret(c.env.BOT_TOKEN);
  if (botToken) {
    const client = new TelegramClient(botToken);
    try {
      const prepared = await client.savePreparedInlineMessage({
        user_id: user.id,
        result: {
          type: 'article',
          id: `prep_${draft.id}`,
          title,
          description: plainPreview || 'RichMessage from Studio',
          input_message_content: {
            rich_message: {
              html: richHtml,
              ...(isRtl ? { is_rtl: true } : {}),
            },
          },
        },
        allow_user_chats: true,
        allow_bot_chats: true,
        allow_group_chats: true,
        allow_channel_chats: true,
      });
      preparedMessageId = prepared.id;
    } catch {
      // Fallback to legacy HTML inside savePreparedInlineMessage before falling back to switchInlineQuery
      try {
        const legacyHtml = richHtmlToLegacyTelegramHtml(richHtml).slice(0, 4096);
        const preparedLegacy = await client.savePreparedInlineMessage({
          user_id: user.id,
          result: {
            type: 'article',
            id: `prepl_${draft.id}`,
            title,
            description: plainPreview || 'Formatted message from Studio',
            input_message_content: {
              message_text: legacyHtml || plainPreview || title,
              parse_mode: 'HTML',
            },
          },
          allow_user_chats: true,
          allow_bot_chats: true,
          allow_group_chats: true,
          allow_channel_chats: true,
        });
        preparedMessageId = preparedLegacy.id;
        usedFallback = true;
      } catch {
        // Client will seamlessly fall back to `switchInlineQuery("draft:<id>")`
        preparedMessageId = null;
      }
    }
  }

  return c.json({
    ok: true,
    draftId: draft.id,
    inlineQuery,
    preparedMessageId,
    usedFallback,
    validation,
  });
});
