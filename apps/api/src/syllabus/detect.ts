/**
 * AP-SETUP-01: a course structure proposed from a syllabus, by fixed rules (no AI model). Pure: extracted segments in,
 * modules with their topics out. Reuses the study-pack line splitting, header/footer and noise removal, sentence
 * splitting and language detection.
 *
 * - Module headings: "Module/Módulo/Unit/Unidad/Chapter/Capítulo/Week/Semana/Session/Sesión N[:.-] Title", also when
 *   extraction joined the heading into a body line (after a sentence end or a bullet). The highest level present is
 *   the module level (Module/Unit/Chapter, else Week, else Session); lower-level headings ("Session 1 …") are topics.
 * - Topics: the lines and bullets after a module heading until the next heading; wrapped lines are joined; run-together
 *   topics are split at sentence ends, or where a capitalised word follows a lowercase word and both parts have at
 *   least 3 words. At most 20 per module.
 * - The syllabus's own parts (Introduction, Target audience, Prerequisites, Certification, Exam…) are returned as
 *   "not used", so staff can include one if they want it.
 */
import type { DocumentSegment, DocumentStructure } from '../db/schema/index.js';
import { lineNoise, linesOf, positionNoise, repeatedEdgeLines } from '../study-packs/clean.js';
import { BULLET, endsSentence, fold, NUMBERED, sentences, sourceOf, wordCount } from '../study-packs/text.js';
import type { SourceRef } from '../study-packs/types.js';
import { detectLanguage } from '../tutor/text.js';

export const MAX_TOPICS = 20;

export type HeadingKind = 'module' | 'unit' | 'chapter' | 'week' | 'session';
export type SyllabusModule = { number: number | null; kind: HeadingKind; title: string; topics: string[]; truncated: boolean; source: SourceRef };
export type SyllabusPart = { title: string; lines: string[]; source: SourceRef };
export type SyllabusDetection = { language: 'en' | 'es'; modules: SyllabusModule[]; unused: SyllabusPart[] };

const KIND_OF: Array<[RegExp, HeadingKind, number]> = [
  [/^(?:module|m[oó]dulo)$/i, 'module', 1],
  [/^(?:unit|unidad)$/i, 'unit', 1],
  [/^(?:chapter|cap[ií]tulo)$/i, 'chapter', 1],
  [/^(?:week|semana)$/i, 'week', 2],
  [/^(?:session|sesi[oó]n)$/i, 'session', 3],
];
const HEADING_AT = /(?<![\p{L}\d])(module|m[oó]dulo|unit|unidad|chapter|cap[ií]tulo|week|semana|session|sesi[oó]n)\s+(\d{1,2}|[IVXLC]{1,6})(?![\p{L}\d])\s*([:.\-–—])?\s*/giu;
/** A topic that is itself a lower-level heading ("Session 2: …"), kept as written. */
const HEADING_START = new RegExp(`^${HEADING_AT.source}`, 'iu');

/** The syllabus's own parts, shown as "not used" (EN/ES), as a whole line or followed by ": text". */
const PART_TITLE =
  /^(introduction|overview|course overview|course description|description|summary|target audience|audience|who should attend|who is this course for|prerequisites|requirements|certification|certificate|exam|examination|exam format|assessment|evaluation|grading|objectives|course objectives|learning objectives|learning outcomes|methodology|duration|schedule|materials|bibliography|references|resources|contact|introducci[oó]n|presentaci[oó]n|descripci[oó]n|descripci[oó]n del curso|sumilla|resumen|p[uú]blico objetivo|dirigido a|a qui[eé]n va dirigido|requisitos|requisitos previos|prerrequisitos|certificaci[oó]n|certificado|examen|formato del examen|evaluaci[oó]n|sistema de evaluaci[oó]n|calificaci[oó]n|objetivos|objetivos del curso|objetivos de aprendizaje|competencias|metodolog[ií]a|duraci[oó]n|horario|materiales|bibliograf[ií]a|referencias|recursos|contacto)\s*(?::\s*(.*))?$/iu;
/**
 * AP-STUDY-07B: info-box lines of a course sheet ("Duration: 24 hours", "Precio: S/ 450"): neither topics nor parts of
 * the syllabus, so they are dropped (EN/ES labels; a bullet before the label is allowed).
 */
const INFO_BOX =
  /^(?:[•▪◦●■‣·∙–—-]\s*)?(?:type of course|course type|certification code|certificate code|exam code|duration|total duration|price|cost|fee|language|languages|level|modality|delivery|format|tipo de curso|c[oó]digo de certificaci[oó]n|c[oó]digo del examen|duraci[oó]n|duraci[oó]n total|precio|costo|inversi[oó]n|idioma|idiomas|nivel|modalidad)\s*:\s*\S.{0,80}$/iu;
/** "vs." between two parts of one topic ("Supervised vs. unsupervised"): never a sentence end. */
const VERSUS_DOT = /\b(vs|Vs|VS)\.\s+/g;
const VERSUS_MARK = '\u2060';

