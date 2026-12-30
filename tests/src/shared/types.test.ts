import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  AiAction,
  DraftRecord,
  ProcessingMode,
  RichValidationStats,
  UserPreferences,
  WebAppUser,
} from '../../../src/shared/types';

describe('src/shared/types.ts', () => {
  it('defines valid ProcessingMode, AiAction, and shared model interfaces', () => {
    expectTypeOf<ProcessingMode>().toEqualTypeOf<'auto' | 'fast' | 'slow'>();
    expectTypeOf<AiAction>().toEqualTypeOf<
      'structure' | 'table' | 'summarize_details' | 'fix_formatting'
    >();

    const user: WebAppUser = { id: 42, first_name: 'Ada', username: 'ada' };
    const prefs: UserPreferences = {
      model: '@cf/google/gemma-4-26b-a4b-it',
      mode: 'slow',
      updatedAt: '2026-12-30T00:00:00.000Z',
    };
    const draft: DraftRecord = {
      id: 'draft01',
      userId: user.id,
      sourceText: 'hello',
      richHtml: '<p>hello</p>',
      isRtl: false,
      path: 'slow',
      model: prefs.model,
      createdAt: '2026-12-30T00:00:00.000Z',
    };
    const stats: RichValidationStats = {
      valid: true,
      charCount: 12,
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

    expect(user.id).toBe(42);
    expect(draft.model).toBe(prefs.model);
    expect(stats.maxChars).toBe(32768);
  });
});
