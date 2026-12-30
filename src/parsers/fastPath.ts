import type { InputRichMessage } from '../telegram/types';
import type { RichValidationStats } from '../shared/types';

export const MAX_RICH_CHARS = 32_768;
export const MAX_RICH_BLOCKS = 500;
export const MAX_TABLE_COLUMNS = 20;
export const MAX_NESTING_DEPTH = 16;
export const MAX_LEGACY_CHARS = 4_096;

export interface FastPathResult {
  richMessage: InputRichMessage;
  html: string;
  isRtl: boolean;
  validation: RichValidationStats;
}

export interface FastPathOptions {
  direction?: 'auto' | 'rtl' | 'ltr';
  enforceLimits?: boolean;
}

// --- HTML Escaping & URL Safety ---

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeHtmlAttr(input: string): string {
  return escapeHtml(input).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function isSafeUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:' ||
      parsed.protocol === 'tg:'
    );
  } catch {
    return false;
  }
}

// --- RTL / LTR Automatic Detection ---

const RTL_CHAR_REGEX =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LTR_CHAR_REGEX =
  /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u1E00-\u1EFF]/g;

/**
 * Automatically detects whether text is predominantly Right-to-Left (e.g. Persian, Arabic, Hebrew).
 * Ignores code blocks, inline code, URLs, and HTML tags so technical Persian/Arabic text stays RTL.
 */
export function detectRtl(input: string): boolean {
  const stripped = input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');

  const rtlMatches = stripped.match(RTL_CHAR_REGEX);
  const ltrMatches = stripped.match(LTR_CHAR_REGEX);

  const rtlCount = rtlMatches ? rtlMatches.length : 0;
  const ltrCount = ltrMatches ? ltrMatches.length : 0;

  if (rtlCount === 0) return false;
  if (ltrCount === 0) return true;

  // Threshold of 35% works cleanly for Persian/Arabic prose containing English technical identifiers
  return rtlCount / (rtlCount + ltrCount) >= 0.35;
}

/**
 * Heuristic used in Auto mode to determine whether input is already formatted
 * Markdown or Rich HTML (Fast Path) vs. raw unstructured prose (Slow Path).
 */
