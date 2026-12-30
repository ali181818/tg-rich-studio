import {
  MAX_LEGACY_CHARS,
  richHtmlToLegacyTelegramHtml,
  richHtmlToPlainText,
  sanitizeRichHtml,
  splitTextChunks,
  truncateRichHtmlToLimit,
  validateRichHtml,
} from '../parsers/fastPath';
import type {
  AnswerCallbackQueryParams,
  AnswerInlineQueryParams,
  BotCommand,
  EditMessageTextParams,
  InlineKeyboardMarkup,
  InputRichMessage,
  PreparedInlineMessage,
  SavePreparedInlineMessageParams,
  SendMessageParams,
  SendRichMessageDraftParams,
  SendRichMessageParams,
  SetChatMenuButtonParams,
  SetWebhookParams,
  TelegramApiResponse,
  TelegramFile,
  TelegramMessage,
  TelegramUser,
} from './types';

export class TelegramApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly statusCode: number,
    public readonly description: string,
    public readonly retryAfter?: number,
  ) {
    super(`Telegram API ${method} failed (${statusCode}): ${description}`);
    this.name = 'TelegramApiError';
  }
}

export interface SendRichResult {
  message: TelegramMessage;
  usedFallback: boolean;
  fallbackReason?: string;
}

const MAX_DOCUMENT_DOWNLOAD_BYTES = 256 * 1024; // 256 KB safety cap for .md files

export class TelegramClient {
  private readonly baseUrl: string;
  private readonly fileBaseUrl: string;

  constructor(private readonly botToken: string) {
    this.baseUrl = `https://api.telegram.org/bot${botToken}`;
    this.fileBaseUrl = `https://api.telegram.org/file/bot${botToken}`;
  }

