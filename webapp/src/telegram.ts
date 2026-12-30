export interface TelegramThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
  section_bg_color?: string;
  header_bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  accent_text_color?: string;
  destructive_text_color?: string;
  section_separator_color?: string;
}

export interface TelegramMainButton {
  text: string;
  color: string;
  textColor: string;
  isVisible: boolean;
  isActive: boolean;
  isProgressVisible: boolean;
  setText(text: string): TelegramMainButton;
  onClick(cb: () => void): TelegramMainButton;
  offClick(cb: () => void): TelegramMainButton;
  show(): TelegramMainButton;
  hide(): TelegramMainButton;
  enable(): TelegramMainButton;
  disable(): TelegramMainButton;
  showProgress(leaveActive?: boolean): TelegramMainButton;
  hideProgress(): TelegramMainButton;
  setParams(params: {
    text?: string;
    color?: string;
    text_color?: string;
    is_active?: boolean;
    is_visible?: boolean;
  }): TelegramMainButton;
}

export interface TelegramHapticFeedback {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  selectionChanged(): void;
}

export interface TelegramWebAppSdk {
  initData: string;
  initDataUnsafe?: {
    user?: {
      id: number;
      first_name: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };
    start_param?: string;
  };
  version?: string;
  platform?: string;
  colorScheme?: 'light' | 'dark';
  themeParams?: TelegramThemeParams;
  isExpanded?: boolean;
  MainButton?: TelegramMainButton;
  HapticFeedback?: TelegramHapticFeedback;
  ready(): void;
  expand(): void;
  close(): void;
  onEvent(eventType: string, cb: () => void): void;
  offEvent(eventType: string, cb: () => void): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  switchInlineQuery?(
    query: string,
    choose_chat_types?: Array<'users' | 'bots' | 'groups' | 'channels'>,
  ): void;
  shareMessage?(msgId: string, callback?: (sent: boolean) => void): void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppSdk;
    };
  }
}

export function getTelegramWebApp(): TelegramWebAppSdk | null {
  return window.Telegram?.WebApp ?? null;
}

export function isInsideTelegram(): boolean {
  const tg = getTelegramWebApp();
  return Boolean(tg && tg.initData && tg.initData.length > 0);
}

export function getTelegramInitData(): string {
  return getTelegramWebApp()?.initData ?? '';
}

export function getInitialDraftId(): string | null {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('draft')?.trim();
  if (fromQuery) return fromQuery;

  const startParam = getTelegramWebApp()?.initDataUnsafe?.start_param?.trim();
  if (startParam?.startsWith('draft_')) {
    return startParam.slice(6);
  }
  return null;
}

export function isInlineLaunchMode(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.get('inline') === '1';
}

export function getInitialPrefillText(): string | null {
  const params = new URLSearchParams(window.location.search);
  const text = params.get('text');
  return text && text.trim() ? text : null;
}

/**
 * Shares a full (up to 32,768-char) RichMessage prepared on the backend into any chat:
 * 1. Prefers Telegram's native `shareMessage(preparedMessageId)` (1-tap chat picker).
 * 2. Falls back seamlessly to `switchInlineQuery("draft:<id>")` (only 14 chars — bypasses 256-char limit).
 */
export function shareHybridInlineResult(
  preparedMessageId: string | null,
  inlineQuery: string,
): Promise<'shared' | 'switched' | 'cancelled' | 'unsupported'> {
  const tg = getTelegramWebApp();
  if (!tg) return Promise.resolve('unsupported');

  if (preparedMessageId && typeof tg.shareMessage === 'function') {
    return new Promise((resolve) => {
      try {
        tg.shareMessage!(preparedMessageId, (sent) => {
          resolve(sent ? 'shared' : 'cancelled');
        });
      } catch {
        if (typeof tg.switchInlineQuery === 'function') {
          tg.switchInlineQuery(inlineQuery, [
            'users',
            'groups',
            'channels',
            'bots',
          ]);
          resolve('switched');
        } else {
          resolve('unsupported');
        }
      }
    });
  }

  if (typeof tg.switchInlineQuery === 'function') {
    try {
      tg.switchInlineQuery(inlineQuery, ['users', 'groups', 'channels', 'bots']);
      return Promise.resolve('switched');
    } catch {
      return Promise.resolve('unsupported');
    }
  }

  return Promise.resolve('unsupported');
}

