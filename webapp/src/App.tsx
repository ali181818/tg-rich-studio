import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  parseMarkdownToRichMessage,
} from '../../src/parsers/fastPath';
import type { AiAction } from '../../src/shared/types';
import { ApiError, studioApi, type ModelItem, type QuotaInfo } from './api';
import { AiActionBar } from './components/AiActionBar';
import { Header } from './components/Header';
import { TelegramPreview } from './components/TelegramPreview';
import { Toolbar, type DirectionMode } from './components/Toolbar';
import {
  applyTelegramTheme,
  getInitialDraftId,
  getInitialPrefillText,
  getTelegramWebApp,
  isInlineLaunchMode,
  isInsideTelegram,
  shareHybridInlineResult,
  triggerHaptic,
} from './telegram';

const FALLBACK_MODELS: ModelItem[] = [
  {
    key: 'gemma4',
    id: '@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B MoE',
    tier: 'Balanced',
    description: 'Default balanced MoE model',
    neuronsPerMillionInput: 9_091,
    neuronsPerMillionOutput: 27_273,
  },
  {
    key: 'llama32',
    id: '@cf/meta/llama-3.2-3b-instruct',
    name: 'Llama 3.2 3B',
    tier: 'Fast',
    description: 'Ultra-fast lightweight model',
    neuronsPerMillionInput: 4_625,
    neuronsPerMillionOutput: 30_475,
  },
  {
    key: 'gemma3',
    id: '@cf/google/gemma-3-12b-it',
    name: 'Gemma 3 12B',
    tier: 'Multilingual',
    description: 'Strong multilingual prose',
    neuronsPerMillionInput: 31_371,
    neuronsPerMillionOutput: 50_560,
  },
  {
    key: 'deepseek',
    id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    name: 'DeepSeek R1 32B',
    tier: 'Reasoning',
    description: 'Heavy reasoning model',
    neuronsPerMillionInput: 45_170,
    neuronsPerMillionOutput: 443_756,
  },
];

const SAMPLE_EN = `# 🚀 Q4 Release Summary

Welcome to **RichMessage Studio** — powered by Telegram Bot API 10.1+ & Cloudflare Workers.

> [!TIP]
> Markdown converts via **Fast Path** at **0 Neurons**. Click any AI Slow Path button above to transform unstructured notes automatically!

| Pipeline | Latency | Daily Cost | Best For |
| :--- | :---: | :---: | :--- |
| **⚡ Fast Path** | Instant | \`0 Neurons\` | Markdown & \`.md\` files |
| **🤖 Slow Path** | Streaming | Workers AI | Raw notes & summaries |

<details>
<summary>Technical Architecture Highlights</summary>

- **Edge Hosting:** Single Cloudflare Worker serving Webhook + API + Static Mini App
- **Auth Security:** HMAC-SHA256 \`initData\` verification + optional \`ALLOWED_CHAT_IDS\`
- **Fallback Safety:** Auto-validates 32,768 chars, 500 blocks & 20 table columns

</details>

\`\`\`ts
await telegram.sendRichMessage({
  chat_id: user.id,
  rich_message: { html },
});
\`\`\`

:::footer
Built for Telegram Bot API 10.1+ · Supports Dark/Light themes & RTL/LTR
:::`;

const SAMPLE_FA = `# ✨ گزارش وضعیت پروژه

این یک نمونه پیام **RichMessage** با تشخیص خودکار راست‌به‌چپ (**RTL**) در تلگرام است.

> [!IMPORTANT]
> مسیر سریع (**Fast Path**) بدون مصرف هیچ نورونی (0 Neurons) متن مارک‌داون فارسی شما را به پیام غنی تلگرام تبدیل می‌کند.

| بخش | وضعیت | توضیحات |
| :--- | :---: | :--- |
| مسیر سریع (Fast Path) | ✅ فعال | تبدیل آنی مارک‌داون، جدول و کد |
| مسیر هوشمند (Slow Path) | ✅ فعال | ساختاردهی با مدل \`Gemma 4 26B\` |
| کنترل دسترسی | 🔒 انعطاف‌پذیر | حالت عمومی یا لیست مجاز |

<details>
<summary>جزئیات تکمیلی و نکات فنی</summary>

- پشتیبانی کامل از زبان‌های **فارسی** و **عربی** همراه با اصطلاحات انگلیسی
- نمایش پیش‌نمایش زنده مطابق با تم روشن و تاریک تلگرام
- امکان ارسال مستقیم به چت با دکمه اصلی تلگرام

</details>

:::footer
ساخته‌شده با Cloudflare Workers و Telegram Bot API 10.1+
:::`;

