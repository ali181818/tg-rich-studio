import { describe, expect, it } from 'vitest';
import {
  buildFastGuideKeyboard,
  buildMessageActionKeyboard,
  buildModeKeyboard,
  buildModelKeyboard,
  buildQuotaKeyboard,
  buildStartKeyboard,
  resolveWebAppUrl,
} from '../../../src/bot/keyboards';

describe('src/bot/keyboards.ts', () => {
  it('resolves HTTPS Mini App URLs with optional draft, inline, and prefill params', () => {
    expect(
      resolveWebAppUrl({ WEBAPP_URL: 'https://bot.workers.dev' }, undefined, 'abc123'),
    ).toBe('https://bot.workers.dev/?draft=abc123');
    expect(
      resolveWebAppUrl({ WEBAPP_URL: 'https://bot.workers.dev' }, undefined, {
        inlineMode: true,
        prefillText: 'hello',
      }),
    ).toBe('https://bot.workers.dev/?inline=1&text=hello');
    expect(resolveWebAppUrl({ WEBAPP_URL: '' }, 'https://origin.workers.dev')).toBe(
      'https://origin.workers.dev/',
    );
    expect(resolveWebAppUrl({ WEBAPP_URL: 'http://insecure.example.com' })).toBeNull();
  });

  it('builds Start, Mode, Model, Quota, and Message Action inline keyboards', () => {
    const startKb = buildStartKeyboard('https://bot.workers.dev');
    expect(startKb.inline_keyboard[0]![0]!.web_app?.url).toBe('https://bot.workers.dev');
    expect(startKb.inline_keyboard[2]![0]!.callback_data).toBe('menu:fastguide');
    expect(startKb.inline_keyboard.length).toBe(3);

    const inlineStartKb = buildStartKeyboard('https://bot.workers.dev', true);
    expect(inlineStartKb.inline_keyboard.length).toBe(4);
    expect(inlineStartKb.inline_keyboard[3]![0]!.switch_inline_query_current_chat).toBeTruthy();

    const fastGuideKb = buildFastGuideKeyboard(true);
    expect(fastGuideKb.inline_keyboard[0]![0]!.callback_data).toBe('demo:fast');
    expect(fastGuideKb.inline_keyboard[1]![0]!.switch_inline_query_current_chat).toBeTruthy();

    const modeKb = buildModeKeyboard('fast');
    expect(modeKb.inline_keyboard[1]![0]!.text).toContain('✅');

    const modelKb = buildModelKeyboard('@cf/google/gemma-4-26b-a4b-it', [
      {
        key: 'm_g4',
        id: '@cf/google/gemma-4-26b-a4b-it',
        name: 'Gemma 4 26B A4B',
        tier: 'Balanced',
        description: 'Default',
        neuronsPerMillionInput: 9091,
        neuronsPerMillionOutput: 27273,
        defaultMaxTokens: 4096,
        source: 'cloudflare_binding',
      },
    ]);
    expect(modelKb.inline_keyboard[0]![0]!.text).toContain('✅ Gemma 4 26B A4B');

    const quotaKb = buildQuotaKeyboard('https://bot.workers.dev');
    expect(quotaKb.inline_keyboard.length).toBe(2);

    const fastActions = buildMessageActionKeyboard(
      'draft01',
      'fast',
      'https://bot.workers.dev/?draft=draft01',
    );
    expect(fastActions.inline_keyboard[0]![0]!.text).toContain('Edit in Studio');
    expect(fastActions.inline_keyboard[0]![1]!.callback_data).toBe('regen:draft01');

    const slowActions = buildMessageActionKeyboard('draft02', 'slow', null);
    expect(slowActions.inline_keyboard[0]![0]!.text).toContain('Regenerate with AI');
    expect(slowActions.inline_keyboard[1]![0]!.callback_data).toBe('fast:draft02');
  });
});
