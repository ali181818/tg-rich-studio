import type { RefObject } from 'preact';
import { triggerHaptic } from '../telegram';

export type DirectionMode = 'auto' | 'ltr' | 'rtl';

interface ToolbarProps {
  textareaRef: RefObject<HTMLTextAreaElement>;
  value: string;
  onChange: (next: string) => void;
  direction: DirectionMode;
  onDirectionChange: (dir: DirectionMode) => void;
  onLoadSample: (lang: 'en' | 'fa') => void;
}

interface InsertSnippet {
  label: string;
  title: string;
  before: string;
  after?: string;
  placeholder?: string;
  block?: boolean;
}

const SNIPPETS: InsertSnippet[] = [
  { label: 'H1', title: 'Heading 1', before: '# ', placeholder: 'Section Title', block: true },
  { label: 'H2', title: 'Heading 2', before: '## ', placeholder: 'Subheading', block: true },
  { label: 'B', title: 'Bold', before: '**', after: '**', placeholder: 'bold text' },
  { label: 'I', title: 'Italic', before: '*', after: '*', placeholder: 'italic text' },
  { label: 'Code', title: 'Code Block', before: '```ts\n', after: '\n```', placeholder: 'const hello = "RichMessage";', block: true },
  {
    label: 'Table',
    title: 'Insert Rich Table',
    before: '| Feature | Fast Path | Slow Path |\n| :--- | :---: | :---: |\n| Latency | Instant | AI Stream |\n| Cost | 0 Neurons | Workers AI |',
    block: true,
  },
  {
    label: 'Details',
    title: 'Insert Collapsible Details',
    before: '<details>\n<summary>Click to expand details</summary>\n\nHidden explanation or notes go here.\n\n</details>',
    block: true,
  },
  {
    label: 'Callout',
    title: 'Insert Callout Block',
    before: '> [!TIP]\n> ',
    placeholder: 'Highlight an important takeaway here.',
    block: true,
  },
  { label: 'Quote', title: 'Blockquote', before: '> ', placeholder: 'Quoted text\n> -- Author', block: true },
  { label: 'List', title: 'Bullet List', before: '- Item 1\n- Item 2\n- Item 3', block: true },
  { label: 'Spoiler', title: 'Spoiler', before: '||', after: '||', placeholder: 'hidden spoiler' },
  { label: 'HR', title: 'Divider', before: '---', block: true },
];

export function Toolbar({
  textareaRef,
  value,
  onChange,
  direction,
  onDirectionChange,
  onLoadSample,
}: ToolbarProps) {
  const applySnippet = (snippet: InsertSnippet) => {
    triggerHaptic('light');
    const el = textareaRef.current;
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const selected = value.slice(start, end);

    const needsLeadingNewline =
      snippet.block && start > 0 && value[start - 1] !== '\n' ? '\n\n' : '';
    const inner = selected || snippet.placeholder || '';
    const insertion = `${needsLeadingNewline}${snippet.before}${inner}${snippet.after ?? ''}`;

    const next = value.slice(0, start) + insertion + value.slice(end);
    onChange(next);

    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const cursorPos = start + needsLeadingNewline.length + snippet.before.length + inner.length;
      el.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const handleImportFile = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange(reader.result);
        triggerHaptic('success');
      }
    };
    reader.readAsText(file, 'utf-8');
    input.value = '';
  };

  return (
    <div
      class="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-2"
      style={{
        borderColor: 'var(--tg-border)',
        backgroundColor: 'color-mix(in srgb, var(--tg-secondary-bg) 55%, var(--tg-bg))',
      }}
    >
      {/* Rich Element Buttons */}
      <div class="flex flex-wrap items-center gap-1">
        {SNIPPETS.map((s) => (
          <button
            key={s.label}
            type="button"
            title={s.title}
            onClick={() => applySnippet(s)}
            class="cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold transition active:scale-95"
            style={{
              backgroundColor: 'var(--tg-bg)',
              borderColor: 'var(--tg-border)',
              color: 'var(--tg-text)',
            }}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Right Utility Controls: Direction + Import + Samples */}
      <div class="flex items-center gap-1.5">
        <div
          class="flex overflow-hidden rounded-md border text-[11px]"
          style={{ borderColor: 'var(--tg-border)' }}
        >
          {(['auto', 'ltr', 'rtl'] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              onClick={() => {
                triggerHaptic('selection');
                onDirectionChange(dir);
              }}
              class="cursor-pointer px-1.5 py-1 font-medium uppercase transition"
              style={
                direction === dir
                  ? {
                      backgroundColor: 'var(--tg-button)',
                      color: 'var(--tg-button-text)',
                    }
                  : {
                      backgroundColor: 'var(--tg-bg)',
                      color: 'var(--tg-hint)',
                    }
              }
            >
              {dir}
            </button>
          ))}
        </div>

        <label
          class="cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
            color: 'var(--tg-text)',
          }}
          title="Import .md or .txt file"
        >
          📄 .md
          <input
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            onChange={handleImportFile}
            class="hidden"
          />
        </label>

        <button
          type="button"
          onClick={() => onLoadSample('en')}
          class="cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
            color: 'var(--tg-hint)',
          }}
          title="Load English RichMessage example"
        >
          EN
        </button>
        <button
          type="button"
          onClick={() => onLoadSample('fa')}
          class="cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--tg-bg)',
            borderColor: 'var(--tg-border)',
            color: 'var(--tg-hint)',
          }}
          title="Load Persian (RTL) RichMessage example"
        >
          فارسی
        </button>
      </div>
    </div>
  );
}
