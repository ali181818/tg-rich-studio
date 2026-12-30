import {
  fetchAvailableModels,
  findModelById,
  formatModelDisplayName,
  type AiModelConfig,
} from '../ai/models';
import { isPublicMode } from '../middleware/auth';
import { escapeHtml } from '../parsers/fastPath';
import {
  formatQuotaSummaryLine,
  getQuotaSnapshot,
  renderQuotaBar,
} from '../quota/neuronTracker';
import { getUserPreferences } from '../storage/kv';
import { getBootstrapState, getCachedBotUsername } from '../telegram/bootstrap';
import type { TelegramClient } from '../telegram/client';
import type { Env, ProcessingMode } from '../types';
import {
  buildFastGuideKeyboard,
  buildModeKeyboard,
  buildModelKeyboard,
  buildQuotaKeyboard,
  buildStartKeyboard,
  resolveWebAppUrl,
} from './keyboards';

const MODE_LABELS: Record<ProcessingMode, string> = {
  auto: '🔀 Auto (Markdown → Fast Path, Plain Text → AI Slow Path)',
  fast: '⚡ Always Fast Path (Deterministic, 0 Neurons)',
  slow: '🤖 Always Slow Path (Workers AI Structuring)',
};

export async function buildStartRichHtml(
  env: Env,
  userId: number,
): Promise<string> {
  const [catalog, quota, cachedUsername] = await Promise.all([
    fetchAvailableModels(env),
    getQuotaSnapshot(env),
    getCachedBotUsername(env.KV),
  ]);
  const prefs = await getUserPreferences(env, userId, catalog.models);
  const model = findModelById(catalog.models, prefs.model);
  const rawUsername = env.BOT_USERNAME?.trim() || cachedUsername || '';
  const botHandle = rawUsername
    ? `@${rawUsername.replace(/^@/, '')}`
    : '@this_bot';

  return [
    '<h1>✨ RichMessage Studio</h1>',
    '<p>Send any <b>Markdown</b>, <b>plain text</b>, or <code>.md</code> file and I will convert it into a native Telegram <b>RichMessage</b> (Bot API 10.1+).</p>',
    '<table bordered striped>',
    '<thead><tr><th>Pipeline</th><th>How It Works</th><th>Cost</th></tr></thead>',
    '<tbody>',
    '<tr><td><b>⚡ Fast Path</b></td><td>Instant Markdown parser (tables, callouts, code, RTL/LTR)</td><td><code>0 Neurons</code></td></tr>',
    '<tr><td><b>🤖 Slow Path</b></td><td>Workers AI structures raw text with headings, tables &amp; collapsible sections</td><td>Workers AI Neurons</td></tr>',
    '</tbody>',
    '</table>',
    `<aside><b>⚙️ Active Setup</b><br/>Mode: <b>${escapeHtml(MODE_LABELS[prefs.mode])}</b><br/>Model: <b>${escapeHtml(model.name)}</b> (<code>${escapeHtml(model.id)}</code>)<br/>${escapeHtml(formatQuotaSummaryLine(quota))}</aside>`,
    '<details><summary>Commands &amp; Quick Tips</summary>',
    '<ul>',
    '<li><code>/fastguide</code> — Complete Fast Path Markdown &amp; syntax guide</li>',
    '<li><code>/mode</code> — Switch between Auto, Fast Path, and Slow Path</li>',
    '<li><code>/model</code> — Switch Cloudflare Workers AI model</li>',
    '<li><code>/quota</code> or <code>/status</code> — View daily Neuron usage &amp; reset timer</li>',
    '<li><code>/fast &lt;markdown&gt;</code> — Force instant 0-Neuron conversion</li>',
    '<li><code>/slow &lt;text&gt;</code> — Force AI structuring for one message</li>',
    `<li><b>Inline Mode:</b> Type <code>${escapeHtml(botHandle)} # Title</code> in any chat!</li>`,
    '</ul>',
    '</details>',
    `<footer>Quota resets daily at 00:00 UTC (in ${escapeHtml(quota.resetIn)})</footer>`,
  ].join('\n');
}

