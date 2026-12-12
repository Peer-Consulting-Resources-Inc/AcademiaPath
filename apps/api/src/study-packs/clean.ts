/**
 * AP-STUDY-01 step B (clean) and heading classification. Splits the extracted segments into lines with their layout
 * hints, classifies headings, then removes what a student should never read: running headers and footers, bare page
 * numbers, table-of-contents pages, front matter before the first chapter, back matter (references, index), and lines
 * with contact details, legal notices or marketing. Every removal is recorded with its reason and source; removed pages
 * can be restored by staff (`restoredPages`).
 */
import type { DocumentFormat, DocumentSegment, DocumentStructure } from '../db/schema/index.js';
import { detectLanguage } from '../tutor/text.js';
import { BULLET, cleanInline, endsSentence, fold, NUMBERED, pageOf, sourceOf, wordCount } from './text.js';
import type { PackLanguage, Removal, RemovalReason, StudyPackInput } from './types.js';

export type Line = {
  text: string;
  segment: DocumentSegment;
  /** Position among the segment's lines, and how many lines the segment has. */
  position: number;
  total: number;
  size: number;
  font: number;
  /** 0 = body text, 1 = module (chapter) heading, 2 = section heading, 3 = lower heading. */
  heading: 0 | 1 | 2 | 3;
};

export type CleanResult = {
  lines: Line[];
  removed: Removal[];
  removedPages: Set<number>;
  pagesKept: number;
  pagesRemoved: number;
  linesRemoved: number;
  language: PackLanguage;
  /** Segment index of the first chapter (module) heading, or null. */
  firstChapter: number | null;
};

/** "Module 3", "Chapter 2", "Capítulo 1", "Unidad 4", "Módulo 2", "Lección 5", "Part II". */
export const MODULE_HEADING = /^(?:module|m[oó]dulo|chapter|cap[ií]tulo|unit|unidad|lesson|lecci[oó]n|part|parte|tema)\s+(?:\d{1,2}|[ivxlc]{1,5})\b/i;
/** "1.2 Title" (section) or "1.2.3 Title" (lower). */
const SUBNUMBERED = /^\d{1,2}\.\d{1,2}(\.\d{1,2})?\.?\s+\p{L}/u;
/** "1 Title" or "1. Title". */
const TOPNUMBERED = /^\d{1,2}\.?\s+\p{Lu}/u;
/** "A vs B" lines (comparisons) are never headings by text alone. */
export const VERSUS = /^(.{2,60}?)\s+(?:vs\.?|versus|frente a)\s+(.{2,60})$/i;

