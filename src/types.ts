import type { WebAppUser } from './shared/types';

export type {
  AiAction,
  DraftRecord,
  ProcessingMode,
  RichValidationStats,
  UserPreferences,
  WebAppUser,
} from './shared/types';

export type SecretBinding = string | { get(): Promise<string> };

export interface Env {
  AI: Ai;
  KV: KVNamespace;
  ASSETS: Fetcher;

  // Required secret (supports standard Worker secret string or Secrets Store binding)
  BOT_TOKEN?: SecretBinding;

  // Optional security & access control
  WEBHOOK_SECRET?: SecretBinding;
  ALLOWED_CHAT_IDS?: string;

  // Configuration variables
  DEFAULT_MODEL?: string;
  DAILY_NEURON_LIMIT?: string;
  WEBAPP_URL?: string;
  BOT_USERNAME?: string;

  // Optional Cloudflare GraphQL Analytics sync
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: SecretBinding;
}

export interface AppVariables {
  telegramUser: WebAppUser;
  initDataRaw: string;
  authDate: number;
  startParam?: string;
}
