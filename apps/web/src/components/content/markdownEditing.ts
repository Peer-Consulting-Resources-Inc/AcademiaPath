/**
 * AP-CONTENT-01: what each lesson-editor toolbar button (and Ctrl/Cmd+B, I, K) does to the text. Pure functions of the
 * text and the selection, with no imports, so the browser tests can check them directly. Inline marks wrap the selection
 * (or insert placeholder text, selected so it can be typed over); line marks prefix every selected line; tables and code
 * blocks are inserted on their own lines.
 */
export type MarkdownAction = 'h2' | 'h3' | 'bold' | 'italic' | 'link' | 'ul' | 'ol' | 'quote' | 'code' | 'table';
export const MARKDOWN_ACTIONS: readonly MarkdownAction[] = ['h2', 'h3', 'bold', 'italic', 'link', 'ul', 'ol', 'quote', 'code', 'table'];
export type Placeholders = { bold: string; italic: string; link: string; code: string; heading: string; listItem: string; quote: string; column: (n: number) => string; cell: string };
export type Edit = { value: string; selectionStart: number; selectionEnd: number };

function wrap(value: string, start: number, end: number, before: string, after: string, placeholder: string): Edit {
  const selected = value.slice(start, end) || placeholder;
  const next = value.slice(0, start) + before + selected + after + value.slice(end);
  return { value: next, selectionStart: start + before.length, selectionEnd: start + before.length + selected.length };
}

/** Prefixes every line touched by the selection (replacing an existing heading, list or quote mark). */
function prefixLines(value: string, start: number, end: number, prefix: (index: number) => string, placeholder: string): Edit {
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const endIndex = value.indexOf('\n', end > start && value[end - 1] === '\n' ? end - 1 : end);
  const lineEnd = endIndex === -1 ? value.length : endIndex;
  const empty = !value.slice(lineStart, lineEnd).trim();
  const original = empty ? placeholder : value.slice(lineStart, lineEnd);
  const lines = original.split('\n').map((line, index) => prefix(index) + line.replace(/^(?:#{1,6} |> |[-*+] |\d+\. )/, ''));
  const replaced = lines.join('\n');
  const next = value.slice(0, lineStart) + replaced + value.slice(lineEnd);
  // On an empty line only the placeholder is selected, so typing replaces it and keeps the mark.
  if (empty) return { value: next, selectionStart: lineStart + prefix(0).length, selectionEnd: lineStart + replaced.length };
  return { value: next, selectionStart: lineStart, selectionEnd: lineStart + replaced.length };
}

/** Inserts a block on its own lines, separated from the text around it by a blank line. */
function insertBlock(value: string, start: number, end: number, block: string, select: [number, number]): Edit {
  const before = value.slice(0, start).replace(/\n*$/, '');
  const after = value.slice(end).replace(/^\n*/, '');
  const lead = before ? `${before}\n\n` : '';
  const next = lead + block + (after ? `\n\n${after}` : '\n');
  return { value: next, selectionStart: lead.length + select[0], selectionEnd: lead.length + select[1] };
}

export function applyMarkdown(action: MarkdownAction, value: string, start: number, end: number, text: Placeholders): Edit {
  switch (action) {
    case 'bold':
      return wrap(value, start, end, '**', '**', text.bold);
    case 'italic':
      return wrap(value, start, end, '*', '*', text.italic);
    case 'link': {
      // The link text is the selection (or a placeholder); the address is selected so it can be typed straight away.
      const label = value.slice(start, end) || text.link;
      const inserted = `[${label}](https://)`;
      const next = value.slice(0, start) + inserted + value.slice(end);
      const urlStart = start + label.length + 3;
      return { value: next, selectionStart: urlStart, selectionEnd: urlStart + 'https://'.length };
    }
    case 'code': {
      const selected = value.slice(start, end);
      if (!selected.includes('\n')) return wrap(value, start, end, '`', '`', text.code);
      const block = `\`\`\`\n${selected.replace(/\n$/, '')}\n\`\`\``;
      return insertBlock(value, start, end, block, [4, 4 + selected.replace(/\n$/, '').length]);
    }
    case 'h2':
      return prefixLines(value, start, end, () => '## ', text.heading);
    case 'h3':
      return prefixLines(value, start, end, () => '### ', text.heading);
    case 'ul':
      return prefixLines(value, start, end, () => '- ', text.listItem);
    case 'ol':
      return prefixLines(value, start, end, (index) => `${index + 1}. `, text.listItem);
    case 'quote':
      return prefixLines(value, start, end, () => '> ', text.quote);
    case 'table': {
      const header = `| ${text.column(1)} | ${text.column(2)} |`;
      const block = `${header}\n| --- | --- |\n| ${text.cell} | ${text.cell} |`;
      return insertBlock(value, start, end, block, [2, 2 + text.column(1).length]);
    }
  }
}

/**
 * The one replacement that turns `before` into `after`: the changed range of `before` (start, end) and the text that
 * replaces it. The editor applies only this range through the browser's editing command, so the change is undoable.
 */
export function changedRange(before: string, after: string): { start: number; end: number; text: string } {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start += 1;
  let common = 0;
  while (common < limit - start && before[before.length - 1 - common] === after[after.length - 1 - common]) common += 1;
  return { start, end: before.length - common, text: after.slice(start, after.length - common) };
}

/**
 * A quick check for the author while typing: link targets, autolinks and link definitions that do not use https, http
 * or mailto, and images. Approximate on purpose; the server parses the Markdown and decides (422 INVALID_LESSON_MARKDOWN).
 */
export function unsafeMarkdown(value: string): boolean {
  if (/!\[[^\]]*\]\s*[([]/.test(value)) return true;
  const targets = [
    ...[...value.matchAll(/\]\(\s*<?([^)\s>]*)/g)].map((m) => m[1]!),
    ...[...value.matchAll(/<([a-z][a-z0-9+.-]*:[^>\s]*)>/gi)].map((m) => m[1]!),
    ...[...value.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S*?)>?(?:\s|$)/gm)].map((m) => m[1]!),
  ];
  return targets.some((target) => !/^(?:https?|mailto):/i.test(target.replace(/&#0*58;|&colon;/gi, ':')));
}