export function applyTelegramTheme(forcedScheme?: 'light' | 'dark'): 'light' | 'dark' {
  const tg = getTelegramWebApp();
  const root = document.documentElement;
  const tp = tg?.themeParams ?? {};

  const detectedScheme: 'light' | 'dark' =
    forcedScheme ??
    tg?.colorScheme ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  root.dataset.theme = detectedScheme;

  const defaults =
    detectedScheme === 'dark'
      ? {
          bg: '#17212b',
          secondaryBg: '#0e1621',
          sectionBg: '#1e2c3a',
          text: '#f5f5f5',
          hint: '#8b9bab',
          link: '#6ab3f3',
          button: '#5288c1',
          buttonText: '#ffffff',
          accent: '#6ab2f2',
          destructive: '#ec3942',
          border: 'rgba(255, 255, 255, 0.09)',
          bubbleBg: '#182533',
          chatBg: '#0e1621',
        }
      : {
          bg: '#ffffff',
          secondaryBg: '#f4f6f9',
          sectionBg: '#ffffff',
          text: '#111827',
          hint: '#6b7280',
          link: '#2481cc',
          button: '#2481cc',
          buttonText: '#ffffff',
          accent: '#2481cc',
          destructive: '#dc2626',
          border: 'rgba(17, 24, 39, 0.1)',
          bubbleBg: '#ffffff',
          chatBg: '#e5eff7',
        };

  // Only overlay Telegram themeParams when not manually overriding scheme outside Telegram
  const useTp = !forcedScheme && isInsideTelegram();

  root.style.setProperty('--tg-bg', (useTp && tp.bg_color) || defaults.bg);
  root.style.setProperty(
    '--tg-secondary-bg',
    (useTp && tp.secondary_bg_color) || defaults.secondaryBg,
  );
  root.style.setProperty(
    '--tg-section-bg',
    (useTp && tp.section_bg_color) || defaults.sectionBg,
  );
  root.style.setProperty('--tg-text', (useTp && tp.text_color) || defaults.text);
  root.style.setProperty('--tg-hint', (useTp && tp.hint_color) || defaults.hint);
  root.style.setProperty('--tg-link', (useTp && tp.link_color) || defaults.link);
  root.style.setProperty(
    '--tg-button',
    (useTp && tp.button_color) || defaults.button,
  );
  root.style.setProperty(
    '--tg-button-text',
    (useTp && tp.button_text_color) || defaults.buttonText,
  );
  root.style.setProperty(
    '--tg-accent',
    (useTp && tp.accent_text_color) || defaults.accent,
  );
  root.style.setProperty(
    '--tg-destructive',
    (useTp && tp.destructive_text_color) || defaults.destructive,
  );
  root.style.setProperty(
    '--tg-border',
    (useTp && tp.section_separator_color) || defaults.border,
  );
  root.style.setProperty('--tg-bubble-bg', (useTp && tp.bg_color) || defaults.bubbleBg);
  root.style.setProperty(
    '--tg-chat-bg',
    (useTp && tp.secondary_bg_color) || defaults.chatBg,
  );

  return detectedScheme;
}

export function triggerHaptic(
  kind: 'light' | 'medium' | 'success' | 'error' | 'warning' | 'selection',
): void {
  const haptic = getTelegramWebApp()?.HapticFeedback;
  if (!haptic) return;
  try {
    if (kind === 'selection') {
      haptic.selectionChanged();
    } else if (kind === 'light' || kind === 'medium') {
      haptic.impactOccurred(kind);
    } else {
      haptic.notificationOccurred(kind);
    }
  } catch {
    // Ignore on unsupported Telegram Web clients
  }
}
