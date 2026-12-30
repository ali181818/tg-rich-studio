import { describe, expect, it, vi } from 'vitest';
import {
  cleanModelOutput,
  extractNonStreamResponse,
  runSlowPath,
} from '../../../src/ai/slowPath';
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
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

const LIVE_CATALOG_RAW = [
  {
    id: 'm1',
    name: '@cf/google/gemma-4-26b-a4b-it',
    description: 'Gemma 4 26B MoE',
    task: { id: 't', name: 'Text Generation', description: '' },
    tags: [],
    properties: [
      {
        property_id: 'price',
        value: JSON.stringify([
          { price: 0.1, currency: 'USD', unit: 'per M input tokens' },
          { price: 0.3, currency: 'USD', unit: 'per M output tokens' },
        ]),
      },
    ],
  },
  {
    id: 'm2',
    name: '@cf/zai-org/glm-4.7-flash',
    description: 'Fast active text model',
    task: { id: 't', name: 'Text Generation', description: '' },
    tags: [],
    properties: [
      {
        property_id: 'price',
        value: JSON.stringify([
          { price: 0.06, currency: 'USD', unit: 'per M input tokens' },
          { price: 0.18, currency: 'USD', unit: 'per M output tokens' },
        ]),
      },
    ],
  },
];

describe('src/ai/slowPath.ts', () => {
  it('strips <think> and Gemma 4 thought tags and parses Responses/ChatCompletions schemas', () => {
    const raw =
      '<think>internal reasoning</think>\n<|thought|>gemma thought<|thought|>\n```html\n<html><body><h1>Report</h1><p>Clean</p></body></html>\n```';
    expect(cleanModelOutput(raw)).toBe('<h1>Report</h1><p>Clean</p>');

    expect(
      extractNonStreamResponse({
        result: {
          choices: [
            { message: { content: [{ type: 'text', text: '<p>Nested</p>' }] } },
          ],
        },
      }).text,
    ).toBe('<p>Nested</p>');

    expect(
      extractNonStreamResponse({
        output_text: '<h1>Responses API</h1>',
        usage: { input_tokens: 50, output_tokens: 20 },
      }),
    ).toMatchObject({
      text: '<h1>Responses API</h1>',
      promptTokens: 50,
      completionTokens: 20,
    });
  });

  it('runs Workers AI non-streaming, sanitizes output, detects RTL, and records Neurons', async () => {
    const kv = createMemoryKv();
    const run = vi.fn().mockResolvedValue({
      response: '<script>x()</script><h1>گزارش</h1><p>خلاصه جلسه امروز</p>',
      usage: { prompt_tokens: 400, completion_tokens: 150 },
    });

    const env = {
      AI: { run, models: vi.fn().mockResolvedValue(LIVE_CATALOG_RAW) } as unknown as Ai,
      KV: kv,
      DAILY_NEURON_LIMIT: '10000',
    } as Env;

    const result = await runSlowPath(env, 'جلسه امروز درباره انتشار نسخه جدید', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'structure',
    });

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.html).toBe('<h1>گزارش</h1><p>خلاصه جلسه امروز</p>');
    expect(result.isRtl).toBe(true);
    expect(result.inputTokens).toBe(400);
    expect(result.outputTokens).toBe(150);
    expect(result.neuronsConsumed).toBeGreaterThan(0);
    expect(result.quota.requests).toBe(1);
  });

  it('consumes SSE ReadableStream chunks and invokes onStreamChunk callback', async () => {
    const kv = createMemoryKv();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"response":"<h1>Live "}\n\n'));
        controller.enqueue(
          encoder.encode('data: {"response":"Stream</h1><p>Done</p>"}\n\n'),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const run = vi.fn().mockResolvedValue(stream);
    const onStreamChunk = vi.fn();
    const env = {
      AI: { run, models: vi.fn().mockResolvedValue(LIVE_CATALOG_RAW) } as unknown as Ai,
      KV: kv,
    } as Env;

    const res = await runSlowPath(env, 'raw text', {
      modelId: '@cf/zai-org/glm-4.7-flash',
      action: 'summarize_details',
      onStreamChunk,
    });

    expect(res.html).toBe('<h1>Live Stream</h1><p>Done</p>');
    expect(onStreamChunk).toHaveBeenCalled();
  });

  it('falls back to Fast Path markdown conversion if the model emits Markdown instead of HTML', async () => {
    const kv = createMemoryKv();
    const run = vi.fn().mockResolvedValue({
      response: '# Markdown Reply\n\n- **Item 1**\n- Item 2',
    });
    const env = {
      AI: { run, models: vi.fn().mockResolvedValue(LIVE_CATALOG_RAW) } as unknown as Ai,
      KV: kv,
    } as Env;

    const res = await runSlowPath(env, 'some text', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'fix_formatting',
    });

    expect(res.html).toContain('<h1>Markdown Reply</h1>');
    expect(res.html).toContain('<b>Item 1</b>');
  });

  it('dynamically fails over to another active Cloudflare catalog model on 5028 deprecation error', async () => {
    const kv = createMemoryKv();
    const modelsMock = vi.fn().mockResolvedValue(LIVE_CATALOG_RAW);
    const run = vi.fn().mockImplementation(async (modelId: string) => {
      if (modelId === '@cf/google/gemma-4-26b-a4b-it') {
        throw new Error('5028: model deprecated');
      }
      return { response: '<h1>Recovered</h1><p>Handled dynamically from live catalog.</p>' };
    });

    const env = {
      AI: { run, models: modelsMock } as unknown as Ai,
      KV: kv,
    } as Env;

    const res = await runSlowPath(env, 'raw unstructured text', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'structure',
    });

    expect(res.modelId).toBe('@cf/zai-org/glm-4.7-flash');
    expect(res.html).toContain('<h1>Recovered</h1>');
    expect(res.validation.warnings.length).toBeGreaterThan(0);
    // Forced a fresh catalog lookup when 5028 deprecation occurred
    expect(modelsMock).toHaveBeenCalledTimes(2);
  });

  it('preserves `this` binding on env.AI.run (private #options field safe in workerd)', async () => {
    class WorkerdLikeAi {
      #options: unknown = null;
      async models() {
        return LIVE_CATALOG_RAW;
      }
      async run(_model: string, input: Record<string, unknown>) {
        this.#options = input;
        return {
          response: `<h1>Bound</h1><p>${this.#options ? 'OK' : 'FAIL'}</p>`,
        };
      }
    }

    const kv = createMemoryKv();
    const env = {
      AI: new WorkerdLikeAi() as unknown as Ai,
      KV: kv,
    } as Env;

    const res = await runSlowPath(env, 'hello world', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'structure',
    });

    expect(res.html).toBe('<h1>Bound</h1><p>OK</p>');
  });
});
