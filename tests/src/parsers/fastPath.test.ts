import { describe, expect, it } from 'vitest';
import {
  MAX_TABLE_COLUMNS,
  detectRtl,
  escapeHtml,
  isSafeUrl,
  looksLikeMarkdown,
  parseInlineMarkdown,
  parseMarkdownToRichMessage,
  richHtmlToLegacyTelegramHtml,
  richHtmlToPlainText,
  sanitizeRichHtml,
  splitTextChunks,
  truncateRichHtmlToLimit,
  validateRichHtml,
} from '../../../src/parsers/fastPath';

describe('src/parsers/fastPath.ts', () => {
  it('converts headings, inline styles, lists, tables, callouts, details, and code blocks', () => {
    const md = [
      '# Release Notes',
      '',
      'Introducing **RichMessage** with *fast* `parse()` and ||secret|| plus [Docs](https://core.telegram.org).',
      '',
      '> [!TIP]',
      '> Zero Neurons on Fast Path!',
      '',
      '| Feature | Fast | Slow |',
      '| :--- | :---: | ---: |',
      '| Cost | 0 N | Workers AI |',
      '',
      '<details>',
      '<summary>More Info</summary>',
      '- [x] Ready',
      '- [ ] Pending',
      '</details>',
      '',
      '```ts',
      'const x = a < b && c > d;',
      '```',
    ].join('\n');

    const res = parseMarkdownToRichMessage(md);
    expect(res.isRtl).toBe(false);
    expect(res.validation.valid).toBe(true);
    expect(res.html).toContain('<h1>Release Notes</h1>');
    expect(res.html).toContain('<b>RichMessage</b>');
    expect(res.html).toContain('<i>fast</i>');
    expect(res.html).toContain('<code>parse()</code>');
    expect(res.html).toContain('<tg-spoiler>secret</tg-spoiler>');
    expect(res.html).toContain('<a href="https://core.telegram.org">Docs</a>');
    expect(res.html).toContain(
      '<aside><b>💡 Tip</b><br/>Zero Neurons on Fast Path!</aside>',
    );
    expect(res.html).toContain('<table bordered striped>');
    expect(res.html).toContain('<th align="center">Fast</th>');
    expect(res.html).toContain('<details><summary>More Info</summary>');
    expect(res.html).toContain('<li>☑ Ready</li>');
    expect(res.html).toContain(
      '<pre><code class="language-ts">const x = a &lt; b &amp;&amp; c &gt; d;</code></pre>',
    );
  });

  it('auto-detects RTL for Persian/Arabic including mixed English technical terms', () => {
    const persianDoc = [
      '# گزارش فنی Cloudflare Workers',
      '',
      'این پیام با استفاده از مسیر سریع `Fast Path` به فرمت RichMessage تبدیل شده است.',
    ].join('\n');

    expect(detectRtl(persianDoc)).toBe(true);
    const res = parseMarkdownToRichMessage(persianDoc);
    expect(res.isRtl).toBe(true);
    expect(res.richMessage.is_rtl).toBe(true);

    const englishDoc =
      'This document mentions سلام once inside an English paragraph with lots of Latin words.';
    expect(detectRtl(englishDoc)).toBe(false);
  });

  it('truncates GFM tables exceeding 20 columns and emits a warning', () => {
    const cols = Array.from({ length: 24 }, (_, i) => `C${i + 1}`);
    const header = `| ${cols.join(' | ')} |`;
    const sep = `| ${cols.map(() => '---').join(' | ')} |`;
    const row = `| ${cols.map((c) => `v_${c}`).join(' | ')} |`;

    const res = parseMarkdownToRichMessage(`${header}\n${sep}\n${row}`);
    expect(res.validation.maxTableColumns).toBe(MAX_TABLE_COLUMNS);
    expect(res.validation.valid).toBe(true);
    expect(res.validation.warnings.some((w) => w.includes('20-column'))).toBe(
      true,
    );
  });

  it('sanitizes XSS vectors, unsafe URLs, nested block tags in tables, and unbalanced HTML', () => {
    expect(escapeHtml('<a&b>')).toBe('&lt;a&amp;b&gt;');
    expect(isSafeUrl('https://telegram.org')).toBe(true);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(parseInlineMarkdown('[bad](javascript:alert(1))')).not.toContain(
      'href=',
    );

    const dirty =
      '<script>alert(1)</script><p><b>Unclosed bold <a href="javascript:evil()">bad</a><table><tr><td><p>Cell block</p></td></tr></table>';
    const clean = sanitizeRichHtml(dirty);

    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('alert(1)');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('<td><p>');
    expect(clean).toContain('<td>Cell block </td>');
    expect(clean).toContain('</b>');
    expect(validateRichHtml(clean).valid).toBe(true);
  });

  it('distinguishes structured Markdown from plain prose and supports safe truncation', () => {
    expect(looksLikeMarkdown('# Heading\nSome content')).toBe(true);
    expect(looksLikeMarkdown('| A | B |\n|---|---|\n| 1 | 2 |')).toBe(true);
    expect(
      looksLikeMarkdown(
        'hey team we met with design today and decided to launch next Thursday after fixing the login bug',
      ),
    ).toBe(false);

    const oversized = `<p>${'a'.repeat(400)}</p>`;
    const truncated = truncateRichHtmlToLimit(oversized, 280);
    expect(truncated.length).toBeLessThanOrEqual(320);
    expect(truncated).toContain('truncated');
  });

  it('converts Rich HTML into legacy Telegram HTML, plain text, and safe chunks', () => {
    const rich =
      '<h1>Summary</h1><table bordered><tr><th>Key</th><th>Val</th></tr><tr><td>Mode</td><td>Fast</td></tr></table><details><summary>Notes</summary><p>Detail line</p></details>';
    const legacy = richHtmlToLegacyTelegramHtml(rich);

    expect(legacy).toContain('<b>◆ Summary</b>');
    expect(legacy).toContain('<b>Key:</b> Mode');
    expect(legacy).toContain('<blockquote expandable>Detail line</blockquote>');

    const plain = richHtmlToPlainText(rich);
    expect(plain).toContain('Summary');
    expect(plain).not.toContain('<b>');

    const longText = 'Paragraph line.\n\n'.repeat(400);
    const chunks = splitTextChunks(longText, 4096);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
    }
  });
});