export async function buildModeRichHtml(
  env: Env,
  userId: number,
): Promise<{ html: string; mode: ProcessingMode }> {
  const prefs = await getUserPreferences(env, userId);

  const html = [
    '<h2>⚙️ Processing Mode</h2>',
    `<p>Current default: <b>${escapeHtml(MODE_LABELS[prefs.mode])}</b></p>`,
    '<ul>',
    '<li><b>Auto:</b> Detects Markdown syntax automatically and uses Fast Path (0 Neurons); plain prose uses AI Slow Path.</li>',
    '<li><b>Always Fast Path:</b> Deterministic Markdown parser only — zero AI latency and zero Neuron usage.</li>',
    '<li><b>Always Slow Path:</b> Enhances every message with Cloudflare Workers AI structuring.</li>',
    '</ul>',
    '<footer>Tap a button below to switch your default mode.</footer>',
  ].join('\n');

  return { html, mode: prefs.mode };
}

export async function buildModelRichHtml(
  env: Env,
  userId: number,
  bypassCache = false,
): Promise<{
  html: string;
  activeModelId: string;
  models: AiModelConfig[];
}> {
  const [catalog, quota] = await Promise.all([
    fetchAvailableModels(env, { forceRefresh: bypassCache }),
    getQuotaSnapshot(env, { bypassAnalyticsCache: bypassCache }),
  ]);
  const prefs = await getUserPreferences(env, userId, catalog.models);

  const visibleModels = catalog.models.slice(0, 8);
  const rows = visibleModels
    .map((m) => {
      const isActive = m.id === prefs.model;
      const label = isActive
        ? `<b>✅ ${escapeHtml(m.name)}</b>`
        : escapeHtml(m.name);
      const rate = `${Math.round(m.neuronsPerMillionInput / 1000)}k / ${Math.round(m.neuronsPerMillionOutput / 1000)}k`;
      const ctx = m.contextWindow
        ? `${Math.round(m.contextWindow / 1000)}k`
        : '—';
      return `<tr><td>${label}</td><td>${escapeHtml(m.tier)}</td><td align="right"><code>${ctx}</code></td><td align="right"><code>${rate}</code></td></tr>`;
    })
    .join('');

  const catalogLabel =
    catalog.source === 'cloudflare_binding'
      ? `Cloudflare Live Catalog (${catalog.models.length} active)`
      : catalog.source === 'cloudflare_api'
        ? `Cloudflare API Catalog (${catalog.models.length} active)`
        : 'Default Fallback Catalog';

  const html = [
    '<h2>🤖 Workers AI Model Selector</h2>',
    `<aside><b>📊 ${escapeHtml(formatQuotaSummaryLine(quota))}</b><br/><code>${renderQuotaBar(quota.remainingPercent)}</code> · Resets in ${escapeHtml(quota.resetIn)}<br/>Source: <b>${escapeHtml(catalogLabel)}</b></aside>`,
    '<table bordered striped>',
    '<thead><tr><th>Model</th><th>Tier</th><th>Ctx</th><th>N / 1M (In/Out)</th></tr></thead>',
    `<tbody>${rows}</tbody>`,
    '</table>',
    '<footer>Models &amp; Neuron rates are fetched live from Cloudflare (deprecated models auto-filtered). Open Rich Studio to browse all models.</footer>',
  ].join('\n');

  return { html, activeModelId: prefs.model, models: catalog.models };
}