export function looksLikeMarkdown(input: string): boolean {
  const text = input.trim();
  if (!text) return true;

  // Strong structural Markdown or Rich HTML cues
  if (/^#{1,6}\s+\S/m.test(text)) return true;
  if (/```[\s\S]*?```/m.test(text) || /~~~[\s\S]*?~~~/m.test(text)) return true;
  if (/^\|.+\|\s*\r?\n\|[\s:|-]+\|/m.test(text)) return true;
  if (/<(details|table|h[1-6]|blockquote|pre|ul|ol|aside)\b/i.test(text)) {
    return true;
  }
  if (/^:::details\b/m.test(text)) return true;

  // Secondary cues: count distinct Markdown formatting signals
  let score = 0;
  if (/^>\s+\S/m.test(text)) score += 2;
  if (/^(\s*[-*+]\s+\S|\s*\d+\.\s+\S)/m.test(text)) score += 1;
  if (/(\*\*|__)[^*\n_]+(\*\*|__)/.test(text)) score += 1;
  if (/`[^`\n]+`/.test(text)) score += 1;
  if (/\[[^\]]+\]\((https?:\/\/|tg:|mailto:)[^)]+\)/.test(text)) score += 2;
  if (/~~[^~\n]+~~/.test(text)) score += 1;
  if (/^\s*([-*_])\1{2,}\s*$/m.test(text)) score += 1;

  return score >= 2;
}

// --- Inline Markdown Parser ---

export function parseInlineMarkdown(raw: string): string {
  if (!raw) return '';

  const tokens: string[] = [];
  const stash = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TKN${idx}\u0000`;
  };

  let text = raw;

  // 1. Inline code spans (`code`) - stash first so formatting inside code isn't touched
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code>${escapeHtml(code)}</code>`),
  );

  // 2. Preserve whitelisted inline HTML tags if user explicitly typed them
  text = text.replace(
    /<a\s+href=(?:"([^"]+)"|'([^']+)')\s*>([\s\S]*?)<\/a>/gi,
    (_m, dq: string | undefined, sq: string | undefined, label: string) => {
      const href = dq ?? sq ?? '';
      if (!isSafeUrl(href)) return escapeHtml(label);
      return stash(
        `<a href="${escapeHtmlAttr(href)}">${parseInlineMarkdown(label)}</a>`,
      );
    },
  );

  const inlineHtmlTags = [
    'b',
    'strong',
    'i',
    'em',
    'u',
    's',
    'del',
    'tg-spoiler',
    'sub',
    'sup',
  ] as const;

  for (const tag of inlineHtmlTags) {
    const re = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'gi');
    const normalized =
      tag === 'strong'
        ? 'b'
        : tag === 'em'
          ? 'i'
          : tag === 'del'
            ? 's'
            : tag;
    text = text.replace(re, (_m, inner: string) =>
      stash(`<${normalized}>${parseInlineMarkdown(inner)}</${normalized}>`),
    );
  }

  // Self-closing <br> / <br/>
  text = text.replace(/<br\s*\/?>/gi, () => stash('<br/>'));

  // 3. Markdown links [text](url)
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_m, label: string, url: string) => {
      if (!isSafeUrl(url)) {
        return `${escapeHtml(label)} (${escapeHtml(url)})`;
      }
      return stash(
        `<a href="${escapeHtmlAttr(url)}">${parseInlineMarkdown(label)}</a>`,
      );
    },
  );

  // 4. Autolinks <https://...>
  text = text.replace(/<((?:https?|mailto|tg):\/\/[^>\s]+)>/gi, (_m, url: string) => {
    if (!isSafeUrl(url)) return escapeHtml(url);
    return stash(
      `<a href="${escapeHtmlAttr(url)}">${escapeHtml(url)}</a>`,
    );
  });

  // 5. Escape all remaining raw HTML characters
  text = escapeHtml(text);

  // 6. Spoilers: ||hidden||
  text = text.replace(
    /\|\|([^\n|]+?)\|\|/g,
    '<tg-spoiler>$1</tg-spoiler>',
  );

  // 7. Bold + Italic: ***text***
  text = text.replace(
    /\*\*\*([^\n*]+?)\*\*\*/g,
    '<b><i>$1</i></b>',
  );

  // 8. Bold: **text** and __text__
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, '<b>$1</b>');
  text = text.replace(
    /(^|[^\p{L}\p{N}_])__([^\n_]+?)__(?=$|[^\p{L}\p{N}_])/gu,
    '$1<b>$2</b>',
  );

  // 9. Strikethrough: ~~text~~
  text = text.replace(/~~([^\n~]+?)~~/g, '<s>$1</s>');

  // 10. Italic: *text* and word-boundary _text_
  text = text.replace(
    /(?<!\*)\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?!\*)/g,
    '<i>$1</i>',
  );
  text = text.replace(
    /(^|[^\p{L}\p{N}_])_([^\s_](?:[^\n_]*?[^\s_])?)_(?=$|[^\p{L}\p{N}_])/gu,
    '$1<i>$2</i>',
  );

  // 11. Restore stashed inline tokens
  text = text.replace(/\u0000TKN(\d+)\u0000/g, (_m, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return tokens[idx] ?? '';
  });

  return text;
}

// --- Block-Level Markdown Parser ---

const CALLOUT_META: Record<string, { icon: string; label: string }> = {
  NOTE: { icon: 'ℹ️', label: 'Note' },
  TIP: { icon: '💡', label: 'Tip' },
  IMPORTANT: { icon: '📌', label: 'Important' },
  WARNING: { icon: '⚠️', label: 'Warning' },
  CAUTION: { icon: '🚨', label: 'Caution' },
};

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string): Array<'left' | 'center' | 'right' | undefined> {
  return splitTableRow(separatorLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return undefined;
  });
}

function renderGfmTable(
  headerLine: string,
  separatorLine: string,
  bodyLines: string[],
  warnings: string[],
): string {
  let headers = splitTableRow(headerLine);
  let alignments = parseTableAlignments(separatorLine);

  if (headers.length > MAX_TABLE_COLUMNS) {
    warnings.push(
      `Table had ${headers.length} columns; truncated to Telegram's ${MAX_TABLE_COLUMNS}-column limit.`,
    );
    headers = headers.slice(0, MAX_TABLE_COLUMNS);
    alignments = alignments.slice(0, MAX_TABLE_COLUMNS);
  }

  const colCount = Math.max(1, headers.length);

  const thCells = headers
    .map((cell, idx) => {
      const align = alignments[idx];
      const alignAttr = align ? ` align="${align}"` : '';
      return `<th${alignAttr}>${parseInlineMarkdown(cell)}</th>`;
    })
    .join('');

  const bodyRowsHtml = bodyLines
    .map((line) => {
      const rawCells = splitTableRow(line);
      const padded: string[] = [];
      for (let c = 0; c < colCount; c++) {
        const align = alignments[c];
        const alignAttr = align ? ` align="${align}"` : '';
        const content = rawCells[c] ?? '';
        padded.push(`<td${alignAttr}>${parseInlineMarkdown(content)}</td>`);
      }
      return `<tr>${padded.join('')}</tr>`;
    })
    .join('');

  const tbody = bodyRowsHtml ? `<tbody>${bodyRowsHtml}</tbody>` : '';
  return `<table bordered striped><thead><tr>${thCells}</tr></thead>${tbody}</table>`;
}

