import { resolveSecret } from '../middleware/auth';
import type { Env } from '../types';

export interface AiModelConfig {
  /** Short callback-safe identifier (<= 16 chars) derived from model slug */
  key: string;
  /** Exact Cloudflare Workers AI model slug (e.g. "@cf/google/gemma-4-26b-a4b-it") */
  id: string;
  /** Clean human-readable display name */
  name: string;
  /** Capability / speed tier inferred from Cloudflare metadata & pricing */
  tier: 'Balanced' | 'Fast' | 'Multilingual' | 'Reasoning';
  /** Model description directly from Cloudflare catalog */
  description: string;
  /** Cloudflare Workers AI Neurons per 1,000,000 input tokens (derived from live USD price / $0.011 * 1000) */
  neuronsPerMillionInput: number;
  /** Cloudflare Workers AI Neurons per 1,000,000 output tokens */
  neuronsPerMillionOutput: number;
  /** Optional raw USD per 1M input tokens from Cloudflare catalog */
  usdPerMillionInput?: number;
  /** Optional raw USD per 1M output tokens from Cloudflare catalog */
  usdPerMillionOutput?: number;
  /** Context window size in tokens (from Cloudflare catalog properties when available) */
  contextWindow?: number;
  /** Recommended max output tokens for RichMessage generation */
  defaultMaxTokens: number;
  /** Whether this model may emit thinking/reasoning tags */
  emitsThinkingTags?: boolean;
  /** Whether Cloudflare flags this model as beta */
  isBeta?: boolean;
  /** Source of this catalog entry */
  source: 'cloudflare_binding' | 'cloudflare_api' | 'fallback';
}

export interface ModelCatalogResult {
  models: AiModelConfig[];
  source: 'cloudflare_binding' | 'cloudflare_api' | 'fallback';
  fetchedAt: string;
  cached: boolean;
}

/** Cloudflare Workers AI billing conversion: $0.011 per 1,000 Neurons ($0.000011 per Neuron). */
export const USD_PER_THOUSAND_NEURONS = 0.011;

/** Preferred default slug when present in Cloudflare's live catalog. */
export const PREFERRED_DEFAULT_MODEL_ID = '@cf/google/gemma-4-26b-a4b-it';

const CATALOG_CACHE_KEY = 'system:cf_models_catalog:v1';
const CATALOG_CACHE_TTL_SECONDS = 60 * 60; // 1 hour

const DEFAULT_FALLBACK_INPUT_NEURONS = 10_000;
const DEFAULT_FALLBACK_OUTPUT_NEURONS = 30_000;

interface RawCloudflareModelProperty {
  property_id?: string;
  value?: unknown;
}

export interface RawCloudflareModel {
  id?: string;
  name?: string;
  description?: string;
  task?: {
    id?: string;
    name?: string;
    description?: string;
  };
  tags?: string[];
  properties?: RawCloudflareModelProperty[];
}

/**
 * Produces a deterministic, Telegram callback_data-safe short key (<= 14 chars)
 * for any dynamic Cloudflare Workers AI model ID.
 */
export function makeModelKey(modelId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < modelId.length; i++) {
    hash ^= modelId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `m_${(hash >>> 0).toString(36)}`;
}

/**
 * Converts a Cloudflare model slug like `@cf/google/gemma-4-26b-a4b-it`
 * into a clean human-readable display name (`Gemma 4 26B A4B`).
 */
export function formatModelDisplayName(modelId: string): string {
  const leaf = modelId.split('/').pop() || modelId;
  const cleaned = leaf
    .replace(/-instruct\b/gi, '')
    .replace(/-fp8\b/gi, '')
    .replace(/-bf16\b/gi, '')
    .replace(/-awq\b/gi, '')
    .replace(/-int8\b/gi, '')
    .replace(/-it\b/gi, '')
    .replace(/-chat\b/gi, '')
    .replace(/-v(\d+(?:\.\d+)?)/gi, ' v$1');

  return cleaned
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(\.\d+)?[bm]$/i.test(part)) return part.toUpperCase();
      if (/^a\d+b$/i.test(part)) return part.toUpperCase();
      if (/^\d+e$/i.test(part)) return part.toUpperCase();
      if (/^(oss|gpt|glm|qwq|r1|ai)$/i.test(part)) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

function getPropertyValue(
  properties: RawCloudflareModelProperty[] | undefined,
  propertyId: string,
): unknown {
  if (!Array.isArray(properties)) return undefined;
  const found = properties.find(
    (p) => p?.property_id?.toLowerCase() === propertyId.toLowerCase(),
  );
  return found?.value;
}