export async function buildQuotaRichHtml(
  env: Env,
  userId: number,
  bypassAnalyticsCache = false,
): Promise<string> {
  const [catalog, quota] = await Promise.all([
    fetchAvailableModels(env),
    getQuotaSnapshot(env, { bypassAnalyticsCache }),
  ]);
  const prefs = await getUserPreferences(env, userId, catalog.models);
  const activeModel = findModelById(catalog.models, prefs.model);
  const accessBadge = isPublicMode(env.ALLOWED_CHAT_IDS)
    ? '🌐 Public Mode'
    : '🔒 Private Allowlist';
  const sourceLabel =
    quota.source === 'cloudflare_analytics'
      ? 'Cloudflare GraphQL + KV'
      : 'Local KV Estimator';
  const planLabel =
    quota.planTier === 'paid'
      ? `Workers Paid (10k free/day + $${quota.overageUsdPerThousandNeurons}/1k N)`
      : quota.planTier === 'free'
        ? 'Workers Free (10,000 Neurons/day cap)'
        : 'Cloudflare Workers AI (10,000 free Neurons/day)';

  const modelEntries = Object.entries(quota.byModel);
  const breakdownHtml =
    modelEntries.length > 0
      ? [
          '<table bordered striped>',
          '<thead><tr><th>Model</th><th>Reqs</th><th>Tokens (In / Out)</th><th>Neurons</th></tr></thead>',
          '<tbody>',
          ...modelEntries.map(([modelId, stats]) => {
            const matched = catalog.models.find((m) => m.id === modelId);
            const displayName = matched?.name ?? formatModelDisplayName(modelId);
            return `<tr><td>${escapeHtml(displayName)}</td><td align="right">${stats.requests}</td><td align="right"><code>${stats.inputTokens.toLocaleString('en-US')} / ${stats.outputTokens.toLocaleString('en-US')}</code></td><td align="right"><b>${stats.neurons.toFixed(1)}</b></td></tr>`;
          }),
          '</tbody>',
          '</table>',
        ].join('')
      : '<p><i>No Slow Path AI requests recorded today yet. Fast Path uses 0 Neurons!</i></p>';

  return [
    '<h1>📊 Daily Neuron Quota &amp; Status</h1>',
    `<aside><b>${escapeHtml(formatQuotaSummaryLine(quota))}</b><br/><code>${renderQuotaBar(quota.remainingPercent, 16)}</code> (${quota.usedPercent.toFixed(1)}% used)</aside>`,
    '<table bordered striped>',
    '<thead><tr><th>Metric</th><th>Value</th></tr></thead>',
    '<tbody>',
    `<tr><td>UTC Date</td><td><code>${escapeHtml(quota.dateUtc)}</code></td></tr>`,
    `<tr><td>Reset Countdown</td><td><b>${escapeHtml(quota.resetIn)}</b> (00:00 UTC)</td></tr>`,
    `<tr><td>Cloudflare Plan</td><td>${escapeHtml(planLabel)}</td></tr>`,
    `<tr><td>Requests Today</td><td>${quota.requests}</td></tr>`,
    `<tr><td>Total Tokens (In / Out)</td><td><code>${quota.inputTokens.toLocaleString('en-US')} / ${quota.outputTokens.toLocaleString('en-US')}</code></td></tr>`,
    `<tr><td>Tracking Source</td><td>${escapeHtml(sourceLabel)}</td></tr>`,
    `<tr><td>Active Model</td><td><b>${escapeHtml(activeModel.name)}</b></td></tr>`,
    `<tr><td>Active Models Available</td><td><code>${catalog.models.length}</code> (live from Cloudflare)</td></tr>`,
    `<tr><td>Active Mode</td><td>${escapeHtml(prefs.mode.toUpperCase())}</td></tr>`,
    `<tr><td>Access Control</td><td>${accessBadge}</td></tr>`,
    '</tbody>',
    '</table>',
    '<details open><summary>Per-Model Consumption Today</summary>',
    breakdownHtml,
    '</details>',
    '<footer>Cloudflare Workers AI Free Tier provides 10,000 Neurons/day resetting at 00:00 UTC.</footer>',
  ].join('\n');
}

export async function handleStartCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  userId: number,
  requestOrigin?: string,
  messageThreadId?: number,
): Promise<void> {
  const [html, bootstrapState] = await Promise.all([
    buildStartRichHtml(env, userId),
    getBootstrapState(env.KV),
  ]);
  const webAppUrl = resolveWebAppUrl(env, requestOrigin);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildStartKeyboard(
      webAppUrl,
      Boolean(bootstrapState?.supportsInlineQueries),
    ),
  });
}

