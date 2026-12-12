/**
 * AP-STUDY-01 step D (content): smart blocks (only when the structure is clearly there), reading cards of at most 120
 * words, extractive key points ranked within their module or section, key terms from definition patterns (EN/ES) and
 * flashcards. Every text is a sentence or phrase of the document; nothing is paraphrased.
 */
import type { Para } from './structure.js';
import { VERSUS } from './clean.js';
import { capitalize, containsPhrase, endsSentence, fold, isStopword, overlapRatio, phraseKey, sentences, significant, wordCount } from './text.js';
import { PACK_LIMITS, type Block, type Flashcard, type KeyTerm, type ReadingCard, type SourceRef, type TextItem } from './types.js';

type BlockDraft = Block extends infer B ? (B extends { id: string } ? Omit<B, 'id'> : never) : never;

/** "Term: description" (term 1–6 words, description at least 3 words). */
const TERM_COLON = /^([^:]{2,60}?):\s+(\S.*)$/;
export function termColon(text: string): { title: string; text: string } | null {
  const match = TERM_COLON.exec(text);
  if (!match) return null;
  const title = match[1]!.trim();
  const body = match[2]!.trim();
  if (wordCount(title) > 6 || /[.!?]$/.test(title) || !/^\p{L}/u.test(title) || wordCount(body) < 3) return null;
  return { title, text: body };
}

const cellsOf = (text: string) => (text.includes('|') ? text.split('|').map((cell) => cell.trim()).filter(Boolean) : []);

function blockWords(block: BlockDraft): number {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
      return wordCount(block.text);
    case 'bullets':
    case 'steps':
      return block.items.reduce((sum, item) => sum + wordCount(item), 0);
    case 'cards':
    case 'comparison':
      return block.items.reduce((sum, item) => sum + wordCount(item.title) + wordCount(item.text), 0);
    case 'table':
      return [block.header, ...block.rows].flat().reduce((sum, cell) => sum + wordCount(cell), 0);
  }
}

/** Long paragraphs are split at sentence boundaries into parts of at most `PACK_LIMITS.cardWords` words. */
function splitLong(text: string): string[] {
  if (wordCount(text) <= PACK_LIMITS.cardWords) return [text];
  const parts: string[] = [];
  let current = '';
  for (const sentence of sentences(text)) {
    if (current && wordCount(current) + wordCount(sentence) > PACK_LIMITS.cardWords) {
      parts.push(current);
      current = sentence;
    } else current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) parts.push(current);
  return parts;
}

/** Paragraphs of a section into blocks: tables, comparisons, steps, term cards, bullet lists, headings, paragraphs. */
export function buildBlocks(paras: Para[]): BlockDraft[] {
  const out: BlockDraft[] = [];
  for (let index = 0; index < paras.length; ) {
    const para = paras[index]!;
    // Pipe-separated rows with the same number of cells.
    const cells = para.kind === 'text' ? cellsOf(para.text) : [];
    if (cells.length >= 2) {
      const rows = [cells];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'text' && cellsOf(paras[next]!.text).length === cells.length) rows.push(cellsOf(paras[next++]!.text));
      if (rows.length >= 2) {
        out.push({ kind: 'table', header: rows[0]!, rows: rows.slice(1), source: para.source });
        index = next;
        continue;
      }
    }
    // "A vs B" followed by a paragraph about A and one about B.
    const versus = para.kind === 'text' && !endsSentence(para.text) ? VERSUS.exec(para.text) : null;
    const first = paras[index + 1];
    const second = paras[index + 2];
    if (versus && first?.kind === 'text' && second?.kind === 'text' && containsPhrase(first.text, versus[1]!) && containsPhrase(second.text, versus[2]!)) {
      out.push({ kind: 'comparison', items: [{ title: versus[1]!.trim(), text: first.text }, { title: versus[2]!.trim(), text: second.text }], source: para.source });
      index += 3;
      continue;
    }
    // Numbered steps 1, 2, 3…
    if (para.kind === 'numbered' && para.number === 1) {
      const items = [para.text];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'numbered' && paras[next]!.number === items.length + 1) items.push(paras[next++]!.text);
      if (items.length >= 2) {
        out.push({ kind: 'steps', items, source: para.source });
        index = next;
        continue;
      }
    }
    // Bullet lists, as term cards when every item is "Term: description" (2–6 items).
    if (para.kind === 'bullet') {
      const items = [para.text];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'bullet') items.push(paras[next++]!.text);
      const pairs = items.map(termColon);
      if (items.length >= 2 && items.length <= 6 && pairs.every(Boolean)) out.push({ kind: 'cards', items: pairs as Array<{ title: string; text: string }>, source: para.source });
      else out.push({ kind: 'bullets', items, source: para.source });
      index = next;
      continue;
    }
    // Consecutive "Term: description" paragraphs (2–6) as term cards.
    if (para.kind === 'text' && termColon(para.text)) {
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'text' && termColon(paras[next]!.text)) next += 1;
      const count = next - index;
      if (count >= 2 && count <= 6) out.push({ kind: 'cards', items: paras.slice(index, next).map((entry) => termColon(entry.text)!), source: para.source });
      // A longer run (a glossary page) stays as plain paragraphs.
      else for (const entry of paras.slice(index, next)) out.push({ kind: 'paragraph', text: entry.text, source: entry.source });
      index = next;
      continue;
    }
    if (para.kind === 'heading') out.push({ kind: 'heading', text: para.text, source: para.source });
    else {
      const text = para.kind === 'numbered' ? `${para.number}. ${para.text}` : para.text;
      for (const part of splitLong(text)) out.push({ kind: 'paragraph', text: part, source: para.source });
    }
    index += 1;
  }
  return out;
}

