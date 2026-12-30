// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { TelegramPreview } from '../../../../webapp/src/components/TelegramPreview';

describe('webapp/src/components/TelegramPreview.tsx', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders RTL/LTR RichMessage preview, limit telemetry, warnings, and interactive spoilers', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    render(
      <TelegramPreview
        html="<h1>گزارش</h1><p><tg-spoiler>راز</tg-spoiler></p>"
        isRtl={true}
        isAiOutput={false}
        validation={{
          valid: true,
          charCount: 52,
          maxChars: 32768,
          blockCount: 2,
          maxBlocks: 500,
          maxTableColumns: 3,
          maxAllowedTableColumns: 20,
          maxNestingDepth: 2,
          maxAllowedNestingDepth: 16,
          warnings: ['Advisory warning'],
          errors: [],
        }}
      />,
      container,
    );

    const previewRoot = container.querySelector('.tg-rich-preview')!;
    expect(previewRoot.getAttribute('dir')).toBe('rtl');
    expect(container.textContent).toContain('RTL ←');
    expect(container.textContent).toContain('Fast Path (0 N)');
    expect(container.textContent).toContain('3/20 cols');
    expect(container.textContent).toContain('Advisory warning');

    const spoiler = container.querySelector('tg-spoiler')!;
    expect(spoiler.classList.contains('revealed')).toBe(false);
    spoiler.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(spoiler.classList.contains('revealed')).toBe(true);
  });
});
