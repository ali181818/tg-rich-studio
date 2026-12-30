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

describe('src/ai/slowPath.ts', () => {
  it('strips <think> and Gemma 4 thought tags, markdown code fences, and document wrappers', () => {
    const raw =
      '<think>internal reasoning</think>\n<|thought|>gemma thought<|thought|>\n```html\n<html><body><h1>Report</h1><p>Clean</p></body></html>\n```';
    expect(cleanModelOutput(raw)).toBe('<h1>Report</h1><p>Clean</p>');

    expect(
      extractNonStreamResponse({
        result: {
          choices: [{ message: { content: [{ type: 'text', text: '<p>Nested</p>' }] } }],
        },
      }).text,
    ).toBe('<p>Nested</p>');
  });

  it('runs Workers AI non-streaming, sanitizes output, detects RTL, and records Neurons', async () => {
    const kv = createMemoryKv();
    const run = vi.fn().mockResolvedValue({
      response: '<script>x()</script><h1>گزارش</h1><p>خلاصه جلسه امروز</p>',
      usage: { prompt_tokens: 400, completion_tokens: 150 },
    });

    const env = {
      AI: { run } as unknown as Ai,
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
        controller.enqueue(
          encoder.encode('data: {"response":"<h1>Live "}\n\n'),
        );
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
      AI: { run } as unknown as Ai,
      KV: kv,
    } as Env;

    const res = await runSlowPath(env, 'raw text', {
      modelId: '@cf/meta/llama-3.2-3b-instruct',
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
    const env = { AI: { run } as unknown as Ai, KV: kv } as Env;

    const res = await runSlowPath(env, 'some text', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'fix_formatting',
    });

    expect(res.html).toContain('<h1>Markdown Reply</h1>');
    expect(res.html).toContain('<b>Item 1</b>');
  });

  it('retries non-streaming and fails over to Llama 3.2 3B if primary model fails or returns empty', async () => {
    const kv = createMemoryKv();
    const run = vi.fn().mockImplementation(async (modelId: string) => {
      if (modelId === '@cf/google/gemma-4-26b-a4b-it') {
        return { choices: [{ message: { content: '' } }] };
      }
      return { response: '<h1>Recovered</h1><p>Handled by fallback model.</p>' };
    });

    const env = { AI: { run } as unknown as Ai, KV: kv } as Env;
    const res = await runSlowPath(env, 'raw unstructured text', {
      modelId: '@cf/google/gemma-4-26b-a4b-it',
      action: 'structure',
    });

    expect(res.modelId).toBe('@cf/meta/llama-3.2-3b-instruct');
    expect(res.html).toContain('<h1>Recovered</h1>');
    expect(res.validation.warnings.length).toBeGreaterThan(0);
  });

  it('preserves `this` binding on env.AI.run (private #options field safe in workerd)', async () => {
    class WorkerdLikeAi {
      #options: unknown = null;
      async run(_model: string, input: Record<string, unknown>) {
        // Throws `Cannot set properties of undefined (setting '#options')` if unbound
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