interface ListItemNode {
  indent: number;
  ordered: boolean;
  content: string;
}

function renderListItems(items: ListItemNode[]): string {
  if (items.length === 0) return '';

  const buildLevel = (startIdx: number, baseIndent: number): { html: string; nextIdx: number } => {
    const first = items[startIdx]!;
    const tag = first.ordered ? 'ol' : 'ul';
    const chunks: string[] = [`<${tag}>`];
    let i = startIdx;

    while (i < items.length) {
      const item = items[i]!;
      if (item.indent < baseIndent) break;
      if (item.indent > baseIndent) {
        // Guard against unusual indentation jumps
        const nested = buildLevel(i, item.indent);
        chunks.push(nested.html);
        i = nested.nextIdx;
        continue;
      }
      if (item.ordered !== first.ordered && item.indent === baseIndent) {
        break;
      }

      let contentHtml = parseInlineMarkdown(item.content);
      i++;

      // Attach deeper nested sublists inside this <li>
      let nestedHtml = '';
      if (i < items.length && items[i]!.indent > baseIndent) {
        const nested = buildLevel(i, items[i]!.indent);
        nestedHtml = nested.html;
        i = nested.nextIdx;
      }

      chunks.push(`<li>${contentHtml}${nestedHtml}</li>`);
    }

    chunks.push(`</${tag}>`);
    return { html: chunks.join(''), nextIdx: i };
  };

  const parts: string[] = [];
  let cursor = 0;
  while (cursor < items.length) {
    const res = buildLevel(cursor, items[cursor]!.indent);
    parts.push(res.html);
    cursor = res.nextIdx;
  }
  return parts.join('\n');
}

function isBlockBoundary(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^([-*_])\1{2,}\s*$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^(\s*)([-*+]|\d+\.)\s+/.test(line)) return true;
  if (/^:::(details|footer)\b/i.test(trimmed)) return true;
  if (/^<(details|table|footer|aside|blockquote|h[1-6]|pre|ul|ol|hr)\b/i.test(trimmed)) {
    return true;
  }
  // Check GFM table header start
  if (
    trimmed.includes('|') &&
    index + 1 < lines.length &&
    isTableSeparatorLine(lines[index + 1]!)
  ) {
    return true;
  }
  return false;
}