/** Words that keep a title or a topic going ("Introduction to …", "Preparación de …"). */
const CONNECTOR = new Set('a an the of and or to in on for with from by at as de del la las el los y o u e en con para por al un una sus su'.split(' '));
const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };

function numberOf(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.toLowerCase()].map((char) => ROMAN[char] ?? 0);
  if (digits.some((value) => !value)) return null;
  return digits.reduce((total, value, index) => total + (value < (digits[index + 1] ?? 0) ? -value : value), 0);
}

const capitalised = (word: string) => /^[¿¡"'(]?\p{Lu}\p{Ll}/u.test(word);
const lowercase = (word: string) => /^[¿¡"'(]?\p{Ll}/u.test(word);
const isConnector = (word: string) => CONNECTOR.has(fold(word.replace(/[^\p{L}]/gu, '')));

/**
 * Splits a heading's text that runs into a topic ("Preparing Data Cleaning records and removing duplicates") at the
 * capitalised word whose next content word is lowercase: the title keeps the Title Case run before it.
 */
export function splitTitle(text: string): { title: string; rest: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  for (let index = 1; index < words.length - 1; index += 1) {
    // "Introduction to Python programming" keeps "Python": a linking word before it keeps the title going.
    if (!capitalised(words[index]!) || isConnector(words[index - 1]!)) continue;
    let next = index + 1;
    while (next < words.length && isConnector(words[next]!)) next += 1;
    if (next < words.length && lowercase(words[next]!)) return { title: words.slice(0, index).join(' '), rest: words.slice(index).join(' ') };
  }
  return { title: words.join(' '), rest: '' };
}

/**
 * Splits run-together topics: at sentence ends, and where a capitalised word follows a lowercase word (not a linking
 * word such as "with", "de") and both parts have at least 3 words.
 */
export function splitTopics(text: string): string[] {
  const out: string[] = [];
  // AP-STUDY-07B: never split at "vs." (as a sentence end or before a capitalised word).
  const protectedText = text.replace(VERSUS_DOT, (_match, word: string) => `${word}${VERSUS_MARK} `);
  for (const sentence of sentences(protectedText)) {
    let words = sentence.split(/\s+/).filter(Boolean);
    for (let index = 3; index <= words.length - 3; index += 1) {
      const before = words[index - 1]!;
      if (/^(?:vs\u2060?|versus)$/i.test(before)) continue;
      if (!capitalised(words[index]!) || !lowercase(before) || isConnector(before) || /[,;:]$/.test(before)) continue;
      out.push(words.slice(0, index).join(' '));
      words = words.slice(index);
      index = 2;
    }
    if (words.length) out.push(words.join(' '));
  }
  return out.map((topic) => topic.replaceAll(VERSUS_MARK, '.').trim()).filter(Boolean);
}

type Chunk =
  | { type: 'heading'; kind: HeadingKind; level: number; number: number | null; keyword: string; text: string; rest: string; joined: boolean; source: SourceRef }
  | { type: 'text'; text: string; bullet: boolean; source: SourceRef };

/** One line as chunks: plain text, and headings found at its start or joined after a sentence end or bullet. */
function chunksOf(text: string, source: SourceRef): Chunk[] {
  const found: Array<{ index: number; end: number; keyword: string; kind: HeadingKind; level: number; number: number | null; separator: string | undefined }> = [];
  for (const match of text.matchAll(HEADING_AT)) {
    const [, keyword, numeral, separator] = match;
    const kindEntry = KIND_OF.find(([pattern]) => pattern.test(keyword!))!;
    const before = text.slice(0, match.index).trimEnd();
    const after = text.slice(match.index + match[0].length);
    const previous = found[found.length - 1];
    const number = numberOf(numeral!);
    // A heading starts the line, follows a sentence end or a bullet, or continues a run ("Session 2: … Session 3: …").
    const placed = !before || /[.!?…;]["')\]]?$|[•▪◦●■‣·∙–—-]$/u.test(before) || (previous && previous.kind === kindEntry[1] && previous.number !== null && number === previous.number + 1);
    // "Module 2 covers…" is a sentence about a module, not its heading.
    const headingLike = separator !== undefined || !after || capitalised(after.split(/\s+/)[0] ?? '');
    if (!placed || !headingLike || number === null) continue;
    found.push({ index: match.index!, end: match.index! + match[0].length, keyword: keyword!, kind: kindEntry[1], level: kindEntry[2], number, separator });
  }
  if (!found.length) return text.trim() ? [{ type: 'text', text: text.trim(), bullet: BULLET.test(text) || NUMBERED.test(text), source }] : [];
  const chunks: Chunk[] = [];
  const head = text.slice(0, found[0]!.index).replace(/[•▪◦●■‣·∙–—-]\s*$/u, '').trim();
  if (head) chunks.push({ type: 'text', text: head, bullet: BULLET.test(text), source });
  found.forEach((entry, position) => {
    const end = found[position + 1]?.index ?? text.length;
    const rest = text.slice(entry.end, end).trim();
    chunks.push({ type: 'heading', kind: entry.kind, level: entry.level, number: entry.number, keyword: entry.keyword, text: text.slice(entry.index, end).trim(), rest, joined: entry.index > 0, source });
  });
  return chunks;
}

const stripBullet = (text: string) => text.replace(BULLET, '').trim();
const stripLeader = (text: string) => text.replace(/(?:\s*(?:\.\s?){3,}|\s*…+|\s*(?:·\s?){3,})\s*\d{0,4}$/, '').trim();
const continues = (previous: string, next: string) =>
  !/[.!?:…]["')\]]?$/.test(previous) && (/^\p{Ll}/u.test(next) || /,$/.test(previous) || isConnector(previous.split(/\s+/).pop() ?? ''));

/** The structure proposed from a syllabus's extracted segments. */
export function detectSyllabus(segments: DocumentSegment[], structure: DocumentStructure | null): SyllabusDetection {
  const lines = linesOf(segments, structure);
  const pages = new Set(lines.map((line) => line.segment.index));
  const repeated = repeatedEdgeLines(lines, segments.some((segment) => segment.kind !== 'paragraph') ? pages.size : 0);
  const kept = lines.filter((line) => !(line.segment.kind !== 'paragraph' && positionNoise(line, repeated)) && !lineNoise(line.text) && !INFO_BOX.test(line.text.trim()));
  const chunks = kept.flatMap((line) => chunksOf(line.text, sourceOf(line.segment)));
  const levels = chunks.filter((chunk) => chunk.type === 'heading').map((chunk) => chunk.level);
  const top = levels.length ? Math.min(...levels) : 0;

  type Draft = { module: SyllabusModule; items: Array<{ text: string; bullet: boolean }> };
  const drafts: Draft[] = [];
  const byKey = new Map<string, Draft>();
  const unused: SyllabusPart[] = [];
  let current: Draft | null = null;
  let part: SyllabusPart | null = null;

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]!;
    if (chunk.type === 'heading' && chunk.level === top) {
      let title = stripLeader(chunk.rest);
      let rest = '';
      if (chunk.joined || wordCount(title) > 8) ({ title, rest } = splitTitle(title));
      const next = chunks[index + 1];
      // "Module 3" alone, with its title on the next line.
      if (!title && next?.type === 'text' && !next.bullet && wordCount(next.text) <= 12 && !endsSentence(next.text) && !PART_TITLE.test(next.text)) {
        title = stripLeader(next.text);
        index += 1;
      }
      const key = `${chunk.kind}:${chunk.number}`;
      const existing = byKey.get(key);
      if (existing) current = existing;
      else {
        current = { module: { number: chunk.number, kind: chunk.kind, title: title || `${chunk.keyword} ${chunk.number}`, topics: [], truncated: false, source: chunk.source }, items: [] };
        byKey.set(key, current);
        drafts.push(current);
      }
      part = null;
      if (rest) current.items.push({ text: rest, bullet: true });
      continue;
    }
    if (chunk.type === 'heading') {
      // A lower-level heading inside a module ("Session 1: …") is one of its topics, as written.
      if (current) current.items.push({ text: chunk.text, bullet: true });
      else if (part) part.lines.push(chunk.text);
      continue;
    }
    const partTitle = PART_TITLE.exec(stripBullet(chunk.text));
    if (partTitle && !chunk.bullet) {
      part = { title: partTitle[1]!.charAt(0).toUpperCase() + partTitle[1]!.slice(1), lines: partTitle[2]?.trim() ? [partTitle[2].trim()] : [], source: chunk.source };
      unused.push(part);
      current = null;
      continue;
    }
    if (part) part.lines.push(stripBullet(chunk.text));
    else if (current) current.items.push({ text: chunk.text, bullet: chunk.bullet });
    else {
      // Text before any heading (the syllabus's title page): one part named by its first line.
      part = { title: stripBullet(chunk.text), lines: [], source: chunk.source };
      unused.push(part);
    }
  }

  const modules = drafts.map(({ module, items }) => {
    const joined: string[] = [];
    for (const item of items) {
      const text = stripBullet(item.text);
      const previous = joined[joined.length - 1];
      if (previous !== undefined && !item.bullet && continues(previous, text)) joined[joined.length - 1] = `${previous} ${text}`;
      else joined.push(text);
    }
    const topics = joined.flatMap((text) => (HEADING_START.test(text) ? [text] : splitTopics(text))).filter(Boolean);
    return { ...module, topics: topics.slice(0, MAX_TOPICS), truncated: topics.length > MAX_TOPICS };
  });
  const text = kept.slice(0, 4000).map((line) => line.text).join(' ');
  return { language: detectLanguage(text) === 'es' ? 'es' : 'en', modules, unused };
}
