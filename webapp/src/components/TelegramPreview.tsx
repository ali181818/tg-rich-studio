import type { RichValidationStats } from '../../../src/shared/types';

interface TelegramPreviewProps {
  html: string;
  isRtl: boolean;
  validation: RichValidationStats;
  isAiOutput: boolean;
}

export function TelegramPreview({
  html,
  isRtl,
  validation,
  isAiOutput,
}: TelegramPreviewProps) {
  const handlePreviewClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && target.tagName.toLowerCase() === 'tg-spoiler') {
      target.classList.toggle('revealed');
    }
  };

  const nowTime = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const charPct = Math.min(100, (validation.charCount / validation.maxChars) * 100);

  return (
    <div class="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Validation Telemetry Bar */}
      <div
        class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-[11px]"
        style={{
          borderColor: 'var(--tg-border)',
          backgroundColor: 'color-mix(in srgb, var(--tg-secondary-bg) 55%, var(--tg-bg))',
          color: 'var(--tg-hint)',
        }}
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-semibold" style={{ color: 'var(--tg-text)' }}>
            Live Telegram Preview
          </span>
          <span
            class="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
            style={{
              backgroundColor: 'var(--tg-bg)',
              color: isRtl ? '#10b981' : 'var(--tg-accent)',
            }}
          >
            {isRtl ? 'RTL ←' : 'LTR →'}
          </span>
          <span
            class="rounded-md px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: isAiOutput
                ? 'color-mix(in srgb, #8b5cf6 15%, transparent)'
                : 'color-mix(in srgb, #10b981 15%, transparent)',
              color: isAiOutput ? '#8b5cf6' : '#10b981',
            }}
          >
            {isAiOutput ? '🤖 AI Slow Path' : '⚡ Fast Path (0 N)'}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2.5 font-mono text-[10.5px]">
          <span
            class={
              validation.charCount > validation.maxChars ? 'font-bold text-rose-500' : ''
            }
          >
            {validation.charCount.toLocaleString('en-US')}/{validation.maxChars.toLocaleString('en-US')} ch
          </span>
          <span
            class={
              validation.blockCount > validation.maxBlocks ? 'font-bold text-rose-500' : ''
            }
          >
            {validation.blockCount}/{validation.maxBlocks} blk
          </span>
          {validation.maxTableColumns > 0 && (
            <span
              class={
                validation.maxTableColumns > validation.maxAllowedTableColumns
                  ? 'font-bold text-rose-500'
                  : ''
              }
            >
              {validation.maxTableColumns}/{validation.maxAllowedTableColumns} cols
            </span>
          )}
        </div>
      </div>

      {/* Subtle Char Capacity Hairline */}
      <div class="h-0.5 w-full shrink-0" style={{ backgroundColor: 'var(--tg-border)' }}>
        <div
          class={`h-full transition-all ${
            validation.valid
              ? charPct > 85
                ? 'bg-amber-500'
                : 'bg-sky-500'
              : 'bg-rose-500'
          }`}
          style={{ width: `${charPct}%` }}
        />
      </div>

      {/* Errors / Warnings */}
      {(validation.errors.length > 0 || validation.warnings.length > 0) && (
        <div class="shrink-0 space-y-1 px-3 pt-2">
          {validation.errors.map((err, i) => (
            <div
              key={i}
              class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-500"
            >
              ⛔ {err}
            </div>
          ))}
          {validation.warnings.map((warn, i) => (
            <div
              key={i}
              class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-600 dark:text-amber-400"
            >
              ⚠️ {warn}
            </div>
          ))}
        </div>
      )}

      {/* Telegram Chat Canvas Mockup */}
      <div
        class="studio-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5 pb-12 sm:p-5"
        style={{ backgroundColor: 'var(--tg-chat-bg)' }}
      >
        <div
          class="mx-auto max-w-2xl rounded-2xl rounded-tl-md border p-4 shadow-sm"
          style={{
            backgroundColor: 'var(--tg-bubble-bg)',
            borderColor: 'var(--tg-border)',
          }}
        >
          {/* Bot Sender Header */}
          <div class="mb-2 flex items-center justify-between">
            <span class="text-xs font-bold" style={{ color: 'var(--tg-accent)' }}>
              RichMessage Studio Bot
            </span>
            <span class="text-[10px]" style={{ color: 'var(--tg-hint)' }}>
              RichMessage
            </span>
          </div>

          {html ? (
            <div
              dir={isRtl ? 'rtl' : 'ltr'}
              class="tg-rich-preview"
              onClick={handlePreviewClick}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <div
              class="py-10 text-center text-sm"
              style={{ color: 'var(--tg-hint)' }}
            >
              Start typing Markdown or raw text to see your native Telegram{' '}
              <b>RichMessage</b> preview here…
            </div>
          )}

          {/* Telegram Message Timestamp Footer */}
          <div
            class="mt-2.5 flex items-center justify-end gap-1 text-[10.5px]"
            style={{ color: 'var(--tg-hint)' }}
          >
            <span>{nowTime}</span>
            <span style={{ color: 'var(--tg-accent)' }}>✓✓</span>
          </div>
        </div>
      </div>
    </div>
  );
}