function convertMarkdownBlocks(markdown: string, warnings: string[]): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // 1. Blank lines
    if (!trimmed) {
      i++;
      continue;
    }

    // 2. Fenced code blocks (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const lang = (fenceMatch[2] ?? '').trim();
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const escapedCode = escapeHtml(codeLines.join('\n'));
      const langAttr = lang ? ` class="language-${escapeHtmlAttr(lang)}"` : '';
      blocks.push(`<pre><code${langAttr}>${escapedCode}</code></pre>`);
      continue;
    }

    // 3. Custom container syntax: :::details Title ... :::
    const customDetailsMatch = trimmed.match(/^:::details(?:\s+(open))?(?:\s+(.*))?$/i);
    if (customDetailsMatch) {
      const isOpen = Boolean(customDetailsMatch[1]);
      const summaryText = (customDetailsMatch[2] ?? 'Details').trim() || 'Details';
      const innerLines: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== ':::') {
        innerLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // consume :::
      const innerHtml = convertMarkdownBlocks(innerLines.join('\n'), warnings);
      const openAttr = isOpen ? ' open' : '';
      blocks.push(
        `<details${openAttr}><summary>${parseInlineMarkdown(summaryText)}</summary>${innerHtml}</details>`,
      );
      continue;
    }

    // 4. Custom container syntax: :::footer ... :::
    if (/^:::footer\s*$/i.test(trimmed)) {
      const innerLines: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== ':::') {
        innerLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        `<footer>${parseInlineMarkdown(innerLines.join(' ').trim())}</footer>`,
      );
      continue;
    }

    // 5. Raw HTML <details> block (with Markdown inside!)
    if (/^<details\b/i.test(trimmed)) {
      const rawChunkLines: string[] = [line];
      let depth = (line.match(/<details\b/gi)?.length ?? 0) - (line.match(/<\/details>/gi)?.length ?? 0);
      i++;
      while (i < lines.length && depth > 0) {
        const current = lines[i]!;
        rawChunkLines.push(current);
        depth +=
          (current.match(/<details\b/gi)?.length ?? 0) -
          (current.match(/<\/details>/gi)?.length ?? 0);
        i++;
      }
      const rawDetails = rawChunkLines.join('\n');
      const detailsParsed = rawDetails.replace(
        /^<details(\s+open)?[^>]*>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>\s*$/i,
        (_m, openAttr: string | undefined, summaryRaw: string | undefined, bodyRaw: string) => {
          const open = openAttr ? ' open' : '';
          const summary = parseInlineMarkdown((summaryRaw ?? 'Details').trim());
          const bodyTrimmed = bodyRaw.trim();
          const bodyHtml = /<(p|h[1-6]|ul|ol|table|pre|blockquote|aside|details)\b/i.test(
            bodyTrimmed,
          )
            ? bodyTrimmed
            : convertMarkdownBlocks(bodyTrimmed, warnings);
          return `<details${open}><summary>${summary}</summary>${bodyHtml}</details>`;
        },
      );
      blocks.push(detailsParsed);
      continue;
    }

    // 6. Raw HTML block passthrough (<table>, <aside>, <blockquote>, <footer>, <pre>, <ul>, <ol>, <h1-h6>, <hr>)
    const rawHtmlTagMatch = trimmed.match(
      /^<(table|aside|blockquote|footer|pre|ul|ol|h[1-6]|hr)\b/i,
    );
    if (rawHtmlTagMatch) {
      const tagName = rawHtmlTagMatch[1]!.toLowerCase();
      if (tagName === 'hr') {
        blocks.push('<hr/>');
        i++;
        continue;
      }
      const openRe = new RegExp(`<${tagName}\\b`, 'gi');
      const closeRe = new RegExp(`</${tagName}>`, 'gi');
      const htmlLines: string[] = [line];
      let depth = (line.match(openRe)?.length ?? 0) - (line.match(closeRe)?.length ?? 0);
      i++;
      while (i < lines.length && depth > 0) {
        const current = lines[i]!;
        htmlLines.push(current);
        depth += (current.match(openRe)?.length ?? 0) - (current.match(closeRe)?.length ?? 0);
        i++;
      }
      blocks.push(htmlLines.join('\n'));
      continue;
    }

    // 7. ATX Headings (# H1 .. ###### H6)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const headingText = parseInlineMarkdown(headingMatch[2]!);
      blocks.push(`<h${level}>${headingText}</h${level}>`);
      i++;
      continue;
    }

    // 8. Horizontal rule (---, ***, ___)
    if (/^([-*_])(?:\s*\1){2,}\s*$/.test(trimmed)) {
      blocks.push('<hr/>');
      i++;
      continue;
    }

    // 9. GFM Pipe Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1]!)
    ) {
      const headerLine = lines[i]!;
      const separatorLine = lines[i + 1]!;
      const bodyLines: string[] = [];
      i += 2;
      while (
        i < lines.length &&
        lines[i]!.trim().includes('|') &&
        lines[i]!.trim().length > 0
      ) {
        bodyLines.push(lines[i]!);
        i++;
      }
      blocks.push(renderGfmTable(headerLine, separatorLine, bodyLines, warnings));
      continue;
    }

    // 10. Blockquotes & GitHub-style Callouts (> [!TIP] / > ...)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      const isExpandableShortcut = trimmed.startsWith('>>');
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        const cleaned = lines[i]!.trim().replace(/^>>?\s?/, '');
        quoteLines.push(cleaned);
        i++;
      }

      const firstLine = quoteLines[0] ?? '';
      const calloutMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (calloutMatch) {
        const kind = calloutMatch[1]!.toUpperCase();
        const meta = CALLOUT_META[kind] ?? { icon: 'ℹ️', label: kind };
        const titleRest = calloutMatch[2]?.trim();
        const bodyLines = quoteLines.slice(1).filter((l, idx) => idx > 0 || l.trim().length > 0);
        const heading = `<b>${meta.icon} ${titleRest || meta.label}</b>`;
        const bodyHtml = bodyLines
          .map((l) => parseInlineMarkdown(l))
          .join('<br/>');
        blocks.push(
          bodyHtml
            ? `<aside>${heading}<br/>${bodyHtml}</aside>`
            : `<aside>${heading}</aside>`,
        );
      } else {
        // Check for optional final citation line starting with `-- ` or `— `
        let citeHtml = '';
        if (quoteLines.length > 1) {
          const last = quoteLines[quoteLines.length - 1]!.trim();
          const citeMatch = last.match(/^(?:--|—)\s+(.+)$/);
          if (citeMatch) {
            citeHtml = `<cite>${parseInlineMarkdown(citeMatch[1]!)}</cite>`;
            quoteLines.pop();
          }
        }
        const contentHtml = quoteLines
          .map((l) => parseInlineMarkdown(l))
          .join('<br/>');
        const expandAttr = isExpandableShortcut || quoteLines.length >= 6 ? ' expandable' : '';
        blocks.push(`<blockquote${expandAttr}>${contentHtml}${citeHtml}</blockquote>`);
      }
      continue;
    }

    // 11. Lists (ordered & unordered, including nested & task checkboxes)
    if (/^(\s*)([-*+]|\d+\.)\s+/.test(line)) {
      const listItems: ListItemNode[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const listMatch = cur.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!listMatch) break;
        const indent = listMatch[1]!.replace(/\t/g, '  ').length;
        const marker = listMatch[2]!;
        let content = listMatch[3] ?? '';
        const ordered = /\d+\./.test(marker);

        // Task list checkboxes
        if (!ordered) {
          content = content
            .replace(/^\[x\]\s+/i, '☑ ')
            .replace(/^\[\s\]\s+/, '☐ ');
        }

        listItems.push({ indent, ordered, content });
        i++;
      }
      blocks.push(renderListItems(listItems));
      continue;
    }

    // 12. Paragraph (contiguous non-boundary lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    const paraHtml = paraLines.map((l) => parseInlineMarkdown(l)).join('<br/>');
    blocks.push(`<p>${paraHtml}</p>`);
  }

  return blocks.join('\n');
}

