import { describe, expect, it } from 'vitest';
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

describe('src/storage/kv.ts', () => {
  it('returns default user preferences and persists valid updates', async () => {
    const env = {
      KV: createMemoryKv(),
      DEFAULT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    } as Env;

    const initial = await getUserPreferences(env, 1001);
    expect(initial.model).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(initial.mode).toBe('auto');

    const updated = await updateUserPreferences(env, 1001, {
      model: '@cf/meta/llama-3.2-3b-instruct',
      mode: 'fast',
    });
    expect(updated.model).toBe('@cf/meta/llama-3.2-3b-instruct');
    expect(updated.mode).toBe('fast');

    const reloaded = await getUserPreferences(env, 1001);
    expect(reloaded.model).toBe('@cf/meta/llama-3.2-3b-instruct');
    expect(reloaded.mode).toBe('fast');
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
    // Unauthorized user cannot read someone else's draft
    expect(await getDraft(env, draft.id, 999)).toBeNull();
    expect(await getDraft(env, 'invalid!id')).toBeNull();
  });
});
