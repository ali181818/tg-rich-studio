import type { WebAppUser } from './shared/types';

export type {
  AiAction,
  DraftRecord,
  ProcessingMode,
  RichValidationStats,
  UserPreferences,
  WebAppUser,
} from './shared/types';

export interface Env {
  AI: Ai;
  KV: KVNamespace;
  ASSETS: Fetcher;

  // Required secret
  BOT_TOKEN: string;

  // Optional security & access control
  WEBHOOK_SECRET?: string;
  ALLOWED_CHAT_IDS?: string;

  // Configuration variables
  DEFAULT_MODEL?: string;
  DAILY_NEURON_LIMIT?: string;
  WEBAPP_URL?: string;
  BOT_USERNAME?: string;

  // Optional Cloudflare GraphQL Analytics sync
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
}

export interface AppVariables {
  telegramUser: WebAppUser;
  initDataRaw: string;
  authDate: number;
  startParam?: string;
}