// --- Telegram Bot API 10.1+ Rich HTML Sanitizer & Validator ---

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'b',
  'i',
  'u',
  's',
  'code',
  'pre',
  'a',
  'tg-spoiler',
  'sub',
  'sup',
  'ul',
  'ol',
  'li',
  'blockquote',
  'aside',
  'cite',
  'footer',
  'details',
  'summary',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
]);

const VOID_TAGS = new Set(['br', 'hr']);

const BLOCK_COUNT_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'blockquote',
  'aside',
  'details',
  'table',
  'tr',
  'ul',
  'ol',
  'li',
  'hr',
  'footer',
]);

const TAG_ALIASES: Record<string, string> = {
  strong: 'b',
  em: 'i',
  del: 's',
  strike: 's',
  ins: 'u',
};

function sanitizeAttributes(tag: string, rawAttrs: string): string {
  if (!rawAttrs.trim()) return '';

  const attrs: string[] = [];

  if (tag === 'a') {
    const hrefMatch = rawAttrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '';
    if (isSafeUrl(href)) {
      attrs.push(`href="${escapeHtmlAttr(href)}"`);
    }
  } else if (tag === 'code') {
    const classMatch = rawAttrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const cls = classMatch?.[1] ?? classMatch?.[2] ?? '';
    const langMatch = cls.match(/\blanguage-([a-zA-Z0-9_+#.-]+)\b/);
    if (langMatch) {
      attrs.push(`class="language-${langMatch[1]}"`);
    }
  } else if (tag === 'blockquote') {
    if (/\bexpandable\b/i.test(rawAttrs)) {
      attrs.push('expandable');
    }
  } else if (tag === 'details') {
    if (/\bopen\b/i.test(rawAttrs)) {
      attrs.push('open');
    }
  } else if (tag === 'table') {
    if (/\bbordered\b/i.test(rawAttrs)) attrs.push('bordered');
    if (/\bstriped\b/i.test(rawAttrs)) attrs.push('striped');
    if (/\bcompact\b/i.test(rawAttrs)) attrs.push('compact');
  } else if (tag === 'th' || tag === 'td') {
    const alignMatch = rawAttrs.match(/\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i);
    const align = alignMatch?.[1] ?? alignMatch?.[2] ?? alignMatch?.[3];
    if (align) attrs.push(`align="${align.toLowerCase()}"`);

    const valignMatch = rawAttrs.match(/\bvalign\s*=\s*(?:"(top|middle|bottom)"|'(top|middle|bottom)'|(top|middle|bottom))/i);
    const valign = valignMatch?.[1] ?? valignMatch?.[2] ?? valignMatch?.[3];
    if (valign) attrs.push(`valign="${valign.toLowerCase()}"`);

    const colspanMatch = rawAttrs.match(/\bcolspan\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
    const colspan = Number.parseInt(colspanMatch?.[1] ?? colspanMatch?.[2] ?? colspanMatch?.[3] ?? '0', 10);
    if (colspan > 1 && colspan <= MAX_TABLE_COLUMNS) {
      attrs.push(`colspan="${colspan}"`);
    }

    const rowspanMatch = rawAttrs.match(/\browspan\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
    const rowspan = Number.parseInt(rowspanMatch?.[1] ?? rowspanMatch?.[2] ?? rowspanMatch?.[3] ?? '0', 10);
    if (rowspan > 1 && rowspan <= 50) {
      attrs.push(`rowspan="${rowspan}"`);
    }
  }

  return attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
}

/**
 * Sanitizes Rich HTML against XSS and unsupported tags, normalizes tag aliases,
 * strips nested block tags inside table cells (Telegram RichMessage requirement),
 * and balances any unclosed/stray tags.
 */
export function sanitizeRichHtml(rawHtml: string): string {
  // 1. Strip dangerous tag subtrees completely
  let html = rawHtml
    .replace(/<(script|style|iframe|object|embed|noscript|svg|math|form)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Convert <span class="tg-spoiler">...</span> to <tg-spoiler>...</tg-spoiler>
  html = html.replace(
    /<span\b[^>]*class\s*=\s*(?:"[^"]*\btg-spoiler\b[^"]*"|'[^']*\btg-spoiler\b[^']*')[^>]*>([\s\S]*?)<\/span>/gi,
    '<tg-spoiler>$1</tg-spoiler>',
  );

  // 2. Tokenize and balance tags safely
  const tokenRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*?)?\s*(\/?)>/g;
  const output: string[] = [];
  const stack: string[] = [];

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      output.push(html.slice(lastIndex, match.index));
    }
    lastIndex = tokenRe.lastIndex;

    const full = match[0];
    const isClosing = full.startsWith('</');
    const rawTag = match[1]!.toLowerCase();
    const rawAttrs = match[2] ?? '';
    const tag = TAG_ALIASES[rawTag] ?? rawTag;

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown tags (preserve their text content)
      continue;
    }

    // Telegram RichMessage rule: table cells (<th>/<td>) can only contain inline formatting
    const insideTableCell = stack.includes('td') || stack.includes('th');
    if (insideTableCell && BLOCK_COUNT_TAGS.has(tag) && tag !== 'td' && tag !== 'th') {
      if (isClosing && (tag === 'p' || tag === 'li')) {
        output.push(' ');
      }
      continue;
    }

    if (VOID_TAGS.has(tag)) {
      if (!isClosing) {
        output.push(`<${tag}/>`);
      }
      continue;
    }

    if (!isClosing) {
      // Enforce nesting depth limit
      if (stack.length >= MAX_NESTING_DEPTH) {
        continue;
      }
      const cleanAttrs = sanitizeAttributes(tag, rawAttrs);
      // Skip <a> tags that lost their href due to unsafe URL
      if (tag === 'a' && !cleanAttrs) {
        continue;
      }
      stack.push(tag);
      output.push(`<${tag}${cleanAttrs}>`);
    } else {
      // Find matching open tag in stack
      const openIdx = stack.lastIndexOf(tag);
      if (openIdx === -1) {
        // Stray closing tag — discard
        continue;
      }
      // Close any unclosed inner tags cleanly first
      while (stack.length > openIdx) {
        const popped = stack.pop()!;
        output.push(`</${popped}>`);
      }
    }
  }

  if (lastIndex < html.length) {
    output.push(html.slice(lastIndex));
  }

  // Close all remaining open tags
  while (stack.length > 0) {
    const popped = stack.pop()!;
    output.push(`</${popped}>`);
  }

  return output.join('').trim();
}

/**
 * Validates sanitized Rich HTML against official Telegram Bot API 10.1+ limits:
 * - Max 32,768 UTF-8 characters
 * - Max 500 structural blocks
 * - Max 20 columns per table
 * - Max 16 levels of nesting depth
 */
export function validateRichHtml(
  html: string,
  extraWarnings: string[] = [],
): RichValidationStats {
  const warnings = [...extraWarnings];
  const errors: string[] = [];

  const charCount = [...html].length; // Unicode scalar count
  let blockCount = 0;
  let maxTableColumns = 0;
  let maxNestingDepth = 0;

  let currentDepth = 0;
  let currentRowCols = 0;
  let inRow = false;

  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*?)?\s*(\/?)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(html)) !== null) {
    const full = match[0];
    const isClosing = full.startsWith('</');
    const isSelfClosing = match[3] === '/' || VOID_TAGS.has(match[1]!.toLowerCase());
    const tag = match[1]!.toLowerCase();
    const attrs = match[2] ?? '';

    if (!isClosing) {
      if (BLOCK_COUNT_TAGS.has(tag)) {
        blockCount++;
      }
      if (!isSelfClosing) {
        currentDepth++;
        if (currentDepth > maxNestingDepth) {
          maxNestingDepth = currentDepth;
        }
      }

      if (tag === 'tr') {
        inRow = true;
        currentRowCols = 0;
      } else if ((tag === 'th' || tag === 'td') && inRow) {
        const colspanMatch = attrs.match(/\bcolspan="(\d+)"/i);
        const span = colspanMatch ? Number.parseInt(colspanMatch[1]!, 10) : 1;
        currentRowCols += Math.max(1, span);
        if (currentRowCols > maxTableColumns) {
          maxTableColumns = currentRowCols;
        }
      }
    } else {
      if (!isSelfClosing && currentDepth > 0) {
        currentDepth--;
      }
      if (tag === 'tr') {
        inRow = false;
      }
    }
  }

  if (charCount === 0) {
    errors.push('Message content is empty.');
  }
  if (charCount > MAX_RICH_CHARS) {
    errors.push(
      `Content exceeds Telegram's ${MAX_RICH_CHARS.toLocaleString()} character limit (${charCount.toLocaleString()} chars).`,
    );
  }
  if (blockCount > MAX_RICH_BLOCKS) {
    errors.push(
      `Content exceeds Telegram's ${MAX_RICH_BLOCKS} structural block limit (${blockCount} blocks).`,
    );
  }
  if (maxTableColumns > MAX_TABLE_COLUMNS) {
    errors.push(
      `A table has ${maxTableColumns} columns, exceeding Telegram's ${MAX_TABLE_COLUMNS}-column limit.`,
    );
  }
  if (maxNestingDepth > MAX_NESTING_DEPTH) {
    errors.push(
      `Nesting depth (${maxNestingDepth}) exceeds Telegram's ${MAX_NESTING_DEPTH}-level limit.`,
    );
  }

  // Soft advisory warnings when nearing limits
  if (charCount > MAX_RICH_CHARS * 0.85 && charCount <= MAX_RICH_CHARS) {
    warnings.push(
      `Approaching character limit (${charCount.toLocaleString()} / ${MAX_RICH_CHARS.toLocaleString()}).`,
    );
  }
  if (blockCount > MAX_RICH_BLOCKS * 0.85 && blockCount <= MAX_RICH_BLOCKS) {
    warnings.push(`Approaching block limit (${blockCount} / ${MAX_RICH_BLOCKS}).`);
  }

  return {
    valid: errors.length === 0,
    charCount,
    maxChars: MAX_RICH_CHARS,
    blockCount,
    maxBlocks: MAX_RICH_BLOCKS,
    maxTableColumns,
    maxAllowedTableColumns: MAX_TABLE_COLUMNS,
    maxNestingDepth,
    maxAllowedNestingDepth: MAX_NESTING_DEPTH,
    warnings,
    errors,
  };
}