function parsePriceProperty(
  rawPrice: unknown,
): { usdInput?: number; usdOutput?: number } {
  let entries: unknown[] = [];

  if (Array.isArray(rawPrice)) {
    entries = rawPrice;
  } else if (typeof rawPrice === 'string') {
    const trimmed = rawPrice.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        entries = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return {};
      }
    }
  } else if (rawPrice && typeof rawPrice === 'object') {
    entries = [rawPrice];
  }

  let usdInput: number | undefined;
  let usdOutput: number | undefined;

  for (const item of entries) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const price =
      typeof rec.price === 'number'
        ? rec.price
        : typeof rec.price === 'string'
          ? Number.parseFloat(rec.price)
          : NaN;
    if (!Number.isFinite(price) || price < 0) continue;

    const unit = String(rec.unit ?? '').toLowerCase();
    if (unit.includes('input')) {
      usdInput = price;
    } else if (unit.includes('output')) {
      usdOutput = price;
    }
  }

  return { usdInput, usdOutput };
}

function parseContextWindow(
  properties: RawCloudflareModelProperty[] | undefined,
): number | undefined {
  for (const key of ['context_window', 'max_total_tokens', 'max_input_tokens']) {
    const val = getPropertyValue(properties, key);
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return Math.round(val);
    }
    if (typeof val === 'string') {
      const parsed = Number.parseInt(val.replace(/[,_\s]/g, ''), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

/**
 * Checks whether a Cloudflare catalog model entry is deprecated or unsuitable
 * for general chat/RichMessage generation (e.g. LoRA adapters, guard classifiers, retired models).
 */
export function isModelEligibleForChat(
  raw: RawCloudflareModel,
  now = new Date(),
): boolean {
  const slug = (raw.name?.startsWith('@') ? raw.name : raw.id ?? '').trim();
  if (!slug || !slug.startsWith('@')) return false;

  const lowerSlug = slug.toLowerCase();
  const taskName = (raw.task?.name ?? '').toLowerCase();
  if (taskName && !taskName.includes('text generation')) return false;

  // Exclude non-general-chat models (LoRA adapters, safety guard classifiers, SQL-only, vision-only)
  if (
    lowerSlug.includes('-lora') ||
    lowerSlug.includes('guard') ||
    lowerSlug.includes('sqlcoder') ||
    lowerSlug.includes('embedding')
  ) {
    return false;
  }

  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t).toLowerCase())
    : [];
  if (tags.includes('deprecated') || tags.includes('retired')) {
    return false;
  }

  const deprecatedFlag = getPropertyValue(raw.properties, 'deprecated');
  if (
    deprecatedFlag === true ||
    String(deprecatedFlag ?? '').toLowerCase() === 'true'
  ) {
    return false;
  }

  const loraFlag = getPropertyValue(raw.properties, 'lora');
  if (loraFlag === true || String(loraFlag ?? '').toLowerCase() === 'true') {
    return false;
  }

  // Filter out models whose planned_deprecation_date is today or in the past
  const deprecationDateRaw =
    getPropertyValue(raw.properties, 'planned_deprecation_date') ??
    getPropertyValue(raw.properties, 'deprecation_date');
  if (typeof deprecationDateRaw === 'string' && deprecationDateRaw.trim()) {
    const todayIso = now.toISOString().slice(0, 10);
    const parsedDate = deprecationDateRaw.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsedDate) && parsedDate <= todayIso) {
      return false;
    }
  }

  return true;
}

function inferTier(
  slug: string,
  description: string,
  neuronsOut: number,
): AiModelConfig['tier'] {
  const haystack = `${slug} ${description}`.toLowerCase();
  if (
    /\b(qwq|deepseek-r1|reasoning|nemotron|gpt-oss-120b|kimi-k2)\b/.test(haystack)
  ) {
    return 'Reasoning';
  }
  if (/\b(sea-lion|multilingual|gemma-3)\b/.test(haystack)) {
    return 'Multilingual';
  }
  if (
    /\b(flash|fast|micro|mini|tiny|small|8b|4b|3b)\b/.test(haystack) ||
    neuronsOut <= 30_000
  ) {
    return 'Fast';
  }
  return 'Balanced';
}

function usdToNeuronsPerMillion(usd: number): number {
  return Math.max(1, Math.round((usd / USD_PER_THOUSAND_NEURONS) * 1000));
}

/**
 * Normalizes raw Cloudflare `AiModelsSearchObject[]` entries into sorted,
 * active `AiModelConfig[]` with live Neuron rates & context limits.
 */
