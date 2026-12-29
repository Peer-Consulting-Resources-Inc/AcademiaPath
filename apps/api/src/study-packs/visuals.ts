/**
 * AP-REBUILD-01 C1: the visual blocks of a section, derived from its blocks when a pack is read, so packs built earlier
 * have them without a rebuild. A visual block exists only when the document's own structure clearly supports it, and
 * holds only the document's words:
 *
 * - `stepper`: a numbered list, "Step 1: …" lines, or "Step 1", "Step 2"… headings with their text (3–12 steps);
 * - `comparison`: "A vs B" with a text for each, or a table of 2–6 rows and 2–5 columns (a card per row);
 * - `example`: a paragraph or heading the document itself marks as an example or a case study (EN/ES).
 *
 * At most one of each kind per section (the first in reading order), so a page stays readable; the whole text is always
 * in the full lesson. `blockIds` are the blocks a visual shows completely, so a lesson is not repeated below them.
 */
import { VERSUS } from './clean.js';
import { startsWithPronoun, termColon } from './content.js';
import { containsPhrase, sentences, wordCount } from './text.js';
import type { Block, SourceRef } from './types.js';

type Base = { id: string; title: string | null; source: SourceRef; blockIds: string[] };
export type Visual =
  | (Base & { kind: 'stepper'; items: Array<{ title: string | null; text: string }> })
  | (Base & { kind: 'comparison'; items: Array<{ title: string; text: string | null; facts: Array<{ label: string; value: string }> }> })
  | (Base & { kind: 'example'; paragraphs: string[] });

const STEPS = { min: 3, max: 12 } as const;
const TABLE = { rows: [2, 6], columns: [2, 5], cell: 240 } as const;
const EXAMPLE = { paragraphs: 3, words: 8 } as const;

/** "Step 3", "Paso 3: Limpiar los datos", "Phase 2 – Design": the number and what follows. */
const STEP_LABEL = /^(?:step|paso|stage|etapa|phase|fase)\s+(\d{1,2})\s*(?:[:.)–—-]\s*(.*))?$/i;
/** A paragraph or heading the document marks as an example or a case study: its own label, then the text. */
const EXAMPLE_LABEL =
  /^((?:real[- ]world |worked |practical )?example(?: \d{1,2})?|(?:mini[- ])?case(?: study)(?: \d{1,2})?|use case(?: \d{1,2})?|ejemplo(?: pr[aá]ctico| real| resuelto)?(?: \d{1,2})?|caso (?:pr[aá]ctico|de estudio|de uso|real)(?: \d{1,2})?|estudio de caso(?: \d{1,2})?)\s*(?:[:.–—-]\s*(\S.*))?$/i;
/** A paragraph that opens as an example ("For example, …"). */
const EXAMPLE_SENTENCE = /^(?:for example|for instance|por ejemplo)[,:]?\s+(\S.*)$/i;
const NUMBERING = /^\d{1,2}(?:\.\d{1,2})*\.?\s+/;

type Titled = { id: string; text: string } | null;
/** The heading directly above block `index`, when there is one. */
const headingAbove = (blocks: readonly Block[], index: number): Titled => {
  const above = blocks[index - 1];
  return above?.kind === 'heading' ? { id: above.id, text: above.text } : null;
};
const withHeading = (heading: Titled, ids: string[]) => ({ title: heading?.text ?? null, blockIds: heading ? [heading.id, ...ids] : ids });

const steps = (count: number) => count >= STEPS.min && count <= STEPS.max;

