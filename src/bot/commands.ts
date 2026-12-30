import { AI_MODELS, getModelById } from '../ai/models';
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
  const [prefs, quota, cachedUsername] = await Promise.all([
    getUserPreferences(env, userId),
    getQuotaSnapshot(env),
    getCachedBotUsername(env.KV),
  ]);
  const model = getModelById(prefs.model);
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
  bypassAnalyticsCache = false,
): Promise<{ html: string; activeModelId: string }> {
  const [prefs, quota] = await Promise.all([
    getUserPreferences(env, userId),
    getQuotaSnapshot(env, { bypassAnalyticsCache }),
  ]);

  const rows = AI_MODELS.map((m) => {
    const isActive = m.id === prefs.model;
    const label = isActive ? `<b>✅ ${escapeHtml(m.name)}</b>` : escapeHtml(m.name);
    const rate = `${Math.round(m.neuronsPerMillionInput / 1000)}k / ${Math.round(m.neuronsPerMillionOutput / 1000)}k`;
    return `<tr><td>${label}</td><td>${escapeHtml(m.tier)}</td><td><code>${rate}</code></td></tr>`;
  }).join('');

  const html = [
    '<h2>🤖 Workers AI Model Selector</h2>',
    `<aside><b>📊 ${escapeHtml(formatQuotaSummaryLine(quota))}</b><br/><code>${renderQuotaBar(quota.remainingPercent)}</code> · Resets in ${escapeHtml(quota.resetIn)}</aside>`,
    '<table bordered striped>',
    '<thead><tr><th>Model</th><th>Tier</th><th>Neurons / 1M (In/Out)</th></tr></thead>',
    `<tbody>${rows}</tbody>`,
    '</table>',
    '<footer>Select a model below for Slow Path &amp; Rich Studio AI actions.</footer>',
  ].join('\n');

  return { html, activeModelId: prefs.model };
}

export async function buildQuotaRichHtml(
  env: Env,
  userId: number,
  bypassAnalyticsCache = false,
): Promise<string> {
  const [prefs, quota] = await Promise.all([
    getUserPreferences(env, userId),
    getQuotaSnapshot(env, { bypassAnalyticsCache }),
  ]);
  const activeModel = getModelById(prefs.model);
  const accessBadge = isPublicMode(env.ALLOWED_CHAT_IDS)
    ? '🌐 Public Mode'
    : '🔒 Private Allowlist';
  const sourceLabel =
    quota.source === 'cloudflare_analytics'
      ? 'Cloudflare GraphQL + KV'
      : 'Local KV Estimator';

  const modelEntries = Object.entries(quota.byModel);
  const breakdownHtml =
    modelEntries.length > 0
      ? [
          '<table bordered striped>',
          '<thead><tr><th>Model</th><th>Reqs</th><th>Tokens (In / Out)</th><th>Neurons</th></tr></thead>',
          '<tbody>',
          ...modelEntries.map(([modelId, stats]) => {
            const info = getModelById(modelId);
            return `<tr><td>${escapeHtml(info.name)}</td><td align="right">${stats.requests}</td><td align="right"><code>${stats.inputTokens.toLocaleString('en-US')} / ${stats.outputTokens.toLocaleString('en-US')}</code></td><td align="right"><b>${stats.neurons.toFixed(1)}</b></td></tr>`;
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
    `<tr><td>Requests Today</td><td>${quota.requests}</td></tr>`,
    `<tr><td>Total Tokens (In / Out)</td><td><code>${quota.inputTokens.toLocaleString('en-US')} / ${quota.outputTokens.toLocaleString('en-US')}</code></td></tr>`,
    `<tr><td>Tracking Source</td><td>${escapeHtml(sourceLabel)}</td></tr>`,
    `<tr><td>Active Model</td><td><b>${escapeHtml(activeModel.name)}</b></td></tr>`,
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
  const { html, activeModelId } = await buildModelRichHtml(env, userId);
  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
    reply_markup: buildModelKeyboard(activeModelId),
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

export async function handleHelpCommand(
  client: TelegramClient,
  chatId: number,
  messageThreadId?: number,
): Promise<void> {
  const html = [
    '<h1>📖 Formatting &amp; Usage Guide</h1>',
    '<p>Use standard Markdown or drop any <code>.md</code> document directly into this chat.</p>',
    '<table bordered striped>',
    '<thead><tr><th>Element</th><th>Syntax</th></tr></thead>',
    '<tbody>',
    '<tr><td>Headings</td><td><code># H1</code>, <code>## H2</code>, <code>### H3</code></td></tr>',
    '<tr><td>Tables</td><td>GFM pipe syntax <code>| Col 1 | Col 2 |</code></td></tr>',
    '<tr><td>Collapsible</td><td><code>&lt;details&gt;&lt;summary&gt;Title&lt;/summary&gt;Body&lt;/details&gt;</code> or <code>:::details Title</code></td></tr>',
    '<tr><td>Callouts</td><td><code>&gt; [!TIP] Insight text</code></td></tr>',
    '<tr><td>Spoiler</td><td><code>||hidden text||</code></td></tr>',
    '<tr><td>Code</td><td>Fenced <code>```ts ... ```</code> blocks</td></tr>',
    '</tbody>',
    '</table>',
    '<footer>Persian, Arabic, and Hebrew RTL scripts are automatically detected and aligned.</footer>',
  ].join('\n');

  await client.sendRichMessageWithFallback({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    rich_message: { html },
  });
}
