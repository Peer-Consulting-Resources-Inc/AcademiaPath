/**
 * AP-STUDY-01 step B (clean) and heading classification. Splits the extracted segments into lines with their layout
 * hints, classifies headings, then removes what a student should never read: running headers and footers, bare page
 * numbers, table-of-contents pages, front matter before the first chapter, back matter (references, index), and lines
 * with contact details, legal notices or marketing. Every removal is recorded with its reason and source; removed pages
 * can be restored by staff (`restoredPages`).
 */
import type { DocumentFormat, DocumentSegment, DocumentStructure } from '../db/schema/index.js';
import { atPageEdge, findRunningLines, repeatKey, type RunningLines } from '../documents/running-lines.js';
import type { ExtractedDocument } from '../documents/pdf-structure.js';
import { detectLanguage } from '../tutor/text.js';
import { repairLigatures } from './ligatures.js';
import { BULLET, cleanInline, endsSentence, fold, NUMBERED, pageOf, phraseKey, sourceOf, wordCount } from './text.js';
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
  /** AP-STUDY-05: the joined title of a text-only chapter title page. */
  chapterPage?: true;
  /** AP-REBUILD-01 C1: a title that was printed over several lines. */
  joined?: true;
  /** AP-REBUILD-01 C1: the table this line is printed in (the same object for all its lines). */
  table?: LineTable;
  /** AP-REBUILD-01B: a whole block of the PDF reader (never joined with the next line). */
  block?: { kind: 'text' | 'bullet' | 'numbered' | 'table'; number: number | null; rows?: string[][]; header?: boolean };
};
/** Its first row is the header, unless there is none; an unreliable table has one text per printed row. */
export type LineTable = Pick<NonNullable<DocumentStructure['tables']>[number], 'rows' | 'header' | 'reliable'>;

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
export const BACK_MATTER_TITLE = /^(?:references|bibliography|works cited|further reading|index|referencias(?: bibliogr[aá]ficas)?|bibliograf[ií]a|[ií]ndice(?: alfab[eé]tico| anal[ií]tico| tem[aá]tico)?)$/i;
/** AP-STUDY-05: resource and reference pages; back matter wherever they follow the first chapter. */
export const RESOURCES_TITLE = /^(?:additional resources|further resources|resources|references|bibliography|recursos adicionales|recursos|referencias|bibliograf[ií]a)$/i;
/** AP-STUDY-05: closing pages ("Thanks…", "Follow us…") and a list of "Person Name : talk title" lines. */
const THANKS_PAGE = /^¡?\s*(?:thank you|many thanks|thanks(?!\s+to\b)|muchas gracias|gracias(?!\s+a\b))/i;
const FOLLOW_PAGE = /^¡?\s*(?:follow us|s[ií]guenos)\b/i;
const PERSON_TALK = /^\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+){1,2}\s+:\s+\S/u;
export const PAGE_NUMBER = /^(?:(?:page|p[aá]gina|p[aá]g\.?|p\.|slide(?: number)?|(?:n[uú]mero de )?diapositiva)\s*)?\d{1,4}(?:\s*(?:of|de|\/)\s*\d{1,4})?$|^[ivxlc]{1,6}$|^[-–—]\s*\d{1,4}\s*[-–—]$/i;
/** A legal notice (AP-STUDY-05: a ® or ™ inside a sentence is not one). */
const LEGAL = /©|\bcopyright\b|\ball rights reserved\b|\btodos los derechos reservados\b|\bderechos de autor\b|\bISBN\b|\b(?:is|are)\s+(?:a\s+)?(?:registered\s+)?trademarks?\b|\btrademarks?\s+of\b|\bmarcas? registradas?\b|\bdep[oó]sito legal\b/i;
/** A wrapped line of a paragraph is only dropped when it starts a legal notice. */
export const LEGAL_START = /^(?:©|\(c\)\s|copyright\b|all rights reserved|todos los derechos reservados|isbn\b)/i;
const URL = /\bhttps?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]/i;
/** A line that is nothing but a web address or an email address. */
export const ONLY_CONTACT = /^(?:(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[\w.-]+)[.,;]?$/i;
/** A line ending with a word that needs the next line (EN/ES articles, prepositions and conjunctions). */
const CONNECTOR_END = /(?:^|\s)(?:of|the|and|or|to|in|a|an|for|with|on|at|by|from|as|de|la|el|los|las|y|o|en|con|para|por|del|un|una|al)$/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /\+?\(?\d[\d ().-]{6,}\d/;
const PHONE_WORDS = /\b(?:tel|phone|tel[eé]fono|fax|call|llame|ll[aá]manos|whatsapp|m[oó]vil|celular|contact|contacto)\b/i;
const MARKETING_START = /^(?:congratulations|felicidades|felicitaciones|visit|vis[ií]tanos|visita|visite|subscribe|suscr[ií]bete|follow us|s[ií]guenos|order now|buy now|compra ya|register now|reg[ií]strate|download|descarga)\b/i;
/**
 * AP-REBUILD-01 C1: a title that stops in the middle: it ends with a word that needs another one, a possessive, a comma
 * or an open bracket ("9. Discover the Fundamentals of", "Teaching students to read is one of education's").
 */
const OPEN_END =
  /(?:[,;(–—-]|['’]s|(?:^|\s)(?:of|the|and|or|to|in|a|an|for|with|on|at|by|from|as|into|than|between|about|through|over|under|its|their|your|our|vs\.?|versus|de|la|el|los|las|y|e|o|u|en|con|para|por|del|un|una|unos|unas|al|su|sus|sin|sobre|entre|hacia|desde|como|que|frente))$/i;
/** Most words and lines of a title wrapped over several lines. */
const WRAPPED_TITLE = { words: 18, lines: 4 } as const;
/** Whether a title is only a piece of one: it stops in the middle, starts in the middle, or is one word and a "?". */
export function isTitleFragment(title: string): boolean {
  const text = title.trim();
  if (!/\p{L}/u.test(text)) return true;
  return OPEN_END.test(text) || /^\p{Ll}/u.test(text) || (/^\S+\?$/.test(text) && !/^[¿"']/.test(text)) || (text.match(/\(/g)?.length ?? 0) > (text.match(/\)/g)?.length ?? 0);
}
const SECOND_PERSON = /\b(?:you|your|yours|you're|tu|tus|t[uú]|usted|ustedes|te)\b/i;

const MAX_REMOVAL_ENTRIES = 400;

const isEdge = (line: Line) => atPageEdge(line.position, line.total);
export const sample = (text: string) => (text.length > 120 ? `${text.slice(0, 117)}…` : text);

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

export const shortTitle = (text: string, maxWords = 12) =>
  wordCount(text) <= maxWords && text.length <= maxWords * 10 && !/[.;,:]$/.test(text) && /\p{L}/u.test(text) && !BULLET.test(text) && !VERSUS.test(text);

/** Short Title Case line ("Safety And Emergency Response", "Introduction"): the text-only heading fallback. */
export function titleCase(text: string): boolean {
  if (!shortTitle(text) || wordCount(text) > 8 || !/^\p{Lu}/u.test(text) || NUMBERED.test(text)) return false;
  const long = text.split(/\s+/).filter((word) => word.replace(/\P{L}/gu, '').length >= 4);
  if (!long.length) return wordCount(text) <= 2;
  return long.filter((word) => /^\p{Lu}/u.test(word)).length / long.length >= 0.6;
}

const ENDS_CLAUSE = /[.!?…:]["')\]]?$/;

/** AP-STUDY-05: whether `next` continues a sentence that `previous` leaves open (lowercase start, comma, connector). */
function isContinuation(previous: string, next: string): boolean {
  if (ENDS_CLAUSE.test(previous) || BULLET.test(next) || NUMBERED.test(next)) return false;
  // AP-STUDY-06: a word broken at a line-end hyphen ("General-" / "Purpose") continues on the next line.
  return /^\p{Ll}/u.test(next) || /,$/.test(previous) || /\p{L}-$/u.test(previous) || CONNECTOR_END.test(previous);
}

/** Whether `next` is the wrapped continuation of the paragraph line `previous` (as structure.ts joins them). */
function wraps(previous: string, next: string): boolean {
  if (isContinuation(previous, next)) return true;
  return !ENDS_CLAUSE.test(previous) && !BULLET.test(next) && !NUMBERED.test(next) && wordCount(previous) >= 8;
}

/**
 * AP-STUDY-05 heading rules for text without layout hints: at most 10 words, no trailing comma or connector, not a
 * sentence (no full stop, no sentence break inside), not the continuation of the previous line and not continued by
 * the next one.
 */
export function headingAllowed(text: string, previous: string | undefined, next: string | undefined, maxWords = 10): boolean {
  // "Issue No. 3: …" is not a sentence break.
  const plain = text.replace(/\b(?:No|Nos|Nr|Vol|Fig|Ch|Sec|Art|N[uú]m|Nro)\.\s*(?=\d)/g, 'No ');
  if (wordCount(text) > maxWords || /[,.]$/.test(text) || CONNECTOR_END.test(text) || /[.!?…]["')\]]?\s+\S/.test(plain)) return false;
  if (previous !== undefined && isContinuation(previous, text)) return false;
  // AP-STUDY-06: a single word under a line left open continues it ("Competitor?", "General", "Learning").
  if (!/\s/.test(text.trim()) && previous !== undefined && !ENDS_CLAUSE.test(previous) && !BULLET.test(previous)) return false;
  if (diagramLabel(text)) return false;
  return !(next !== undefined && /^\p{Ll}/u.test(next) && !/[?!:]$/.test(text));
}

const SMALL_TITLE_WORDS = new Set(
  'a an the of for and or to in on at by with from as is are was were be do does can will what why how who when where which de del la las el los y o en con para por un una al es son que como cual'.split(' '),
);

/** AP-STUDY-06: four or more capitalised single words with no small word or verb: a diagram label ("Analysis Collection Cleaning Exploration Modeling"). */
function diagramLabel(text: string): boolean {
  const words = text.replace(/[?!]$/, '').trim().split(/\s+/);
  return words.length >= 4 && words.every((word) => /^\p{Lu}/u.test(word)) && !words.some((word) => SMALL_TITLE_WORDS.has(fold(word)));
}

/** A slide title printed as the page's last line: short, not a sentence or list item, not a continuation. */
function slideTitle(text: string, previous: string | undefined, maxWords = 10): boolean {
  if (BULLET.test(text) || NUMBERED.test(text) || PAGE_NUMBER.test(text) || !/^[¿¡"']?[\p{Lu}\d]/u.test(text) || !/\p{L}/u.test(text) || text.length > 140) return false;
  return !/[;:]$/.test(text) && headingAllowed(text, previous, undefined, maxWords);
}

/**
 * AP-STUDY-06: a slide title wrapped over the page's last two lines ("Issue No. 3: Defining the Right" + "Objectives
 * for an AI System"; "Is AI a Friend or a" + "Competitor?"): both lines short, the first starting fresh (the line
 * before it ends a sentence or is a bullet) and either ending with a connector or hyphen, or both in Title Case.
 */
function wrappedSlideTitle(first: string, second: string, before: string | undefined): string | null {
  if (before !== undefined && !ENDS_CLAUSE.test(before) && !BULLET.test(before)) return null;
  if (ENDS_CLAUSE.test(first) || [first, second].some((line) => BULLET.test(line) || NUMBERED.test(line) || wordCount(line) > 10)) return null;
  if (!(CONNECTOR_END.test(first) || /\p{L}-$/u.test(first) || (titleCase(first) && titleCase(second)))) return null;
  const joined = joinTitle(first, second);
  return slideTitle(joined, before, 16) ? joined : null;
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
function romanValue(text: string): number {
  let total = 0;
  const digits = [...text.toLowerCase()].map((char) => ROMAN[char] ?? 0);
  digits.forEach((value, index) => (total += value < (digits[index + 1] ?? 0) ? -value : value));
  return total;
}
/** Joins wrapped title lines: "proce-" + "dure" → "procedure"; (AP-STUDY-06) "General-" + "Purpose" → "General-Purpose". */
const joinTitle = (text: string, next: string) =>
  /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next) ? `${text.slice(0, -1)}${next}` : /\p{L}-$/u.test(text) && /^\p{Lu}/u.test(next) ? `${text}${next}` : `${text} ${next}`;
const CHAPTER_NUMBERED = /^(\d{1,2})[.)]?\s+(?=\p{Lu})/u;
const CHAPTER_NAMED_NUMBER = /\s+(\d{1,2}|[ivxlc]{1,5})\b/i;

/**
 * AP-STUDY-05: a page whose whole text (headers, footers and page numbers aside) is a chapter title: a numbered title
 * ("3. Take it Further: …") or "Chapter/Capítulo/Módulo/Unidad N", at most 20 words, wrapped over at most 3 lines.
 */
function chapterTitlePage(own: Line[]): { number: number; title: string } | null {
  if (own.length < 1 || own.length > 3) return null;
  const [first, ...rest] = own;
  if (SUBNUMBERED.test(first!.text)) return null;
  const numbered = CHAPTER_NUMBERED.exec(first!.text);
  const named = numbered ? null : MODULE_HEADING.exec(first!.text) ? CHAPTER_NAMED_NUMBER.exec(first!.text) : null;
  if (!numbered && !named) return null;
  if (rest.some((line) => BULLET.test(line.text) || /^\d/.test(line.text))) return null;
  const title = rest.reduce((text, line) => joinTitle(text, line.text), first!.text);
  const words = numbered ? title.slice(numbered[0].length) : title;
  if (wordCount(title) > 20 || /[.;,]$/.test(title) || /[.!?…]\s+\S/.test(words)) return null;
  const value = numbered ? Number(numbered[1]) : /^\d+$/.test(named![1]!) ? Number(named![1]) : romanValue(named![1]!);
  return value > 0 ? { number: value, title } : null;
}

/** The longest run of candidates whose numbers strictly increase, in page order (the earliest on ties). */
function increasing<T extends { number: number }>(items: T[]): T[] {
  const length = items.map(() => 1);
  const previous = items.map(() => -1);
  items.forEach((item, index) => {
    for (let before = 0; before < index; before += 1) {
      if (items[before]!.number < item.number && length[before]! + 1 > length[index]!) {
        length[index] = length[before]! + 1;
        previous[index] = before;
      }
    }
  });
  let end = -1;
  length.forEach((value, index) => {
    if (end < 0 || value > length[end]!) end = index;
  });
  const out: T[] = [];
  for (let index = end; index >= 0; index = previous[index]!) out.unshift(items[index]!);
  return out;
}

/** The document's running headers and footers (documents/running-lines.ts). */
export const runningLines = (lines: readonly Line[], pageCount: number): RunningLines => findRunningLines(lines.map(placeOf), pageCount);
const placeOf = (line: Line) => ({ text: line.text, page: pageOf(line.segment), position: line.position, total: line.total });

/** Why a line is dropped by its position on the page (a page number, a running header or footer), or null. */
export function positionNoise(line: Line, running: RunningLines): 'page_number' | 'header_footer' | null {
  if (isEdge(line) && PAGE_NUMBER.test(line.text)) return 'page_number';
  return running.has(placeOf(line)) ? 'header_footer' : null;
}

function bySegmentOf(lines: Line[]): Map<number, Line[]> {
  const out = new Map<number, Line[]>();
  for (const line of lines) {
    const list = out.get(line.segment.index) ?? [];
    list.push(line);
    out.set(line.segment.index, list);
  }
  return out;
}

/**
 * AP-STUDY-05 text-only headings (documents extracted without layout hints), page by page with headers, footers and
 * page numbers set aside: chapter title pages (numbers must increase; at least two) start modules, their wrapped lines
 * joined into one title; when at least 30 % of the pages end with a short title line (slides exported to PDF), that
 * line is the page's section title and is moved to the top of the page; otherwise Title Case lines that pass the
 * heading rules are sections. Mutates `lines` (merged titles, moved slide titles).
 */
function classifyTextOnly(lines: Line[]): void {
  const pages = bySegmentOf(lines);
  const running = runningLines(lines, pages.size);
  const content = new Map([...pages].map(([segment, own]) => [segment, own.filter((line) => !positionNoise(line, running))]));

  const candidates = [...content].flatMap(([segment, own]) => {
    const found = chapterTitlePage(own);
    return found ? [{ segment, own, ...found }] : [];
  });
  const chapters = increasing(candidates);
  const hasChapters = chapters.length >= 2;
  const chapterPages = new Set(hasChapters ? chapters.map((chapter) => chapter.segment) : []);
  const merged = new Set<Line>();
  if (hasChapters) {
    for (const chapter of chapters) {
      const [first, ...rest] = chapter.own;
      first!.text = chapter.title;
      first!.heading = 1;
      first!.chapterPage = true;
      for (const line of rest) merged.add(line);
    }
  }

  const eligible = [...content].filter(([segment, own]) => !chapterPages.has(segment) && own.length >= 2);
  const titled = new Map<number, Line>();
  /** Slide titles wrapped over two lines: the joined text and the first line (dropped once joined). */
  const wrapped = new Map<number, { text: string; first: Line }>();
  for (const [segment, own] of eligible) {
    const last = own[own.length - 1]!;
    const previous = own[own.length - 2]!;
    const joined = own.length >= 3 || own.length === 2 ? wrappedSlideTitle(previous.text, last.text, own[own.length - 3]?.text) : null;
    if (joined && own.length >= 3) {
      titled.set(segment, last);
      wrapped.set(segment, { text: joined, first: previous });
    } else if (slideTitle(last.text, previous.text)) titled.set(segment, last);
  }
  const slides = titled.size >= Math.max(3, Math.ceil(eligible.length * 0.3));
  if (slides) {
    for (const [segment, { text, first }] of wrapped) {
      titled.get(segment)!.text = text;
      merged.add(first);
    }
  }

  for (const [segment, own] of content) {
    if (chapterPages.has(segment)) continue;
    const title = slides ? titled.get(segment) : undefined;
    if (title) title.heading = 2;
    const body = own.filter((line) => line !== title && !merged.has(line));
    body.forEach((line, index) => {
      if (merged.has(line)) return;
      line.heading = 0;
      if (!shortTitle(line.text)) return;
      const rest = body[index + 1];
      // AP-REBUILD-01 C1: "Module 3: The Basics of" + "Machine Learning" is one title.
      if (MODULE_HEADING.test(line.text) && !hasChapters && rest && OPEN_END.test(line.text) && shortTitle(joinTitle(line.text, rest.text), WRAPPED_TITLE.words)) {
        line.text = joinTitle(line.text, rest.text);
        merged.add(rest);
      }
      const allowed = headingAllowed(line.text, body[index - 1]?.text, body[index + 1]?.text);
      if (MODULE_HEADING.test(line.text) && !hasChapters) line.heading = 1;
      else if (SUBNUMBERED.test(line.text)) line.heading = SUBNUMBERED.exec(line.text)![1] || title ? 3 : 2;
      else if ((titleCase(line.text) || MODULE_HEADING.test(line.text)) && allowed) line.heading = title ? 3 : 2;
    });
  }

  if (!merged.size && !(slides && titled.size)) return;
  const ordered: Line[] = [];
  for (const [segment, own] of pages) {
    const title = slides ? titled.get(segment) : undefined;
    const rest = own.filter((line) => !merged.has(line) && line !== title);
    if (title) {
      const first = rest.findIndex((line) => !positionNoise(line, running));
      rest.splice(first < 0 ? rest.length : first, 0, title);
    }
    ordered.push(...rest);
  }
  lines.splice(0, lines.length, ...ordered);
}

function mostCommon(values: number[]): number {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = -1;
  let bestCount = 0;
  for (const [value, count] of [...counts].sort((a, b) => a[0] - b[0])) if (count > bestCount) [best, bestCount] = [value, count];
  return best;
}

/** The language of the extracted text (English when it cannot be told). */
export const languageOf = (texts: string[]): PackLanguage => (detectLanguage(texts.slice(0, 4000).join(' ')) === 'es' ? 'es' : 'en');

/**
 * Lines of every segment with their hints (PDF font size and font id per non-empty line). AP-REBUILD-01 C1: words that
 * lost a letter of a ligature are repaired where that is certain.
 */
export function linesOf(segments: DocumentSegment[], structure: DocumentStructure | null): Line[] {
  const out: Line[] = [];
  const cleaned = segments.map((segment) => segment.text.split('\n').filter((line) => line.trim()).map(cleanInline));
  const language = languageOf(cleaned.flat());
  const tidy = (text: string) => repairLigatures(cleanInline(text), language);
  const tables = new Map<string, LineTable>();
  for (const { segmentIndex, lines, rows, header, reliable } of structure?.tables ?? []) {
    const table: LineTable = { rows: rows.map((row) => row.map(tidy)), header, reliable };
    for (const position of lines) tables.set(`${segmentIndex}:${position}`, table);
  }
  segments.forEach((segment, order) => {
    const hints = structure?.lineHints?.[order] ?? null;
    const texts = cleaned[order]!.map((text) => repairLigatures(text, language));
    texts.forEach((text, position) => {
      if (!text) return;
      const hint = hints?.[position];
      const table = tables.get(`${segment.index}:${position}`);
      out.push({ text, segment, position, total: texts.length, size: hint?.[0] ?? 0, font: hint?.[1] ?? -1, heading: 0, ...(table ? { table } : {}) });
    });
  });
  return out;
}

const CHAPTER_LABEL = /^(?:(?:module|m[oó]dulo|chapter|cap[ií]tulo|unit|unidad|lesson|lecci[oó]n|part|parte|tema)\s+)?(?:\d{1,2}|[ivxlc]{1,5})\s*[.:)–—-]?$/i;

/**
 * AP-REBUILD-01 C1: joins headings printed over two or more lines ("Is AI a Friend or a" + "Competitor?"). Lines follow
 * each other on the page in the same large size, and the first is left open: it ends with a word that needs another one,
 * the next one starts in lowercase or is a lone word, it is only a chapter's label, or it is as long as that size's
 * lines get. A run too long for a title, or lines that fill a page's block of large text, are body text in a large size:
 * none of them is a heading. Returns those lines. `blocks`: the PDF reader has joined the lines that fill their column
 * (AP-REBUILD-01B); only a title that is plainly left open goes on.
 */
function joinWrappedHeadings(lines: Line[], body: number, blocks: boolean): Set<Line> {
  const plain = new Set<Line>();
  const large = lines.filter((line) => line.size >= body * 1.12 && !line.table);
  const longest = new Map<number, number>();
  const onPage = new Map<string, { count: number; longest: number }>();
  const pageKey = (line: Line) => `${line.segment.index}:${line.size}`;
  for (const line of large) {
    longest.set(line.size, Math.max(longest.get(line.size) ?? 0, line.text.length));
    const page = onPage.get(pageKey(line)) ?? { count: 0, longest: 0 };
    onPage.set(pageKey(line), { count: page.count + 1, longest: Math.max(page.longest, line.text.length) });
  }
  /** Whether `next` goes on with `line`: as the rest of a title, or as the next line of a paragraph. */
  const link = (line: Line, next: Line): 'title' | 'text' | null => {
    const { text } = line;
    if (CHAPTER_LABEL.test(text)) return BULLET.test(next.text) ? null : 'title';
    if ([BULLET, NUMBERED, SUBNUMBERED, MODULE_HEADING].some((pattern) => pattern.test(next.text)) || ENDS_CLAUSE.test(text)) return null;
    if (OPEN_END.test(text) || /^\p{Ll}/u.test(next.text) || (!blocks && !/\s/.test(next.text) && wordCount(text) >= 3)) return 'title';
    if (blocks || text.length < 24) return null;
    if (text.length >= (longest.get(line.size) ?? 0) * 0.75) return 'title';
    const page = onPage.get(pageKey(line))!;
    return page.count >= 3 && text.length >= page.longest * 0.75 ? 'text' : null;
  };
  const kept: Line[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const first = lines[index]!;
    kept.push(first);
    if (first.size < body * 1.12 || first.table || BULLET.test(first.text)) continue;
    const group = [first];
    let text = first.text;
    let paragraph = false;
    for (let next = lines[index + 1]; next; next = lines[index + group.length]) {
      const last = group[group.length - 1]!;
      const how = next.segment === last.segment && next.position === last.position + 1 && next.size === first.size && !next.table ? link(last, next) : null;
      if (!how) break;
      paragraph ||= how === 'text';
      text = joinTitle(text, next.text);
      group.push(next);
    }
    if (group.length === 1) continue;
    if (!paragraph && group.length <= WRAPPED_TITLE.lines && wordCount(text) <= WRAPPED_TITLE.words && !/[.;,]$/.test(text)) {
      // The other lines are part of this one now.
      first.text = text;
      first.joined = true;
    } else {
      for (const line of group) plain.add(line);
      kept.push(...group.slice(1));
    }
    index += group.length - 1;
  }
  lines.splice(0, lines.length, ...kept);
  return plain;
}

/**
 * Heading levels from DOCX styles, PPTX slide titles, numbering patterns, font sizes and emphasis, or Title Case. `known`:
 * the size and font of running text, from the PDF reader (it measures them by characters, and its lines are whole blocks).
 */
export function classifyHeadings(lines: Line[], format: DocumentFormat, structure: DocumentStructure | null, known?: { size: number; font: number }): void {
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
    classifyTextOnly(lines);
    return;
  }
  const body = known?.size ?? mostCommon(hinted.map((line) => line.size));
  const bodyFont = known?.font ?? mostCommon(hinted.filter((line) => line.size === body).map((line) => line.font));
  const plain = joinWrappedHeadings(lines, body, !!known);
  const previousOf = new Map(lines.map((line, index) => [line, lines[index - 1]] as const));
  /** A lone word under a line left open is the rest of it ("General", "Learning"), not a title. */
  const loose = (line: Line) => {
    const previous = previousOf.get(line);
    return !known && !/\s/.test(line.text) && previous?.segment === line.segment && previous.size === line.size && !ENDS_CLAUSE.test(previous.text) && wordCount(previous.text) >= 3;
  };
  const candidate = (line: Line) =>
    !line.table &&
    shortTitle(line.text, line.joined ? WRAPPED_TITLE.words : 12) &&
    !plain.has(line) &&
    !isTitleFragment(line.text) &&
    !loose(line) &&
    (line.size >= body * 1.12 || (line.font >= 0 && line.font !== bodyFont && line.size >= body && wordCount(line.text) <= 10 && /^[\p{Lu}\d]/u.test(line.text)));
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
  for (const line of lines) if (!line.heading && !line.table && shortTitle(line.text) && !isTitleFragment(line.text) && SUBNUMBERED.test(line.text) && !DOT_LEADER.test(line.text)) line.heading = SUBNUMBERED.exec(line.text)![1] ? 3 : 2;
}

/**
 * Pages students never read, by segment index: contents pages, front matter before the first chapter, and back matter.
 * `contentOf` gives a page's lines without page numbers, running headers and footers.
 */
export function pageReasons(
  segments: DocumentSegment[],
  lines: Line[],
  outlineChapterPages: number[],
  contentOf: (index: number) => Line[],
): { pageReason: Map<number, RemovalReason>; firstChapter: number | null } {
  const bySegment = bySegmentOf(lines);
  const pageReason = new Map<number, RemovalReason>();
  // Table-of-contents pages.
  const isToc = (segment: DocumentSegment) => {
    const own = bySegment.get(segment.index) ?? [];
    if (!own.length) return false;
    const leaders = own.filter((line) => DOT_LEADER.test(line.text)).length;
    const numbered = own.filter((line) => /\s\d{1,4}$/.test(line.text) && wordCount(line.text) <= 14 && !endsSentence(line.text)).length;
    const titled = own.slice(0, 3).some((line) => CONTENTS_TITLE.test(line.text));
    return leaders >= 3 || leaders >= own.length * 0.3 || (titled && numbered >= Math.max(2, own.length * 0.3));
  };
  for (const segment of segments) if (isToc(segment)) pageReason.set(segment.index, 'toc');

  // The first chapter: the outline's first chapter page, else the first chapter heading outside the contents.
  let firstChapter: number | null = null;
  const outlineFirst = outlineChapterPages.length ? Math.min(...outlineChapterPages) : null;
  if (outlineFirst !== null) firstChapter = segments.find((segment) => (pageOf(segment) ?? 0) >= outlineFirst)?.index ?? null;
  // AP-STUDY-05: text-only chapter title pages, when found, define where chapter 1 starts.
  if (firstChapter === null) firstChapter = lines.find((line) => line.chapterPage && !pageReason.has(line.segment.index))?.segment.index ?? null;
  if (firstChapter === null) {
    const heading = lines.find((line) => line.heading === 1 && !pageReason.has(line.segment.index) && MODULE_HEADING.test(line.text));
    firstChapter = heading?.segment.index ?? lines.find((line) => line.heading === 1 && !pageReason.has(line.segment.index))?.segment.index ?? null;
  }
  // Front matter: only when the first chapter starts early enough to be a real book opening.
  if (firstChapter !== null && firstChapter > 0 && firstChapter <= Math.max(12, Math.ceil(segments.length * 0.3))) {
    for (const segment of segments) if (segment.index < firstChapter && !pageReason.has(segment.index)) pageReason.set(segment.index, 'front_matter');
  }
  // Back matter: from a "References" or "Index" page after the middle of the main text, or (AP-STUDY-05) a
  // "Resources/References/Bibliography" page after the first chapter, to the next chapter heading; and single
  // closing pages: "Thanks…", "Follow us…", and lists of "Person Name : talk title" lines.
  let inBack = false;
  const middle = Math.max(firstChapter ?? 0, Math.floor(segments.length * 0.5));
  const afterMain = (index: number) => (firstChapter !== null ? index > firstChapter : index >= middle);
  const bare = (text: string) => text.replace(/[\s:.!]+$/, '');
  for (const segment of segments) {
    const own = bySegment.get(segment.index) ?? [];
    const top = own.slice(0, 3).filter((line) => !PAGE_NUMBER.test(line.text));
    const content = contentOf(segment.index);
    const headed = (pattern: RegExp) => [...top, ...content.slice(-2)].some((line) => pattern.test(bare(line.text)));
    if ((segment.index >= middle && headed(BACK_MATTER_TITLE)) || (afterMain(segment.index) && headed(RESOURCES_TITLE))) inBack = true;
    else if (inBack && own.some((line) => line.heading === 1 && !BACK_MATTER_TITLE.test(line.text))) inBack = false;
    const opening = content.slice(0, 2).map((line) => line.text);
    const talks = content.filter((line) => PERSON_TALK.test(line.text)).length;
    const short = content.length <= 4;
    const closing = afterMain(segment.index) && ((short && opening.some((text) => THANKS_PAGE.test(text) || FOLLOW_PAGE.test(text))) || (talks >= 3 && talks >= content.length * 0.6));
    if ((inBack || closing) && !pageReason.has(segment.index)) pageReason.set(segment.index, 'back_matter');
  }
  return { pageReason, firstChapter };
}

/** A block of the PDF reader longer than one printed line (a legal notice or a web address inside it does not drop it). */
const MANY_WORDS = 14;

/**
 * AP-REBUILD-01B: the same result from a PDF the reader structured. Headings, page roles and running headers are decided
 * there (documents/pdf-structure.ts); pages staff restored come back, and lines with contact details, legal notices or
 * marketing are dropped here as for every other document.
 */
export function cleanExtraction(document: ExtractedDocument, segments: DocumentSegment[], restoredPages: number[]): CleanResult {
  const restored = new Set(restoredPages);
  const segmentOf = new Map(segments.map((segment) => [pageOf(segment), segment]));
  const lines: Line[] = [];
  const removed: Removal[] = [...document.removed.map((entry) => ({ ...entry, source: { ...entry.source, segmentIndex: segmentOf.get(entry.source.page)?.index ?? 0 } }))];
  const removedPages = new Set<number>();
  let linesRemoved = document.removed.reduce((sum, entry) => sum + entry.count, 0);
  const record = (entry: Removal) => {
    if (removed.length < MAX_REMOVAL_ENTRIES) removed.push(entry);
  };
  for (const page of document.pages) {
    const segment = segmentOf.get(page.page);
    if (!segment) continue;
    const texts = page.blocks.map((block) => cleanInline(block.type === 'table' ? (block.rows ?? []).map((row) => row.join(' | ')).join(' ') : block.text));
    if (page.role !== 'content' && !restored.has(page.page)) {
      removedPages.add(segment.index);
      record({ scope: 'page', reason: page.role, source: sourceOf(segment), sample: sample(texts.slice(0, 3).join(' · ')), count: texts.length });
      continue;
    }
    page.blocks.forEach((block, position) => {
      const text = texts[position]!;
      // The name of a picture says nothing without the picture.
      if (!text || block.type === 'caption') return;
      const reason = block.type === 'table' ? null : ONLY_CONTACT.test(text) ? 'contact' : wordCount(text) > MANY_WORDS ? (LEGAL_START.test(text) ? 'legal' : null) : lineNoise(text);
      if (reason) {
        linesRemoved += 1;
        record({ scope: 'line', reason, source: sourceOf(segment), sample: sample(text), count: 1 });
        return;
      }
      const base = { text, segment, position, total: page.blocks.length, size: 0, font: -1, heading: block.type === 'heading' ? block.level! : (0 as const) };
      if (block.type === 'heading') lines.push(base);
      else if (block.type === 'table') lines.push({ ...base, block: { kind: 'table', number: null, rows: (block.rows ?? []).map((row) => row.map(cleanInline)), header: block.header ?? false } });
      else if (block.type === 'list_item') lines.push({ ...base, block: { kind: block.ordered && block.number ? 'numbered' : 'bullet', number: block.ordered ? (block.number ?? null) : null } });
      else lines.push({ ...base, block: { kind: 'text', number: null } });
    });
  }
  return {
    lines,
    removed,
    removedPages,
    pagesKept: new Set(lines.map((line) => line.segment.index)).size,
    pagesRemoved: removedPages.size,
    linesRemoved,
    language: document.language,
    firstChapter: null,
  };
}

/** Steps B: removes noise and records why. */
export function cleanDocument(input: StudyPackInput, lines: Line[], outlineChapterPages: number[]): CleanResult {
  const restored = new Set(input.restoredPages);
  const paged = input.format !== 'docx';
  const bySegment = bySegmentOf(lines);
  const segments = input.segments;
  const running = runningLines(lines, paged ? segments.length : 0);
  // AP-REBUILD-01 C1: a chapter's name (or its first words, cut to one line) printed above or below the chapter's pages.
  const chapterLines = lines.filter((line) => line.heading === 1).map((line) => ({ line, key: phraseKey(line.text) }));
  const chapterLabel = (line: Line) => {
    if (!isEdge(line) || line.table || (line.heading && !isTitleFragment(line.text)) || wordCount(line.text) < 3) return false;
    const key = phraseKey(line.text);
    return chapterLines.some((chapter) => chapter.line !== line && chapter.line.segment !== line.segment && chapter.key.startsWith(key));
  };
  const atPosition = (line: Line) => (paged && !line.table ? (positionNoise(line, running) ?? (chapterLabel(line) ? ('header_footer' as const) : null)) : null);
  /** A page's lines without page numbers, running headers and footers. */
  const contentOf = (index: number) => (bySegment.get(index) ?? []).filter((line) => !atPosition(line));
  const removed: Removal[] = [];
  const removedPages = new Set<number>();
  const record = (entry: Removal) => {
    if (removed.length < MAX_REMOVAL_ENTRIES) removed.push(entry);
  };

  const { pageReason, firstChapter } = paged ? pageReasons(segments, lines, outlineChapterPages, contentOf) : { pageReason: new Map<number, RemovalReason>(), firstChapter: null };
  for (const segment of segments) {
    const reason = pageReason.get(segment.index);
    const page = pageOf(segment);
    if (!reason || (page !== null && restored.has(page))) continue;
    removedPages.add(segment.index);
    const own = bySegment.get(segment.index) ?? [];
    record({ scope: 'page', reason, source: sourceOf(segment), sample: sample(own.slice(0, 3).map((line) => line.text).join(' · ')), count: own.length });
  }

  // AP-STUDY-05: a line wrapped inside a paragraph is never dropped for what it contains (a ® or a web address in a
  // sentence); only a line that is nothing but a web address, or that starts a legal notice, goes.
  const wrapped = new Set<Line>();
  for (const [index] of bySegment) {
    const content = contentOf(index);
    content.forEach((line, position) => {
      const previous = content[position - 1];
      const next = content[position + 1];
      if (line.table || (previous && !previous.heading && wraps(previous.text, line.text)) || (next && !line.heading && wraps(line.text, next.text))) wrapped.add(line);
    });
  }

  const aggregated = new Map<string, Removal>();
  const kept: Line[] = [];
  let linesRemoved = 0;
  let table: LineTable | undefined;
  for (const line of lines) {
    if (removedPages.has(line.segment.index)) continue;
    // AP-REBUILD-01 C1: a table is one line from here on, whatever its cells hold.
    if (line.table) {
      if (line.table !== table) kept.push({ ...line, text: line.table.rows.map((row) => row.filter(Boolean).join(' ')).join('\n'), heading: 0 });
      table = line.table;
      continue;
    }
    let reason: RemovalReason | null = atPosition(line);
    if (!reason && ONLY_CONTACT.test(line.text)) reason = 'contact';
    else if (!reason && wrapped.has(line)) reason = LEGAL_START.test(line.text) ? 'legal' : null;
    else if (!reason) reason = lineNoise(line.text);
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
  return {
    lines: kept,
    removed,
    removedPages,
    pagesKept: paged ? keptSegments.size : 0,
    pagesRemoved: removedPages.size,
    linesRemoved,
    language: languageOf(kept.map((line) => line.text)),
    firstChapter,
  };
}