/**
 * Safely truncates Rich HTML if it exceeds Telegram's 32,768 character limit,
 * re-sanitizing afterwards so all tags remain strictly balanced.
 */
export function truncateRichHtmlToLimit(html: string, maxChars = MAX_RICH_CHARS): string {
  const chars = [...html];
  if (chars.length <= maxChars) return html;

  const suffix = '\n<footer>… truncated to fit Telegram RichMessage limit</footer>';
  const budget = Math.max(200, maxChars - suffix.length - 128);
  let sliced = chars.slice(0, budget).join('');

  // Avoid cutting inside an open HTML tag `<...`
  const lastOpen = sliced.lastIndexOf('<');
  const lastClose = sliced.lastIndexOf('>');
  if (lastOpen > lastClose) {
    sliced = sliced.slice(0, lastOpen);
  }

  return sanitizeRichHtml(`${sliced}${suffix}`);
}

/**
 * Fast Path Entry Point:
 * Deterministically converts Markdown or Rich HTML into a validated, sanitized
 * Telegram Bot API 10.1+ `InputRichMessage` with automatic RTL/LTR detection.
 * Zero AI latency, zero Neuron cost.
 */
export function parseMarkdownToRichMessage(
  input: string,
  options?: FastPathOptions,
): FastPathResult {
  const warnings: string[] = [];
  const trimmed = input.trim();

  const direction = options?.direction ?? 'auto';
  const isRtl =
    direction === 'rtl'
      ? true
      : direction === 'ltr'
        ? false
        : detectRtl(trimmed);

  const rawHtml = trimmed ? convertMarkdownBlocks(trimmed, warnings) : '';
  let sanitized = sanitizeRichHtml(rawHtml);

  if (options?.enforceLimits !== false && [...sanitized].length > MAX_RICH_CHARS) {
    warnings.push(
      `Output exceeded ${MAX_RICH_CHARS.toLocaleString()} characters and was safely truncated.`,
    );
    sanitized = truncateRichHtmlToLimit(sanitized);
  }

  const validation = validateRichHtml(sanitized, warnings);

  const richMessage: InputRichMessage = {
    html: sanitized,
    ...(isRtl ? { is_rtl: true } : {}),
  };

  return {
    richMessage,
    html: sanitized,
    isRtl,
    validation,
  };
}

