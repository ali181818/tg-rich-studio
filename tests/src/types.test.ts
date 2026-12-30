import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  AiAction,
  AppVariables,
  DraftRecord,
  Env,
  ProcessingMode,
  RichValidationStats,
  SecretBinding,
  UserPreferences,
  WebAppUser,
} from '../../src/types';

describe('src/types.ts', () => {
  it('re-exports shared domain types and defines Cloudflare Worker Env bindings', () => {
    expectTypeOf<Env['BOT_TOKEN']>().toEqualTypeOf<SecretBinding | undefined>();
    expectTypeOf<Env['ALLOWED_CHAT_IDS']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AppVariables['telegramUser']>().toEqualTypeOf<WebAppUser>();

    const prefs: UserPreferences = {
      model: '@cf/google/gemma-4-26b-a4b-it',
      mode: 'auto',
      updatedAt: '2026-12-30T00:00:00.000Z',
    };
    const draft: DraftRecord = {
      id: 'abc12345',
      userId: 123,
      sourceText: '# Hi',
      richHtml: '<h1>Hi</h1>',
      isRtl: false,
      path: 'fast',
      createdAt: '2026-12-30T00:00:00.000Z',
    };
    const action: AiAction = 'structure';
    const mode: ProcessingMode = 'fast';
    const stats: RichValidationStats = {
      valid: true,
      charCount: 11,
      maxChars: 32768,
      blockCount: 1,
      maxBlocks: 500,
      maxTableColumns: 0,
      maxAllowedTableColumns: 20,
      maxNestingDepth: 1,
      maxAllowedNestingDepth: 16,
      warnings: [],
      errors: [],
    };

    expect(prefs.mode).toBe('auto');
    expect(draft.path).toBe('fast');
    expect(action).toBe('structure');
    expect(mode).toBe('fast');
    expect(stats.valid).toBe(true);
  });
});
