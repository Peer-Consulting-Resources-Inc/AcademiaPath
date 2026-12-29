/**
 * Running headers and footers of a paged document (PDF pages, slides): lines that repeat from page to page. Used
 * wherever a document's text is read for students: study packs, the study assistant, briefs and summaries. Pure rules:
 *
 * - AP-STUDY-01: the same line (digits ignored) at the top or bottom of at least 30 % of the pages of a document of five
 *   pages or more, and never a full sentence;
 * - AP-REBUILD-01 C1: a line whose only change from page to page is a number that follows the page number ("Introduction
 *   to Botany 2", "… 3"), in a document of any length and wherever the page's text shows it. Labels that count on
 *   their own ("Module 1", "Step 2", "Figure 3") are content;
 * - AP-REBUILD-01 C1: in a document of three or four pages, the same line at the top or bottom of three of them.
 */
import type { DocumentSegment } from '../db/schema/index.js';
import { fold } from '../tutor/text.js';

/** Lines at the top and at the bottom of a page where running lines are printed. */
const EDGE_TOP = 2;
const EDGE_BOTTOM = 3;
export const atPageEdge = (position: number, total: number) => position < EDGE_TOP || position >= total - EDGE_BOTTOM;

/** The line without what changes from page to page. */
export const repeatKey = (text: string) => fold(text).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