export async function handleModeCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  userId: number,
  messageThreadId?: number,
): Promise<void> {
  const { html, mode } = await buildModeRichHtml(env, userId);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildModeKeyboard(mode),
  });
}

export async function handleModelCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  userId: number,
  messageThreadId?: number,
): Promise<void> {
  const { html, activeModelId, models } = await buildModelRichHtml(env, userId);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildModelKeyboard(activeModelId, models),
  });
}

export async function handleQuotaCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  userId: number,
  requestOrigin?: string,
  messageThreadId?: number,
): Promise<void> {
  const html = await buildQuotaRichHtml(env, userId);
  const webAppUrl = resolveWebAppUrl(env, requestOrigin);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildQuotaKeyboard(webAppUrl),
  });
}

export const FAST_GUIDE_SAMPLE_MARKDOWN = `# 🚀 Fast Path Demo

Welcome to **RichMessage** with *zero AI latency* and \`0 Neurons\`.

> [!TIP]
> Fast Path automatically detects **RTL** (Persian/Arabic) and **LTR** scripts!

| Element | Syntax | Cost |
| :--- | :--- | :---: |
| Bold &amp; Italic | \`**bold**\` / \`*italic*\` | \`0 N\` |
| Spoiler | \`||hidden||\` | \`0 N\` |
| Callout | \`> [!TIP]\` | \`0 N\` |

<details>
<summary>Expandable Checklist &amp; Code</summary>

- [x] Headings, lists, tables &amp; quotes
- [x] Collapsible sections &amp; dividers
- [x] Upload any \`.md\` file directly in chat

\`\`\`ts
const cost = 0; // Deterministic Fast Path
\`\`\`

</details>

:::footer
Converted deterministically via Fast Path · Zero Neurons used
:::`;

