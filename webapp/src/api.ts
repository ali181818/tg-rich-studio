import type {
  AiAction,
  DraftRecord,
  ProcessingMode,
  RichValidationStats,
  WebAppUser,
} from '../../src/shared/types';
import { getTelegramInitData } from './telegram';

export interface ModelItem {
  key: string;
  id: string;
  name: string;
  tier: 'Balanced' | 'Fast' | 'Multilingual' | 'Reasoning';
  description: string;
  neuronsPerMillionInput: number;
  neuronsPerMillionOutput: number;
  usdPerMillionInput?: number;
  usdPerMillionOutput?: number;
  contextWindow?: number;
  isBeta?: boolean;
  source?: 'cloudflare_binding' | 'cloudflare_api' | 'fallback';
}

export interface QuotaInfo {
  dateUtc: string;
  limit: number;
  used: number;
  remaining: number;
  remainingPercent: number;
  usedPercent: number;
  source: 'cloudflare_analytics' | 'kv_estimate';
  planTier?: 'free' | 'paid' | 'unknown';
  overageUsdPerThousandNeurons?: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  resetIn: string;
  resetAtUtc: string;
  byModel: Record<
    string,
    { neurons: number; requests: number; inputTokens: number; outputTokens: number }
  >;
}

export interface BootstrapResponse {
  user: WebAppUser;
  preferences: {
    model: string;
    mode: ProcessingMode;
    updatedAt: string;
  };
  models: ModelItem[];
  catalogSource?: 'cloudflare_binding' | 'cloudflare_api' | 'fallback';
  catalogFetchedAt?: string;
  quota: QuotaInfo;
  accessMode: 'public' | 'private';
  draft: DraftRecord | null;
}

export interface ModelsRefreshResponse {
  models: ModelItem[];
  source: 'cloudflare_binding' | 'cloudflare_api' | 'fallback';
  fetchedAt: string;
  cached: boolean;
}

export interface AiTransformResponse {
  html: string;
  isRtl: boolean;
  modelId: string;
  modelName: string;
  inputTokens: number;
  outputTokens: number;
  neuronsConsumed: number;
  validation: RichValidationStats;
  quota: QuotaInfo;
}

export interface SendMessageResponse {
  ok: true;
  messageId: number;
  usedFallback: boolean;
  fallbackReason?: string;
  draftId: string;
  validation: RichValidationStats;
}

export interface PrepareInlineResponse {
  ok: true;
  draftId: string;
  inlineQuery: string;
  preparedMessageId: string | null;
  usedFallback: boolean;
  validation: RichValidationStats;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const initData = getTelegramInitData();
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (initData) {
    headers.set('X-Telegram-Init-Data', initData);
  }

  const response = await fetch(path, {
    ...init,
    headers,
  });

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };

  if (!response.ok) {
    throw new ApiError(
      response.status,
      data.code ?? 'API_ERROR',
      data.error ?? `Request failed with HTTP ${response.status}`,
    );
  }

  return data as T;
}

export const studioApi = {
  bootstrap(draftId?: string | null): Promise<BootstrapResponse> {
    const query = draftId ? `?draft=${encodeURIComponent(draftId)}` : '';
    return apiFetch<BootstrapResponse>(`/api/bootstrap${query}`);
  },

  refreshQuota(): Promise<{ quota: QuotaInfo }> {
    return apiFetch<{ quota: QuotaInfo }>('/api/quota?refresh=1');
  },

  refreshModels(): Promise<ModelsRefreshResponse> {
    return apiFetch<ModelsRefreshResponse>('/api/models?refresh=1');
  },

  updatePreferences(patch: {
    model?: string;
    mode?: ProcessingMode;
  }): Promise<{ preferences: BootstrapResponse['preferences'] }> {
    return apiFetch('/api/preferences', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  transformWithAi(params: {
    text: string;
    action: AiAction;
    model?: string;
    direction?: 'auto' | 'rtl' | 'ltr';
  }): Promise<AiTransformResponse> {
    return apiFetch<AiTransformResponse>('/api/ai/transform', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  sendRichMessage(params: {
    text: string;
    html: string;
    direction: 'auto' | 'rtl' | 'ltr';
    attachStudioButton?: boolean;
  }): Promise<SendMessageResponse> {
    return apiFetch<SendMessageResponse>('/api/send', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  prepareInlineShare(params: {
    text: string;
    html: string;
    direction: 'auto' | 'rtl' | 'ltr';
  }): Promise<PrepareInlineResponse> {
    return apiFetch<PrepareInlineResponse>('/api/inline/prepare', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },
};
