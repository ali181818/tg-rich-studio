import {
  USD_PER_THOUSAND_NEURONS,
  calculateNeurons,
  type AiModelConfig,
} from '../ai/models';
import { resolveSecret } from '../middleware/auth';
import type { Env } from '../types';

export const DEFAULT_DAILY_NEURON_LIMIT = 10_000;

const QUOTA_KEY_PREFIX = 'quota:neurons:';
const CF_SYNC_CACHE_PREFIX = 'quota:cf_sync_v2:';
const CF_PLAN_CACHE_KEY = 'quota:cf_plan:v1';
const QUOTA_TTL_SECONDS = 60 * 60 * 48; // 48 hours so yesterday's key expires cleanly
const CF_SYNC_CACHE_TTL_SECONDS = 60; // Cache Cloudflare GraphQL call for 60s
const CF_PLAN_CACHE_TTL_SECONDS = 60 * 60 * 6; // Cache Cloudflare plan tier for 6h

export interface ModelUsageStats {
  neurons: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface DailyQuotaRecord {
  dateUtc: string;
  estimatedNeurons: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  byModel: Record<string, ModelUsageStats>;
  updatedAt: string;
}

export interface CloudflareAnalyticsUsage {
  totalNeurons: number;
  byModel: Record<string, { neurons: number; requests: number }>;
}

export interface QuotaSnapshot {
  dateUtc: string;
  limit: number;
  used: number;
  remaining: number;
  remainingPercent: number;
  usedPercent: number;
  source: 'cloudflare_analytics' | 'kv_estimate';
  planTier: 'free' | 'paid' | 'unknown';
  overageUsdPerThousandNeurons: number;
  kvEstimatedNeurons: number;
  cloudflareReportedNeurons?: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  byModel: Record<string, ModelUsageStats>;
  resetIn: string;
  resetAtUtc: string;
}

export function getUtcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getDailyLimit(env: Pick<Env, 'DAILY_NEURON_LIMIT'>): number {
  const parsed = env.DAILY_NEURON_LIMIT
    ? Number.parseInt(env.DAILY_NEURON_LIMIT, 10)
    : NaN;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_DAILY_NEURON_LIMIT;
}

export function getResetCountdown(now = new Date()): {
  resetIn: string;
  resetAtUtc: string;
  msRemaining: number;
} {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  const msRemaining = Math.max(0, nextMidnight - now.getTime());
  const totalMinutes = Math.floor(msRemaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return {
    resetIn: `${hours}h ${minutes}m`,
    resetAtUtc: new Date(nextMidnight).toISOString(),
    msRemaining,
  };
}

function emptyRecord(dateUtc: string): DailyQuotaRecord {
  return {
    dateUtc,
    estimatedNeurons: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    byModel: {},
    updatedAt: new Date().toISOString(),
  };
}

export async function readDailyQuotaRecord(
  kv: KVNamespace,
  dateUtc = getUtcDateKey(),
): Promise<DailyQuotaRecord> {
  try {
    const raw = await kv.get(`${QUOTA_KEY_PREFIX}${dateUtc}`, 'json');
    if (raw && typeof raw === 'object') {
      const rec = raw as Partial<DailyQuotaRecord>;
      return {
        dateUtc,
        estimatedNeurons: Number(rec.estimatedNeurons ?? 0),
        requests: Number(rec.requests ?? 0),
        inputTokens: Number(rec.inputTokens ?? 0),
        outputTokens: Number(rec.outputTokens ?? 0),
        byModel: rec.byModel && typeof rec.byModel === 'object' ? rec.byModel : {},
        updatedAt:
          typeof rec.updatedAt === 'string'
            ? rec.updatedAt
            : new Date().toISOString(),
      };
    }
  } catch {
    // Return empty record if KV read fails
  }
  return emptyRecord(dateUtc);
}

/**
 * Records Workers AI usage in today's UTC KV counter.
 * Uses `actualNeurons` when returned directly by Cloudflare, otherwise computes from
 * live model pricing rates fetched from Cloudflare's catalog.
 */
export async function recordNeuronUsage(
  env: Pick<Env, 'KV'>,
  params: {
    modelId: string;
    modelRates?: Pick<
      AiModelConfig,
      'neuronsPerMillionInput' | 'neuronsPerMillionOutput'
    >;
    inputTokens: number;
    outputTokens: number;
    actualNeurons?: number;
  },
): Promise<{ neuronsConsumed: number; record: DailyQuotaRecord }> {
  const dateUtc = getUtcDateKey();
  const record = await readDailyQuotaRecord(env.KV, dateUtc);

  const rates = params.modelRates ?? {
    neuronsPerMillionInput: 10_000,
    neuronsPerMillionOutput: 30_000,
  };

  const neuronsConsumed =
    typeof params.actualNeurons === 'number' &&
    Number.isFinite(params.actualNeurons) &&
    params.actualNeurons > 0
      ? Math.round(params.actualNeurons * 100) / 100
      : calculateNeurons(rates, params.inputTokens, params.outputTokens);

  record.estimatedNeurons =
    Math.round((record.estimatedNeurons + neuronsConsumed) * 100) / 100;
  record.requests += 1;
  record.inputTokens += Math.max(0, Math.round(params.inputTokens));
  record.outputTokens += Math.max(0, Math.round(params.outputTokens));

  const prevModel = record.byModel[params.modelId] ?? {
    neurons: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
  };

  record.byModel[params.modelId] = {
    neurons: Math.round((prevModel.neurons + neuronsConsumed) * 100) / 100,
    requests: prevModel.requests + 1,
    inputTokens: prevModel.inputTokens + Math.max(0, Math.round(params.inputTokens)),
    outputTokens: prevModel.outputTokens + Math.max(0, Math.round(params.outputTokens)),
  };
  record.updatedAt = new Date().toISOString();

  await env.KV.put(`${QUOTA_KEY_PREFIX}${dateUtc}`, JSON.stringify(record), {
    expirationTtl: QUOTA_TTL_SECONDS,
  });

  return { neuronsConsumed, record };
}

interface CloudflareGraphQLResponse {
  data?: {
    viewer?: {
      accounts?: Array<{
        aiInferenceAdaptiveGroups?: Array<{
          count?: number;
          dimensions?: {
            date?: string;
            model?: string;
          };
          sum?: {
            totalNeurons?: number;
          };
        }>;
      }>;
    };
  };
  errors?: Array<{ message: string }>;
}

/**
 * Queries Cloudflare GraphQL Analytics API (`aiInferenceAdaptiveGroups`) for real-time
 * account-wide Workers AI Neuron usage & per-model breakdown today (UTC), cached in KV for 60s.
 */
export async function fetchCloudflareAnalyticsUsage(
  env: Pick<Env, 'KV' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'>,
  dateUtc = getUtcDateKey(),
  bypassCache = false,
): Promise<CloudflareAnalyticsUsage | null> {
  const accountId = env.CF_ACCOUNT_ID?.trim();
  const apiToken = await resolveSecret(env.CF_API_TOKEN);
  if (!accountId || !apiToken) {
    return null;
  }

  const cacheKey = `${CF_SYNC_CACHE_PREFIX}${dateUtc}`;
  if (!bypassCache) {
    try {
      const cached = (await env.KV.get(cacheKey, 'json')) as
        | CloudflareAnalyticsUsage
        | null;
      if (
        cached &&
        typeof cached.totalNeurons === 'number' &&
        Number.isFinite(cached.totalNeurons)
      ) {
        return cached;
      }
    } catch {
      // Ignore cache miss
    }
  }

  const query = `
    query DailyWorkersAINeurons($accountTag: String!, $date: Date!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          aiInferenceAdaptiveGroups(
            limit: 100
            filter: { date_geq: $date, date_leq: $date }
          ) {
            count
            dimensions {
              model
            }
            sum {
              totalNeurons
            }
          }
        }
      }
    }
  `;

  try {
    const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        variables: {
          accountTag: accountId,
          date: dateUtc,
        },
      }),
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as CloudflareGraphQLResponse;
    if (payload.errors && payload.errors.length > 0) {
      return null;
    }

    const groups =
      payload.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups ?? [];
    let total = 0;
    const byModel: Record<string, { neurons: number; requests: number }> = {};

    for (const g of groups) {
      const n = g.sum?.totalNeurons ?? 0;
      const reqs = g.count ?? 0;
      total += n;
      const modelSlug = g.dimensions?.model?.trim();
      if (modelSlug) {
        const prev = byModel[modelSlug] ?? { neurons: 0, requests: 0 };
        byModel[modelSlug] = {
          neurons: Math.round((prev.neurons + n) * 100) / 100,
          requests: prev.requests + reqs,
        };
      }
    }

    const result: CloudflareAnalyticsUsage = {
      totalNeurons: Math.round(total * 100) / 100,
      byModel,
    };

    await env.KV.put(cacheKey, JSON.stringify(result), {
      expirationTtl: CF_SYNC_CACHE_TTL_SECONDS,
    }).catch(() => {});

    return result;
  } catch {
    return null;
  }
}