export function normalizeCloudflareModels(
  rawModels: RawCloudflareModel[],
  source: AiModelConfig['source'],
  preferredDefaultId = PREFERRED_DEFAULT_MODEL_ID,
  now = new Date(),
): AiModelConfig[] {
  const seen = new Set<string>();
  const normalized: AiModelConfig[] = [];

  for (const raw of rawModels) {
    if (!isModelEligibleForChat(raw, now)) continue;

    const slug = (raw.name?.startsWith('@') ? raw.name : raw.id ?? '').trim();
    if (seen.has(slug)) continue;
    seen.add(slug);

    const { usdInput, usdOutput } = parsePriceProperty(
      getPropertyValue(raw.properties, 'price'),
    );
    const neuronsPerMillionInput =
      usdInput !== undefined
        ? usdToNeuronsPerMillion(usdInput)
        : DEFAULT_FALLBACK_INPUT_NEURONS;
    const neuronsPerMillionOutput =
      usdOutput !== undefined
        ? usdToNeuronsPerMillion(usdOutput)
        : DEFAULT_FALLBACK_OUTPUT_NEURONS;

    const contextWindow = parseContextWindow(raw.properties);
    const description =
      (raw.description ?? '').trim().slice(0, 140) ||
      'Cloudflare Workers AI Text Generation model';
    const isBeta =
      String(getPropertyValue(raw.properties, 'beta') ?? '').toLowerCase() ===
      'true';
    const tier = inferTier(slug, description, neuronsPerMillionOutput);
    const emitsThinkingTags =
      /\b(gemma-4|qwq|deepseek|r1|qwen3|kimi|nemotron|gpt-oss)\b/i.test(slug);

    normalized.push({
      key: makeModelKey(slug),
      id: slug,
      name: formatModelDisplayName(slug),
      tier,
      description,
      neuronsPerMillionInput,
      neuronsPerMillionOutput,
      ...(usdInput !== undefined ? { usdPerMillionInput: usdInput } : {}),
      ...(usdOutput !== undefined ? { usdPerMillionOutput: usdOutput } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      defaultMaxTokens: contextWindow && contextWindow >= 32_000 ? 4096 : 2048,
      emitsThinkingTags,
      ...(isBeta ? { isBeta: true } : {}),
      source,
    });
  }

  // Sort: preferred default first, then non-beta economical/balanced models before expensive/beta ones
  normalized.sort((a, b) => {
    if (a.id === preferredDefaultId) return -1;
    if (b.id === preferredDefaultId) return 1;
    if (Boolean(a.isBeta) !== Boolean(b.isBeta)) return a.isBeta ? 1 : -1;
    return a.neuronsPerMillionOutput - b.neuronsPerMillionOutput;
  });

  return normalized;
}

function buildEmergencyFallbackModel(preferredId: string): AiModelConfig {
  const id = preferredId || PREFERRED_DEFAULT_MODEL_ID;
  return {
    key: makeModelKey(id),
    id,
    name: formatModelDisplayName(id),
    tier: 'Balanced',
    description:
      'Active default Cloudflare Workers AI model (live catalog unavailable).',
    neuronsPerMillionInput: 9_091,
    neuronsPerMillionOutput: 27_273,
    usdPerMillionInput: 0.1,
    usdPerMillionOutput: 0.3,
    contextWindow: 256_000,
    defaultMaxTokens: 4096,
    emitsThinkingTags: true,
    source: 'fallback',
  };
}

interface CloudflareModelsApiResponse {
  success?: boolean;
  result?: RawCloudflareModel[];
}

/**
 * Fetches live available Text Generation models & pricing directly from Cloudflare:
 * 1. Checks 1-hour KV cache (unless `forceRefresh: true`).
 * 2. Queries `env.AI.models({ task: 'Text Generation', per_page: 100 })` (zero-config native binding!).
 * 3. Falls back to Cloudflare REST API (`GET /accounts/{accountId}/ai/models/search`) if `CF_ACCOUNT_ID` + `CF_API_TOKEN` are set.
 * 4. Filters out all deprecated/retired models automatically and caches the active catalog in KV.
 */
export async function fetchAvailableModels(
  env: Pick<
    Env,
    'AI' | 'KV' | 'DEFAULT_MODEL' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'
  >,
  options?: { forceRefresh?: boolean; now?: Date },
): Promise<ModelCatalogResult> {
  const preferredDefault =
    env.DEFAULT_MODEL?.trim() || PREFERRED_DEFAULT_MODEL_ID;
  const now = options?.now ?? new Date();

  if (!options?.forceRefresh && env.KV) {
    try {
      const cached = (await env.KV.get(CATALOG_CACHE_KEY, 'json')) as
        | (Omit<ModelCatalogResult, 'cached'> & { models?: AiModelConfig[] })
        | null;
      if (cached && Array.isArray(cached.models) && cached.models.length > 0) {
        return {
          models: cached.models,
          source: cached.source ?? 'cloudflare_binding',
          fetchedAt: cached.fetchedAt ?? now.toISOString(),
          cached: true,
        };
      }
    } catch {
      // Ignore cache miss
    }
  }

  // 1. Primary: Native Cloudflare Workers AI binding (`env.AI.models(...)`)
  let rawModels: RawCloudflareModel[] = [];
  let source: AiModelConfig['source'] = 'cloudflare_binding';

  if (env.AI && typeof (env.AI as unknown as { models?: unknown }).models === 'function') {
    try {
      const bindingResult = await (
        env.AI as unknown as {
          models(params: {
            task?: string;
            per_page?: number;
            hide_experimental?: boolean;
          }): Promise<RawCloudflareModel[]>;
        }
      ).models({
        task: 'Text Generation',
        per_page: 100,
      });
      if (Array.isArray(bindingResult) && bindingResult.length > 0) {
        rawModels = bindingResult;
        source = 'cloudflare_binding';
      }
    } catch {
      // Fall through to REST API fallback
    }
  }

  // 2. Secondary: Cloudflare REST API `/accounts/{accountId}/ai/models/search`
  if (rawModels.length === 0) {
    const accountId = env.CF_ACCOUNT_ID?.trim();
    const apiToken = await resolveSecret(env.CF_API_TOKEN);
    if (accountId && apiToken) {
      try {
        const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text%20Generation&per_page=100`;
        const response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
        });
        if (response.ok) {
          const payload = (await response.json()) as CloudflareModelsApiResponse;
          if (payload.success && Array.isArray(payload.result)) {
            rawModels = payload.result;
            source = 'cloudflare_api';
          }
        }
      } catch {
        // Fall through to emergency single-model fallback
      }
    }
  }

  let models = normalizeCloudflareModels(
    rawModels,
    source,
    preferredDefault,
    now,
  );

  if (models.length === 0) {
    source = 'fallback';
    models = [buildEmergencyFallbackModel(preferredDefault)];
  }

  const fetchedAt = now.toISOString();

  // Only cache live Cloudflare results in KV (never cache an outage fallback for an hour)
  if (source !== 'fallback' && env.KV) {
    await env.KV.put(
      CATALOG_CACHE_KEY,
      JSON.stringify({ models, source, fetchedAt }),
      { expirationTtl: CATALOG_CACHE_TTL_SECONDS },
    ).catch(() => {});
  }

  return {
    models,
    source,
    fetchedAt,
    cached: false,
  };
}

export function findModelById(
  models: readonly AiModelConfig[],
  modelId?: string,
): AiModelConfig {
  if (modelId) {
    const exact = models.find((m) => m.id === modelId);
    if (exact) return exact;
  }
  return models[0] ?? buildEmergencyFallbackModel(PREFERRED_DEFAULT_MODEL_ID);
}

export function findModelByKey(
  models: readonly AiModelConfig[],
  key: string,
): AiModelConfig | undefined {
  return models.find((m) => m.key === key);
}

export function resolveDefaultModelFromCatalog(
  models: readonly AiModelConfig[],
  envDefault?: string,
): AiModelConfig {
  const wanted = envDefault?.trim();
  if (wanted) {
    const found = models.find((m) => m.id === wanted);
    if (found) return found;
  }
  const preferred = models.find((m) => m.id === PREFERRED_DEFAULT_MODEL_ID);
  return preferred ?? models[0] ?? buildEmergencyFallbackModel(PREFERRED_DEFAULT_MODEL_ID);
}

/**
 * Script-aware token count estimator:
 * - ASCII / Latin text averages ~4.0 characters per token.
 * - Arabic / Persian / Hebrew / Cyrillic average ~2.4 characters per token.
 * - CJK ideographs average ~1.5 characters per token.
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;

  let asciiCount = 0;
  let rtlOrExtCount = 0;
  let cjkCount = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x007f) {
      asciiCount++;
    } else if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      cjkCount++;
    } else {
      rtlOrExtCount++;
    }
  }

  const tokens = asciiCount / 4 + rtlOrExtCount / 2.4 + cjkCount / 1.5;
  return Math.max(1, Math.ceil(tokens));
}

/**
 * Calculates approximate Cloudflare Workers AI Neurons consumed for a request
 * using the live model's Neuron rates from Cloudflare's catalog.
 */
export function calculateNeurons(
  model: Pick<AiModelConfig, 'neuronsPerMillionInput' | 'neuronsPerMillionOutput'>,
  inputTokens: number,
  outputTokens: number,
): number {
  const inputNeurons =
    (Math.max(0, inputTokens) / 1_000_000) * model.neuronsPerMillionInput;
  const outputNeurons =
    (Math.max(0, outputTokens) / 1_000_000) * model.neuronsPerMillionOutput;
  return Math.max(0.01, Math.round((inputNeurons + outputNeurons) * 100) / 100);
}