function stepper(blocks: readonly Block[]): Visual | null {
  for (const [index, block] of blocks.entries()) {
    const base = { id: `${block.id}-v`, kind: 'stepper' as const, source: block.source };
    if (block.kind === 'steps' && steps(block.items.length)) {
      const items = block.items.map((item) => termColon(item) ?? { title: null, text: item });
      return { ...base, ...withHeading(headingAbove(blocks, index), [block.id]), items };
    }
    // "Step 1: …" lines, read as term cards or as paragraphs.
    const labelled = (title: string, text: string, position: number) => {
      const match = STEP_LABEL.exec(title);
      return match && Number(match[1]) === position + 1 ? { title: match[2]?.trim() || null, text } : null;
    };
    if (block.kind === 'cards') {
      const all = block.items.map((item, position) => labelled(item.title, item.text, position));
      const end = all.indexOf(null);
      const items = (end < 0 ? all : all.slice(0, end)).filter((item) => item !== null);
      // Entries after the last numbered step ("Step n: …") stay in the full lesson.
      if (steps(items.length)) return { ...base, title: headingAbove(blocks, index)?.text ?? null, blockIds: end < 0 ? withHeading(headingAbove(blocks, index), [block.id]).blockIds : [], items };
    }
    if (block.kind === 'paragraph' && STEP_LABEL.exec(block.text)?.[1] === '1') {
      const run: Array<{ id: string; text: string }> = [];
      for (const next of blocks.slice(index)) {
        const match = next.kind === 'paragraph' ? STEP_LABEL.exec(next.text) : null;
        if (!match?.[2] || Number(match[1]) !== run.length + 1) break;
        run.push({ id: next.id, text: match[2] });
      }
      if (steps(run.length)) return { ...base, ...withHeading(headingAbove(blocks, index), run.map((entry) => entry.id)), items: run.map(({ text }) => termColon(text) ?? { title: null, text }) };
    }
    // "Step 1 …", "Step 2 …" headings, each with its paragraphs.
    if (block.kind === 'heading' && STEP_LABEL.exec(block.text)?.[1] === '1') {
      const items: Array<{ title: string | null; text: string }> = [];
      const ids: string[] = [];
      let at = index;
      for (;;) {
        const heading = blocks[at];
        const match = heading?.kind === 'heading' ? STEP_LABEL.exec(heading.text) : null;
        if (!heading || !match || Number(match[1]) !== items.length + 1) break;
        const texts: string[] = [];
        const own = [heading.id];
        for (at += 1; blocks[at]?.kind === 'paragraph'; at += 1) {
          const paragraph = blocks[at] as Extract<Block, { kind: 'paragraph' }>;
          texts.push(paragraph.text);
          own.push(paragraph.id);
        }
        if (!texts.length) break;
        items.push({ title: match[2]?.trim() || null, text: texts.join(' ') });
        ids.push(...own);
      }
      if (steps(items.length)) return { ...base, title: null, blockIds: ids, items };
    }
  }
  return null;
}

/** The two sides of an "A vs B" title, without its numbering. */
function sidesOf(title: string | null): [string, string] | null {
  const match = title ? VERSUS.exec(title.replace(NUMBERING, '').trim()) : null;
  return match ? [match[1]!.trim(), match[2]!.trim()] : null;
}

function comparison(blocks: readonly Block[], sectionTitle: string | null): Visual | null {
  /** Two consecutive texts under an "A vs B" title: the first about A, the second about B. */
  const underTitle = (title: string | null, at: number, heading: Titled): Visual | null => {
    const sides = sidesOf(title);
    const [first, second] = [blocks[at], blocks[at + 1]];
    if (!sides || !first) return null;
    const base = { id: `${first.id}-v`, kind: 'comparison' as const, source: first.source, title: null };
    const ids = (blockIds: string[]) => ({ blockIds: heading ? [heading.id, ...blockIds] : blockIds });
    if (first.kind === 'cards' && first.items.length === 2 && sides.every((side, index) => containsPhrase(first.items[index]!.title, side))) {
      return { ...base, ...ids([first.id]), items: first.items.map((item) => ({ title: item.title, text: item.text, facts: [] })) };
    }
    if (first.kind !== 'paragraph' || second?.kind !== 'paragraph') return null;
    if (!containsPhrase(first.text, sides[0]) || !containsPhrase(second.text, sides[1]) || containsPhrase(first.text, sides[1])) return null;
    return { ...base, ...ids([first.id, second.id]), items: [first, second].map((block, index) => ({ title: sides[index]!, text: block.text, facts: [] })) };
  };
  const whole = underTitle(sectionTitle, 0, null);
  if (whole) return whole;
  for (const [index, block] of blocks.entries()) {
    if (block.kind === 'comparison') {
      return { id: `${block.id}-v`, kind: 'comparison', source: block.source, ...withHeading(headingAbove(blocks, index), [block.id]), items: block.items.map((item) => ({ title: item.title, text: item.text, facts: [] })) };
    }
    if (block.kind === 'heading') {
      const under = underTitle(block.text, index + 1, { id: block.id, text: block.text });
      if (under) return under;
    }
    if (block.kind === 'table') {
      const { header, rows } = block;
      const fits = rows.length >= TABLE.rows[0] && rows.length <= TABLE.rows[1] && header.length >= TABLE.columns[0] && header.length <= TABLE.columns[1];
      if (!fits || !rows.every((row) => row[0]?.trim() && row.slice(1).some((cell) => cell.trim()) && row.every((cell) => cell.length <= TABLE.cell))) continue;
      const items = rows.map((row) => ({
        title: row[0]!.trim(),
        text: null,
        facts: row.slice(1).flatMap((cell, column) => (cell.trim() ? [{ label: header[column + 1]?.trim() ?? '', value: cell.trim() }] : [])),
      }));
      return { id: `${block.id}-v`, kind: 'comparison', source: block.source, ...withHeading(headingAbove(blocks, index), [block.id]), items };
    }
  }
  return null;
}