/** Blocks with ids, grouped into reading cards of at most 120 words (a longer single block is its own card). */
export function readingCards(drafts: BlockDraft[], sectionId: string): { cards: ReadingCard[]; blocks: Block[]; words: number } {
  const cards: ReadingCard[] = [];
  const blocks: Block[] = [];
  let current: ReadingCard | null = null;
  let total = 0;
  drafts.forEach((draft, index) => {
    const block = { ...draft, id: `${sectionId}b${index + 1}` } as Block;
    blocks.push(block);
    const words = blockWords(draft);
    total += words;
    // A heading starts a new card; a card never exceeds the word limit unless one block alone does.
    if (!current || (current.blocks.length && (current.words + words > PACK_LIMITS.cardWords || draft.kind === 'heading'))) {
      current = { id: `${sectionId}c${cards.length + 1}`, words: 0, blocks: [] };
      cards.push(current);
    }
    current.blocks.push(block);
    current.words += words;
  });
  return { cards, blocks, words: total };
}

// ---------------------------------------------------------------------------------------------------------------
// Sentences, key points

export type SentenceRecord = { text: string; source: SourceRef; sectionId: string; order: number; first: boolean; terms: Set<string> };

const EXAMPLE_START = /^(?:e\.g\.|for example|for instance|por ejemplo|p\. ?ej\.|ej\.)[,:]?\s+/i;

/** Readable sentences of a section's blocks, in order (paragraphs, list items, card and comparison texts). */
export function sentenceRecords(blocks: Block[], sectionId: string, start: number): SentenceRecord[] {
  const out: SentenceRecord[] = [];
  const push = (text: string, source: SourceRef) => {
    for (const sentence of sentences(text)) {
      out.push({ text: sentence, source, sectionId, order: start + out.length, first: out.length === 0, terms: significant(sentence) });
    }
  };
  for (const block of blocks) {
    if (block.kind === 'paragraph') push(block.text, block.source);
    else if (block.kind === 'bullets') for (const item of block.items) push(item, block.source);
    else if (block.kind === 'cards' || block.kind === 'comparison') for (const item of block.items) push(item.text, block.source);
  }
  return out;
}

