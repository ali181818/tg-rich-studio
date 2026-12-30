// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../webapp/src/App';

describe('webapp/src/App.tsx', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete window.Telegram;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders dual-pane editor & live preview and updates HTML on input', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    render(<App />, container);

    const textarea = container.querySelector('textarea')!;
    expect(textarea).toBeTruthy();

    textarea.value = '# Live Mirror Test\n\n**Bold** works immediately.';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    // Flush Preact microtask re-render queue
    await new Promise((r) => setTimeout(r, 0));

    expect(container.querySelector('.tg-rich-preview')?.innerHTML).toContain(
      '<h1>Live Mirror Test</h1>',
    );
  });

  it('shows Access Restricted screen when Telegram bootstrap returns 403 Forbidden', async () => {
    window.Telegram = {
      WebApp: {
        initData: 'auth_date=1&hash=abc',
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: '⛔ Unauthorized access. This bot is private.',
          code: 'FORBIDDEN',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const container = document.createElement('div');
    document.body.appendChild(container);
    render(<App />, container);

    // Flush microtasks for bootstrap effect promise
    await new Promise((r) => setTimeout(r, 20));

    expect(container.textContent).toContain('Access Restricted');
    expect(container.textContent).toContain('ALLOWED_CHAT_IDS');
  });
});