/** Whether an example can stand on its own card: enough words, and not a sentence that points back ("This…"). */
const standsAlone = (text: string) => wordCount(text) >= EXAMPLE.words && !startsWithPronoun(text);

function example(blocks: readonly Block[], sectionTitle: string | null): Visual | null {
  const paragraphsFrom = (at: number) => {
    const out: Array<Extract<Block, { kind: 'paragraph' }>> = [];
    for (let index = at; index < blocks.length && out.length < EXAMPLE.paragraphs; index += 1) {
      const block = blocks[index]!;
      if (block.kind !== 'paragraph') break;
      out.push(block);
    }
    return out;
  };
  const underTitle = (title: string, at: number, heading: Titled): Visual | null => {
    if (!EXAMPLE_LABEL.test(title.replace(NUMBERING, '').trim())) return null;
    const paragraphs = paragraphsFrom(at);
    const first = paragraphs[0];
    if (!first || !standsAlone(paragraphs.map((entry) => entry.text).join(' '))) return null;
    return { id: `${first.id}-x`, kind: 'example', title: heading ? heading.text : null, source: first.source, blockIds: [...(heading ? [heading.id] : []), ...paragraphs.map((entry) => entry.id)], paragraphs: paragraphs.map((entry) => entry.text) };
  };
  if (sectionTitle) {
    const whole = underTitle(sectionTitle, 0, null);
    if (whole) return whole;
  }
  for (const [index, block] of blocks.entries()) {
    const base = { id: `${block.id}-x`, kind: 'example' as const, source: block.source };
    if (block.kind === 'heading') {
      const under = underTitle(block.text, index + 1, { id: block.id, text: block.text });
      if (under) return under;
    } else if (block.kind === 'cards') {
      const item = block.items.find((entry) => EXAMPLE_LABEL.test(entry.title) && standsAlone(entry.text));
      if (item) return { ...base, title: item.title, blockIds: [], paragraphs: [item.text] };
    } else if (block.kind === 'paragraph') {
      const label = EXAMPLE_LABEL.exec(block.text);
      if (label?.[2] && standsAlone(label[2])) return { ...base, title: label[1]!, blockIds: [block.id], paragraphs: [label[2]] };
      if (label) continue;
      const list = sentences(block.text);
      const at = list.findIndex((sentence) => {
        const body = EXAMPLE_SENTENCE.exec(sentence)?.[1];
        return body !== undefined && standsAlone(body);
      });
      // The paragraph's own words from "For example, …" on (what comes before stays in the full lesson).
      if (at >= 0) return { ...base, title: null, blockIds: at === 0 ? [block.id] : [], paragraphs: [list.slice(at, at === 0 ? undefined : at + 1).join(' ')] };
    }
  }
  return null;
}

/** The section's visual blocks in reading order. */
export function sectionVisuals(blocks: readonly Block[], sectionTitle: string | null): Visual[] {
  const position = new Map(blocks.map((block, index) => [block.id, index]));
  return [stepper(blocks), comparison(blocks, sectionTitle), example(blocks, sectionTitle)]
    .filter((visual) => visual !== null)
    .sort((a, b) => position.get(a.id.slice(0, -2))! - position.get(b.id.slice(0, -2))!);
}
