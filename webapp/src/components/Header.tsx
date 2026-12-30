import { useEffect, useRef, useState } from 'preact/hooks';
import type { ModelItem, QuotaInfo } from '../api';
import { triggerHaptic } from '../telegram';

interface HeaderProps {
  models: ModelItem[];
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  onRefreshModels?: () => Promise<void>;
  quota: QuotaInfo | null;
  onRefreshQuota: () => Promise<void>;
  accessMode: 'public' | 'private';
  themeScheme: 'light' | 'dark';
  onToggleTheme: () => void;
}

const TIER_STYLES: Record<
  ModelItem['tier'],
  { bg: string; text: string; dot: string }
> = {
  Balanced: {
    bg: 'color-mix(in srgb, #3b82f6 15%, transparent)',
    text: '#60a5fa',
    dot: '#3b82f6',
  },
  Fast: {
    bg: 'color-mix(in srgb, #10b981 15%, transparent)',
    text: '#34d399',
    dot: '#10b981',
  },
  Multilingual: {
    bg: 'color-mix(in srgb, #f59e0b 15%, transparent)',
    text: '#fbbf24',
    dot: '#f59e0b',
  },
  Reasoning: {
    bg: 'color-mix(in srgb, #a855f7 16%, transparent)',
    text: '#c084fc',
    dot: '#a855f7',
  },
};

function formatNeuronRate(rate: number): string {
  return `${Math.round(rate / 1000)}k`;
}

