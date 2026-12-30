// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiActionBar } from '../../../../webapp/src/components/AiActionBar';

describe('webapp/src/components/AiActionBar.tsx', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders all 4 Slow Path AI Assistant actions, triggers callbacks, and supports Undo AI', () => {
    const onRunAction = vi.fn();
    const onUndo = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);

    render(
      <AiActionBar
        onRunAction={onRunAction}
        activeAction={null}
        disabled={false}
        canUndo={true}
        onUndo={onUndo}
        lastCostLabel="14.2 N · Gemma 4 26B MoE"
      />,
      container,
    );

    expect(container.textContent).toContain('Structure Raw Text');
    expect(container.textContent).toContain('Convert to Table');
    expect(container.textContent).toContain('Summarize with Collapsible Sections');
    expect(container.textContent).toContain('Fix Formatting');
    expect(container.textContent).toContain('14.2 N · Gemma 4 26B MoE');

    const buttons = Array.from(container.querySelectorAll('button'));
    const tableAction = buttons.find((b) =>
      b.textContent?.includes('Convert to Table'),
    )!;
    tableAction.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onRunAction).toHaveBeenCalledWith('table');

    const undoBtn = buttons.find((b) => b.textContent?.includes('Undo AI'))!;
    undoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });
});