const DOT_LEADER = /(?:\.\s?){3,}\s*\d{1,4}$|…+\s*\d{1,4}$|(?:·\s?){3,}\s*\d{1,4}$/;
const CONTENTS_TITLE = /^(?:table of contents|contents|[ií]ndice|contenidos?|tabla de contenidos?|sumario)$/i;
const BACK_MATTER_TITLE = /^(?:references|bibliography|works cited|further reading|index|referencias(?: bibliogr[aá]ficas)?|bibliograf[ií]a|[ií]ndice(?: alfab[eé]tico| anal[ií]tico| tem[aá]tico)?)$/i;
const PAGE_NUMBER = /^(?:(?:page|p[aá]gina|p[aá]g\.?|p\.)\s*)?\d{1,4}(?:\s*(?:of|de|\/)\s*\d{1,4})?$|^[ivxlc]{1,6}$|^[-–—]\s*\d{1,4}\s*[-–—]$/i;
const LEGAL = /©|\bcopyright\b|\ball rights reserved\b|\btodos los derechos reservados\b|\bderechos de autor\b|\bISBN\b|™|®|\btrademarks?\b|\bmarcas? registradas?\b|\bdep[oó]sito legal\b/i;
const URL = /\bhttps?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /\+?\(?\d[\d ().-]{6,}\d/;
const PHONE_WORDS = /\b(?:tel|phone|tel[eé]fono|fax|call|llame|ll[aá]manos|whatsapp|m[oó]vil|celular|contact|contacto)\b/i;
const MARKETING_START = /^(?:congratulations|felicidades|felicitaciones|visit|vis[ií]tanos|visita|visite|subscribe|suscr[ií]bete|follow us|s[ií]guenos|order now|buy now|compra ya|register now|reg[ií]strate|download|descarga)\b/i;
const SECOND_PERSON = /\b(?:you|your|yours|you're|tu|tus|t[uú]|usted|ustedes|te)\b/i;

const EDGE_TOP = 2;
const EDGE_BOTTOM = 3;
const MAX_REMOVAL_ENTRIES = 400;

const isEdge = (line: Line) => line.position < EDGE_TOP || line.position >= line.total - EDGE_BOTTOM;
const repeatKey = (text: string) => fold(text).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const sample = (text: string) => (text.length > 120 ? `${text.slice(0, 117)}…` : text);

function isPhone(text: string): boolean {
  const match = PHONE.exec(text);
  if (!match) return false;
  const digits = match[0].replace(/\D/g, '').length;
  return digits >= 7 && (match[0].trim().startsWith('+') || PHONE_WORDS.test(text) || wordCount(text) <= 6);
}

/** Why a line is dropped wherever it appears, or null. */
export function lineNoise(text: string): RemovalReason | null {
  if (LEGAL.test(text)) return 'legal';
  if (URL.test(text) || EMAIL.test(text) || isPhone(text)) return 'contact';
  if (MARKETING_START.test(text)) return 'marketing';
  if ((/!\s*$/.test(text) || /^¡/.test(text)) && SECOND_PERSON.test(text)) return 'marketing';
  return null;
}

const shortTitle = (text: string) =>
  wordCount(text) <= 12 && text.length <= 120 && !/[.;,:]$/.test(text) && /\p{L}/u.test(text) && !BULLET.test(text) && !VERSUS.test(text);

/** Short Title Case line ("Safety And Emergency Response", "Introduction"): the text-only heading fallback. */
function titleCase(text: string): boolean {
  if (!shortTitle(text) || wordCount(text) > 8 || !/^\p{Lu}/u.test(text) || NUMBERED.test(text)) return false;
  const long = text.split(/\s+/).filter((word) => word.replace(/\P{L}/gu, '').length >= 4);
  if (!long.length) return wordCount(text) <= 2;
  return long.filter((word) => /^\p{Lu}/u.test(word)).length / long.length >= 0.6;
}

function mostCommon(values: number[]): number {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = -1;
  let bestCount = 0;
  for (const [value, count] of [...counts].sort((a, b) => a[0] - b[0])) if (count > bestCount) [best, bestCount] = [value, count];
  return best;
}

/** Lines of every segment with their hints (PDF font size and font id per non-empty line). */
export function linesOf(segments: DocumentSegment[], structure: DocumentStructure | null): Line[] {
  const out: Line[] = [];
  segments.forEach((segment, order) => {
    const raw = segment.text.split('\n').filter((line) => line.trim());
    const hints = structure?.lineHints?.[order] ?? null;
    const texts = raw.map(cleanInline);
    texts.forEach((text, position) => {
      if (!text) return;
      const hint = hints?.[position];
      out.push({ text, segment, position, total: texts.length, size: hint?.[0] ?? 0, font: hint?.[1] ?? -1, heading: 0 });
    });
  });
  return out;
}

/** Heading levels from DOCX styles, PPTX slide titles, numbering patterns, font sizes and emphasis, or Title Case. */
export function classifyHeadings(lines: Line[], format: DocumentFormat, structure: DocumentStructure | null): void {
  if (format === 'docx') {
    const levels = new Map((structure?.headings ?? []).map((entry) => [entry.segmentIndex, entry.level]));
    const distinct = [...new Set(levels.values())].sort((a, b) => a - b);
    for (const line of lines) {
      const level = levels.get(line.segment.index);
      if (level !== undefined && line.position === 0) line.heading = Math.min(3, distinct.indexOf(level) + 1) as 1 | 2 | 3;
      else if (MODULE_HEADING.test(line.text) && shortTitle(line.text)) line.heading = 1;
      else if (SUBNUMBERED.test(line.text) && shortTitle(line.text)) line.heading = 2;
    }
    if (!levels.size && !lines.some((line) => line.heading)) for (const line of lines) if (line.position === 0 && line.total === 1 && titleCase(line.text)) line.heading = 2;
    return;
  }
  if (format === 'pptx') {
    const titles = new Map((structure?.slideTitles ?? []).map((entry) => [entry.segmentIndex, fold(cleanInline(entry.title))]));
    for (const line of lines) {
      const title = titles.get(line.segment.index);
      const isTitle = title !== undefined ? line.position === 0 && fold(line.text) === title : line.position === 0 && shortTitle(line.text);
      if (isTitle) line.heading = MODULE_HEADING.test(line.text) ? 1 : 2;
    }
    return;
  }
  const hinted = lines.filter((line) => line.size > 0);
  if (hinted.length < lines.length * 0.5) {
    // Text-only fallback (documents extracted before hints existed).
    for (const line of lines) {
      if (!shortTitle(line.text)) continue;
      if (MODULE_HEADING.test(line.text)) line.heading = 1;
      else if (SUBNUMBERED.test(line.text)) line.heading = SUBNUMBERED.exec(line.text)![1] ? 3 : 2;
      else if (titleCase(line.text)) line.heading = 2;
    }
    return;
  }
  const body = mostCommon(hinted.map((line) => line.size));
  const bodyFont = mostCommon(hinted.filter((line) => line.size === body).map((line) => line.font));
  const candidate = (line: Line) =>
    shortTitle(line.text) && (line.size >= body * 1.12 || (line.font >= 0 && line.font !== bodyFont && line.size >= body && wordCount(line.text) <= 10 && /^[\p{Lu}\d]/u.test(line.text)));
  const candidates = lines.filter(candidate);
  const modulePattern = candidates.filter((line) => MODULE_HEADING.test(line.text));
  let level1: number;
  if (modulePattern.length) level1 = Math.min(...modulePattern.map((line) => line.size));
  else {
    // The largest heading size used on at least two pages (a cover title used once does not define chapters).
    const pagesBySize = new Map<number, Set<number>>();
    for (const line of candidates) {
      if (line.size < body * 1.12) continue;
      const set = pagesBySize.get(line.size) ?? new Set<number>();
      set.add(line.segment.index);
      pagesBySize.set(line.size, set);
    }
    const sizes = [...pagesBySize].filter(([, pages]) => pages.size >= 2).map(([size]) => size).sort((a, b) => b - a);
    level1 = sizes.length >= 2 ? sizes[0]! : Number.POSITIVE_INFINITY;
  }
  for (const line of candidates) {
    if (MODULE_HEADING.test(line.text)) line.heading = 1;
    else if (SUBNUMBERED.test(line.text)) line.heading = SUBNUMBERED.exec(line.text)![1] ? 3 : 2;
    else if (line.size >= level1) line.heading = TOPNUMBERED.test(line.text) || !modulePattern.length ? 1 : 2;
    else line.heading = 2;
  }
  // Numbered "1.2 Title" lines in the body font are still section headings.
  for (const line of lines) if (!line.heading && shortTitle(line.text) && SUBNUMBERED.test(line.text) && !DOT_LEADER.test(line.text)) line.heading = SUBNUMBERED.exec(line.text)![1] ? 3 : 2;
}

/** Steps B: removes noise and records why. */
export function cleanDocument(input: StudyPackInput, lines: Line[], outlineChapterPages: number[]): CleanResult {
  const restored = new Set(input.restoredPages);
  const paged = input.format !== 'docx';
  const bySegment = new Map<number, Line[]>();
  for (const line of lines) {
    const list = bySegment.get(line.segment.index) ?? [];
    list.push(line);
    bySegment.set(line.segment.index, list);
  }
  const segments = input.segments;
  const removed: Removal[] = [];
  const removedPages = new Set<number>();
  const pageReason = new Map<number, RemovalReason>();
  const record = (entry: Removal) => {
    if (removed.length < MAX_REMOVAL_ENTRIES) removed.push(entry);
  };

  // Table-of-contents pages.
  const isToc = (segment: DocumentSegment) => {
    const own = bySegment.get(segment.index) ?? [];
    if (!own.length) return false;
    const leaders = own.filter((line) => DOT_LEADER.test(line.text)).length;
    const numbered = own.filter((line) => /\s\d{1,4}$/.test(line.text) && wordCount(line.text) <= 14 && !endsSentence(line.text)).length;
    const titled = own.slice(0, 3).some((line) => CONTENTS_TITLE.test(line.text));
    return leaders >= 3 || leaders >= own.length * 0.3 || (titled && numbered >= Math.max(2, own.length * 0.3));
  };
  if (paged) for (const segment of segments) if (isToc(segment)) pageReason.set(segment.index, 'toc');

  // The first chapter: the outline's first chapter page, else the first chapter heading outside the contents.
  let firstChapter: number | null = null;
  if (paged) {
    const outlineFirst = outlineChapterPages.length ? Math.min(...outlineChapterPages) : null;
    if (outlineFirst !== null) firstChapter = segments.find((segment) => (pageOf(segment) ?? 0) >= outlineFirst)?.index ?? null;
    if (firstChapter === null) {
      const heading = lines.find((line) => line.heading === 1 && !pageReason.has(line.segment.index) && MODULE_HEADING.test(line.text));
      firstChapter = heading?.segment.index ?? lines.find((line) => line.heading === 1 && !pageReason.has(line.segment.index))?.segment.index ?? null;
    }
    // Front matter: only when the first chapter starts early enough to be a real book opening.
    if (firstChapter !== null && firstChapter > 0 && firstChapter <= Math.max(12, Math.ceil(segments.length * 0.3))) {
      for (const segment of segments) if (segment.index < firstChapter && !pageReason.has(segment.index)) pageReason.set(segment.index, 'front_matter');
    }
    // Back matter: from a "References" or "Index" page after the middle of the main text to the next chapter heading.
    let inBack = false;
    const middle = Math.max(firstChapter ?? 0, Math.floor(segments.length * 0.5));
    for (const segment of segments) {
      const own = bySegment.get(segment.index) ?? [];
      const top = own.slice(0, 3).filter((line) => !PAGE_NUMBER.test(line.text));
      if (segment.index >= middle && top.some((line) => BACK_MATTER_TITLE.test(line.text))) inBack = true;
      else if (inBack && own.some((line) => line.heading === 1 && !BACK_MATTER_TITLE.test(line.text))) inBack = false;
      if (inBack && !pageReason.has(segment.index)) pageReason.set(segment.index, 'back_matter');
    }
  }
  for (const segment of segments) {
    const reason = pageReason.get(segment.index);
    const page = pageOf(segment);
    if (!reason || (page !== null && restored.has(page))) continue;
    removedPages.add(segment.index);
    const own = bySegment.get(segment.index) ?? [];
    record({ scope: 'page', reason, source: sourceOf(segment), sample: sample(own.slice(0, 3).map((line) => line.text).join(' · ')), count: own.length });
  }

  // Running headers and footers: the same line (digits ignored) at the top or bottom of at least 30 % of the pages.
  const pageCount = paged ? segments.length : 0;
  const repeated = new Set<string>();
  if (pageCount >= 5) {
    const pagesByKey = new Map<string, Set<number>>();
    for (const line of lines) {
      // A full sentence of more than eight words is content, even when it repeats.
      if (!isEdge(line) || (endsSentence(line.text) && wordCount(line.text) > 8)) continue;
      const key = repeatKey(line.text);
      if (!key) continue;
      const set = pagesByKey.get(key) ?? new Set<number>();
      set.add(line.segment.index);
      pagesByKey.set(key, set);
    }
    const threshold = Math.max(3, Math.ceil(pageCount * 0.3));
    for (const [key, pages] of pagesByKey) if (pages.size >= threshold) repeated.add(key);
  }

  const aggregated = new Map<string, Removal>();
  const kept: Line[] = [];
  let linesRemoved = 0;
  for (const line of lines) {
    if (removedPages.has(line.segment.index)) continue;
    let reason: RemovalReason | null = null;
    if (paged && isEdge(line) && PAGE_NUMBER.test(line.text)) reason = 'page_number';
    else if (paged && isEdge(line) && repeated.has(repeatKey(line.text)) && !(endsSentence(line.text) && wordCount(line.text) > 8)) reason = 'header_footer';
    else reason = lineNoise(line.text);
    if (!reason) {
      kept.push(line);
      continue;
    }
    linesRemoved += 1;
    if (reason === 'page_number' || reason === 'header_footer') {
      const key = `${reason}:${reason === 'page_number' ? '' : repeatKey(line.text)}`;
      const entry = aggregated.get(key);
      if (entry) entry.count += 1;
      else {
        const created: Removal = { scope: 'line', reason, source: sourceOf(line.segment), sample: sample(line.text), count: 1 };
        aggregated.set(key, created);
        record(created);
      }
    } else record({ scope: 'line', reason, source: sourceOf(line.segment), sample: sample(line.text), count: 1 });
  }

  const keptSegments = new Set(kept.map((line) => line.segment.index));
  const text = kept.slice(0, 4000).map((line) => line.text).join(' ');
  const detected = detectLanguage(text);
  return {
    lines: kept,
    removed,
    removedPages,
    pagesKept: paged ? keptSegments.size : 0,
    pagesRemoved: removedPages.size,
    linesRemoved,
    language: detected === 'es' ? 'es' : 'en',
    firstChapter,
  };
}
