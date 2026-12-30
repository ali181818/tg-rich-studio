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
import { estimateTokenCount, getModelById } from './models';

export interface SlowPathOptions {
  modelId: string;
  action?: AiAction;
  direction?: 'auto' | 'rtl' | 'ltr';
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

const BASE_SYSTEM_PROMPT = `You are RichMessage Studio AI, an expert technical editor and information designer producing native Telegram Bot API 10.1+ RichMessage HTML.

STRICT OUTPUT RULES:
1. Output ONLY valid Telegram RichMessage HTML fragments — NO markdown code fences (\`\`\`html), NO preamble, NO explanation, NO wrapper <html>/<body> tags.
2. PRESERVE THE ORIGINAL LANGUAGE strictly (if the user writes in Persian/Farsi, Arabic, Russian, English, etc., write 100% in that exact language; NEVER translate).
3. PRESERVE ALL FACTS, NUMBERS, NAMES, AND MEANING faithfully — never invent facts.
4. Use ONLY these supported Telegram Bot API 10.1+ Rich HTML tags:
   - Headings: <h1>, <h2>, <h3> (clear hierarchy; keep headings concise)
   - Paragraphs & Breaks: <p>, <br/>, <hr/>
   - Inline styles: <b>, <i>, <u>, <s>, <code>, <a href="https://...">, <tg-spoiler>
   - Lists: <ul>, <ol>, <li>
   - Code blocks: <pre><code class="language-ts">...</code></pre> (escape <, >, & inside code)
   - Tables: <table bordered striped><thead><tr><th>...</th></tr></thead><tbody><tr><td>...</td></tr></tbody></table>
     * Maximum 20 columns.
     * Table cells (<th> and <td>) may ONLY contain inline text/formatting (<b>, <i>, <code>), NEVER nested <p>/<ul>/<table>.
   - Collapsible sections: <details><summary>Section Title</summary><p>...</p></details> (ideal for long explanations, FAQs, logs, or secondary details)
   - Callouts & Quotes: <aside><b>💡 Key Takeaway</b><br/>...</aside> or <blockquote>...<cite>Source</cite></blockquote>
   - Footer note: <footer>Short summary or metadata</footer>
5. Stay strictly under Telegram's limits: max 32,768 characters, max 500 blocks, max 20 table columns, clean balanced tags.
6. Avoid excessive emoji clutter; use subtle, purposeful typography and visual hierarchy.`;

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
 * Strips model reasoning tags (`<think>...</think>`) and accidental code fences
 * returned by LLMs like DeepSeek R1 or Gemma 4 thinking mode.
 */
export function cleanModelOutput(raw: string): string {
  let text = raw.trim();

  // Remove complete <think>...</think> blocks
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // Remove unclosed leading <think> if model hit max_tokens mid-thought
  if (/^<think>/i.test(text) && !/<\/think>/i.test(text)) {
    text = text.replace(/^<think>[\s\S]*/i, '').trim();
  }

  // Unwrap outer markdown code fences like ```html ... ``` or ``` ... ```
  const fenceMatch = text.match(/^```(?:html|xml|markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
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

/**
 * Parses Cloudflare Workers AI responses across both standard (`{ response, usage }`)
 * and OpenAI-compatible (`{ choices: [{ message: { content } }], usage }`) schemas.
 */
function extractNonStreamResponse(raw: unknown): ExtractedAiResponse {
  if (typeof raw === 'string') {
    return { text: raw };
  }
  if (!raw || typeof raw !== 'object') {
    return { text: '' };
  }

  const obj = raw as Record<string, unknown>;
  let text = '';

  if (typeof obj.response === 'string') {
    text = obj.response;
  } else if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown>;
    const message = first?.message as Record<string, unknown> | undefined;
    if (typeof message?.content === 'string') {
      text = message.content;
    } else if (typeof first?.text === 'string') {
      text = first.text;
    }
  } else if (typeof obj.result === 'string') {
    text = obj.result;
  }

  const usage = obj.usage as Record<string, unknown> | undefined;
  const promptTokens =
    typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : undefined;
  const completionTokens =
    typeof usage?.completion_tokens === 'number'
      ? usage.completion_tokens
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

      sseBuffer += decoder.decode(value, { stream: true });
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
            if (typeof delta?.content === 'string') {
              accumulated += delta.content;
            }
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

  return { text: accumulated, promptTokens, completionTokens, actualNeurons };
}

/**
 * Slow Path Entry Point:
 * Invokes Cloudflare Workers AI (`env.AI`) with the user's selected model to structure,
 * tabulate, summarize, or repair text into native Telegram Bot API 10.1+ RichMessage HTML,
 * records daily Neuron usage in KV, and enforces strict sanitization & validation.
 */
export async function runSlowPath(
  env: Env,
  inputText: string,
  options: SlowPathOptions,
): Promise<SlowPathResult> {
  const model = getModelById(options.modelId);
  const action: AiAction = options.action ?? 'structure';
  const messages = buildMessages(inputText, action);

  const shouldStream = typeof options.onStreamChunk === 'function';

  let extracted: ExtractedAiResponse;

  try {
    const aiInput: Record<string, unknown> = {
      messages,
      max_tokens: model.defaultMaxTokens,
      temperature: action === 'fix_formatting' ? 0.15 : 0.35,
      ...(shouldStream ? { stream: true } : {}),
    };

    const rawResult = await (
      env.AI.run as (
        model: string,
        inputs: Record<string, unknown>,
      ) => Promise<unknown>
    )(model.id, aiInput);

    if (rawResult instanceof ReadableStream) {
      extracted = await consumeWorkersAiStream(rawResult, options.onStreamChunk);
    } else {
      extracted = extractNonStreamResponse(rawResult);
    }
  } catch (err) {
    // If streaming failed on a particular model runtime, retry once non-streaming
    if (shouldStream) {
      const retryResult = await (
        env.AI.run as (
          model: string,
          inputs: Record<string, unknown>,
        ) => Promise<unknown>
      )(model.id, {
        messages,
        max_tokens: model.defaultMaxTokens,
        temperature: action === 'fix_formatting' ? 0.15 : 0.35,
      });
      extracted = extractNonStreamResponse(retryResult);
    } else {
      throw err;
    }
  }

  const systemPlusInput = `${messages[0]!.content}\n${inputText}`;
  const inputTokens =
    extracted.promptTokens ?? estimateTokenCount(systemPlusInput);
  const outputTokens =
    extracted.completionTokens ?? estimateTokenCount(extracted.text);

  const { neuronsConsumed } = await recordNeuronUsage(env, {
    modelId: model.id,
    inputTokens,
    outputTokens,
    actualNeurons: extracted.actualNeurons,
  });

  const cleanedOutput = cleanModelOutput(extracted.text);

  // If the LLM returned Markdown instead of HTML (or empty), seamlessly pass through Fast Path parser
  const looksHtml = /<(h[1-6]|p|table|details|blockquote|aside|ul|ol|pre)\b/i.test(
    cleanedOutput,
  );

  let finalHtml: string;
  const warnings: string[] = [];

  if (!cleanedOutput) {
    warnings.push('AI returned empty output; fell back to deterministic parser.');
    finalHtml = parseMarkdownToRichMessage(inputText, {
      direction: options.direction,
    }).html;
  } else if (looksHtml) {
    finalHtml = truncateRichHtmlToLimit(sanitizeRichHtml(cleanedOutput));
  } else {
    finalHtml = parseMarkdownToRichMessage(cleanedOutput, {
      direction: options.direction,
    }).html;
  }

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
    modelId: model.id,
    modelName: model.name,
    inputTokens,
    outputTokens,
    neuronsConsumed,
    validation,
    quota,
  };
}
