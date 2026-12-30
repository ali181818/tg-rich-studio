import { fetchAvailableModels, findModelById } from '../ai/models';
import { runSlowPath } from '../ai/slowPath';
import {
  escapeHtml,
  looksLikeMarkdown,
  parseMarkdownToRichMessage,
  sanitizeRichHtml,
} from '../parsers/fastPath';
import { getUserPreferences, saveDraft } from '../storage/kv';
import { getBootstrapState } from '../telegram/bootstrap';
import type { TelegramClient } from '../telegram/client';
import type { TelegramChat } from '../telegram/types';
import type { Env } from '../types';
import { buildMessageActionKeyboard, resolveWebAppUrl } from './keyboards';

export interface ProcessContentParams {
  chatId: number;
  userId: number;
  chatType: TelegramChat['type'];
  text: string;
  replyToMessageId?: number;
  messageThreadId?: number;
  forcePath?: 'fast' | 'slow';
  isMarkdownDocument?: boolean;
  requestOrigin?: string;
}

/**
 * Shared Dual-Pipeline Processor for normal chat messages, `.md` uploads,
 * and regeneration callbacks:
 * - Fast Path: Deterministic Markdown-to-RichMessage (0ms AI latency, 0 Neurons)
 * - Slow Path: Cloudflare Workers AI with live `sendRichMessageDraft` streaming + strict fallback
 */
export async function processAndReplyContent(
  env: Env,
  client: TelegramClient,
  params: ProcessContentParams,
): Promise<void> {
  const trimmed = params.text.trim();
  if (!trimmed) return;

  const [prefs, bootstrapState] = await Promise.all([
    getUserPreferences(env, params.userId),
    getBootstrapState(env.KV),
  ]);
  const supportsInline = Boolean(bootstrapState?.supportsInlineQueries);

  let selectedPath: 'fast' | 'slow';
  if (params.forcePath) {
    selectedPath = params.forcePath;
  } else if (prefs.mode === 'fast') {
    selectedPath = 'fast';
  } else if (prefs.mode === 'slow') {
    selectedPath = 'slow';
  } else {
    // Auto mode: .md documents & Markdown-formatted text -> Fast Path; raw prose -> Slow Path
    selectedPath =
      params.isMarkdownDocument || looksLikeMarkdown(trimmed) ? 'fast' : 'slow';
  }

  if (selectedPath === 'fast') {
    const parsed = parseMarkdownToRichMessage(trimmed);

    const draft = await saveDraft(env, {
      userId: params.userId,
      sourceText: trimmed,
      richHtml: parsed.html,
      isRtl: parsed.isRtl,
      path: 'fast',
    });

    const studioUrl = resolveWebAppUrl(env, params.requestOrigin, draft.id);
    const replyMarkup = buildMessageActionKeyboard(
      draft.id,
      'fast',
      studioUrl,
      supportsInline,
    );

    await client.sendRichMessageWithFallback({
      chat_id: params.chatId,
      message_thread_id: params.messageThreadId,
      rich_message: parsed.richMessage,
      ...(params.replyToMessageId
        ? { reply_parameters: { message_id: params.replyToMessageId } }
        : {}),
      reply_markup: replyMarkup,
    });
    return;
  }

  // --- Slow Path (Workers AI + streaming sendRichMessageDraft / typing status) ---
  const catalog = await fetchAvailableModels(env);
  const healedPrefs = await getUserPreferences(env, params.userId, catalog.models);
  const model = findModelById(catalog.models, healedPrefs.model);
  const canStreamDraft = params.chatType === 'private';
  const draftId = Math.max(1, Math.floor(Date.now() % 2_000_000_000));

  let progressMessageId: number | undefined;
  let draftSupported = false;

  // Always show typing indicator immediately so the user gets instant visual feedback
  await client.sendChatAction(params.chatId, 'typing', params.messageThreadId);

  if (canStreamDraft) {
    draftSupported = await client.sendRichMessageDraft({
      chat_id: params.chatId,
      draft_id: draftId,
      message_thread_id: params.messageThreadId,
      rich_message: {
        blocks: [
          {
            type: 'thinking',
            text: `Structuring with ${model.name}…`,
          },
        ],
      },
    });
  }

  if (!draftSupported) {
    try {
      const progressMsg = await client.sendMessage({
        chat_id: params.chatId,
        message_thread_id: params.messageThreadId,
        text: `✨ Structuring with <b>${escapeHtml(model.name)}</b>…`,
        parse_mode: 'HTML',
      });
      progressMessageId = progressMsg.message_id;
    } catch {
      // Typing indicator is enough if status message fails
    }
  }

  try {
    const aiResult = await runSlowPath(env, trimmed, {
      modelId: model.id,
      models: catalog.models,
      action: 'structure',
      onStreamChunk: draftSupported
        ? async (partial) => {
            const safePartial = sanitizeRichHtml(partial);
            if (!safePartial || safePartial.length < 12) return;
            await client.sendRichMessageDraft({
              chat_id: params.chatId,
              draft_id: draftId,
              message_thread_id: params.messageThreadId,
              rich_message: { html: safePartial },
            });
          }
        : undefined,
    });

    if (progressMessageId) {
      await client.deleteMessage(params.chatId, progressMessageId);
    }

    const draft = await saveDraft(env, {
      userId: params.userId,
      sourceText: trimmed,
      richHtml: aiResult.html,
      isRtl: aiResult.isRtl,
      path: 'slow',
      model: aiResult.modelId,
    });

    const studioUrl = resolveWebAppUrl(env, params.requestOrigin, draft.id);
    const replyMarkup = buildMessageActionKeyboard(
      draft.id,
      'slow',
      studioUrl,
      supportsInline,
    );

    await client.sendRichMessageWithFallback({
      chat_id: params.chatId,
      message_thread_id: params.messageThreadId,
      rich_message: aiResult.richMessage,
      ...(params.replyToMessageId
        ? { reply_parameters: { message_id: params.replyToMessageId } }
        : {}),
      reply_markup: replyMarkup,
    });
  } catch (err) {
    if (progressMessageId) {
      await client.deleteMessage(params.chatId, progressMessageId);
    }

    // Resilient fallback: if Workers AI errors out (e.g., quota exhausted or transient error),
    // still convert via Fast Path with an informative footer so the bot never fails silently.
    const parsed = parseMarkdownToRichMessage(trimmed);
    const errMsg = err instanceof Error ? err.message : 'AI service unavailable';
    const fallbackHtml = `${parsed.html}\n<footer>⚠️ Workers AI unavailable (${escapeHtml(errMsg.slice(0, 120))}); rendered via Fast Path.</footer>`;

    await client.sendRichMessageWithFallback({
      chat_id: params.chatId,
      message_thread_id: params.messageThreadId,
      rich_message: {
        html: fallbackHtml,
        ...(parsed.isRtl ? { is_rtl: true } : {}),
      },
      ...(params.replyToMessageId
        ? { reply_parameters: { message_id: params.replyToMessageId } }
        : {}),
    });
  }
}