// --- Strict Legacy Fallback Converter (for standard sendMessage parse_mode: HTML) ---

function stripTagsToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function convertTableToLegacy(tableHtml: string): string {
  const rows: string[][] = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRe.exec(tableHtml)) !== null) {
    const cells: string[] = [];
    const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRe.exec(rMatch[1]!)) !== null) {
      cells.push(stripTagsToText(cMatch[1]!).trim().replace(/\s+/g, ' '));
    }
    if (cells.length > 0) rows.push(cells);
  }

  if (rows.length === 0) return '';

  const header = rows[0]!;
  const body = rows.slice(1);
  if (body.length === 0) {
    return `\n<b>${escapeHtml(header.join(' | '))}</b>\n`;
  }

  const lines: string[] = [];
  for (const row of body) {
    const pairs = header.map((col, idx) => {
      const val = row[idx] ?? '';
      return `<b>${escapeHtml(col)}:</b> ${escapeHtml(val)}`;
    });
    lines.push(`• ${pairs.join(' · ')}`);
  }
  return `\n${lines.join('\n')}\n`;
}

/**
 * Converts Telegram Bot API 10.1 Rich HTML into standard Bot API legacy HTML
 * (supported by `sendMessage` with `parse_mode: "HTML"`).
 */
export function richHtmlToLegacyTelegramHtml(richHtml: string): string {
  let out = sanitizeRichHtml(richHtml);

  // Convert tables first
  out = out.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (m) =>
    convertTableToLegacy(m),
  );

  // Convert <details><summary>...</summary>...</details> -> title + expandable blockquote
  out = out.replace(
    /<details\b[^>]*>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>/gi,
    (_m, summary: string | undefined, body: string) => {
      const heading = summary ? `<b>▸ ${summary.trim()}</b>\n` : '';
      return `\n${heading}<blockquote expandable>${body.trim()}</blockquote>\n`;
    },
  );

  // Convert headings
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl: string, inner: string) => {
    const prefix = lvl === '1' ? '◆ ' : lvl === '2' ? '▸ ' : '';
    return `\n<b>${prefix}${inner.trim()}</b>\n`;
  });

  // Convert <aside> to <blockquote>
  out = out.replace(/<aside\b[^>]*>([\s\S]*?)<\/aside>/gi, '\n<blockquote>$1</blockquote>\n');
  out = out.replace(/<cite>([\s\S]*?)<\/cite>/gi, '\n— <i>$1</i>');

  // Convert <footer>
  out = out.replace(/<footer\b[^>]*>([\s\S]*?)<\/footer>/gi, '\n<i>$1</i>\n');

  // Convert <hr/>
  out = out.replace(/<hr\s*\/?>/gi, '\n──────────\n');

  // Convert lists
  out = out.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
    let idx = 1;
    const replaced = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_lm, item: string) => {
      const num = idx++;
      return `${num}. ${item.trim()}\n`;
    });
    return `\n${replaced}`;
  });
  out = out.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
    const replaced = inner.replace(
      /<li\b[^>]*>([\s\S]*?)<\/li>/gi,
      (_lm, item: string) => `• ${item.trim()}\n`,
    );
    return `\n${replaced}`;
  });

  // Convert paragraphs and line breaks
  out = out.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, '$1\n\n');
  out = out.replace(/<br\s*\/?>/gi, '\n');

  // Strip sub/sup/caption/thead/tbody/tr/th/td/summary tags that aren't in legacy Telegram HTML
  out = out.replace(/<\/?(sub|sup|caption|thead|tbody|tfoot|tr|th|td|summary|ul|ol|li)\b[^>]*>/gi, '');

  // Trim leading/trailing newlines inside blockquotes for clean Telegram rendering
  out = out.replace(
    /<blockquote(\s+expandable)?>\s*([\s\S]*?)\s*<\/blockquote>/gi,
    (_m, exp: string | undefined, inner: string) =>
      `<blockquote${exp ?? ''}>${inner.trim()}</blockquote>`,
  );

  // Normalize excessive blank lines
  out = out.replace(/\n{3,}/g, '\n\n').trim();

  return out;
}

/**
 * Strips all HTML tags to pure plain text as a final failsafe if even legacy HTML fails.
 */
export function richHtmlToPlainText(richHtml: string): string {
  const legacy = richHtmlToLegacyTelegramHtml(richHtml);
  return stripTagsToText(legacy).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Splits a text payload into chunks of at most `maxChars` (default 4,096 for legacy sendMessage).
 */
export function splitTextChunks(text: string, maxChars = MAX_LEGACY_CHARS): string[] {
  if (text.length <= maxChars) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf('\n\n', maxChars);
    if (splitAt < maxChars * 0.4) {
      splitAt = remaining.lastIndexOf('\n', maxChars);
    }
    if (splitAt < maxChars * 0.4) {
      splitAt = remaining.lastIndexOf(' ', maxChars);
    }
    if (splitAt <= 0) {
      splitAt = maxChars;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}
