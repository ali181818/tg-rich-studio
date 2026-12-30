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
    description: 'Default',
    neuronsPerMillionInput: 9091,
    neuronsPerMillionOutput: 27273,
  },
  {
    key: 'llama32',
    id: '@cf/meta/llama-3.2-3b-instruct',
    name: 'Llama 3.2 3B',
    tier: 'Fast',
    description: 'Fast',
    neuronsPerMillionInput: 4625,
    neuronsPerMillionOutput: 30475,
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

  it('renders model selector, live remaining Neuron quota, and handles model/theme toggles', () => {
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
    expect(container.textContent).toContain('8,450');
    expect(container.textContent).toContain('84.5%');

    const select = container.querySelector('select')!;
    select.value = MODELS[1]!.id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onSelectModel).toHaveBeenCalledWith('@cf/meta/llama-3.2-3b-instruct');

    const themeBtn = container.querySelector('button[aria-label="Toggle theme"]')!;
    themeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });
});
