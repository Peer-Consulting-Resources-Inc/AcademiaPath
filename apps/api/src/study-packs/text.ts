/**
 * AP-STUDY-01 text helpers for the rules-v1 study pack builder: inline cleaning (never paraphrasing), sentence splitting,
 * phrase matching and a seeded random sequence. Pure functions, no I/O.
 */
import { createHash } from 'node:crypto';
import type { DocumentSegment } from '../db/schema/index.js';
import { fold, isStopword, words } from '../tutor/text.js';
import type { SourceRef } from './types.js';

export { fold, isStopword, words };

const LIGATURES: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };

/** Ligatures, typographic quotes, odd spaces and soft hyphens normalised; the words themselves are untouched. */
export function cleanInline(line: string): string {
  return line
    .replace(/[ﬀ-ﬆ]/g, (char) => LIGATURES[char] ?? char)
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/­/g, '')
    .replace(/[  -​  　]/g, ' ')
    .replace(/\s+/g, ' ')
    // AP-STUDY-06: a line-wrap hyphen left before a space ("sub- disciplines", "word- Word") joins the word again; a
    // suspended hyphen ("pre- and post-") stays.
    .replace(/(\p{L})- (?!(?:and|or|to|nor|y|o|u|e|ni)\b)(?=\p{L})/gu, '$1-')
    .trim();
}

/** A leading bullet marker (• ▪ ◦ ● ■ ‣ · – - *), followed by text. */
export const BULLET = /^(?:[•▪◦●■‣·∙○◆►➢✓]|[-–—*])\s+(?=\S)/;
/** A leading list number ("1." or "1)"). */
export const NUMBERED = /^(\d{1,2})[.)]\s+(?=\S)/;

export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
export const capitalize = (text: string) => (text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text);
export const endsSentence = (text: string) => /[.!?…]["')\]]?$/.test(text);

/** Page (or slide) number of a segment; null for DOCX paragraphs. */
export function pageOf(segment: Pick<DocumentSegment, 'kind' | 'label'>): number | null {
  if (segment.kind === 'paragraph') return null;
  const match = /(\d+)\s*$/.exec(segment.label);
  return match ? Number(match[1]) : null;
}

export const sourceOf = (segment: Pick<DocumentSegment, 'index' | 'kind' | 'label'>): SourceRef => ({
  segmentIndex: segment.index,
  label: segment.label,
  page: pageOf(segment),
});

const ABBREVIATIONS = /(?:^|\s)(?:e\.g|i\.e|etc|vs|cf|approx|no|fig|figs|dr|mr|mrs|ms|prof|sr|sra|srta|p|pp|vol|ed|eds|ej|p\. ?ej|aprox|núm|pág|art|cap|st)\.$/i;

/** Sentences of a paragraph (EN/ES): split after . ! ? … before an uppercase letter, digit or opening mark. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  const pattern = /[.!?…]["')\]]?\s+(?=[\p{Lu}¿¡"(\d])/gu;
  let start = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end = match.index + match[0].trimEnd().length;
    const candidate = text.slice(start, end);
    if (ABBREVIATIONS.test(candidate)) continue;
    out.push(candidate.trim());
    start = match.index + match[0].length;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** Folded words of a phrase, for matching. */
export const phraseKey = (text: string) => words(text).join(' ');

/** Whether `needle` occurs in `haystack` as whole words (case- and accent-insensitive). */
export function containsPhrase(haystack: string, needle: string): boolean {
  const key = phraseKey(needle);
  if (!key) return false;
  return ` ${phraseKey(haystack)} `.includes(` ${key} `);
}

/** Number of whole-word occurrences of `needle` in `haystack`. */
export function countPhrase(haystack: string, needle: string): number {
  const key = phraseKey(needle);
  if (!key) return 0;
  const hay = ` ${phraseKey(haystack)} `;
  let count = 0;
  for (let index = hay.indexOf(` ${key} `); index >= 0; index = hay.indexOf(` ${key} `, index + key.length + 1)) count += 1;
  return count;
}

/** Significant words (no stopwords, at least 3 characters) of a text. */
export function significant(text: string): Set<string> {
  return new Set(words(text).filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !isStopword(word)));
}

/** Share of the smaller set's words that the other set also has (0–1). */
export function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/** A deterministic random sequence (mulberry32) seeded from the document seed and a salt. */
export function seeded(seed: string, salt: string): () => number {
  let state = createHash('sha256').update(`${seed}:${salt}`).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with a seeded sequence (returns a new array). */
export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
}
