import {
  detectRtl,
  parseMarkdownToRichMessage,
  sanitizeRichHtml,
  truncateRichHtmlToLimit,
  validateRichHtml,
} from '../parsers/fastPath';
import {
  getQuotaSnapshot,
  recordNeuronUsage,
  type QuotaSnapshot,
} from '../quota/neuronTracker';
import type { InputRichMessage } from '../telegram/types';
import type { AiAction, Env, RichValidationStats } from '../types';
import {
  estimateTokenCount,
  fetchAvailableModels,
  findModelById,
  type AiModelConfig,
} from './models';

export interface SlowPathOptions {
  modelId?: string;
  action?: AiAction;
  direction?: 'auto' | 'rtl' | 'ltr';
  /** Optional pre-fetched Cloudflare model catalog to avoid duplicate KV reads */
  models?: readonly AiModelConfig[];
  /** Optional callback receiving partial generated text during streaming (for sendRichMessageDraft) */
  onStreamChunk?: (partialText: string) => Promise<void> | void;
}

export interface SlowPathResult {
  richMessage: InputRichMessage;
  html: string;
  isRtl: boolean;
  modelId: string;
  modelName: string;
  inputTokens: number;
  outputTokens: number;
  neuronsConsumed: number;
  validation: RichValidationStats;
  quota: QuotaSnapshot;
}

const BASE_SYSTEM_PROMPT = `You are RichMessage Studio AI, an expert technical editor producing native Telegram Bot API 10.1+ RichMessage HTML.

STRICT OUTPUT RULES:
1. Output ONLY valid Telegram RichMessage HTML fragments — NO markdown code fences (\`\`\`html), NO preamble, NO explanation, NO wrapper <html>/<body> tags.
2. PRESERVE THE ORIGINAL LANGUAGE strictly (if the user writes in Persian/Farsi, Arabic, Russian, English, etc., write 100% in that exact language; NEVER translate).
3. PRESERVE ALL FACTS, NUMBERS, NAMES, AND MEANING faithfully — never invent facts.
4. Use ONLY these supported Telegram Bot API 10.1+ Rich HTML tags:
   - Headings: <h1>, <h2>, <h3>
   - Paragraphs & Breaks: <p>, <br/>, <hr/>
   - Inline styles: <b>, <i>, <u>, <s>, <code>, <a href="https://...">, <tg-spoiler>
   - Lists: <ul>, <ol>, <li>
   - Code blocks: <pre><code class="language-ts">...</code></pre>
   - Tables: <table bordered striped><thead><tr><th>...</th></tr></thead><tbody><tr><td>...</td></tr></tbody></table> (max 20 columns; cells contain inline text only, never nested <p>/<ul>/<table>)
   - Collapsible sections: <details><summary>Section Title</summary><p>...</p></details>
   - Callouts & Quotes: <aside><b>💡 Key Takeaway</b><br/>...</aside> or <blockquote>...<cite>Source</cite></blockquote>
   - Footer note: <footer>Short summary or metadata</footer>
5. Stay strictly under Telegram limits (max 32,768 chars, max 500 blocks, max 20 table columns, clean balanced tags).`;

const ACTION_INSTRUCTIONS: Record<AiAction, string> = {
  structure: `TASK: Transform the user's raw or unstructured text into a crisp, executive-ready Telegram RichMessage.
- Add a clear <h1> title and logical <h2> sections.
- Convert comparative facts, schedules, specs, or metrics into a clean <table bordered striped> when appropriate.
- Put secondary details, lengthy examples, or background context inside <details><summary>...</summary>...</details>.
- Highlight the most important takeaway in an <aside> callout block.`,

  table: `TASK: Extract the structured information, items, comparisons, or key-value attributes from the user's text into a clear, well-organized <table bordered striped>.
- Add a concise <h2> heading above the table and a brief 1-sentence intro <p> if helpful.
- Keep columns concise (<= 6 columns whenever possible, never > 20) and ensure cells contain only inline formatting.
- Put any extra notes or caveats below the table in a <details><summary>Notes</summary>...</details> or <footer>.`,

  summarize_details: `TASK: Produce a sharp executive summary with interactive collapsible sections.
- Start with a concise <h1> heading and a 2-3 sentence <aside> executive takeaway (or bullet list of top highlights).
- Organize supporting topics into 2-5 <details><summary>Topic Title</summary>...</details> collapsible drawers so the reader can expand only what they need.
- Preserve all crucial metrics, dates, and decisions.`,

  fix_formatting: `TASK: Clean up, repair, and polish the formatting of the user's Markdown or HTML into flawless Telegram Bot API 10.1+ RichMessage HTML.
- Fix broken tables, misaligned lists, unclosed tags, inconsistent headings, and messy whitespace.
- Keep the author's wording, tone, structure, and language completely intact — only elevate clarity and formatting validity.`,
};

