import { useState } from 'preact/hooks';
import type { ModelItem, QuotaInfo } from '../api';

interface HeaderProps {
  models: ModelItem[];
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  quota: QuotaInfo | null;
  onRefreshQuota: () => Promise<void>;
  accessMode: 'public' | 'private';
  themeScheme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function Header({
  models,
  selectedModel,
  onSelectModel,
  quota,
  onRefreshQuota,
  accessMode,
  themeScheme,
  onToggleTheme,
}: HeaderProps) {
  const [showQuotaPopover, setShowQuotaPopover] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const remainingPct = quota?.remainingPercent ?? 100;
  const quotaColor =
    remainingPct > 40
      ? 'text-emerald-500'
      : remainingPct > 15
        ? 'text-amber-500'
        : 'text-rose-500';
  const barColor =
    remainingPct > 40
      ? 'bg-emerald-500'
      : remainingPct > 15
        ? 'bg-amber-500'
        : 'bg-rose-500';

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshQuota();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <header
      class="sticky top-0 z-30 border-b px-3 py-2.5 backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--tg-bg) 92%, transparent)',
        borderColor: 'var(--tg-border)',
      }}
    >
      <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
        {/* Brand */}
        <div class="flex items-center gap-2">
          <div
            class="flex h-8 w-8 items-center justify-center rounded-xl text-sm font-bold shadow-sm"
            style={{
              backgroundColor: 'var(--tg-button)',
              color: 'var(--tg-button-text)',
            }}
          >
            ✦
          </div>
          <div>
            <div class="flex items-center gap-1.5">
              <h1 class="text-sm font-bold leading-tight">Rich Studio</h1>
              <span
                class="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--tg-accent) 14%, transparent)',
                  color: 'var(--tg-accent)',
                }}
              >
                API 10.1+
              </span>
              {accessMode === 'private' && (
                <span
                  class="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: 'color-mix(in srgb, #f59e0b 16%, transparent)',
                    color: '#d97706',
                  }}
                >
                  🔒 Private
                </span>
              )}
            </div>
            <p class="text-[11px] leading-tight" style={{ color: 'var(--tg-hint)' }}>
              Dual-Path RichMessage Editor
            </p>
          </div>
        </div>

        {/* Controls: Model Switcher + Quota Pill + Theme Toggle */}
        <div class="flex flex-wrap items-center gap-1.5">
          {/* Model Switcher */}
          <select
            aria-label="Select Cloudflare Workers AI model"
            value={selectedModel}
            onChange={(e) => onSelectModel((e.target as HTMLSelectElement).value)}
            class="max-w-[165px] cursor-pointer truncate rounded-lg border px-2 py-1.5 text-xs font-medium outline-none transition"
            style={{
              backgroundColor: 'var(--tg-secondary-bg)',
              color: 'var(--tg-text)',
              borderColor: 'var(--tg-border)',
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.tier})
              </option>
            ))}
          </select>

          {/* Neuron Quota Pill */}
          <div class="relative">
            <button
              type="button"
              onClick={() => setShowQuotaPopover((v) => !v)}
              class="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-90"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor: 'var(--tg-border)',
                color: 'var(--tg-text)',
              }}
              title="Daily Cloudflare Workers AI Neuron Quota"
            >
              <span class={quotaColor}>⚡</span>
              {quota ? (
                <span>
                  {quota.source === 'cloudflare_analytics' ? '' : '~'}
                  {quota.remaining.toLocaleString('en-US')}{' '}
                  <span style={{ color: 'var(--tg-hint)' }}>
                    ({quota.remainingPercent.toFixed(1)}%)
                  </span>
                </span>
              ) : (
                <span>10,000 N</span>
              )}
            </button>

            {showQuotaPopover && quota && (
              <div
                class="absolute end-0 top-10 z-50 w-72 rounded-2xl border p-3.5 shadow-xl"
                style={{
                  backgroundColor: 'var(--tg-bg)',
                  borderColor: 'var(--tg-border)',
                }}
              >
                <div class="mb-2 flex items-center justify-between">
                  <span class="text-xs font-bold">Daily Neuron Capacity</span>
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={refreshing}
                    class="cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition"
                    style={{
                      backgroundColor: 'var(--tg-secondary-bg)',
                      color: 'var(--tg-accent)',
                    }}
                  >
                    {refreshing ? 'Syncing…' : '↻ Sync'}
                  </button>
                </div>

                <div class="mb-1 flex items-baseline justify-between text-xs">
                  <span class="font-semibold">
                    {quota.source === 'cloudflare_analytics' ? '' : '~'}
                    {quota.remaining.toLocaleString('en-US')} /{' '}
                    {quota.limit.toLocaleString('en-US')}
                  </span>
                  <span class={`font-bold ${quotaColor}`}>
                    {quota.remainingPercent.toFixed(1)}% left
                  </span>
                </div>

                <div
                  class="mb-2.5 h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--tg-secondary-bg)' }}
                >
                  <div
                    class={`h-full rounded-full transition-all ${barColor}`}
                    style={{ width: `${Math.max(2, Math.min(100, quota.remainingPercent))}%` }}
                  />
                </div>

                <div
                  class="space-y-1 text-[11px]"
                  style={{ color: 'var(--tg-hint)' }}
                >
                  <div class="flex justify-between">
                    <span>Used today ({quota.dateUtc})</span>
                    <span style={{ color: 'var(--tg-text)' }}>
                      {quota.used.toLocaleString('en-US')} Neurons · {quota.requests} reqs
                    </span>
                  </div>
                  <div class="flex justify-between">
                    <span>Resets at 00:00 UTC</span>
                    <span style={{ color: 'var(--tg-text)' }}>in {quota.resetIn}</span>
                  </div>
                  <div class="flex justify-between">
                    <span>Source</span>
                    <span style={{ color: 'var(--tg-text)' }}>
                      {quota.source === 'cloudflare_analytics'
                        ? 'Cloudflare GraphQL'
                        : 'KV Estimator'}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border text-xs transition hover:opacity-85"
            style={{
              backgroundColor: 'var(--tg-secondary-bg)',
              borderColor: 'var(--tg-border)',
              color: 'var(--tg-text)',
            }}
            title="Toggle Light / Dark theme preview"
            aria-label="Toggle theme"
          >
            {themeScheme === 'dark' ? '☀️' : '🌙'}
          </button>
        </div>
      </div>
    </header>
  );
}