const words = (text: string) => text.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length;
/** A full sentence of more than eight words is content, even when it repeats. */
const isSentence = (text: string) => /[.!?…]["')\]]?$/.test(text.trim()) && text.trim().split(/\s+/).length > 8;
/** Words that number a document's own parts (EN/ES), not its pages: the number after one says nothing about the page. */
const COUNTED =
  /(?:^|[^\p{L}])(?:module|unit|chapter|lesson|part|section|topic|step|stage|phase|week|day|session|class|level|case|study|example|exercise|activity|task|question|problem|figure|fig\.?|table|chart|box|appendix|rule|principle|version|m[oó]dulo|unidad|cap[ií]tulo|lecci[oó]n|parte|secci[oó]n|tema|paso|etapa|fase|semana|d[ií]a|sesi[oó]n|clase|nivel|caso|estudio|pr[aá]ctico|ejemplo|ejercicio|actividad|tarea|pregunta|problema|figura|tabla|cuadro|gr[aá]fico|recuadro|anexo|regla|principio|versi[oó]n)\s*(?:no\.?|n[.º°]*|#)?\s*$/iu;

export type PageLine = { text: string; page: number | null; position: number; total: number };
export type RunningLines = {
  size: number;
  /** Whether this line, on this page, is a running header or footer. */
  has(line: PageLine): boolean;
};

/** The numbers of a line that may be its page's (null: a number of something else), by their order in the line. */
const numbersIn = (text: string) => [...text.matchAll(/\d+/g)].map((match) => (COUNTED.test(text.slice(0, match.index)) ? null : Number(match[0])));

export function findRunningLines(lines: readonly PageLine[], pageCount: number): RunningLines {
  type Seen = { pages: Set<number | string>; offsets: Map<string, { pages: Set<number>; edges: number }> };
  const seen = new Map<string, Seen>();
  let unknown = 0;
  for (const line of lines) {
    const key = repeatKey(line.text);
    if (!key || isSentence(line.text)) continue;
    const entry = seen.get(key) ?? { pages: new Set(), offsets: new Map() };
    seen.set(key, entry);
    const edge = atPageEdge(line.position, line.total);
    if (edge) entry.pages.add(line.page ?? `?${(unknown += 1)}`);
    if (line.page === null || !/\p{L}{2}/u.test(line.text)) continue;
    for (const [index, value] of numbersIn(line.text).entries()) {
      if (value === null) continue;
      const offset: string = `${index}:${value - line.page}`;
      const own: { pages: Set<number>; edges: number } = entry.offsets.get(offset) ?? { pages: new Set(), edges: 0 };
      if (!own.pages.has(line.page) && edge) own.edges += 1;
      own.pages.add(line.page);
      entry.offsets.set(offset, own);
    }
  }
  const repeated = new Set<string>();
  const numbered = new Map<string, Set<string>>();
  const threshold = pageCount >= 3 ? Math.max(3, Math.ceil(pageCount * 0.3)) : Number.POSITIVE_INFINITY;
  for (const [key, { pages, offsets }] of seen) {
    if (pages.size >= threshold) repeated.add(key);
    // One word and a number may be a title of its own ("Rocket 1", "Rocket 2"): it has to be on most pages.
    const enough = words(key) >= 2 ? 3 : Math.max(3, Math.ceil(pageCount * 0.6));
    const following = [...offsets].filter(([, { pages: own, edges }]) => own.size >= enough || (own.size === 2 && edges === 2 && pageCount <= 4 && words(key) >= 2)).map(([offset]) => offset);
    if (following.length) numbered.set(key, new Set(following));
  }
  /** Whether one of the line's numbers follows the page number. */
  const followsPage = ({ text, page }: PageLine) => {
    const offsets = page === null ? undefined : numbered.get(repeatKey(text));
    return !!offsets && numbersIn(text).some((value, index) => value !== null && offsets.has(`${index}:${value - page!}`));
  };
  const has = (line: PageLine) => (repeated.has(repeatKey(line.text)) && atPageEdge(line.position, line.total) && !isSentence(line.text)) || followsPage(line);
  // Headers and footers stand around a page's text: when most pages hold nothing but several numbered lines ("Topic 4",
  // "Bullet 4", "Item 4"), those lines are the text.
  const left = new Map<number, { lines: number; text: number }>();
  for (const line of lines) {
    if (line.page === null) continue;
    const page = left.get(line.page) ?? { lines: 0, text: 0 };
    left.set(line.page, { lines: page.lines + 1, text: page.text + (has(line) ? 0 : 1) });
  }
  if ([...left.values()].filter((page) => page.lines >= 3 && !page.text).length * 2 > left.size) {
    numbered.clear();
    for (const key of repeated) if (key.includes('#')) repeated.delete(key);
  }
  return { size: repeated.size + numbered.size, has };
}

type Page = Pick<DocumentSegment, 'kind' | 'label' | 'text'>;
const pageNumber = (page: Pick<Page, 'kind' | 'label'>) => (page.kind === 'paragraph' ? null : Number(/(\d+)\s*$/.exec(page.label)?.[1] ?? Number.NaN) || null);
/** A page's lines with their position among its non-empty lines (null for an empty line, which is kept as it is). */
const pageLines = (page: Page): Array<{ raw: string; line: PageLine | null }> => {
  const raw = page.text.split('\n');
  const total = raw.filter((text) => text.trim()).length;
  let position = -1;
  return raw.map((text) => ({ raw: text, line: text.trim() ? { text: text.trim(), page: pageNumber(page), position: (position += 1), total } : null }));
};

/** The running lines of whole pages (DOCX paragraphs have none). */
export const runningLinesOf = (pages: readonly Page[]): RunningLines =>
  findRunningLines(pages.filter((page) => page.kind !== 'paragraph').flatMap((page) => pageLines(page).flatMap(({ line }) => line ?? [])), pages.length);

/** The running headers and footers of one page, as written. */
export const runningLinesIn = (page: Page, running: RunningLines): string[] => pageLines(page).flatMap(({ line }) => (line && running.has(line) ? [line.text] : []));

/** A page's text without its running headers and footers; the other lines are untouched. */
export function withoutRunningLines(page: Page, running: RunningLines): string {
  if (!running.size || page.kind === 'paragraph') return page.text;
  return pageLines(page)
    .filter(({ line }) => !line || !running.has(line))
    .map(({ raw }) => raw)
    .join('\n')
    .trim();
}
