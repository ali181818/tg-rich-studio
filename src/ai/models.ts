export interface AiModelConfig {
  /** Short callback-safe identifier (<= 16 chars) */
  key: string;
  /** Exact Cloudflare Workers AI model slug */
  id: string;
  /** Human-readable display name */
  name: string;
  /** Short badge for menus & UI */
  tier: 'Balanced' | 'Fast' | 'Multilingual' | 'Reasoning';
  /** Brief description for /model and Studio UI */
  description: string;
  /** Cloudflare Workers AI Neurons per 1,000,000 input tokens */
  neuronsPerMillionInput: number;
  /** Cloudflare Workers AI Neurons per 1,000,000 output tokens */
  neuronsPerMillionOutput: number;
  /** Recommended max output tokens for RichMessage generation */
  defaultMaxTokens: number;
  /** Whether this model may emit <think>...</think> reasoning tags */
  emitsThinkingTags?: boolean;
}

export const DEFAULT_MODEL_ID = '@cf/google/gemma-4-26b-a4b-it';

export const AI_MODELS: readonly AiModelConfig[] = [
  {
    key: 'gemma4',
    id: '@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B MoE',
    tier: 'Balanced',
    description: 'Default — Fast MoE speed, top intelligence & rich multilingual layout',
    neuronsPerMillionInput: 9_091,
    neuronsPerMillionOutput: 27_273,
    defaultMaxTokens: 4096,
    emitsThinkingTags: true,
  },
  {
    key: 'llama32',
    id: '@cf/meta/llama-3.2-3b-instruct',
    name: 'Llama 3.2 3B',
    tier: 'Fast',
    description: 'Ultra-fast & lightweight — minimal daily Neuron cost',
    neuronsPerMillionInput: 4_625,
    neuronsPerMillionOutput: 30_475,
    defaultMaxTokens: 2048,
  },
  {
    key: 'gemma3',
    id: '@cf/google/gemma-3-12b-it',
    name: 'Gemma 3 12B',
    tier: 'Multilingual',
    description: 'Strong RTL/Persian/Arabic & structured editorial formatting',
    neuronsPerMillionInput: 31_371,
    neuronsPerMillionOutput: 50_560,
    defaultMaxTokens: 3072,
  },
  {
    key: 'deepseek',
    id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    name: 'DeepSeek R1 32B',
    tier: 'Reasoning',
    description: 'Heavy reasoning for complex tables, specs & deep synthesis',
    neuronsPerMillionInput: 45_170,
    neuronsPerMillionOutput: 443_756,
    defaultMaxTokens: 4096,
    emitsThinkingTags: true,
  },
] as const;

export function getModelById(modelId?: string): AiModelConfig {
  if (modelId) {
    const found = AI_MODELS.find((m) => m.id === modelId);
    if (found) return found;
  }
  return AI_MODELS[0]!;
}

export function getModelByKey(key: string): AiModelConfig | undefined {
  return AI_MODELS.find((m) => m.key === key);
}

export function isSupportedModelId(modelId: string): boolean {
  return AI_MODELS.some((m) => m.id === modelId);
}

export function resolveDefaultModelId(envDefault?: string): string {
  if (envDefault && isSupportedModelId(envDefault.trim())) {
    return envDefault.trim();
  }
  return DEFAULT_MODEL_ID;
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
 * Calculates approximate Cloudflare Workers AI Neurons consumed for a request.
 */
export function calculateNeurons(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const model = getModelById(modelId);
  const inputNeurons = (Math.max(0, inputTokens) / 1_000_000) * model.neuronsPerMillionInput;
  const outputNeurons = (Math.max(0, outputTokens) / 1_000_000) * model.neuronsPerMillionOutput;
  // Round to 2 decimal places so even lightweight requests register visibly
  return Math.max(0.01, Math.round((inputNeurons + outputNeurons) * 100) / 100);
}
