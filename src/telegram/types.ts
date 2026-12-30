// Telegram Bot API 10.1+ strictly typed definitions (RichMessage, Streaming Drafts, Inline Queries)

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  supports_inline_queries?: boolean;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
  language?: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  document?: TelegramDocument;
  entities?: TelegramMessageEntity[];
  reply_to_message?: TelegramMessage;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  inline_message_id?: string;
  chat_instance: string;
  data?: string;
}

export interface TelegramInlineQuery {
  id: string;
  from: TelegramUser;
  query: string;
  offset: string;
  chat_type?: 'sender' | 'private' | 'group' | 'supergroup' | 'channel';
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  inline_query?: TelegramInlineQuery;
}

export interface WebAppInfo {
  url: string;
}

export interface InlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
  web_app?: WebAppInfo;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ReplyParameters {
  message_id: number;
  chat_id?: number | string;
  allow_sending_without_reply?: boolean;
}

// --- Bot API 10.1+ RichMessage Types ---

export type RichText =
  | string
  | RichText[]
  | {
      type:
        | 'plain'
        | 'bold'
        | 'italic'
        | 'underline'
        | 'strikethrough'
        | 'code'
        | 'url'
        | 'spoiler'
        | 'subscript'
        | 'superscript';
      text?: RichText;
      url?: string;
    };

export interface InputRichBlockThinking {
  type: 'thinking';
  text: RichText;
}

export interface InputRichBlockParagraph {
  type: 'paragraph';
  text: RichText;
}

export interface InputRichBlockSectionHeading {
  type: 'section_heading' | 'heading';
  text: RichText;
  level?: number;
}

export interface InputRichBlockDivider {
  type: 'divider';
}

export type InputRichBlock =
  | InputRichBlockThinking
  | InputRichBlockParagraph
  | InputRichBlockSectionHeading
  | InputRichBlockDivider
  | Record<string, unknown>;

/**
 * Telegram Bot API 10.1+ InputRichMessage.
 * Exactly one of `html`, `markdown`, or `blocks` should be specified.
 */
export interface InputRichMessage {
  html?: string;
  markdown?: string;
  blocks?: InputRichBlock[];
  is_rtl?: boolean;
  skip_entity_detection?: boolean;
}

export interface InputRichMessageContent {
  rich_message: InputRichMessage;
}

export interface InputTextMessageContent {
  message_text: string;
  parse_mode?: 'HTML' | 'MarkdownV2';
}

export interface InlineQueryResultArticle {
  type: 'article';
  id: string;
  title: string;
  description?: string;
  input_message_content: InputRichMessageContent | InputTextMessageContent;
  reply_markup?: InlineKeyboardMarkup;
}

// --- Method Parameter Interfaces ---

export interface SendRichMessageParams {
  chat_id: number | string;
  rich_message: InputRichMessage;
  message_thread_id?: number;
  disable_notification?: boolean;
  protect_content?: boolean;
  reply_parameters?: ReplyParameters;
  reply_markup?: InlineKeyboardMarkup;
}

export interface SendRichMessageDraftParams {
  chat_id: number | string;
  draft_id: number;
  rich_message: InputRichMessage;
  message_thread_id?: number;
}

export interface SendMessageParams {
  chat_id: number | string;
  text: string;
  parse_mode?: 'HTML' | 'MarkdownV2';
  message_thread_id?: number;
  disable_notification?: boolean;
  protect_content?: boolean;
  reply_parameters?: ReplyParameters;
  reply_markup?: InlineKeyboardMarkup;
  link_preview_options?: {
    is_disabled?: boolean;
  };
}

export interface EditMessageTextParams {
  chat_id?: number | string;
  message_id?: number;
  inline_message_id?: string;
  text?: string;
  rich_message?: InputRichMessage;
  parse_mode?: 'HTML' | 'MarkdownV2';
  reply_markup?: InlineKeyboardMarkup;
}

export interface AnswerCallbackQueryParams {
  callback_query_id: string;
  text?: string;
  show_alert?: boolean;
  cache_time?: number;
}

export interface InlineQueryResultsButton {
  text: string;
  web_app?: WebAppInfo;
  start_parameter?: string;
}

export interface AnswerInlineQueryParams {
  inline_query_id: string;
  results: InlineQueryResultArticle[];
  cache_time?: number;
  is_personal?: boolean;
  next_offset?: string;
  button?: InlineQueryResultsButton;
}

export interface PreparedInlineMessage {
  id: string;
  expiration_date: number;
}

export interface SavePreparedInlineMessageParams {
  user_id: number;
  result: InlineQueryResultArticle;
  allow_user_chats?: boolean;
  allow_bot_chats?: boolean;
  allow_group_chats?: boolean;
  allow_channel_chats?: boolean;
}

export interface TelegramFile {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_path?: string;
}

export interface BotCommand {
  command: string;
  description: string;
}

export interface SetWebhookParams {
  url: string;
  secret_token?: string;
  allowed_updates?: string[];
  drop_pending_updates?: boolean;
}

export interface MenuButtonWebApp {
  type: 'web_app';
  text: string;
  web_app: WebAppInfo;
}

export interface SetChatMenuButtonParams {
  chat_id?: number;
  menu_button: MenuButtonWebApp;
}

export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: {
    migrate_to_chat_id?: number;
    retry_after?: number;
  };
}