export function Header({
  models,
  selectedModel,
  onSelectModel,
  onRefreshModels,
  quota,
  onRefreshQuota,
  accessMode,
  themeScheme,
  onToggleTheme,
}: HeaderProps) {
  const [openMenu, setOpenMenu] = useState<'none' | 'model' | 'quota'>('none');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const headerRef = useRef<HTMLElement>(null);

  const activeModel =
    models.find((m) => m.id === selectedModel) ?? models[0] ?? null;

  const filteredModels = modelSearch.trim()
    ? models.filter((m) =>
        `${m.name} ${m.id} ${m.tier} ${m.description}`
          .toLowerCase()
          .includes(modelSearch.trim().toLowerCase()),
      )
    : models;

  useEffect(() => {
    if (openMenu === 'none') return;

    const handlePointerDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setOpenMenu('none');
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu('none');
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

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

  const handleRefreshModels = async () => {
    if (!onRefreshModels) return;
    setRefreshingModels(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshingModels(false);
    }
  };

  const handlePickModel = (modelId: string) => {
    setOpenMenu('none');
    setModelSearch('');
    if (modelId !== selectedModel) {
      onSelectModel(modelId);
    } else {
      triggerHaptic('selection');
    }
  };

  const activeTierStyle = activeModel
    ? TIER_STYLES[activeModel.tier]
    : TIER_STYLES.Balanced;

  return (
    <header
      ref={headerRef}
      class="sticky top-0 z-30 shrink-0 border-b px-3 py-2.5 backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--tg-bg) 94%, transparent)',
        borderColor: 'var(--tg-border)',
      }}
    >
      <div class="mx-auto flex max-w-6xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {/* Top Row: Brand + Quota + Theme */}
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <div
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-bold shadow-sm"
              style={{
                backgroundColor: 'var(--tg-button)',
                color: 'var(--tg-button-text)',
              }}
            >
              ✦
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <h1 class="truncate text-sm font-bold leading-tight">
                  Rich Studio
                </h1>
                <span
                  class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{
                    backgroundColor:
                      'color-mix(in srgb, var(--tg-accent) 14%, transparent)',
                    color: 'var(--tg-accent)',
                  }}
                >
                  10.1+
                </span>
                {accessMode === 'private' && (
                  <span
                    class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, #f59e0b 16%, transparent)',
                      color: '#d97706',
                    }}
                  >
                    🔒 Private
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right compact badges on mobile (also shown on desktop right side) */}
          <div class="flex shrink-0 items-center gap-1.5 sm:hidden">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setOpenMenu((cur) => (cur === 'quota' ? 'none' : 'quota'));
              }}
              class="flex cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition active:scale-95"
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
                  {quota.remaining.toLocaleString('en-US')}
                </span>
              ) : (
                <span>10,000 N</span>
              )}
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border text-xs transition active:scale-95"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor: 'var(--tg-border)',
                color: 'var(--tg-text)',
              }}
              title="Toggle Light / Dark theme"
              aria-label="Toggle theme"
            >
              {themeScheme === 'dark' ? '☀️' : '🌙'}
            </button>
          </div>
        </div>

        {/* Custom Telegram-Native Model Selector + Desktop Quota/Theme */}
        <div class="flex items-center gap-2">
          <div class="relative flex-1 sm:flex-initial">
            <button
              type="button"
              aria-label="Select Cloudflare Workers AI model"
              aria-haspopup="listbox"
              aria-expanded={openMenu === 'model'}
              onClick={() => {
                triggerHaptic('light');
                setOpenMenu((cur) => (cur === 'model' ? 'none' : 'model'));
              }}
              class="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition active:scale-[0.99] sm:min-w-[235px]"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor:
                  openMenu === 'model'
                    ? 'var(--tg-accent)'
                    : 'var(--tg-border)',
                color: 'var(--tg-text)',
              }}
            >
              <span class="flex min-w-0 items-center gap-2">
                <span
                  class="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: activeTierStyle.dot }}
                />
                <span class="truncate font-semibold">
                  {activeModel ? activeModel.name : 'Select AI Model'}
                </span>
              </span>

              <span class="flex shrink-0 items-center gap-1.5">
                {activeModel && (
                  <span
                    class="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: activeTierStyle.bg,
                      color: activeTierStyle.text,
                    }}
                  >
                    {activeModel.tier}
                  </span>
                )}
                <svg
                  class={`h-3.5 w-3.5 transition-transform duration-150 ${
                    openMenu === 'model' ? 'rotate-180' : ''
                  }`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  style={{ color: 'var(--tg-hint)' }}
                  aria-hidden="true"
                >
                  <path
                    fill-rule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clip-rule="evenodd"
                  />
                </svg>
              </span>
            </button>

            {openMenu === 'model' && (
              <div
                role="listbox"
                aria-label="Available Cloudflare Workers AI models"
                class="absolute start-0 top-11 z-50 flex max-h-[65vh] w-full min-w-[295px] flex-col rounded-2xl border p-2 shadow-2xl sm:end-0 sm:start-auto sm:w-88"
                style={{
                  backgroundColor: 'var(--tg-bg)',
                  borderColor: 'var(--tg-border)',
                }}
              >
                <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2 px-2 pt-0.5">
                  <span
                    class="text-[11px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--tg-hint)' }}
                  >
                    Cloudflare Models ({models.length})
                  </span>
                  <div class="flex items-center gap-1.5">
                    <span
                      class="text-[10px]"
                      style={{ color: 'var(--tg-hint)' }}
                    >
                      N/1M (In·Out)
                    </span>
                    {onRefreshModels && (
                      <button
                        type="button"
                        onClick={handleRefreshModels}
                        disabled={refreshingModels}
                        class="cursor-pointer rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--tg-secondary-bg)',
                          color: 'var(--tg-accent)',
                        }}
                      >
                        {refreshingModels ? '…' : '↻'}
                      </button>
                    )}
                  </div>
                </div>

                {models.length > 5 && (
                  <div class="mb-1.5 shrink-0 px-1">
                    <input
                      type="search"
                      value={modelSearch}
                      onInput={(e) =>
                        setModelSearch((e.target as HTMLInputElement).value)
                      }
                      placeholder="Filter live Cloudflare models…"
                      class="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--tg-secondary-bg)',
                        borderColor: 'var(--tg-border)',
                        color: 'var(--tg-text)',
                      }}
                    />
                  </div>
                )}

                <div class="studio-scroll min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
                  {filteredModels.length === 0 ? (
                    <p
                      class="px-2 py-4 text-center text-xs"
                      style={{ color: 'var(--tg-hint)' }}
                    >
                      No matching models found.
                    </p>
                  ) : (
                    filteredModels.map((m) => {
                      const isSelected = m.id === selectedModel;
                      const style = TIER_STYLES[m.tier];
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => handlePickModel(m.id)}
                          class="flex w-full cursor-pointer flex-col gap-1 rounded-xl border px-2.5 py-2 text-start transition"
                          style={
                            isSelected
                              ? {
                                  backgroundColor:
                                    'color-mix(in srgb, var(--tg-accent) 11%, var(--tg-secondary-bg))',
                                  borderColor:
                                    'color-mix(in srgb, var(--tg-accent) 45%, transparent)',
                                }
                              : {
                                  backgroundColor: 'transparent',
                                  borderColor: 'transparent',
                                }
                          }
                        >
                          <div class="flex items-center justify-between gap-2">
                            <div class="flex min-w-0 items-center gap-1.5">
                              <span
                                class="truncate text-xs font-bold"
                                style={{ color: 'var(--tg-text)' }}
                              >
                                {m.name}
                              </span>
                              <span
                                class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  backgroundColor: style.bg,
                                  color: style.text,
                                }}
                              >
                                {m.tier}
                              </span>
                            </div>

                            <div class="flex shrink-0 items-center gap-1.5">
                              {m.contextWindow && (
                                <span
                                  class="font-mono text-[10px]"
                                  style={{ color: 'var(--tg-hint)' }}
                                >
                                  {Math.round(m.contextWindow / 1000)}k
                                </span>
                              )}
                              <span
                                class="font-mono text-[10px]"
                                style={{ color: 'var(--tg-hint)' }}
                              >
                                {formatNeuronRate(m.neuronsPerMillionInput)}/
                                {formatNeuronRate(m.neuronsPerMillionOutput)}
                              </span>
                              {isSelected && (
                                <span
                                  class="flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold"
                                  style={{
                                    backgroundColor: 'var(--tg-button)',
                                    color: 'var(--tg-button-text)',
                                  }}
                                >
                                  ✓
                                </span>
                              )}
                            </div>
                          </div>

                          <p
                            class="line-clamp-2 text-[11px] leading-snug"
                            style={{ color: 'var(--tg-hint)' }}
                          >
                            {m.description}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Desktop Quota Pill + Theme Toggle */}
          <div class="relative hidden items-center gap-1.5 sm:flex">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setOpenMenu((cur) => (cur === 'quota' ? 'none' : 'quota'));
              }}
              class="flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition hover:opacity-90"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor:
                  openMenu === 'quota'
                    ? 'var(--tg-accent)'
                    : 'var(--tg-border)',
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

            <button
              type="button"
              onClick={onToggleTheme}
              class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border text-xs transition hover:opacity-85"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor: 'var(--tg-border)',
                color: 'var(--tg-text)',
              }}
              title="Toggle Light / Dark theme"
              aria-label="Toggle theme desktop"
            >
              {themeScheme === 'dark' ? '☀️' : '🌙'}
            </button>
          </div>
        </div>
      </div>

      {/* Quota Popover (shared cleanly for both mobile and desktop) */}
      {openMenu === 'quota' && quota && (
        <div class="relative mx-auto max-w-6xl">
          <div
            class="absolute end-0 top-2 z-50 w-72 rounded-2xl border p-3.5 shadow-2xl"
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
                style={{
                  width: `${Math.max(2, Math.min(100, quota.remainingPercent))}%`,
                }}
              />
            </div>

            <div
              class="space-y-1 text-[11px]"
              style={{ color: 'var(--tg-hint)' }}
            >
              <div class="flex justify-between">
                <span>Used today ({quota.dateUtc})</span>
                <span style={{ color: 'var(--tg-text)' }}>
                  {quota.used.toLocaleString('en-US')} Neurons · {quota.requests}{' '}
                  reqs
                </span>
              </div>
              <div class="flex justify-between">
                <span>Resets at 00:00 UTC</span>
                <span style={{ color: 'var(--tg-text)' }}>
                  in {quota.resetIn}
                </span>
              </div>
              <div class="flex justify-between">
                <span>Source</span>
                <span style={{ color: 'var(--tg-text)' }}>
                  {quota.source === 'cloudflare_analytics'
                    ? 'Cloudflare GraphQL'
                    : 'KV Estimator'}
                </span>
              </div>
              {quota.planTier && quota.planTier !== 'unknown' && (
                <div class="flex justify-between">
                  <span>Plan</span>
                  <span style={{ color: 'var(--tg-text)' }}>
                    {quota.planTier === 'paid'
                      ? 'Workers Paid (10k free/day)'
                      : 'Workers Free (10k/day cap)'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
