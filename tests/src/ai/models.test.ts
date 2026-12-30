import { describe, expect, it } from 'vitest';
import {
  AI_MODELS,
  DEFAULT_MODEL_ID,
  calculateNeurons,
  estimateTokenCount,
  getModelById,
  getModelByKey,
  isSupportedModelId,
  resolveDefaultModelId,
} from '../../../src/ai/models';

describe('src/ai/models.ts', () => {
  it('registers Gemma 4 26B MoE as the default model along with Fast, Multilingual, and Reasoning tiers', () => {
    expect(DEFAULT_MODEL_ID).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(AI_MODELS.length).toBe(4);
    expect(getModelById().id).toBe(DEFAULT_MODEL_ID);
    expect(getModelByKey('llama32')?.id).toBe('@cf/meta/llama-3.2-3b-instruct');
    expect(getModelByKey('unknown')).toBeUndefined();
    expect(isSupportedModelId('@cf/deepseek-ai/deepseek-r1-distill-qwen-32b')).toBe(true);
    expect(isSupportedModelId('@cf/nonexistent/model')).toBe(false);
    expect(resolveDefaultModelId('@cf/meta/llama-3.2-3b-instruct')).toBe(
      '@cf/meta/llama-3.2-3b-instruct',
    );
    expect(resolveDefaultModelId('@cf/invalid')).toBe(DEFAULT_MODEL_ID);
  });

  it('estimates tokens across ASCII, Persian/Arabic, and CJK scripts', () => {
    expect(estimateTokenCount('')).toBe(0);
    expect(estimateTokenCount('Hello world from Workers')).toBeGreaterThan(0);
    const persianTokens = estimateTokenCount('سلام دنیا این یک پیام فارسی است');
    const asciiTokens = estimateTokenCount('a'.repeat(30));
    expect(persianTokens).toBeGreaterThan(asciiTokens);
  });

  it('calculates per-model Neurons accurately', () => {
    const gemma = calculateNeurons('@cf/google/gemma-4-26b-a4b-it', 100_000, 50_000);
    const deepseek = calculateNeurons(
      '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
      100_000,
      50_000,
    );
    expect(gemma).toBeCloseTo(2272.75, 1);
    expect(deepseek).toBeGreaterThan(gemma * 5);
  });
});
