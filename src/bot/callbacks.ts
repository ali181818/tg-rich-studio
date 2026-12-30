import { fetchAvailableModels, findModelByKey } from '../ai/models';
import { UNAUTHORIZED_MESSAGE, isAuthorizedId } from '../middleware/auth';
import { getDraft, updateUserPreferences } from '../storage/kv';
import type { TelegramClient } from '../telegram/client';
import type { TelegramCallbackQuery } from '../telegram/types';
import type { Env, ProcessingMode } from '../types';
import {
  FAST_GUIDE_SAMPLE_MARKDOWN,
  buildModeRichHtml,
  buildModelRichHtml,
  buildQuotaRichHtml,
  handleFastGuideCommand,
} from './commands';
import {
  buildModeKeyboard,
  buildModelKeyboard,
  buildQuotaKeyboard,
  resolveWebAppUrl,
} from './keyboards';
import { processAndReplyContent } from './processor';

export async function handleCallbackQuery(
  env: Env,
  client: TelegramClient,
  callback: TelegramCallbackQuery,
  requestOrigin?: string,
): Promise<void> {
  const userId = callback.from.id;
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const messageThreadId = callback.message?.message_thread_id;

  // Enforce ALLOWED_CHAT_IDS before any KV writes or AI execution
  if (!isAuthorizedId(env.ALLOWED_CHAT_IDS, [userId, chatId])) {
    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: UNAUTHORIZED_MESSAGE,
      show_alert: true,
    });
    return;
  }

  const data = callback.data ?? '';

  // 1. Mode selection callbacks
  if (data.startsWith('mode:')) {
    const requested = data.slice(5) as ProcessingMode;
    if (requested === 'auto' || requested === 'fast' || requested === 'slow') {
      await updateUserPreferences(env, userId, { mode: requested });
      const { html, mode } = await buildModeRichHtml(env, userId);

      if (chatId && messageId) {
        await tryEditRichMenu(
          client,
          chatId,
          messageId,
          html,
          buildModeKeyboard(mode),
        );
      }
      await client.answerCallbackQuery({
        callback_query_id: callback.id,
        text: `Mode updated to ${requested.toUpperCase()}`,
      });
      return;
    }
  }

  // 2. Model selection callbacks
  if (data.startsWith('model:')) {
    const key = data.slice(6);
    const catalog = await fetchAvailableModels(env);
    const model = findModelByKey(catalog.models, key);
    if (!model) {
      await client.answerCallbackQuery({
        callback_query_id: callback.id,
        text: 'Model no longer active — tap Refresh to load latest Cloudflare catalog.',
        show_alert: true,
      });
      return;
    }

    await updateUserPreferences(env, userId, { model: model.id }, catalog.models);
    const { html, activeModelId, models } = await buildModelRichHtml(env, userId);

    if (chatId && messageId) {
      await tryEditRichMenu(
        client,
        chatId,
        messageId,
        html,
        buildModelKeyboard(activeModelId, models),
      );
    }
    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: `Model switched to ${model.name}`,
    });
    return;
  }

  // 3. Menu navigation callbacks
  if ((data === 'menu:help' || data === 'menu:fastguide') && chatId) {
    await handleFastGuideCommand(env, client, chatId, messageThreadId);
    await client.answerCallbackQuery({ callback_query_id: callback.id });
    return;
  }

  if (data === 'demo:fast' && chatId) {
    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: '⚡ Rendering Fast Path live example (0 Neurons)…',
    });
    await processAndReplyContent(env, client, {
      chatId,
      userId,
      chatType: callback.message?.chat.type ?? 'private',
      text: FAST_GUIDE_SAMPLE_MARKDOWN,
      forcePath: 'fast',
      requestOrigin,
      messageThreadId,
    });
    return;
  }

  if (data === 'menu:mode' && chatId) {
    const { html, mode } = await buildModeRichHtml(env, userId);
    await client.sendRichMessageWithFallback({
      chat_id: chatId,
      message_thread_id: messageThreadId,
      rich_message: { html },
      reply_markup: buildModeKeyboard(mode),
    });
    await client.answerCallbackQuery({ callback_query_id: callback.id });
    return;
  }

  if ((data === 'menu:models' || data === 'menu:refresh_models') && chatId) {
    const bypass = data === 'menu:refresh_models';
    const { html, activeModelId, models } = await buildModelRichHtml(
      env,
      userId,
      bypass,
    );
    if (bypass && messageId) {
      await tryEditRichMenu(
        client,
        chatId,
        messageId,
        html,
        buildModelKeyboard(activeModelId, models),
      );
    } else {
      await client.sendRichMessageWithFallback({
        chat_id: chatId,
        message_thread_id: messageThreadId,
        rich_message: { html },
        reply_markup: buildModelKeyboard(activeModelId, models),
      });
    }
    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: bypass
        ? `Refreshed ${models.length} active Cloudflare models`
        : undefined,
    });
    return;
  }

  if ((data === 'menu:quota' || data === 'menu:refresh_quota') && chatId) {
    const bypass = data === 'menu:refresh_quota';
    const html = await buildQuotaRichHtml(env, userId, bypass);
    const webAppUrl = resolveWebAppUrl(env, requestOrigin);
    const keyboard = buildQuotaKeyboard(webAppUrl);

    if (bypass && messageId) {
      await tryEditRichMenu(client, chatId, messageId, html, keyboard);
    } else {
      await client.sendRichMessageWithFallback({
        chat_id: chatId,
        message_thread_id: messageThreadId,
        rich_message: { html },
        reply_markup: keyboard,
      });
    }
    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: bypass ? 'Quota refreshed' : undefined,
    });
    return;
  }

  // 4. Regenerate with AI (`regen:<draftId>`)
  if (data.startsWith('regen:') && chatId) {
    const draftId = data.slice(6);
    const draft = await getDraft(env, draftId);
    if (!draft) {
      await client.answerCallbackQuery({
        callback_query_id: callback.id,
        text: 'Original draft expired (24h TTL). Send your text again!',
        show_alert: true,
      });
      return;
    }

    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: '🤖 Structuring with Workers AI…',
    });

    await processAndReplyContent(env, client, {
      chatId,
      userId,
      chatType: callback.message?.chat.type ?? 'private',
      text: draft.sourceText,
      forcePath: 'slow',
      requestOrigin,
      messageThreadId,
    });
    return;
  }

  // 5. Re-parse via Fast Path (`fast:<draftId>`)
  if (data.startsWith('fast:') && chatId) {
    const draftId = data.slice(5);
    const draft = await getDraft(env, draftId);
    if (!draft) {
      await client.answerCallbackQuery({
        callback_query_id: callback.id,
        text: 'Original draft expired (24h TTL).',
        show_alert: true,
      });
      return;
    }

    await client.answerCallbackQuery({
      callback_query_id: callback.id,
      text: '⚡ Converting via Fast Path (0 Neurons)…',
    });

    await processAndReplyContent(env, client, {
      chatId,
      userId,
      chatType: callback.message?.chat.type ?? 'private',
      text: draft.sourceText,
      forcePath: 'fast',
      requestOrigin,
      messageThreadId,
    });
    return;
  }

  await client.answerCallbackQuery({ callback_query_id: callback.id });
}

async function tryEditRichMenu(
  client: TelegramClient,
  chatId: number,
  messageId: number,
  html: string,
  replyMarkup: ReturnType<typeof buildModeKeyboard>,
): Promise<void> {
  try {
    await client.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      rich_message: { html },
      reply_markup: replyMarkup,
    });
  } catch {
    // Fallback: send a new RichMessage if the message wasn't editable or unchanged
    try {
      await client.sendRichMessageWithFallback({
        chat_id: chatId,
        rich_message: { html },
        reply_markup: replyMarkup,
      });
    } catch {
      // Ignore secondary delivery error
    }
  }
}