/** A sentence fit to stand alone as a key point: complete, 6–40 words, not an example or a fragment. */
function keyPointCandidate(record: SentenceRecord): boolean {
  const count = wordCount(record.text);
  return count >= 6 && count <= 40 && endsSentence(record.text) && /^[\p{Lu}¿¡"\d]/u.test(record.text) && !EXAMPLE_START.test(record.text) && record.terms.size >= 2;
}

/**
 * Ranks sentences by how central their words are within `scope` (term frequency, lightly normalised by length). A
 * sentence repeated in the scope is boilerplate, so its score is divided by its number of occurrences.
 */
export function scorer(scope: SentenceRecord[], boosted: Set<string>): (record: SentenceRecord) => number {
  const frequency = new Map<string, number>();
  const repeats = new Map<string, number>();
  for (const record of scope) {
    for (const term of record.terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    repeats.set(fold(record.text), (repeats.get(fold(record.text)) ?? 0) + 1);
  }
  return (record) => {
    let total = 0;
    for (const term of record.terms) total += frequency.get(term) ?? 0;
    let score = total / Math.sqrt(record.terms.size + 1) / (repeats.get(fold(record.text)) ?? 1) ** 2;
    if (boosted.has(record.text)) score *= 1.25;
    if (record.first) score *= 1.1;
    return score;
  };
}

/** Up to `count` distinct sentences, best first, returned in document order. */
export function pickSentences(records: SentenceRecord[], count: number, score: (record: SentenceRecord) => number, exclude: Set<string> = new Set()): SentenceRecord[] {
  const ranked = records.filter((record) => keyPointCandidate(record) && !exclude.has(fold(record.text))).sort((a, b) => score(b) - score(a) || a.order - b.order);
  const picked: SentenceRecord[] = [];
  for (const record of ranked) {
    if (picked.length >= count) break;
    if (picked.some((other) => fold(other.text) === fold(record.text) || overlapRatio(other.terms, record.terms) >= 0.5)) continue;
    picked.push(record);
  }
  return picked.sort((a, b) => a.order - b.order);
}

export const toItem = (record: SentenceRecord, id: string): TextItem => ({ id, text: record.text, source: record.source, excluded: false, edited: false });

export const candidatesOf = (records: SentenceRecord[]) => records.filter(keyPointCandidate).length;

// ---------------------------------------------------------------------------------------------------------------
// Key terms

const ABBR = String.raw`(?:\(([A-Z][A-Za-z0-9&]{1,9})\)\s+)?`;
const DEFINITION_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}(?:is|are)\s+((?:an?|the|one|any)\s+.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}(?:refers to|means|is defined as|can be defined as|is described as)\s+(.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:el|la|los|las|un|una)\s+)?(.+?)\s+${ABBR}(?:es|son)\s+((?:un|una|unos|unas|el|la|los|las|lo)\s+.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:el|la|los|las|un|una)\s+)?(.+?)\s+${ABBR}(?:se define como|se refiere al?|consiste en|significa)\s+(.+)$`, 'i'),
];
const NOT_A_TERM_START = new Set(
  'this that these those it its they them there here he she we you i which what who whom one each every all some many most such both either neither another other any no none several few following above below esto este esta estos estas ese esa eso esos esas ello ellos ellas el ella que cual quien todo todos toda todas cada otro otra otros otras alguno alguna algunos algunas ninguno ninguna varios varias primero segundo siguiente'.split(' ').map(fold),
);
const GLOSSARY_TITLE = /\b(?:glossary|glosario|key terms|t[eé]rminos clave|definitions|definiciones|vocabulary|vocabulario|terminology|terminolog[ií]a)\b/i;

export const isGlossaryTitle = (title: string | null) => !!title && GLOSSARY_TITLE.test(title);

/** A term of 1–6 words that names something (not a pronoun, a clause or a number). */
export function validTerm(term: string): boolean {
  const list = term.split(/\s+/).filter(Boolean);
  if (list.length < 1 || list.length > PACK_LIMITS.termWords[1] || term.length > 60) return false;
  if (/[,;:!?"“”()[\]{}]/.test(term) || !/^\p{L}/u.test(term)) return false;
  const first = fold(list[0]!);
  const last = fold(list[list.length - 1]!);
  if (NOT_A_TERM_START.has(first) || isStopword(first) || isStopword(last)) return false;
  return term.replace(/\P{L}/gu, '').length >= 3;
}

export const validDefinition = (definition: string) => {
  const count = wordCount(definition);
  return count >= PACK_LIMITS.definitionWords[0] && count <= PACK_LIMITS.definitionWords[1];
};

type TermDraft = Omit<KeyTerm, 'id' | 'excluded' | 'edited'> & { bare: string };

/** A definition sentence ("X is a…", "X refers to…", "X es un…", "X se define como…") as a term, or null. */
export function definitionOf(sentence: string): { term: string; abbreviation: string | null; definition: string } | null {
  if (!endsSentence(sentence) || EXAMPLE_START.test(sentence)) return null;
  for (const pattern of DEFINITION_PATTERNS) {
    const match = pattern.exec(sentence);
    if (!match) continue;
    const term = match[1]!.trim();
    const definition = match[3]!.trim();
    if (validTerm(term) && validDefinition(definition)) return { term, abbreviation: match[2] ?? null, definition };
  }
  return null;
}

/** Key terms of one module from its sections' blocks; duplicates removed (a glossary entry wins). */
export function extractTerms(sections: Array<{ id: string; title: string | null; blocks: Block[]; records: SentenceRecord[] }>): TermDraft[] {
  const found: TermDraft[] = [];
  const byKey = new Map<string, number>();
  const add = (draft: TermDraft) => {
    const key = phraseKey(draft.bare);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, found.length);
      found.push(draft);
    } else if (draft.glossary && !found[existing]!.glossary) {
      found[existing] = { ...draft, example: draft.example ?? found[existing]!.example };
    }
  };
  for (const section of sections) {
    const glossary = isGlossaryTitle(section.title);
    // Glossary lines and term cards: "Term: definition".
    for (const block of section.blocks) {
      const pairs =
        block.kind === 'cards'
          ? block.items
          : glossary && block.kind === 'paragraph'
            ? [termColon(block.text)].filter((pair): pair is { title: string; text: string } => !!pair)
            : glossary && block.kind === 'bullets'
              ? block.items.map(termColon).filter((pair): pair is { title: string; text: string } => !!pair)
              : [];
      for (const pair of pairs) {
        if (!validTerm(pair.title) || !validDefinition(pair.text)) continue;
        add({ term: capitalize(pair.title), bare: pair.title, definition: capitalize(pair.text), quote: `${pair.title}: ${pair.text}`, source: block.source, sectionId: section.id, example: null, glossary: true });
      }
    }
    // Definition sentences in running text, with an example from the next two sentences.
    section.records.forEach((record, index) => {
      const found = definitionOf(record.text);
      if (!found) return;
      const example = section.records.slice(index + 1, index + 3).find((next) => EXAMPLE_START.test(next.text));
      add({
        term: capitalize(found.term) + (found.abbreviation ? ` (${found.abbreviation})` : ''),
        bare: found.term,
        definition: capitalize(found.definition),
        quote: record.text,
        source: record.source,
        sectionId: section.id,
        example: example ? { text: example.text, source: example.source } : null,
        glossary: false,
      });
    });
  }
  return found.slice(0, 40);
}

/** Replaces whole-word occurrences of `phrase` (case-insensitive) with a blank; returns the text and the count. */
export function blankOut(text: string, phrase: string): { text: string; count: number } {
  const escaped = phrase
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  if (!escaped) return { text, count: 0 };
  let count = 0;
  const out = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), () => {
    count += 1;
    return '_____';
  });
  return { text: out, count };
}

/** The term without a trailing "(ABC)" abbreviation, as it appears in running text. */
export const bareOf = (term: string) => term.replace(/\s*\([^)]*\)$/, '').trim();

/** Flashcards (at most 30 per module): term→definition, cloze, example, definition→term, in that priority. */
export function buildFlashcards(terms: KeyTerm[], moduleId: string): Flashcard[] {
  const drafts: Array<Omit<Flashcard, 'id'>> = [];
  const base = { excluded: false, edited: false };
  for (const term of terms) drafts.push({ ...base, kind: 'term', termId: term.id, front: term.term, back: term.definition, source: term.source });
  for (const term of terms) {
    if (term.glossary) continue;
    const cloze = blankOut(term.quote, bareOf(term.term));
    if (cloze.count === 1) drafts.push({ ...base, kind: 'cloze', termId: term.id, front: cloze.text, back: term.term, source: term.source });
  }
  for (const term of terms) {
    if (!term.example) continue;
    drafts.push({ ...base, kind: 'example', termId: term.id, front: blankOut(term.example.text, bareOf(term.term)).text, back: term.term, source: term.example.source });
  }
  for (const term of terms) drafts.push({ ...base, kind: 'definition', termId: term.id, front: term.definition, back: term.term, source: term.source });
  return drafts.slice(0, PACK_LIMITS.maxFlashcardsPerModule).map((draft, index) => ({ ...draft, id: `${moduleId}-fc${index + 1}` }));
}
