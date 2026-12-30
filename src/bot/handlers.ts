import { UNAUTHORIZED_MESSAGE, isAuthorizedId } from '../middleware/auth';
import type { TelegramClient } from '../telegram/client';
import type { TelegramMessage, TelegramUpdate } from '../telegram/types';
import type { Env } from '../types';
import { handleCallbackQuery } from './callbacks';
import {
  handleFastGuideCommand,
  handleHelpCommand,
  handleModeCommand,
  handleModelCommand,
  handleQuotaCommand,
  handleStartCommand,
} from './commands';
import { handleInlineQuery } from './inline';
import { processAndReplyContent } from './processor';

const SUPPORTED_DOC_EXTENSIONS = /\.(md|markdown|mdown|mkd|txt)$/i;

function parseCommand(text: string): { command: string; args: string } | null {
  const match = text.trim().match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    command: match[1]!.toLowerCase(),
    args: (match[2] ?? '').trim(),
  };
}

async function handleIncomingMessage(
  env: Env,
  client: TelegramClient,
  message: TelegramMessage,
  requestOrigin?: string,
): Promise<void> {
  const chatId = message.chat.id;
  const userId = message.from?.id ?? chatId;
  const threadId = message.message_thread_id;

  // Enforce ALLOWED_CHAT_IDS before any processing or AI consumption
  if (!isAuthorizedId(env.ALLOWED_CHAT_IDS, [message.from?.id, chatId])) {
    await client.sendMessage({
      chat_id: chatId,
      message_thread_id: threadId,
      text: UNAUTHORIZED_MESSAGE,
    });
    return;
  }

  // 1. Handle .md / .markdown / .txt document uploads
  if (message.document) {
    const fileName = message.document.file_name ?? '';
    const mimeType = message.document.mime_type ?? '';
    const isMarkdownFile =
      SUPPORTED_DOC_EXTENSIONS.test(fileName) ||
      mimeType === 'text/markdown' ||
      mimeType === 'text/x-markdown' ||
      mimeType === 'text/plain';

    if (!isMarkdownFile) {
      await client.sendMessage({
        chat_id: chatId,
        message_thread_id: threadId,
        text: '📄 Please upload a Markdown (<code>.md</code>) or plain text (<code>.txt</code>) document.',
        parse_mode: 'HTML',
        reply_parameters: { message_id: message.message_id },
      });
      return;
    }

    try {
      const fileInfo = await client.getFile(message.document.file_id);
      if (!fileInfo.file_path) {
        throw new Error('Telegram did not return a downloadable file_path.');
      }

      const content = await client.downloadFileText(fileInfo.file_path);
      if (!content.trim()) {
        await client.sendMessage({
          chat_id: chatId,
          message_thread_id: threadId,
          text: '⚠️ The uploaded file appears to be empty.',
          reply_parameters: { message_id: message.message_id },
        });
        return;
      }

      // Check if user specified /slow in caption to override Fast Path for a document
      const captionCmd = message.caption ? parseCommand(message.caption) : null;
      const forcePath =
        captionCmd?.command === 'slow'
          ? 'slow'
          : captionCmd?.command === 'fast'
            ? 'fast'
            : undefined;

      await processAndReplyContent(env, client, {
        chatId,
        userId,
        chatType: message.chat.type,
        text: content,
        replyToMessageId: message.message_id,
        messageThreadId: threadId,
        forcePath,
        isMarkdownDocument: /\.(md|markdown|mdown|mkd)$/i.test(fileName) || mimeType.includes('markdown'),
        requestOrigin,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unable to read file.';
      await client.sendMessage({
        chat_id: chatId,
        message_thread_id: threadId,
        text: `⚠️ Failed to process uploaded document: ${detail}`,
        reply_parameters: { message_id: message.message_id },
      });
    }
    return;
  }

  // 2. Handle text messages & bot commands
  const text = message.text?.trim();
  if (!text) return;

  const cmd = parseCommand(text);
  if (cmd) {
    switch (cmd.command) {
      case 'start':
        await handleStartCommand(env, client, chatId, userId, requestOrigin, threadId);
        return;
      case 'help':
        await handleHelpCommand(env, client, chatId, threadId);
        return;
      case 'fastguide':
        await handleFastGuideCommand(env, client, chatId, threadId);
        return;
      case 'mode':
        await handleModeCommand(env, client, chatId, userId, threadId);
        return;
      case 'model':
        await handleModelCommand(env, client, chatId, userId, threadId);
        return;
      case 'quota':
      case 'status':
        await handleQuotaCommand(env, client, chatId, userId, requestOrigin, threadId);
        return;
      case 'fast': {
        const targetText =
          cmd.args ||
          message.reply_to_message?.text ||
          message.reply_to_message?.caption ||
          '';
        if (!targetText.trim()) {
          // Show the complete /fast user guide directly in chat!
          await handleFastGuideCommand(env, client, chatId, threadId);
          return;
        }
        await processAndReplyContent(env, client, {
          chatId,
          userId,
          chatType: message.chat.type,
          text: targetText,
          replyToMessageId: message.message_id,
          messageThreadId: threadId,
          forcePath: 'fast',
          requestOrigin,
        });
        return;
      }
      case 'slow': {
        const targetText =
          cmd.args ||
          message.reply_to_message?.text ||
          message.reply_to_message?.caption ||
          '';
        if (!targetText.trim()) {
          await client.sendRichMessageWithFallback({
            chat_id: chatId,
            message_thread_id: threadId,
            rich_message: {
              html: [
                '<h2>🤖 Slow Path (Workers AI) Usage</h2>',
                '<p>Send raw, unstructured text and Cloudflare Workers AI will organize it with headings, tables, callouts, and collapsible sections.</p>',
                '<ul>',
                '<li><b>Inline:</b> <code>/slow your raw notes here...</code></li>',
                '<li><b>Reply:</b> Reply to any message with <code>/slow</code></li>',
                '<li><b>Always Slow:</b> Tap the button below or run <code>/mode</code> to switch your default mode to Slow Path.</li>',
                '</ul>',
              ].join('\n'),
            },
            reply_markup: {
              inline_keyboard: [
                [
                  { text: '🤖 Set Default: Always Slow Path', callback_data: 'mode:slow' },
                  { text: '⚙️ Switch AI Model', callback_data: 'menu:models' },
                ],
              ],
            },
          });
          return;
        }
        await processAndReplyContent(env, client, {
          chatId,
          userId,
          chatType: message.chat.type,
          text: targetText,
          replyToMessageId: message.message_id,
          messageThreadId: threadId,
          forcePath: 'slow',
          requestOrigin,
        });
        return;
      }
      default:
        await client.sendMessage({
          chat_id: chatId,
          message_thread_id: threadId,
          text: 'Unknown command. Use /start, /mode, /model, /quota, /status, or /help.',
        });
        return;
    }
  }

  // 3. Regular text or Markdown message -> Dual-Pipeline processor
  await processAndReplyContent(env, client, {
    chatId,
    userId,
    chatType: message.chat.type,
    text,
    replyToMessageId: message.message_id,
    messageThreadId: threadId,
    requestOrigin,
  });
}

/**
 * Top-level dispatcher for all Telegram Webhook updates.
 */
export async function handleTelegramUpdate(
  env: Env,
  client: TelegramClient,
  update: TelegramUpdate,
  requestOrigin?: string,
): Promise<void> {
  if (update.inline_query) {
    await handleInlineQuery(env, client, update.inline_query, requestOrigin);
    return;
  }

  if (update.callback_query) {
    await handleCallbackQuery(env, client, update.callback_query, requestOrigin);
    return;
  }

  if (update.message) {
    await handleIncomingMessage(env, client, update.message, requestOrigin);
    return;
  }
}