export async function buildFastGuideRichHtml(env: Env): Promise<string> {
  const cachedUsername = await getCachedBotUsername(env.KV);
  const rawUsername = env.BOT_USERNAME?.trim() || cachedUsername || '';
  const botHandle = rawUsername
    ? `@${rawUsername.replace(/^@/, '')}`
    : '@this_bot';

  const copyExample = [
    '# Project Update',
    '',
    'Status is **On Track** with *zero* blockers (`v2.1`).',
    '',
    '> [!TIP]',
    '> Fast Path uses 0 Neurons and converts instantly!',
    '',
    '| Task | Owner | Status |',
    '| :--- | :---: | ---: |',
    '| API | Alice | Done |',
    '| UI | Bob | In Progress |',
    '',
    ':::details Technical Notes',
    '- [x] Deployed on Cloudflare Workers',
    '- [ ] Enable inline mode',
    ':::',
    '',
    ':::footer',
    'Sent via Fast Path',
    ':::',
  ].join('\n');

  return [
    '<h1>⚡ Complete Fast Path (/fast) User Guide</h1>',
    '<p><b>Fast Path</b> is a deterministic Markdown-to-RichMessage engine running with <b>zero AI latency</b> and <b>0 Neurons cost</b> — available directly in Telegram chat without opening the WebApp.</p>',
    '<h2>1. Four Ways to Trigger Fast Path</h2>',
    '<ol>',
    '<li><b>Direct Command:</b> Send <code>/fast</code> followed by your Markdown text on the same line or next lines.</li>',
    '<li><b>Reply Shortcut:</b> Reply to any existing chat message with <code>/fast</code> to convert it immediately.</li>',
    '<li><b>Upload a File:</b> Drop any <code>.md</code>, <code>.markdown</code>, or <code>.txt</code> document into the chat (add caption <code>/fast</code> to override Slow mode).</li>',
    `<li><b>Default Mode &amp; Inline:</b> Run <code>/mode</code> → <b>Always Fast Path</b> so every message uses Fast Path, or type <code>${escapeHtml(botHandle)} # Title **bold**</code> in any chat!</li>`,
    '</ol>',
    '<h2>2. Supported Markdown &amp; RichMessage Syntax</h2>',
    '<table bordered striped>',
    '<thead><tr><th>Feature</th><th>Syntax</th><th>Result</th></tr></thead>',
    '<tbody>',
    '<tr><td>Headings</td><td><code># H1</code> … <code>###### H6</code></td><td>Native section headings</td></tr>',
    '<tr><td>Bold / Italic</td><td><code>**bold**</code>, <code>*italic*</code>, <code>***both***</code></td><td><b>bold</b>, <i>italic</i></td></tr>',
    '<tr><td>Strike / Code</td><td><code>~~del~~</code>, <code>`code`</code></td><td><s>del</s>, <code>code</code></td></tr>',
    '<tr><td>Spoiler</td><td><code>||secret text||</code></td><td>Tap-to-reveal spoiler</td></tr>',
    '<tr><td>Links</td><td><code>[Title](https://...)</code></td><td>Clickable hyperlink</td></tr>',
    '<tr><td>Lists &amp; Tasks</td><td><code>- item</code>, <code>1. item</code>, <code>- [x] done</code></td><td>Nested &amp; ☑/☐ checklists</td></tr>',
    '<tr><td>Tables</td><td><code>| A | B |</code> + <code>| :--- | ---: |</code></td><td>Bordered table (≤ 20 cols)</td></tr>',
    '<tr><td>Callouts</td><td><code>&gt; [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]</code></td><td>Highlighted callout card</td></tr>',
    '<tr><td>Quotes</td><td><code>&gt; text</code> (optional <code>&gt; -- Author</code>)</td><td>Blockquote &amp; citation</td></tr>',
    '<tr><td>Expandable Quote</td><td><code>&gt;&gt; long text</code></td><td>Collapsible quote</td></tr>',
    '<tr><td>Collapsible Box</td><td><code>:::details Title ... :::</code> or <code>&lt;details&gt;</code></td><td>Interactive drawer</td></tr>',
    '<tr><td>Code Block</td><td><code>```ts ... ```</code></td><td>Formatted code block</td></tr>',
    '<tr><td>Divider &amp; Footer</td><td><code>---</code> and <code>:::footer ... :::</code></td><td>Rule &amp; footer note</td></tr>',
    '</tbody>',
    '</table>',
    '<details open><summary>3. Copy-Paste Ready Example</summary>',
    `<pre><code class="language-markdown">${escapeHtml(copyExample)}</code></pre>`,
    '</details>',
    '<details><summary>4. RTL (Persian / Arabic) &amp; Telegram Limits</summary>',
    '<ul>',
    '<li><b>Automatic RTL/LTR:</b> Persian, Arabic, and Hebrew texts are automatically detected and right-aligned even when mixed with English technical terms or code blocks.</li>',
    '<li><b>Limits Checked Automatically:</b> Up to <code>32,768</code> characters, <code>500</code> structural blocks, <code>20</code> table columns (wider tables are safely trimmed), and <code>16</code> nesting levels.</li>',
    '<li><b>Long Messages (&gt;256 chars) in Inline Mode:</b> Telegram caps inline queries at 256 characters. Tap the <b>Studio button</b> above inline results to compose up to <b>32,768 characters</b> (with AI &amp; tables) and insert it directly into any chat!</li>',
    '<li><b>Strict Safety Fallback:</b> If a client rejects RichMessage formatting, the bot automatically delivers clean standard Telegram HTML instead of failing.</li>',
    '</ul>',
    '</details>',
    '<footer>Tap "🧪 Send Live Example" below to see Fast Path output live, or reply with /fast to any message.</footer>',
  ].join('\n');
}

export async function handleFastGuideCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  messageThreadId?: number,
): Promise<void> {
  const [html, bootstrapState] = await Promise.all([
    buildFastGuideRichHtml(env),
    getBootstrapState(env.KV),
  ]);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildFastGuideKeyboard(
      Boolean(bootstrapState?.supportsInlineQueries),
    ),
  });
}

export async function handleHelpCommand(
  env: Env,
  client: TelegramClient,
  chatId: number,
  messageThreadId?: number,
): Promise<void> {
  await handleFastGuideCommand(env, client, chatId, messageThreadId);
}