  private async request<T>(
    method: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });

    let body: TelegramApiResponse<T>;
    try {
      body = (await response.json()) as TelegramApiResponse<T>;
    } catch {
      throw new TelegramApiError(
        method,
        response.status,
        `Non-JSON response from Telegram API (HTTP ${response.status})`,
      );
    }

    if (!response.ok || !body.ok || body.result === undefined) {
      throw new TelegramApiError(
        method,
        body.error_code ?? response.status,
        body.description ?? 'Unknown Telegram API error',
        body.parameters?.retry_after,
      );
    }

    return body.result;
  }

  async sendRichMessage(params: SendRichMessageParams): Promise<TelegramMessage> {
    return this.request<TelegramMessage>(
      'sendRichMessage',
      params as unknown as Record<string, unknown>,
    );
  }

  /**
   * Streams an ephemeral RichMessage draft (Telegram Bot API 10.1+).
   * Silently returns false if drafts are unsupported in the current chat context (e.g. groups).
   */
  async sendRichMessageDraft(
    params: SendRichMessageDraftParams,
  ): Promise<boolean> {
    try {
      await this.request<boolean>(
        'sendRichMessageDraft',
        params as unknown as Record<string, unknown>,
      );
      return true;
    } catch {
      return false;
    }
  }

  async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
    return this.request<TelegramMessage>(
      'sendMessage',
      params as unknown as Record<string, unknown>,
    );
  }

  async editMessageText(
    params: EditMessageTextParams,
  ): Promise<TelegramMessage | boolean> {
    return this.request<TelegramMessage | boolean>(
      'editMessageText',
      params as unknown as Record<string, unknown>,
    );
  }

  async deleteMessage(chatId: number | string, messageId: number): Promise<boolean> {
    try {
      return await this.request<boolean>('deleteMessage', {
        chat_id: chatId,
        message_id: messageId,
      });
    } catch {
      return false;
    }
  }

  async sendChatAction(
    chatId: number | string,
    action: 'typing' | 'upload_document' = 'typing',
    messageThreadId?: number,
  ): Promise<boolean> {
    try {
      return await this.request<boolean>('sendChatAction', {
        chat_id: chatId,
        action,
        ...(messageThreadId ? { message_thread_id: messageThreadId } : {}),
      });
    } catch {
      return false;
    }
  }

  async answerCallbackQuery(params: AnswerCallbackQueryParams): Promise<boolean> {
    try {
      return await this.request<boolean>(
        'answerCallbackQuery',
        params as unknown as Record<string, unknown>,
      );
    } catch {
      return false;
    }
  }

  async answerInlineQuery(params: AnswerInlineQueryParams): Promise<boolean> {
    return this.request<boolean>(
      'answerInlineQuery',
      params as unknown as Record<string, unknown>,
    );
  }

  async savePreparedInlineMessage(
    params: SavePreparedInlineMessageParams,
  ): Promise<PreparedInlineMessage> {
    return this.request<PreparedInlineMessage>(
      'savePreparedInlineMessage',
      params as unknown as Record<string, unknown>,
    );
  }

  async getMe(): Promise<TelegramUser> {
    return this.request<TelegramUser>('getMe');
  }

  async setWebhook(params: SetWebhookParams): Promise<boolean> {
    return this.request<boolean>(
      'setWebhook',
      params as unknown as Record<string, unknown>,
    );
  }

  async setMyCommands(commands: BotCommand[]): Promise<boolean> {
    return this.request<boolean>('setMyCommands', { commands });
  }

  async setChatMenuButton(params: SetChatMenuButtonParams): Promise<boolean> {
    return this.request<boolean>(
      'setChatMenuButton',
      params as unknown as Record<string, unknown>,
    );
  }

  async getFile(fileId: string): Promise<TelegramFile> {
    return this.request<TelegramFile>('getFile', { file_id: fileId });
  }

  async downloadFileText(
    filePath: string,
    maxBytes = MAX_DOCUMENT_DOWNLOAD_BYTES,
  ): Promise<string> {
    const res = await fetch(`${this.fileBaseUrl}/${filePath}`);
    if (!res.ok) {
      throw new Error(`Failed to download Telegram file (${res.status})`);
    }

    const contentLength = res.headers.get('content-length');
    if (contentLength && Number.parseInt(contentLength, 10) > maxBytes) {
      throw new Error(`File exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KB.`);
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(`File exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KB.`);
    }

    return new TextDecoder('utf-8').decode(buffer);
  }

  /**
   * Strict Fallback Wrapper:
   * 1. Sanitizes & validates InputRichMessage against Telegram Bot API 10.1 limits.
   * 2. Attempts native `sendRichMessage`.
   * 3. If Telegram rejects `sendRichMessage` (malformed HTML/blocks, limits, etc.),
   *    automatically converts to sanitized standard Telegram HTML (`sendMessage`),
   *    chunked at 4,096 chars.
   * 4. If even legacy HTML fails, sends sanitized plain text so the bot NEVER fails silently.
   */
  async sendRichMessageWithFallback(
    params: SendRichMessageParams,
  ): Promise<SendRichResult> {
    const preparedRich: InputRichMessage = { ...params.rich_message };

    if (preparedRich.html !== undefined) {
      const sanitized = truncateRichHtmlToLimit(sanitizeRichHtml(preparedRich.html));
      const stats = validateRichHtml(sanitized);

      if (stats.valid) {
        preparedRich.html = sanitized;
        try {
          const message = await this.sendRichMessage({
            ...params,
            rich_message: preparedRich,
          });
          return { message, usedFallback: false };
        } catch (err) {
          const reason =
            err instanceof Error ? err.message : 'sendRichMessage failed';
          return this.sendLegacyFallback(
            params.chat_id,
            sanitized,
            reason,
            params.reply_markup,
            params.reply_parameters?.message_id,
            params.message_thread_id,
          );
        }
      }

      // Failed pre-flight validation (e.g., >500 blocks or >20 table cols) -> immediate safe fallback
      return this.sendLegacyFallback(
        params.chat_id,
        sanitized || preparedRich.html,
        `Validation failed: ${stats.errors.join('; ')}`,
        params.reply_markup,
        params.reply_parameters?.message_id,
        params.message_thread_id,
      );
    }

    // Non-HTML RichMessage (blocks / markdown)
    try {
      const message = await this.sendRichMessage(params);
      return { message, usedFallback: false };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : 'sendRichMessage failed';
      const fallbackSource =
        params.rich_message.markdown ??
        JSON.stringify(params.rich_message.blocks ?? '');
      return this.sendLegacyFallback(
        params.chat_id,
        fallbackSource,
        reason,
        params.reply_markup,
        params.reply_parameters?.message_id,
        params.message_thread_id,
      );
    }
  }

  private async sendLegacyFallback(
    chatId: number | string,
    richHtml: string,
    fallbackReason: string,
    replyMarkup?: InlineKeyboardMarkup,
    replyToMessageId?: number,
    messageThreadId?: number,
  ): Promise<SendRichResult> {
    const legacyHtml = richHtmlToLegacyTelegramHtml(richHtml);
    const plainFallback = richHtmlToPlainText(richHtml) || '(Empty message)';

    // First try chunked legacy HTML (only if single chunk or cleanly split plain text)
    if (legacyHtml && legacyHtml.length <= MAX_LEGACY_CHARS) {
      try {
        const message = await this.sendMessage({
          chat_id: chatId,
          text: legacyHtml,
          parse_mode: 'HTML',
          ...(messageThreadId ? { message_thread_id: messageThreadId } : {}),
          ...(replyToMessageId
            ? { reply_parameters: { message_id: replyToMessageId } }
            : {}),
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        return { message, usedFallback: true, fallbackReason };
      } catch {
        // Fall through to plain text chunks
      }
    }

    // Final guaranteed plain-text chunked delivery
    const chunks = splitTextChunks(plainFallback, MAX_LEGACY_CHARS);
    let lastMessage: TelegramMessage | undefined;

    for (let idx = 0; idx < chunks.length; idx++) {
      const isFirst = idx === 0;
      const isLast = idx === chunks.length - 1;
      const basePayload: SendMessageParams = {
        chat_id: chatId,
        text: chunks[idx]!,
        ...(messageThreadId ? { message_thread_id: messageThreadId } : {}),
        ...(isFirst && replyToMessageId
          ? { reply_parameters: { message_id: replyToMessageId } }
          : {}),
      };

      if (isLast && replyMarkup) {
        try {
          lastMessage = await this.sendMessage({
            ...basePayload,
            reply_markup: replyMarkup,
          });
        } catch {
          // If reply_markup itself caused a Telegram rejection (e.g. INLINE_BOT_REQUIRED),
          // retry without markup so the message is still delivered cleanly.
          lastMessage = await this.sendMessage(basePayload);
        }
      } else {
        lastMessage = await this.sendMessage(basePayload);
      }
    }

    return {
      message: lastMessage!,
      usedFallback: true,
      fallbackReason,
    };
  }
}
