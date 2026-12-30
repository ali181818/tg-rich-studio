import { describe, expect, it } from 'vitest';
import type { AiModelConfig } from '../../../src/ai/models';
import {
  getDraft,
  getUserPreferences,
  saveDraft,
  updateUserPreferences,
} from '../../../src/storage/kv';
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

const ACTIVE_MODELS: AiModelConfig[] = [
  {
    key: 'm_g4',
    id: '@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B A4B',
    tier: 'Balanced',
    description: 'Default',
    neuronsPerMillionInput: 9091,
    neuronsPerMillionOutput: 27273,
    defaultMaxTokens: 4096,
    source: 'cloudflare_binding',
  },
  {
    key: 'm_glm',
    id: '@cf/zai-org/glm-4.7-flash',
    name: 'GLM 4.7 Flash',
    tier: 'Fast',
    description: 'Fast',
    neuronsPerMillionInput: 5455,
    neuronsPerMillionOutput: 16364,
    defaultMaxTokens: 4096,
    source: 'cloudflare_binding',
  },
];

describe('src/storage/kv.ts', () => {
  it('persists valid preferences and auto-heals deprecated models against live Cloudflare catalog', async () => {
    const env = {
      KV: createMemoryKv(),
      DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    } as Env;

    const initial = await getUserPreferences(env, 1001, ACTIVE_MODELS);
    expect(initial.model).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(initial.mode).toBe('auto');

    // Simulate a legacy saved preference referencing a retired model
    await env.KV.put(
      'user:prefs:1001',
      JSON.stringify({
        model: '@cf/meta/llama-3.2-3b-instruct',
        mode: 'slow',
        updatedAt: '2026-10-01T00:00:00Z',
      }),
    );

    // Passing active catalog automatically heals to active default model
    const healed = await getUserPreferences(env, 1001, ACTIVE_MODELS);
    expect(healed.model).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(healed.mode).toBe('slow');

    const updated = await updateUserPreferences(
      env,
      1001,
      { model: '@cf/zai-org/glm-4.7-flash', mode: 'fast' },
      ACTIVE_MODELS,
    );
    expect(updated.model).toBe('@cf/zai-org/glm-4.7-flash');
    expect(updated.mode).toBe('fast');
  });

  it('saves and retrieves Studio drafts scoped to the owning user ID', async () => {
    const env = { KV: createMemoryKv() } as Env;

    const draft = await saveDraft(env, {
      userId: 500,
      sourceText: '# Title',
      richHtml: '<h1>Title</h1>',
      isRtl: false,
      path: 'fast',
    });

    expect(draft.id).toMatch(/^[a-z0-9]{8}$/);
    expect(await getDraft(env, draft.id, 500)).toMatchObject({
      userId: 500,
      richHtml: '<h1>Title</h1>',
    });
    expect(await getDraft(env, draft.id, 999)).toBeNull();
    expect(await getDraft(env, 'invalid!id')).toBeNull();
  });
});
