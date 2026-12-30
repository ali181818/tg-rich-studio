// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelItem, QuotaInfo } from '../../../../webapp/src/api';
import { Header } from '../../../../webapp/src/components/Header';

const MODELS: ModelItem[] = [
  {
    key: 'gemma4',
    id: '@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B MoE',
    tier: 'Balanced',
    description: 'Default balanced MoE model',
    neuronsPerMillionInput: 9091,
    neuronsPerMillionOutput: 27273,
  },
  {
    key: 'm_glm',
    id: '@cf/zai-org/glm-4.7-flash',
    name: 'GLM 4.7 Flash',
    tier: 'Fast',
    description: 'Fast lightweight model',
    neuronsPerMillionInput: 5455,
    neuronsPerMillionOutput: 16364,
    contextWindow: 128000,
  },
];

const QUOTA: QuotaInfo = {
  dateUtc: '2026-12-30',
  limit: 10000,
  used: 1550,
  remaining: 8450,
  remainingPercent: 84.5,
  usedPercent: 15.5,
  source: 'kv_estimate',
  requests: 5,
  inputTokens: 1200,
  outputTokens: 600,
  resetIn: '12h 10m',
  resetAtUtc: '2026-12-31T00:00:00.000Z',
  byModel: {},
};

describe('webapp/src/components/Header.tsx', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders custom model picker popover, live Neuron quota, and handles model/theme toggles', async () => {
    const onSelectModel = vi.fn();
    const onToggleTheme = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);

    render(
      <Header
        models={MODELS}
        selectedModel={MODELS[0]!.id}
        onSelectModel={onSelectModel}
        quota={QUOTA}
        onRefreshQuota={vi.fn().mockResolvedValue(undefined)}
        accessMode="private"
        themeScheme="dark"
        onToggleTheme={onToggleTheme}
      />,
      container,
    );

    expect(container.textContent).toContain('Rich Studio');
    expect(container.textContent).toContain('Private');
    expect(container.textContent).toContain('Gemma 4 26B MoE');
    expect(container.textContent).toContain('8,450');

    // Open custom model selector popover
    const trigger = container.querySelector(
      'button[aria-haspopup="listbox"]',
    )!;
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    const options = Array.from(container.querySelectorAll('[role="option"]'));
    expect(options.length).toBe(2);

    const glmOption = options.find((el) =>
      el.textContent?.includes('GLM 4.7 Flash'),
    )!;
    glmOption.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSelectModel).toHaveBeenCalledWith('@cf/zai-org/glm-4.7-flash');

    const themeBtn = container.querySelector('button[aria-label="Toggle theme"]')!;
    themeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });
});
