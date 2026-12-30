import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DAILY_NEURON_LIMIT,
  fetchCloudflareAnalyticsNeurons,
  fetchCloudflarePlanTier,
  formatQuotaSummaryLine,
  getDailyLimit,
  getQuotaSnapshot,
  getResetCountdown,
  getUtcDateKey,
  recordNeuronUsage,
  renderQuotaBar,
} from '../../../src/quota/neuronTracker';
import type { Env } from '../../../src/types';

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string, type?: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
}

describe('src/quota/neuronTracker.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('computes UTC date keys, reset countdown, daily limit, and visual quota bar', () => {
    const fixed = new Date('2026-12-30T10:30:00.000Z');
    expect(getUtcDateKey(fixed)).toBe('2026-12-30');
    expect(getResetCountdown(fixed).resetIn).toBe('13h 30m');
    expect(getDailyLimit({ DAILY_NEURON_LIMIT: undefined })).toBe(
      DEFAULT_DAILY_NEURON_LIMIT,
    );
    expect(getDailyLimit({ DAILY_NEURON_LIMIT: '25000' })).toBe(25000);
    expect(renderQuotaBar(50, 10)).toBe('█████░░░░░');
  });

  it('accumulates per-model daily usage in KV using live model rates and formats summary lines', async () => {
    const kv = createMemoryKv();
    const env = { KV: kv, DAILY_NEURON_LIMIT: '10000' } as Pick<
      Env,
      'KV' | 'DAILY_NEURON_LIMIT' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'
    >;

    await recordNeuronUsage(env, {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      modelRates: {
        neuronsPerMillionInput: 9_091,
        neuronsPerMillionOutput: 27_273,
      },
      inputTokens: 50_000,
      outputTokens: 20_000,
    });

    const snap = await getQuotaSnapshot(env);
    expect(snap.source).toBe('kv_estimate');
    expect(snap.requests).toBe(1);
    expect(snap.used).toBeGreaterThan(900);
    expect(snap.remaining).toBeLessThan(9100);
    expect(formatQuotaSummaryLine(snap)).toContain('Remaining Quota: ~');
  });

  it('syncs real-time Neurons and Workers plan tier from Cloudflare APIs when configured', async () => {
    const kv = createMemoryKv();
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/graphql')) {
        return new Response(
          JSON.stringify({
            data: {
              viewer: {
                accounts: [
                  {
                    aiInferenceAdaptiveGroups: [
                      {
                        count: 12,
                        dimensions: { model: '@cf/google/gemma-4-26b-a4b-it' },
                        sum: { totalNeurons: 1550 },
                      },
                    ],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/subscriptions')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [
              {
                state: 'Paid',
                rate_plan: { id: 'workers_paid', public_name: 'Workers Paid' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const env = {
      KV: kv,
      DAILY_NEURON_LIMIT: '10000',
      CF_ACCOUNT_ID: 'acc_123',
      CF_API_TOKEN: 'tok_123',
    };

    expect(await fetchCloudflareAnalyticsNeurons(env)).toBe(1550);
    expect(await fetchCloudflarePlanTier(env)).toBe('paid');

    const snap = await getQuotaSnapshot(env);
    expect(snap.source).toBe('cloudflare_analytics');
    expect(snap.planTier).toBe('paid');
    expect(snap.remaining).toBe(8450);
    expect(snap.remainingPercent).toBe(84.5);
    expect(snap.byModel['@cf/google/gemma-4-26b-a4b-it']?.neurons).toBe(1550);
    expect(formatQuotaSummaryLine(snap)).toBe(
      'Remaining Quota: 8,450 / 10,000 Neurons (84.5%)',
    );
  });
});
