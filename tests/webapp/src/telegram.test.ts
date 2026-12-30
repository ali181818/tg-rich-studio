// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTelegramTheme,
  getInitialDraftId,
  getInitialPrefillText,
  getTelegramInitData,
  isInlineLaunchMode,
  isInsideTelegram,
  shareHybridInlineResult,
  triggerHaptic,
} from '../../../webapp/src/telegram';

describe('webapp/src/telegram.ts', () => {
  afterEach(() => {
    delete window.Telegram;
    window.history.replaceState({}, '', '/');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('style');
  });

  it('detects Telegram WebApp context, initData, and draft query/start_param', () => {
    expect(isInsideTelegram()).toBe(false);
    expect(getTelegramInitData()).toBe('');

    window.history.replaceState({}, '', '/?draft=abc999');
    expect(getInitialDraftId()).toBe('abc999');

    window.history.replaceState({}, '', '/');
    window.Telegram = {
      WebApp: {
        initData: 'user=%7B%22id%22%3A1%7D&hash=1234',
        initDataUnsafe: { start_param: 'draft_xyz789' },
        colorScheme: 'dark',
        themeParams: {
          bg_color: '#112233',
          text_color: '#fafafa',
        },
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    expect(isInsideTelegram()).toBe(true);
    expect(getInitialDraftId()).toBe('xyz789');

    const scheme = applyTelegramTheme();
    expect(scheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--tg-bg')).toBe(
      '#112233',
    );
  });

  it('invokes Telegram HapticFeedback methods safely', () => {
    const impactOccurred = vi.fn();
    const notificationOccurred = vi.fn();
    const selectionChanged = vi.fn();

    window.Telegram = {
      WebApp: {
        initData: 'x',
        HapticFeedback: {
          impactOccurred,
          notificationOccurred,
          selectionChanged,
        },
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    triggerHaptic('light');
    triggerHaptic('success');
    triggerHaptic('selection');

    expect(impactOccurred).toHaveBeenCalledWith('light');
    expect(notificationOccurred).toHaveBeenCalledWith('success');
    expect(selectionChanged).toHaveBeenCalledTimes(1);
  });

  it('supports Hybrid Inline launch detection, text prefill, shareMessage, and switchInlineQuery fallback', async () => {
    window.history.replaceState({}, '', '/?inline=1&text=Hello%20World');
    expect(isInlineLaunchMode()).toBe(true);
    expect(getInitialPrefillText()).toBe('Hello World');

    const shareMessage = vi.fn((_id: string, cb?: (sent: boolean) => void) => cb?.(true));
    const switchInlineQuery = vi.fn();

    window.Telegram = {
      WebApp: {
        initData: 'x',
        shareMessage,
        switchInlineQuery,
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    expect(await shareHybridInlineResult('prep_1', 'draft:abc12345')).toBe('shared');
    expect(shareMessage).toHaveBeenCalledWith('prep_1', expect.any(Function));

    // When preparedMessageId is null, falls back to switchInlineQuery("draft:<id>")
    expect(await shareHybridInlineResult(null, 'draft:abc12345')).toBe('switched');
    expect(switchInlineQuery).toHaveBeenCalledWith('draft:abc12345', [
      'users',
      'groups',
      'channels',
      'bots',
    ]);
  });
});