function buildMessages(userText: string, action: AiAction) {
  return [
    {
      role: 'system' as const,
      content: `${BASE_SYSTEM_PROMPT}\n\n${ACTION_INSTRUCTIONS[action]}`,
    },
    {
      role: 'user' as const,
      content: userText,
    },
  ];
}

/**
 * Strips model reasoning tags (`<think>...</think>`, Gemma 4 `<|thought|>...<|thought|>`
 * and `<|channel>thought...<channel|>`) plus accidental markdown code fences.
 */
export function cleanModelOutput(raw: string): string {
  let text = raw.trim();

  // Remove DeepSeek / generic <think>...</think> blocks
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (/^<think>/i.test(text) && !/<\/think>/i.test(text)) {
    text = text.replace(/^<think>[\s\S]*/i, '').trim();
  }

  // Remove Gemma 4 native thought blocks
  text = text.replace(/<\|thought\|>[\s\S]*?<\|thought\|>/gi, '').trim();
  text = text.replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, '').trim();
  text = text.replace(/^<\|thought\|>[\s\S]*/i, '').trim();

  // Unwrap outer markdown code fences like ```html ... ``` or ``` ... ```
  const fenceMatch = text.match(
    /^```(?:html|xml|markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i,
  );
  if (fenceMatch) {
    text = fenceMatch[1]!.trim();
  }

  // Strip stray outer <html> / <body> tags if model emitted a full document
  text = text
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
    .trim();

  return text;
}

interface ExtractedAiResponse {
  text: string;
  promptTokens?: number;
  completionTokens?: number;
  actualNeurons?: number;
}

function extractTextFromContentField(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === 'string') return rec.text;
          if (typeof rec.content === 'string') return rec.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * Parses Cloudflare Workers AI responses across native (`{ response, usage }`),
 * Responses API (`{ output_text, output }`), wrapped (`{ result: { response | choices } }`),
 * and OpenAI-compatible (`{ choices: [{ message: { content } }], usage }`) schemas.
 */
export function extractNonStreamResponse(raw: unknown): ExtractedAiResponse {
  if (typeof raw === 'string') {
    return { text: raw };
  }
  if (!raw || typeof raw !== 'object') {
    return { text: '' };
  }

  const obj = raw as Record<string, unknown>;

  // Handle wrapped `{ result: { ... } }` envelopes recursively
  if (obj.result && typeof obj.result === 'object' && !Array.isArray(obj.result)) {
    const inner = extractNonStreamResponse(obj.result);
    if (inner.text) return inner;
  }

  let text = '';

  if (typeof obj.response === 'string') {
    text = obj.response;
  } else if (typeof obj.output_text === 'string' && obj.output_text) {
    text = obj.output_text;
  } else if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown>;
    const message = first?.message as Record<string, unknown> | undefined;
    const msgContent = extractTextFromContentField(message?.content);
    if (msgContent) {
      text = msgContent;
    } else if (typeof first?.text === 'string') {
      text = first.text;
    } else if (typeof first?.delta === 'object' && first.delta) {
      const delta = first.delta as Record<string, unknown>;
      text = extractTextFromContentField(delta.content);
    }
  } else if (Array.isArray(obj.output)) {
    // OpenAI Responses API output array (`gpt-oss-*` models)
    text = obj.output
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const rec = item as Record<string, unknown>;
        return extractTextFromContentField(rec.content);
      })
      .join('');
  } else if (typeof obj.result === 'string') {
    text = obj.result;
  } else if (typeof obj.text === 'string') {
    text = obj.text;
  }

  const usage = obj.usage as Record<string, unknown> | undefined;
  const promptTokens =
    typeof usage?.prompt_tokens === 'number'
      ? usage.prompt_tokens
      : typeof usage?.input_tokens === 'number'
        ? usage.input_tokens
        : undefined;
  const completionTokens =
    typeof usage?.completion_tokens === 'number'
      ? usage.completion_tokens
      : typeof usage?.output_tokens === 'number'
        ? usage.output_tokens
        : undefined;
  const actualNeurons =
    typeof usage?.neurons === 'number' ? usage.neurons : undefined;

  return { text, promptTokens, completionTokens, actualNeurons };
}

/**
 * Consumes a Cloudflare Workers AI Server-Sent Events (SSE) ReadableStream,
 * forwarding throttled partial text snapshots to `onStreamChunk` for live Telegram drafts.
 */
async function consumeWorkersAiStream(
  stream: ReadableStream<Uint8Array>,
  onStreamChunk?: (partialText: string) => Promise<void> | void,
): Promise<ExtractedAiResponse> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();

  let rawBuffer = '';
  let sseBuffer = '';
  let accumulated = '';
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let actualNeurons: number | undefined;
  let lastEmitAt = 0;

  const maybeEmit = async (force = false) => {
    if (!onStreamChunk) return;
    const now = Date.now();
    if (!force && now - lastEmitAt < 650) return;
    const cleaned = cleanModelOutput(accumulated);
    if (!cleaned) return;
    lastEmitAt = now;
    try {
      await onStreamChunk(cleaned);
    } catch {
      // Never abort AI stream on draft delivery error
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      const chunkStr = decoder.decode(value, { stream: true });
      rawBuffer += chunkStr;
      sseBuffer += chunkStr;
      const lines = sseBuffer.split('\n');
      sseBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;

        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (typeof parsed.response === 'string') {
            accumulated += parsed.response;
          } else if (Array.isArray(parsed.choices) && parsed.choices.length > 0) {
            const first = parsed.choices[0] as Record<string, unknown>;
            const delta = first?.delta as Record<string, unknown> | undefined;
            const deltaText = extractTextFromContentField(delta?.content);
            if (deltaText) {
              accumulated += deltaText;
            } else if (typeof first?.text === 'string') {
              accumulated += first.text;
            } else {
              const message = first?.message as Record<string, unknown> | undefined;
              const msgText = extractTextFromContentField(message?.content);
              if (msgText) accumulated += msgText;
            }
          } else if (typeof parsed.text === 'string') {
            accumulated += parsed.text;
          }

          const usage = parsed.usage as Record<string, unknown> | undefined;
          if (typeof usage?.prompt_tokens === 'number') {
            promptTokens = usage.prompt_tokens;
          }
          if (typeof usage?.completion_tokens === 'number') {
            completionTokens = usage.completion_tokens;
          }
          if (typeof usage?.neurons === 'number') {
            actualNeurons = usage.neurons;
          }
        } catch {
          // Ignore malformed partial SSE frames
        }
      }

      await maybeEmit(false);
    }
  } finally {
    reader.releaseLock();
  }

  // Fallback if the ReadableStream delivered a single non-SSE JSON object
  if (!accumulated.trim() && rawBuffer.trim().startsWith('{')) {
    try {
      return extractNonStreamResponse(JSON.parse(rawBuffer.trim()));
    } catch {
      // Fall through with empty text so caller retries non-streaming
    }
  }

  return { text: accumulated, promptTokens, completionTokens, actualNeurons };
}

async function callWorkersAi(
  ai: Ai,
  modelId: string,
  inputs: Record<string, unknown>,
): Promise<unknown> {
  // Always invoke `.run()` as a bound method on `env.AI` — detaching `env.AI.run`
  // loses `this` and triggers `Cannot set properties of undefined (setting '#options')` in workerd.
  return (
    ai as unknown as {
      run(model: string, input: Record<string, unknown>): Promise<unknown>;
    }
  ).run(modelId, inputs);
}

async function invokeModelOnce(
  env: Env,
  modelId: string,
  messages: ReturnType<typeof buildMessages>,
  options: {
    maxTokens: number;
    temperature: number;
    stream: boolean;
    onStreamChunk?: (partialText: string) => Promise<void> | void;
  },
): Promise<ExtractedAiResponse> {
  const rawResult = await callWorkersAi(env.AI, modelId, {
    messages,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    ...(options.stream ? { stream: true } : {}),
  });

  if (rawResult instanceof ReadableStream) {
    return consumeWorkersAiStream(rawResult, options.onStreamChunk);
  }
  return extractNonStreamResponse(rawResult);
}

function isDeprecationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b5028\b|deprecated|410\s*gone/i.test(msg);
}

/**
 * Slow Path Entry Point:
 * Dynamically fetches active non-deprecated models & pricing from Cloudflare,
 * runs the user's selected model with resilient retries, and fails over dynamically
 * to another active model from Cloudflare's live catalog (never a hardcoded deprecated ID).
 */
export async function runSlowPath(
  env: Env,
  inputText: string,
  options: SlowPathOptions,
): Promise<SlowPathResult> {
  let activeCatalog: readonly AiModelConfig[] =
    options.models && options.models.length > 0
      ? options.models
      : (await fetchAvailableModels(env)).models;

  const primaryModel = findModelById(activeCatalog, options.modelId);
  const action: AiAction = options.action ?? 'structure';
  const messages = buildMessages(inputText, action);
  const temperature = action === 'fix_formatting' ? 0.15 : 0.35;
  const shouldStream = typeof options.onStreamChunk === 'function';
  const warnings: string[] = [];

  let activeModel = primaryModel;
  let extracted: ExtractedAiResponse = { text: '' };
  let lastError: unknown = null;

  // Stage 1: Primary model (with stream when requested)
  try {
    extracted = await invokeModelOnce(env, primaryModel.id, messages, {
      maxTokens: primaryModel.defaultMaxTokens,
      temperature,
      stream: shouldStream,
      onStreamChunk: options.onStreamChunk,
    });
  } catch (err) {
    lastError = err;
  }

  // Stage 2: If streaming threw (non-deprecation) OR yielded empty text, retry primary non-streaming
  if (
    shouldStream &&
    !cleanModelOutput(extracted.text) &&
    !isDeprecationError(lastError)
  ) {
    try {
      extracted = await invokeModelOnce(env, primaryModel.id, messages, {
        maxTokens: primaryModel.defaultMaxTokens,
        temperature,
        stream: false,
      });
      lastError = null;
    } catch (err) {
      lastError = err;
    }
  }

  // Stage 3: If primary threw a non-deprecation error (e.g. parameter mismatch), retry minimal `{ messages }`
  if (
    lastError &&
    !isDeprecationError(lastError) &&
    !cleanModelOutput(extracted.text)
  ) {
    try {
      const rawMinimal = await callWorkersAi(env.AI, primaryModel.id, {
        messages,
      });
      extracted = extractNonStreamResponse(rawMinimal);
      if (cleanModelOutput(extracted.text)) {
        lastError = null;
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Stage 4: Dynamic failover using Cloudflare's live non-deprecated catalog
  if (!cleanModelOutput(extracted.text)) {
    if (isDeprecationError(lastError)) {
      // Force-refresh catalog from Cloudflare so retired models are purged from KV immediately
      activeCatalog = (await fetchAvailableModels(env, { forceRefresh: true }))
        .models;
    }

    const candidates = activeCatalog.filter((m) => m.id !== primaryModel.id);
    for (const candidate of candidates.slice(0, 2)) {
      try {
        const fbExtracted = await invokeModelOnce(env, candidate.id, messages, {
          maxTokens: candidate.defaultMaxTokens,
          temperature,
          stream: false,
        });
        if (cleanModelOutput(fbExtracted.text)) {
          extracted = fbExtracted;
          activeModel = candidate;
          lastError = null;
          warnings.push(
            `${primaryModel.name} was unavailable; automatically completed with ${candidate.name}.`,
          );
          break;
        }
      } catch (err) {
        lastError = lastError ?? err;
      }
    }
  }

  const cleanedOutput = cleanModelOutput(extracted.text);
  if (!cleanedOutput) {
    if (lastError instanceof Error) {
      throw lastError;
    }
    throw new Error(
      `Workers AI (${primaryModel.name}) returned an empty response.`,
    );
  }

  const systemPlusInput = `${messages[0]!.content}\n${inputText}`;
  const inputTokens =
    extracted.promptTokens ?? estimateTokenCount(systemPlusInput);
  const outputTokens =
    extracted.completionTokens ?? estimateTokenCount(extracted.text);

  const { neuronsConsumed } = await recordNeuronUsage(env, {
    modelId: activeModel.id,
    modelRates: activeModel,
    inputTokens,
    outputTokens,
    actualNeurons: extracted.actualNeurons,
  });

  // If the LLM returned Markdown instead of HTML, seamlessly pass through Fast Path parser
  const looksHtml = /<(h[1-6]|p|table|details|blockquote|aside|ul|ol|pre)\b/i.test(
    cleanedOutput,
  );

  const finalHtml = looksHtml
    ? truncateRichHtmlToLimit(sanitizeRichHtml(cleanedOutput))
    : parseMarkdownToRichMessage(cleanedOutput, {
        direction: options.direction,
      }).html;

  const direction = options.direction ?? 'auto';
  const isRtl =
    direction === 'rtl'
      ? true
      : direction === 'ltr'
        ? false
        : detectRtl(finalHtml || inputText);

  const validation = validateRichHtml(finalHtml, warnings);
  const quota = await getQuotaSnapshot(env);

  const richMessage: InputRichMessage = {
    html: finalHtml,
    ...(isRtl ? { is_rtl: true } : {}),
  };

  return {
    richMessage,
    html: finalHtml,
    isRtl,
    modelId: activeModel.id,
    modelName: activeModel.name,
    inputTokens,
    outputTokens,
    neuronsConsumed,
    validation,
    quota,
  };
}
