// @vitest-environment happy-dom
import { createRef, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toolbar } from '../../../../webapp/src/components/Toolbar';

describe('webapp/src/components/Toolbar.tsx', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('inserts RichMessage snippets, switches RTL/LTR direction, and loads language samples', () => {
    const textareaRef = createRef<HTMLTextAreaElement>();
    const onChange = vi.fn();
    const onDirectionChange = vi.fn();
    const onLoadSample = vi.fn();

    const container = document.createElement('div');
    document.body.appendChild(container);

    render(
      <Toolbar
        textareaRef={textareaRef}
        value=""
        onChange={onChange}
        direction="auto"
        onDirectionChange={onDirectionChange}
        onLoadSample={onLoadSample}
      />,
      container,
    );

    const buttons = Array.from(container.querySelectorAll('button'));
    const tableBtn = buttons.find((b) => b.textContent === 'Table')!;
    tableBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining('| Feature |'));

    const rtlBtn = buttons.find((b) => b.textContent?.toLowerCase() === 'rtl')!;
    rtlBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onDirectionChange).toHaveBeenCalledWith('rtl');

    const faBtn = buttons.find((b) => b.textContent === 'فارسی')!;
    faBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onLoadSample).toHaveBeenCalledWith('fa');
  });
});