/**
 * Convenience wrapper returning today's account-wide total Neurons from Cloudflare GraphQL Analytics.
 */
export async function fetchCloudflareAnalyticsNeurons(
  env: Pick<Env, 'KV' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'>,
  dateUtc = getUtcDateKey(),
  bypassCache = false,
): Promise<number | null> {
  const usage = await fetchCloudflareAnalyticsUsage(env, dateUtc, bypassCache);
  return usage ? usage.totalNeurons : null;
}

/**
 * Queries Cloudflare's Account Subscriptions API (when `CF_ACCOUNT_ID` + `CF_API_TOKEN` have billing read)
 * to detect whether the account is on Workers Paid vs Free Tier.
 */
export async function fetchCloudflarePlanTier(
  env: Pick<Env, 'KV' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'>,
  bypassCache = false,
): Promise<'free' | 'paid' | 'unknown'> {
  const accountId = env.CF_ACCOUNT_ID?.trim();
  const apiToken = await resolveSecret(env.CF_API_TOKEN);
  if (!accountId || !apiToken) {
    return 'unknown';
  }

  if (!bypassCache) {
    try {
      const cached = await env.KV.get(CF_PLAN_CACHE_KEY);
      if (cached === 'free' || cached === 'paid' || cached === 'unknown') {
        return cached;
      }
    } catch {
      // Ignore cache miss
    }
  }

  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/subscriptions`,
      {
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
      },
    );
    if (!res.ok) return 'unknown';

    const payload = (await res.json()) as {
      success?: boolean;
      result?: Array<{
        state?: string;
        rate_plan?: { id?: string; public_name?: string };
      }>;
    };
    if (!payload.success || !Array.isArray(payload.result)) {
      return 'unknown';
    }

    const hasWorkersPaid = payload.result.some((sub) => {
      const active = (sub.state ?? '').toLowerCase() === 'paid';
      const id = `${sub.rate_plan?.id ?? ''} ${sub.rate_plan?.public_name ?? ''}`.toLowerCase();
      return active && id.includes('worker');
    });

    const tier: 'free' | 'paid' = hasWorkersPaid ? 'paid' : 'free';
    await env.KV.put(CF_PLAN_CACHE_KEY, tier, {
      expirationTtl: CF_PLAN_CACHE_TTL_SECONDS,
    }).catch(() => {});
    return tier;
  } catch {
    return 'unknown';
  }
}

/**
 * Returns a unified daily Neuron quota snapshot combining KV tracking with
 * Cloudflare GraphQL Analytics real-time account usage & plan tier when configured.
 */
export async function getQuotaSnapshot(
  env: Pick<Env, 'KV' | 'DAILY_NEURON_LIMIT' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'>,
  options?: { bypassAnalyticsCache?: boolean; now?: Date },
): Promise<QuotaSnapshot> {
  const now = options?.now ?? new Date();
  const dateUtc = getUtcDateKey(now);
  const limit = getDailyLimit(env);
  const { resetIn, resetAtUtc } = getResetCountdown(now);

  const [record, cfUsage, planTier] = await Promise.all([
    readDailyQuotaRecord(env.KV, dateUtc),
    fetchCloudflareAnalyticsUsage(env, dateUtc, options?.bypassAnalyticsCache),
    fetchCloudflarePlanTier(env, options?.bypassAnalyticsCache),
  ]);

  const hasCfData = cfUsage !== null;
  const cfReported = cfUsage?.totalNeurons;

  // GraphQL analytics can lag by a few minutes, so take the higher of GraphQL vs local KV estimate
  const effectiveUsed = hasCfData
    ? Math.max(cfUsage.totalNeurons, record.estimatedNeurons)
    : record.estimatedNeurons;

  // Merge per-model Cloudflare GraphQL data with KV data
  const mergedByModel: Record<string, ModelUsageStats> = { ...record.byModel };
  if (cfUsage) {
    for (const [modelId, cfStats] of Object.entries(cfUsage.byModel)) {
      const local = mergedByModel[modelId];
      mergedByModel[modelId] = {
        neurons: Math.max(cfStats.neurons, local?.neurons ?? 0),
        requests: Math.max(cfStats.requests, local?.requests ?? 0),
        inputTokens: local?.inputTokens ?? 0,
        outputTokens: local?.outputTokens ?? 0,
      };
    }
  }

  const used = Math.round(effectiveUsed);
  const remaining = Math.max(0, Math.round(limit - effectiveUsed));
  const remainingPercent = Math.round((remaining / limit) * 1000) / 10;
  const usedPercent = Math.round(((limit - remaining) / limit) * 1000) / 10;

  return {
    dateUtc,
    limit,
    used,
    remaining,
    remainingPercent,
    usedPercent,
    source: hasCfData ? 'cloudflare_analytics' : 'kv_estimate',
    planTier,
    overageUsdPerThousandNeurons: USD_PER_THOUSAND_NEURONS,
    kvEstimatedNeurons: Math.round(record.estimatedNeurons * 100) / 100,
    ...(cfReported !== undefined ? { cloudflareReportedNeurons: cfReported } : {}),
    requests: Math.max(
      record.requests,
      Object.values(mergedByModel).reduce((acc, m) => acc + m.requests, 0),
    ),
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    byModel: mergedByModel,
    resetIn,
    resetAtUtc,
  };
}

/**
 * Formats a compact human-readable quota line, e.g.:
 * `Remaining Quota: ~8,450 / 10,000 Neurons (84.5%)`
 */
export function formatQuotaSummaryLine(snapshot: QuotaSnapshot): string {
  const prefix = snapshot.source === 'cloudflare_analytics' ? '' : '~';
  return `Remaining Quota: ${prefix}${snapshot.remaining.toLocaleString('en-US')} / ${snapshot.limit.toLocaleString('en-US')} Neurons (${snapshot.remainingPercent.toFixed(1)}%)`;
}

/**
 * Renders a visual Unicode progress bar representing remaining quota.
 */
export function renderQuotaBar(remainingPercent: number, width = 12): string {
  const clamped = Math.max(0, Math.min(100, remainingPercent));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}
