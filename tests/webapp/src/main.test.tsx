// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('webapp/src/main.tsx', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.resetModules();
  });

  it('mounts the Preact Rich Studio App into #app root element', async () => {
    const root = document.createElement('div');
    root.id = 'app';
    document.body.appendChild(root);

    await import('../../../webapp/src/main');

    expect(root.innerHTML).toContain('Rich Studio');
    expect(root.querySelector('textarea')).not.toBeNull();
  });
});