export function App() {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [inTelegram] = useState(() => isInsideTelegram());
  const [inlineMode, setInlineMode] = useState(() => isInlineLaunchMode());
  const [themeScheme, setThemeScheme] = useState<'light' | 'dark'>(() =>
    applyTelegramTheme(),
  );
  const [manualTheme, setManualTheme] = useState<'light' | 'dark' | undefined>(
    undefined,
  );

  const [activeTab, setActiveTab] = useState<'write' | 'preview'>('write');
  const [editorText, setEditorText] = useState<string>(() => {
    const prefill = getInitialPrefillText();
    if (prefill) return prefill;
    // Start with a clean editor when opened specifically to compose an inline message
    return isInlineLaunchMode() ? '' : SAMPLE_EN;
  });
  const [previousTextBeforeAi, setPreviousTextBeforeAi] = useState<string | null>(
    null,
  );
  const [isAiOutput, setIsAiOutput] = useState(false);
  const [direction, setDirection] = useState<DirectionMode>('auto');

  const [models, setModels] = useState<ModelItem[]>(FALLBACK_MODELS);
  const [selectedModel, setSelectedModel] = useState<string>(FALLBACK_MODELS[0]!.id);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [accessMode, setAccessMode] = useState<'public' | 'private'>('public');

  const [activeAiAction, setActiveAiAction] = useState<AiAction | null>(null);
  const [lastCostLabel, setLastCostLabel] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{
    kind: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [forbiddenMessage, setForbiddenMessage] = useState<string | null>(null);
  const [bootLoading, setBootLoading] = useState<boolean>(inTelegram);

  // Instant 60fps local preview using the exact same Fast Path parser as the Worker!
  const preview = useMemo(
    () =>
      parseMarkdownToRichMessage(editorText, {
        direction,
        enforceLimits: false,
      }),
    [editorText, direction],
  );

  const showToast = (kind: 'success' | 'error' | 'info', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((current) => (current?.text === text ? null : current));
    }, 4200);
  };

  // Initialize Telegram WebApp SDK + theme listeners
  useEffect(() => {
    const tg = getTelegramWebApp();
    if (!tg) return;
    tg.ready();
    tg.expand();

    const handleThemeChanged = () => {
      if (!manualTheme) {
        setThemeScheme(applyTelegramTheme());
      }
    };
    tg.onEvent('themeChanged', handleThemeChanged);
    return () => {
      tg.offEvent('themeChanged', handleThemeChanged);
    };
  }, [manualTheme]);

  // Bootstrap authenticated user session, preferences, quota, and optional pre-loaded draft
  useEffect(() => {
    if (!inTelegram) {
      setBootLoading(false);
      return;
    }

    let cancelled = false;
    const draftId = getInitialDraftId();

    studioApi
      .bootstrap(draftId)
      .then((data) => {
        if (cancelled) return;
        setModels(data.models);
        setSelectedModel(data.preferences.model);
        setQuota(data.quota);
        setAccessMode(data.accessMode);
        if (data.draft) {
          setEditorText(data.draft.sourceText || data.draft.richHtml);
          setIsAiOutput(data.draft.path === 'slow');
          showToast('info', 'Loaded your message draft into Rich Studio.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 403) {
          setForbiddenMessage(err.message);
        } else {
          showToast(
            'error',
            err instanceof Error ? err.message : 'Failed to connect to server.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setBootLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [inTelegram]);

  const handleToggleTheme = () => {
    const next = themeScheme === 'dark' ? 'light' : 'dark';
    setManualTheme(next);
    setThemeScheme(applyTelegramTheme(next));
    triggerHaptic('selection');
  };

  const handleSelectModel = async (modelId: string) => {
    setSelectedModel(modelId);
    triggerHaptic('selection');
    if (!inTelegram) return;
    try {
      await studioApi.updatePreferences({ model: modelId });
      const chosen = models.find((m) => m.id === modelId);
      showToast('info', `Switched default model to ${chosen?.name ?? modelId}`);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'Failed to save model preference.',
      );
    }
  };

  const handleRefreshQuota = async () => {
    if (!inTelegram) return;
    try {
      const { quota: fresh } = await studioApi.refreshQuota();
      setQuota(fresh);
      triggerHaptic('light');
    } catch {
      // Ignore refresh error silently
    }
  };

  const handleRunAiAction = async (action: AiAction) => {
    if (!editorText.trim()) {
      showToast('error', 'Enter some text first before running AI Assistant.');
      return;
    }
    if (!inTelegram) {
      showToast(
        'info',
        'Open this Mini App inside Telegram to run authenticated Workers AI actions.',
      );
      return;
    }

    triggerHaptic('medium');
    setActiveAiAction(action);

    try {
      const result = await studioApi.transformWithAi({
        text: editorText,
        action,
        model: selectedModel,
        direction,
      });

      setPreviousTextBeforeAi(editorText);
      setEditorText(result.html);
      setIsAiOutput(true);
      setQuota(result.quota);
      setLastCostLabel(
        `${result.neuronsConsumed.toFixed(1)} N · ${result.modelName}`,
      );
      triggerHaptic('success');
      showToast(
        'success',
        `Enhanced with ${result.modelName} (${result.neuronsConsumed.toFixed(1)} Neurons).`,
      );
      // On mobile, switch straight to Preview so the user sees the formatted result
      if (window.innerWidth < 1024) {
        setActiveTab('preview');
      }
    } catch (err) {
      triggerHaptic('error');
      showToast(
        'error',
        err instanceof Error ? err.message : 'AI transformation failed.',
      );
    } finally {
      setActiveAiAction(null);
    }
  };

  const handleUndoAi = () => {
    if (previousTextBeforeAi === null) return;
    setEditorText(previousTextBeforeAi);
    setPreviousTextBeforeAi(null);
    setIsAiOutput(false);
    triggerHaptic('light');
  };

  const handleSendToChat = async () => {
    if (sending) return;
    if (!preview.validation.valid || !preview.html.trim()) {
      triggerHaptic('error');
      showToast(
        'error',
        preview.validation.errors[0] ?? 'Cannot send an empty or invalid RichMessage.',
      );
      return;
    }
    if (!inTelegram) {
      showToast(
        'info',
        'Open Rich Studio from your Telegram bot to publish directly to your chat.',
      );
      return;
    }

    setSending(true);
    const mainBtn = getTelegramWebApp()?.MainButton;
    mainBtn?.showProgress(false);

    try {
      const res = await studioApi.sendRichMessage({
        text: editorText,
        html: preview.html,
        direction,
        attachStudioButton: true,
      });
      triggerHaptic('success');
      showToast(
        'success',
        res.usedFallback
          ? 'Sent to chat (using safe standard HTML fallback).'
          : '✨ RichMessage sent to your Telegram chat!',
      );
    } catch (err) {
      triggerHaptic('error');
      showToast(
        'error',
        err instanceof Error ? err.message : 'Failed to send RichMessage.',
      );
    } finally {
      mainBtn?.hideProgress();
      setSending(false);
    }
  };

  const handleShareInline = async () => {
    if (sending) return;
    if (!preview.validation.valid || !preview.html.trim()) {
      triggerHaptic('error');
      showToast(
        'error',
        preview.validation.errors[0] ?? 'Cannot share an empty or invalid RichMessage.',
      );
      return;
    }
    if (!inTelegram) {
      showToast(
        'info',
        'Open Rich Studio inside Telegram to share long RichMessages (>256 chars) into any chat.',
      );
      return;
    }

    setSending(true);
    const mainBtn = getTelegramWebApp()?.MainButton;
    mainBtn?.showProgress(false);

    try {
      const prepared = await studioApi.prepareInlineShare({
        text: editorText,
        html: preview.html,
        direction,
      });

      const outcome = await shareHybridInlineResult(
        prepared.preparedMessageId,
        prepared.inlineQuery,
      );

      if (outcome === 'shared') {
        triggerHaptic('success');
        showToast('success', '✨ RichMessage shared to your selected chat!');
      } else if (outcome === 'switched') {
        triggerHaptic('success');
        showToast(
          'info',
          `Switched to Inline Mode (${prepared.inlineQuery}) — pick a chat to send!`,
        );
      } else if (outcome === 'cancelled') {
        showToast('info', 'Share cancelled. Your draft is still ready here.');
      } else {
        showToast(
          'info',
          `Ready to share! Type "@bot ${prepared.inlineQuery}" in any chat.`,
        );
      }
    } catch (err) {
      triggerHaptic('error');
      showToast(
        'error',
        err instanceof Error ? err.message : 'Failed to prepare inline share.',
      );
    } finally {
      mainBtn?.hideProgress();
      setSending(false);
    }
  };

  // Keep latest primary action handler in a ref so Telegram MainButton listener never goes stale
  const primaryActionRef = useRef(handleSendToChat);
  primaryActionRef.current = inlineMode ? handleShareInline : handleSendToChat;

  useEffect(() => {
    const mainBtn = getTelegramWebApp()?.MainButton;
    if (!mainBtn || !inTelegram || forbiddenMessage) return;

    const onClick = () => {
      void primaryActionRef.current();
    };

    const buttonLabel = sending
      ? inlineMode
        ? 'Preparing Inline Share…'
        : 'Sending RichMessage…'
      : inlineMode
        ? '📤 Share RichMessage to Any Chat'
        : 'Send RichMessage to Chat';

    mainBtn.setParams({
      text: buttonLabel,
      is_visible: true,
      is_active: preview.validation.valid && !sending && activeAiAction === null,
    });
    mainBtn.onClick(onClick);

    return () => {
      mainBtn.offClick(onClick);
    };
  }, [
    inTelegram,
    inlineMode,
    forbiddenMessage,
    preview.validation.valid,
    sending,
    activeAiAction,
  ]);

  // --- Unauthorized Private Bot Screen ---
  if (forbiddenMessage) {
    return (
      <div class="flex min-h-screen items-center justify-center p-6">
        <div
          class="w-full max-w-md rounded-2xl border p-6 text-center shadow-lg"
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
          }}
        >
          <div class="mb-3 text-4xl">⛔</div>
          <h2 class="mb-2 text-lg font-bold">Access Restricted</h2>
          <p class="mb-4 text-sm" style={{ color: 'var(--tg-hint)' }}>
            {forbiddenMessage}
          </p>
          <p
            class="rounded-xl p-3 text-xs"
            style={{
              backgroundColor: 'var(--tg-secondary-bg)',
              color: 'var(--tg-hint)',
            }}
          >
            This instance is configured with <code>ALLOWED_CHAT_IDS</code> in Private Mode.
            Ask the bot owner to add your Telegram User ID to the environment allowlist.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      class="flex h-dvh flex-col overflow-hidden"
      style={{ height: 'var(--tg-viewport-stable-height, 100dvh)' }}
    >
      <Header
        models={models}
        selectedModel={selectedModel}
        onSelectModel={handleSelectModel}
        quota={quota}
        onRefreshQuota={handleRefreshQuota}
        accessMode={accessMode}
        themeScheme={themeScheme}
        onToggleTheme={handleToggleTheme}
      />

      <AiActionBar
        onRunAction={handleRunAiAction}
        activeAction={activeAiAction}
        disabled={bootLoading || !editorText.trim()}
        canUndo={previousTextBeforeAi !== null}
        onUndo={handleUndoAi}
        lastCostLabel={lastCostLabel}
      />

      {/* Hybrid Inline Mode Banner / Quick Destination Toggle */}
      <div
        class="shrink-0 border-b px-3 py-1.5"
        style={{
          backgroundColor: inlineMode
            ? 'color-mix(in srgb, var(--tg-accent) 12%, var(--tg-bg))'
            : 'color-mix(in srgb, var(--tg-secondary-bg) 45%, var(--tg-bg))',
          borderColor: 'var(--tg-border)',
        }}
      >
        <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 text-[11px]">
          <span style={{ color: inlineMode ? 'var(--tg-accent)' : 'var(--tg-hint)' }}>
            {inlineMode
              ? '🔗 Hybrid Inline Mode · Bypass 256-char inline cap & share up to 32,768 chars into any chat'
              : '💬 Direct Chat Mode · Or share up to 32,768 chars into any group/channel via Inline Share'}
          </span>
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('selection');
                setInlineMode((v) => !v);
              }}
              class="cursor-pointer rounded-md border px-2 py-0.5 font-semibold transition"
              style={{
                backgroundColor: 'var(--tg-bg)',
                borderColor: 'var(--tg-border)',
                color: 'var(--tg-text)',
              }}
            >
              {inlineMode ? 'Switch to Bot DM' : '📤 Share to Any Chat (256+ ch)'}
            </button>
          </div>
        </div>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div class="fixed bottom-20 left-1/2 z-50 w-[92%] max-w-md -translate-x-1/2 lg:bottom-6">
          <div
            class={`rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg backdrop-blur-md ${
              toast.kind === 'error'
                ? 'border-rose-500/40 bg-rose-500/95 text-white'
                : toast.kind === 'success'
                  ? 'border-emerald-500/40 bg-emerald-600/95 text-white'
                  : 'border-sky-500/40 bg-slate-900/90 text-white'
            }`}
          >
            {toast.text}
          </div>
        </div>
      )}

      {/* Mobile Tab Bar (Hidden on desktop split-view) */}
      <div
        class="flex shrink-0 border-b px-3 py-1.5 lg:hidden"
        style={{
          backgroundColor: 'var(--tg-bg)',
          borderColor: 'var(--tg-border)',
        }}
      >
        <div
          class="grid w-full grid-cols-2 rounded-xl p-1"
          style={{ backgroundColor: 'var(--tg-secondary-bg)' }}
        >
          <button
            type="button"
            onClick={() => {
              triggerHaptic('selection');
              setActiveTab('write');
            }}
            class="cursor-pointer rounded-lg py-1.5 text-xs font-semibold transition"
            style={
              activeTab === 'write'
                ? {
                    backgroundColor: 'var(--tg-bg)',
                    color: 'var(--tg-text)',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
                  }
                : { color: 'var(--tg-hint)' }
            }
          >
            ✏️ Write / Edit
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('selection');
              setActiveTab('preview');
            }}
            class="cursor-pointer rounded-lg py-1.5 text-xs font-semibold transition"
            style={
              activeTab === 'preview'
                ? {
                    backgroundColor: 'var(--tg-bg)',
                    color: 'var(--tg-text)',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
                  }
                : { color: 'var(--tg-hint)' }
            }
          >
            👁 Live Preview
          </button>
        </div>
      </div>

      {/* Main Dual-Pane (Desktop) / Tabbed (Mobile) Workspace */}
      <main class="mx-auto grid min-h-0 w-full max-w-6xl flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden lg:grid-cols-2">
        {/* Editor Pane */}
        <section
          class={`flex min-h-0 flex-col overflow-hidden border-e ${
            activeTab === 'write' ? 'flex' : 'hidden lg:flex'
          }`}
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
          }}
        >
          <div class="shrink-0">
            <Toolbar
              textareaRef={textareaRef}
              value={editorText}
              onChange={(val) => {
                setEditorText(val);
                setIsAiOutput(false);
              }}
              direction={direction}
              onDirectionChange={setDirection}
              onLoadSample={(lang) => {
                triggerHaptic('light');
                setEditorText(lang === 'fa' ? SAMPLE_FA : SAMPLE_EN);
                setIsAiOutput(false);
                setPreviousTextBeforeAi(null);
              }}
            />
          </div>

          <textarea
            ref={textareaRef}
            dir={preview.isRtl ? 'rtl' : 'ltr'}
            value={editorText}
            onInput={(e) => {
              setEditorText((e.target as HTMLTextAreaElement).value);
              setIsAiOutput(false);
            }}
            placeholder="Write raw notes, Markdown, tables, or <details> sections here…"
            spellcheck={false}
            class="studio-scroll min-h-0 w-full flex-1 resize-none overflow-y-auto overscroll-contain p-4 pb-10 font-mono text-[13.5px] leading-relaxed outline-none"
            style={{
              backgroundColor: 'var(--tg-bg)',
              color: 'var(--tg-text)',
            }}
          />
        </section>

        {/* Live Telegram Preview Pane */}
        <section
          class={`flex min-h-0 flex-col overflow-hidden ${
            activeTab === 'preview' ? 'flex' : 'hidden lg:flex'
          }`}
          style={{ backgroundColor: 'var(--tg-chat-bg)' }}
        >
          <TelegramPreview
            html={preview.html}
            isRtl={preview.isRtl}
            validation={preview.validation}
            isAiOutput={isAiOutput}
          />
        </section>
      </main>

      {/* Fallback Publish Button (visible in desktop browser preview or when MainButton isn't shown) */}
      {!inTelegram && (
        <div
          class="shrink-0 border-t px-4 py-3"
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
          }}
        >
          <div class="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <span class="text-xs" style={{ color: 'var(--tg-hint)' }}>
              Previewing outside Telegram · Native <code>MainButton</code> activates automatically inside Telegram.
            </span>
            <button
              type="button"
              onClick={handleSendToChat}
              disabled={!preview.validation.valid || sending}
              class="cursor-pointer rounded-xl px-4 py-2 text-xs font-bold shadow-sm transition active:scale-95 disabled:opacity-50"
              style={{
                backgroundColor: 'var(--tg-button)',
                color: 'var(--tg-button-text)',
              }}
            >
              Send RichMessage to Chat
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
