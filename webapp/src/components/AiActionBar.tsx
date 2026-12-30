import type { AiAction } from '../../../src/shared/types';

interface AiActionBarProps {
  onRunAction: (action: AiAction) => void;
  activeAction: AiAction | null;
  disabled: boolean;
  canUndo: boolean;
  onUndo: () => void;
  lastCostLabel: string | null;
}

const ACTIONS: Array<{ action: AiAction; icon: string; label: string }> = [
  { action: 'structure', icon: '✨', label: 'Structure Raw Text' },
  { action: 'table', icon: '📊', label: 'Convert to Table' },
  { action: 'summarize_details', icon: '📂', label: 'Summarize with Collapsible Sections' },
  { action: 'fix_formatting', icon: '🔧', label: 'Fix Formatting' },
];

export function AiActionBar({
  onRunAction,
  activeAction,
  disabled,
  canUndo,
  onUndo,
  lastCostLabel,
}: AiActionBarProps) {
  return (
    <div
      class="shrink-0 border-b px-3 py-2"
      style={{
        backgroundColor: 'var(--tg-bg)',
        borderColor: 'var(--tg-border)',
      }}
    >
      <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <span
            class="text-[11px] font-semibold uppercase tracking-wide"
            style={{ color: 'var(--tg-hint)' }}
          >
            AI Slow Path:
          </span>
          {ACTIONS.map((item) => {
            const isRunning = activeAction === item.action;
            return (
              <button
                key={item.action}
                type="button"
                disabled={disabled || activeAction !== null}
                onClick={() => onRunAction(item.action)}
                class="flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                style={
                  isRunning
                    ? {
                        backgroundColor: 'var(--tg-button)',
                        color: 'var(--tg-button-text)',
                        borderColor: 'var(--tg-button)',
                      }
                    : {
                        backgroundColor:
                          'color-mix(in srgb, var(--tg-accent) 9%, var(--tg-bg))',
                        color: 'var(--tg-text)',
                        borderColor:
                          'color-mix(in srgb, var(--tg-accent) 26%, var(--tg-border))',
                      }
                }
              >
                <span>{isRunning ? '⏳' : item.icon}</span>
                <span>{isRunning ? 'Generating…' : item.label}</span>
              </button>
            );
          })}
        </div>

        <div class="flex items-center gap-2">
          {lastCostLabel && (
            <span
              class="rounded-md px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                color: 'var(--tg-hint)',
              }}
            >
              {lastCostLabel}
            </span>
          )}
          {canUndo && (
            <button
              type="button"
              onClick={onUndo}
              class="cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold transition"
              style={{
                backgroundColor: 'var(--tg-secondary-bg)',
                borderColor: 'var(--tg-border)',
                color: 'var(--tg-accent)',
              }}
            >
              ↩ Undo AI
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
