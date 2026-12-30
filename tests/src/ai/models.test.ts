import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PREFERRED_DEFAULT_MODEL_ID,
  calculateNeurons,
  estimateTokenCount,
  fetchAvailableModels,
  findModelById,
  findModelByKey,
  formatModelDisplayName,
  isModelEligibleForChat,
  makeModelKey,
  normalizeCloudflareModels,
  type RawCloudflareModel,
} from '../../../src/ai/models';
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

const SAMPLE_CF_CATALOG: RawCloudflareModel[] = [
  {
    id: 'uuid-gemma4',
    name: '@cf/google/gemma-4-26b-a4b-it',
    description: 'Google Gemma 4 26B A4B MoE multimodal model',
    task: { id: 't1', name: 'Text Generation', description: '' },
    tags: [],
    properties: [
      {
        property_id: 'price',
        value: JSON.stringify([
          { price: 0.1, currency: 'USD', unit: 'per M input tokens' },
          { price: 0.3, currency: 'USD', unit: 'per M output tokens' },
        ]),
      },
      { property_id: 'context_window', value: '256000' },
    ],
  },
  {
    id: 'uuid-deprecated',
    name: '@cf/meta/llama-3.2-3b-instruct',
    description: 'Older Llama 3.2 3B model',
    task: { id: 't1', name: 'Text Generation', description: '' },
    tags: [],
    properties: [
      { property_id: 'planned_deprecation_date', value: '2026-11-20' },
    ],
  },
  {
    id: 'uuid-glm',
    name: '@cf/zai-org/glm-4.7-flash',
    description: 'Fast compact text generation model',
    task: { id: 't1', name: 'Text Generation', description: '' },
    tags: [],
    properties: [
      {
        property_id: 'price',
        value: JSON.stringify([
          { price: 0.06, currency: 'USD', unit: 'per M input tokens' },
          { price: 0.18, currency: 'USD', unit: 'per M output tokens' },
        ]),
      },
      { property_id: 'context_window', value: '128000' },
    ],
  },
  {
    id: 'uuid-guard',
    name: '@cf/meta/llama-guard-3-8b',
    description: 'Safety classifier',
    task: { id: 't1', name: 'Text Generation', description: '' },
    tags: [],
    properties: [],
  },
];

describe('src/ai/models.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('filters out deprecated and non-chat models and parses live Cloudflare pricing & context limits', () => {
    const now = new Date('2026-12-30T12:00:00Z');
    const active = normalizeCloudflareModels(
      SAMPLE_CF_CATALOG,
      'cloudflare_binding',
      PREFERRED_DEFAULT_MODEL_ID,
      now,
    );

    expect(active.map((m) => m.id)).toEqual([
      '@cf/google/gemma-4-26b-a4b-it',
      '@cf/zai-org/glm-4.7-flash',
    ]);
    expect(isModelEligibleForChat(SAMPLE_CF_CATALOG[1]!, now)).toBe(false);
    expect(isModelEligibleForChat(SAMPLE_CF_CATALOG[3]!, now)).toBe(false);

    const gemma = findModelById(active, '@cf/google/gemma-4-26b-a4b-it');
    expect(gemma.neuronsPerMillionInput).toBe(9_091);
    expect(gemma.neuronsPerMillionOutput).toBe(27_273);
    expect(gemma.contextWindow).toBe(256_000);
    expect(findModelByKey(active, makeModelKey(gemma.id))?.id).toBe(gemma.id);
    expect(formatModelDisplayName('@cf/google/gemma-4-26b-a4b-it')).toBe(
      'Gemma 4 26B A4B',
    );
  });

  it('fetches live models from env.AI.models() and caches in KV, with REST API fallback', async () => {
    const kv = createMemoryKv();
    const modelsSpy = vi.fn().mockResolvedValue(SAMPLE_CF_CATALOG);
    const env = {
      AI: { models: modelsSpy } as unknown as Ai,
      KV: kv,
    } as Pick<Env, 'AI' | 'KV' | 'DEFAULT_MODEL' | 'CF_ACCOUNT_ID' | 'CF_API_TOKEN'>;

    const first = await fetchAvailableModels(env);
    expect(first.source).toBe('cloudflare_binding');
    expect(first.cached).toBe(false);
    expect(first.models.length).toBe(2);
    expect(modelsSpy).toHaveBeenCalledTimes(1);

    const second = await fetchAvailableModels(env);
    expect(second.cached).toBe(true);
    expect(modelsSpy).toHaveBeenCalledTimes(1);

    // REST API fallback when env.AI.models is unavailable
    const kv2 = createMemoryKv();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ success: true, result: SAMPLE_CF_CATALOG }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const restRes = await fetchAvailableModels({
      AI: {} as Ai,
      KV: kv2,
      CF_ACCOUNT_ID: 'acc_1',
      CF_API_TOKEN: 'tok_1',
    });
    expect(restRes.source).toBe('cloudflare_api');
    expect(restRes.models.length).toBe(2);
  });

  it('estimates tokens across scripts and calculates Neurons from live model rates', () => {
    expect(estimateTokenCount('')).toBe(0);
    const persianTokens = estimateTokenCount('سلام دنیا این یک پیام فارسی است');
    const asciiTokens = estimateTokenCount('a'.repeat(30));
    expect(persianTokens).toBeGreaterThan(asciiTokens);

    const neurons = calculateNeurons(
      { neuronsPerMillionInput: 9_091, neuronsPerMillionOutput: 27_273 },
      100_000,
      50_000,
    );
    expect(neurons).toBeCloseTo(2272.75, 1);
  });
});
