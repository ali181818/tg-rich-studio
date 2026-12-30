// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTelegramTheme,
  getInitialDraftId,
  getTelegramInitData,
  isInsideTelegram,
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
});
