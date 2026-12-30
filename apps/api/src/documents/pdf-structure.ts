/**
 * AP-REBUILD-01B: from the pages the PDF reader returned (documents/pdf-reader.ts) to the document's structured content,
 * a versioned JSON the study material is built from. Rules only, no model: the size of running text, heading levels,
 * running headers and footers by position, contents pages and front and back matter, paragraphs and tables that go on over
 * a page break. Every block keeps its page. Pure functions: the same pages always give the same JSON.
 */
import type { DocumentSegment, DocumentStructure } from '../db/schema/index.js';
import {
  BACK_MATTER_TITLE,
  classifyHeadings,
  headingAllowed,
  isTitleFragment,
  MODULE_HEADING,
  PAGE_NUMBER,
  pageReasons,
  RESOURCES_TITLE,
  sample,
  shortTitle,
  titleCase,
  type Line,
} from '../study-packs/clean.js';
import { termColon } from '../study-packs/content.js';
import { outlineChapters } from '../study-packs/structure.js';
import { repairLigatures } from '../study-packs/ligatures.js';
import { cleanInline, endsSentence, phraseKey, wordCount } from '../study-packs/text.js';
import type { Removal, RemovalReason } from '../study-packs/types.js';
import { detectLanguage } from '../tutor/text.js';
import { EXTRACTION_LIMITS } from './formats.js';
import { repeatKey } from './running-lines.js';
import type { PageStatus, RawBlock, RawPage } from './pdf-reader.js';
import { namesColumns } from './tables.js';

/** Changes when the JSON or the rules behind it change: a document read by an older version is read again when rebuilt. */
export const EXTRACTION_VERSION = 1;

export type ExtractedBlock = {
  type: 'heading' | 'paragraph' | 'list_item' | 'table' | 'caption' | 'example' | 'callout';
  /** Empty for a table (its text is in `rows`). */
  text: string;
  /** The page the block starts on. */
  page: number;
  /** Headings: 1 (chapter), 2 (section) or 3. */
  level?: 1 | 2 | 3;
  /** List items: numbered or not, and the number. */
  ordered?: boolean;
  number?: number | null;
  /** Tables: rows of cells, and whether the first one names the columns. */
  rows?: string[][];
  header?: boolean;
};
/** `content`, or why students never read the page (staff can put it back). */
export type PageRole = 'content' | 'toc' | 'front_matter' | 'back_matter';
export type ExtractedPage = {
  page: number;
  source: 'text' | 'ocr' | 'none';
  status: PageStatus;
  confidence: number | null;
  role: PageRole;
  blocks: ExtractedBlock[];
};
export type ExtractedDocument = {
  version: typeof EXTRACTION_VERSION;
  /** What structured the pages: `rules-v1`. */
  structurer: string;
  pageCount: number;
  language: 'en' | 'es';
  outline: DocumentStructure['outline'];
  pages: ExtractedPage[];
  /** Running headers, footers, page numbers and closing reference lists that were taken out. */
  removed: Removal[];
  /** The document is longer than what is read (pages or characters). */
  truncated: boolean;
};

export type StructureInput = { pages: RawPage[]; pageCount: number; outline: DocumentStructure['outline'] };
/**
 * Turns raw pages into the structured document. `rulesStructurer` is the only implementation; a model-backed step could
 * implement the same interface and fill the same JSON. It is not implemented, and nothing here calls a model.
 */
export interface DocumentStructurer {
  readonly id: string;
  structure(input: StructureInput): ExtractedDocument;
}

const label = (page: number) => `Page ${page}`;
const sourceOfPage = (page: number) => ({ segmentIndex: page - 1, label: label(page), page });

/** `untitled`: read off a picture or too unsure, so never a title. */
type Working = RawBlock & { page: number; ocr: boolean; untitled: boolean; level: 0 | 1 | 2 | 3 };

const textOf = (block: Pick<RawBlock, 'type' | 'text' | 'rows'>) => (block.type === 'table' ? (block.rows ?? []).map((row) => row.filter(Boolean).join(' ')).join(' ') : block.text);

/** The most used value, weighted. */
function heaviest(weights: Map<number, number>): number | null {
  let best: number | null = null;
  let most = 0;
  for (const [value, weight] of [...weights].sort((a, b) => a[0] - b[0])) if (weight > most) [best, most] = [value, weight];
  return best;
}

function bodySizeOf(blocks: Working[]): number | null {
  const weights = new Map<number, number>();
  for (const block of blocks) if (block.type !== 'table') weights.set(block.size, (weights.get(block.size) ?? 0) + block.text.length);
  return heaviest(weights);
}

/**
 * Sizes measured on a scan vary by a point from line to line and page to page: they become the document's own body size,
 * or one of three title sizes.
 */
function levelScannedSizes(blocks: Working[], typedBody: number | null): void {
  const scanned = blocks.filter((block) => block.ocr);
  if (!scanned.length) return;
  const measured = bodySizeOf(scanned) ?? 10;
  const body = typedBody ?? measured;
  for (const block of scanned) {
    const ratio = block.size / measured;
    block.size = ratio >= 1.65 ? body * 1.8 : ratio >= 1.4 ? body * 1.5 : ratio >= 1.2 ? body * 1.3 : body;
  }
}

const HEADER_ZONE = 0.14;
const FOOTER_ZONE = 0.86;

/** Running headers, footers and page numbers: short lines at the edge of the page, at the same place on several pages. */
function edgeNoise(blocks: Working[], pageCount: number, body: number): Map<Working, 'header_footer' | 'page_number'> {
  const noise = new Map<Working, 'header_footer' | 'page_number'>();
  const groups = new Map<string, Working[]>();
  for (const block of blocks) {
    const zone = block.bottom <= HEADER_ZONE ? 'top' : block.top >= FOOTER_ZONE ? 'bottom' : null;
    if (!zone || block.type === 'table' || wordCount(block.text) > 16) continue;
    if (PAGE_NUMBER.test(block.text.trim()) && block.size <= body * 1.2) {
      noise.set(block, 'page_number');
      continue;
    }
    // Too short to repeat anything: small print at the edge is a header or footer.
    if (pageCount <= 2 && block.size < body * 0.9 && wordCount(block.text) <= 10) {
      noise.set(block, 'header_footer');
      continue;
    }
    // A full sentence at the edge is content, even when it repeats.
    if (endsSentence(block.text) && wordCount(block.text) > 8) continue;
    const key = `${zone}:${Math.round(block.size)}:${repeatKey(block.text)}`;
    groups.set(key, [...(groups.get(key) ?? []), block]);
  }
  for (const group of groups.values()) {
    const positions = group.map((block) => block.top).sort((a, b) => a - b);
    const usual = positions[Math.floor(positions.length / 2)]!;
    const same = group.filter((block) => Math.abs(block.top - usual) <= 0.02);
    const pages = new Set(same.map((block) => block.page)).size;
    const { size, bold } = same[0]!;
    // A real title is never a running header, even when it is repeated on every page (see repeatedChapters).
    if (size >= body * 1.4) continue;
    // Text that looks like a title has to repeat on a good part of the document; small print only a few times.
    const needed = size < body * 0.95 ? 2 : size <= body * 1.05 && !bold ? 3 : Math.max(3, Math.ceil(pageCount * 0.3));
    if (pages >= needed) for (const block of same) noise.set(block, 'header_footer');
  }
  return noise;
}

/**
 * A running header (or footer) printed right above (or below) a table is read as its first (or last) row. The same line
 * stands alone on another page, or counts the pages: it becomes a line of its own again.
 */
function freeEdgeLines(pages: Working[][]): Working[][] {
  const lineOf = (row: string[]) => row.filter(Boolean).join(' ');
  const seen = new Map<string, Set<number>>();
  const note = (key: string, page: number) => seen.set(key, (seen.get(key) ?? new Set()).add(page));
  const ends = [
    { first: true, at: (blocks: Working[]) => blocks.findIndex((block) => block.top <= HEADER_ZONE), row: 0 },
    { first: false, at: (blocks: Working[]) => blocks.findLastIndex((block) => block.bottom >= FOOTER_ZONE), row: -1 },
  ];
  /** The line's numbers as distances from the page number: a running line has the same one on every page. */
  const counted = (text: string, page: number) => (wordCount(text.replace(/\d+/g, '')) >= 2 ? [...text.matchAll(/\d+/g)].map((match) => `${repeatKey(text)}:${Number(match[0]) - page}`) : []);
  for (const blocks of pages)
    for (const end of ends) {
      const block = blocks[end.at(blocks)];
      if (!block) continue;
      const text = block.type === 'table' ? lineOf(block.rows!.at(end.row)!) : headingText(block);
      if (block.type !== 'table') note(repeatKey(text), block.page);
      for (const key of counted(text, block.page)) note(key, block.page);
    }
  const onOtherPages = (key: string, page: number) => [...(seen.get(key) ?? [])].some((other) => other !== page);
  const runs = (text: string, page: number) => [repeatKey(text), ...counted(text, page)].some((key) => onOtherPages(key, page));
  return pages.map((original) => {
    const blocks = [...original];
    for (const end of ends) {
      const index = end.at(blocks);
      const table = blocks[index];
      if (table?.type !== 'table' || table.rows!.length < 3) continue;
      const text = lineOf(table.rows!.at(end.row)!);
      if (!runs(text, table.page)) continue;
      const rest = end.first ? table.rows!.slice(1) : table.rows!.slice(0, -1);
      const used = rest[0]!.map((_, column) => rest.some((row) => row[column]));
      const place = end.first ? { bottom: table.top } : { top: table.bottom };
      const line: Working = { ...table, ...place, type: 'paragraph', text, rows: undefined, header: undefined };
      const cut: Working = { ...table, rows: rest.map((row) => row.filter((_, column) => used[column])), header: end.first ? false : table.header };
      blocks.splice(index, 1, ...(end.first ? [line, cut] : [cut, line]));
    }
    return blocks;
  });
}

const joinText = (text: string, next: string) =>
  /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next) ? `${text.slice(0, -1)}${next}` : /\p{L}-$/u.test(text) && /^\p{Lu}/u.test(next) ? `${text}${next}` : `${text} ${next}`;

/** Paragraphs, list items and tables that a page break cut in two; they stay on the page they start on. */
function joinOverPages(pages: Working[][], leftOut: (index: number) => boolean): Working[][] {
  const out = pages.map((blocks) => [...blocks]);
  let last: Working | null = null;
  for (const [index, blocks] of out.entries()) {
    // Nothing is joined over a page that could not be read.
    if (leftOut(index)) last = null;
    const next = blocks.find((block) => block.type !== 'caption');
    if (last && next && last.page !== next.page) {
      // A table goes on when its column names are printed again, or none are.
      const again = !!last.rows?.length && !!next.rows?.length && phraseKey(last.rows[0]!.join(' ')) === phraseKey(next.rows[0]!.join(' '));
      if (last.type === 'table' && next.type === 'table' && last.rows![0]!.length > 1 && last.rows![0]!.length === next.rows![0]!.length && (again || !hasNames(next))) {
        last.rows = [...last.rows!, ...next.rows!.slice(again ? 1 : 0)];
        blocks.splice(blocks.indexOf(next), 1);
      } else if (last.type !== 'table' && next.type === 'paragraph' && !last.level && !next.level && last.bold === next.bold && Math.abs(last.size - next.size) <= 0.6 && !(termColon(last.text) && termColon(next.text))) {
        const open = !endsSentence(last.text) && !/[:;]$/.test(last.text);
        if (/\p{L}-$/u.test(last.text) || (open && (/^\p{Ll}/u.test(next.text) || (last.type !== 'list_item' && wordCount(last.text) >= 8)))) {
          last.text = joinText(last.text, next.text);
          blocks.splice(blocks.indexOf(next), 1);
        }
      }
    }
    last = [...blocks].reverse().find((block) => block.type !== 'caption') ?? last;
  }
  return out;
}

/** A table that is only the page's layout (long texts side by side), or a single row, reads better as paragraphs. */
function flattenLayoutTables(blocks: Working[]): Working[] {
  return blocks.flatMap((block) => {
    if (block.type !== 'table') return [block];
    const cells = (block.rows ?? []).flat().filter(Boolean);
    const long = cells.filter((cell) => wordCount(cell) > 40).length;
    if ((block.rows?.length ?? 0) >= 2 && long < cells.length * 0.3) return [block];
    return cells.map((text): Working => ({ ...block, type: 'paragraph', text, rows: undefined }));
  });
}

/** Words in a paragraph from which it is running text rather than a name or a label. */
const RUNNING_WORDS = 8;
/** Shares of a page that are pictures: some of it, or half, which then needs this many words of running text to have titles. */
const PICTURES = { some: 0.1, half: 0.5, words: 40 } as const;

/**
 * Text the OCR read off a page that is mostly logos or pictures is never a title: the page has little running text, or
 * more loose names than text. Nor is a line that may not be text at all. A chapter's own label ("Module 3: …") is never
 * read into a picture by chance.
 */
function readOffPictures(page: RawPage): (block: RawBlock) => boolean {
  if (page.source !== 'ocr') return () => false;
  const running = page.blocks.filter((block) => block.type === 'table' || block.type === 'list_item' || wordCount(block.text) >= RUNNING_WORDS);
  const words = running.reduce((sum, block) => sum + wordCount(textOf(block)), 0);
  const loose = page.blocks.length - running.length;
  const pictures = page.pictures ?? 0;
  const mostlyPictures = (pictures >= PICTURES.half && words < PICTURES.words) || (pictures > PICTURES.some ? loose > running.length : running.length > 0 && loose > running.length + 1);
  return (block) => !MODULE_HEADING.test(cleanInline(block.text)) && (mostlyPictures || !!block.doubtful);
}

/** Block text as a heading would be written: numbered items get their number back ("2. Shelf labels"). */
const headingText = (block: Working) => (block.type === 'list_item' && block.ordered && block.number ? `${block.number}. ${block.text}` : block.text);

/** Gives the headings their level. Returns the blocks that became part of a title standing before them. */
function findHeadings(pages: Working[][], body: number, bodyBold: boolean, outline: DocumentStructure['outline']): Set<Working> {
  const lines: Line[] = [];
  const owners = new Map<Line, Working>();
  pages.forEach((blocks) => {
    const segment = { index: (blocks[0]?.page ?? 1) - 1, kind: 'page' as const, label: label(blocks[0]?.page ?? 1), text: '' };
    blocks.forEach((block, position) => {
      const next = blocks[position + 1];
      const item = block.type === 'list_item';
      if (block.untitled || block.type === 'table' || block.type === 'caption') return;
      // A numbered title is larger than the text, or bold and followed by something else than another item.
      const title = block.size >= body * 1.12 || (block.bold && !bodyBold && next?.type !== 'list_item' && blocks[position - 1]?.type !== 'list_item');
      if (item && !(block.ordered && title)) return;
      const line: Line = {
        text: cleanInline(headingText(block)),
        segment,
        position,
        total: blocks.length,
        size: block.size,
        font: block.bold ? 1 : 0,
        heading: 0,
      };
      owners.set(line, block);
      lines.push(line);
    });
  });
  classifyHeadings(lines, 'pdf', { version: 1, outline, lineHints: [], headings: [], slideTitles: [] }, { size: body, font: bodyBold ? 1 : 0 });
  const absorbed = new Set(owners.values());
  for (const line of lines) {
    const block = owners.get(line)!;
    absorbed.delete(block);
    block.level = line.heading;
    if (line.joined) Object.assign(block, { type: 'paragraph', text: line.text, number: null });
  }
  // A title that takes two or three lines is longer than the usual limit; it gets the level of the titles of its size.
  for (const line of lines) {
    const block = owners.get(line)!;
    if (block.level || block.size < body * 1.2 || wordCount(line.text) > 24 || /[.;,:]$/.test(line.text) || isTitleFragment(line.text)) continue;
    const peer = [...owners.values()].find((other) => other.level && Math.abs(other.size - block.size) < 0.6);
    block.level = MODULE_HEADING.test(line.text) ? 1 : (peer?.level ?? 2);
  }
  // Without any difference in type (many scans and plain exports), a short line of its own in capitals or Title Case is a title.
  const plain = !lines.some((line) => line.heading);
  lines.forEach((line, index) => {
    const block = owners.get(line)!;
    if (block.level || block.type !== 'paragraph' || !shortTitle(line.text) || isTitleFragment(line.text)) return;
    const letters = line.text.replace(/\P{L}/gu, '');
    const capitals = letters.length >= 4 && letters === letters.toUpperCase();
    const sameBefore = lines[index - 1]?.segment.index === line.segment.index ? lines[index - 1]!.text : undefined;
    const after = lines[index + 1];
    const longNext = after !== undefined && wordCount(after.text) >= 8;
    if (longNext && headingAllowed(line.text, sameBefore, after.text) && (capitals || (plain && titleCase(line.text)))) block.level = 2;
  });
  labelledTitles(pages.flat().filter((block) => !absorbed.has(block)));
  return absorbed;
}

/**
 * "Example: the empty shelf", "Case study: the depot", "Note: when a label falls off": small titles, not text. They are
 * titles when they stand out like one; an example's title also when it is set like the text and too short to be the
 * example itself. One with nothing to read under it is the example, not its title. A title in a box in the middle of a
 * section does not end that section.
 */
function labelledTitles(blocks: Working[]): void {
  // From the end, so that what follows a title is known to be a title or not.
  for (const [index, block] of [...blocks.entries()].reverse()) {
    if (block.untitled || (block.type !== 'example' && block.type !== 'callout')) continue;
    const next = blocks[index + 1];
    const introduces = !!next && !next.level && next.type !== 'caption';
    if (block.level) block.level = !introduces ? 0 : block.framed ? 3 : block.level;
    else if (block.type === 'example' && introduces && shortTitle(cleanInline(block.text)) && wordCount(block.text) <= RUNNING_WORDS) block.level = 3;
  }
}

/** A chapter's name (or its first words, cut to one line) printed above or below another page of the document. */
function chapterLabels(pages: Working[][]): Set<Working> {
  const all = pages.flat();
  const chapters = all.filter((block) => block.level === 1).map((block) => ({ block, key: phraseKey(headingText(block)) }));
  return new Set(
    all.filter((block) => {
      if (block.type === 'table' || (block.bottom > HEADER_ZONE && block.top < FOOTER_ZONE) || block.level || wordCount(block.text) < 3) return false;
      const key = phraseKey(headingText(block));
      return chapters.some((chapter) => chapter.block.page !== block.page && chapter.key.startsWith(key));
    }),
  );
}

/** A chapter title printed again on the following pages: the chapter goes on, it does not start again. */
function repeatedChapters(pages: Working[][]): Set<Working> {
  const out = new Set<Working>();
  let current = '';
  for (const block of pages.flat()) {
    if (block.level !== 1) continue;
    const key = repeatKey(block.text);
    if (key === current) out.add(block);
    current = key;
  }
  return out;
}

/** Reference lists and further reading that start below the middle of the document, up to the next title of their level. */
function closingLists(pages: Working[][]): Set<Working> {
  const all = pages.flat();
  const out = new Set<Working>();
  let level = 0;
  all.forEach((block, index) => {
    if (block.level) {
      const title = headingText(block).replace(/^\d{1,2}(?:\.\d{1,2})*[.)]?\s+/, '').replace(/[\s:.!]+$/, '');
      if (index >= all.length / 2 && (BACK_MATTER_TITLE.test(title) || RESOURCES_TITLE.test(title))) level = block.level;
      else if (level && block.level <= level) level = 0;
    }
    if (level) out.add(block);
  });
  return out;
}

/** Whether a table's first row names its columns. */
const hasNames = (table: Pick<Working, 'rows' | 'header'>) => !!table.header || namesColumns(table.rows ?? []);

function toBlock(block: Working): ExtractedBlock {
  const text = block.level ? headingText(block) : block.text;
  if (block.level) return { type: 'heading', text, page: block.page, level: block.level };
  if (block.type === 'list_item') return { type: 'list_item', text, page: block.page, ordered: block.ordered ?? false, number: block.number ?? null };
  if (block.type === 'table') return { type: 'table', text: '', page: block.page, rows: block.rows ?? [], header: hasNames(block) };
  return { type: block.type, text, page: block.page };
}

function structure({ pages: raw, pageCount, outline: bookmarks }: StructureInput): ExtractedDocument {
  const ordered = [...raw].sort((a, b) => a.page - b.page);
  // Letters lost with a ligature are repaired before anything is read into the words.
  const spoken = detectLanguage(ordered.flatMap((page) => page.blocks.map(textOf)).slice(0, 4000).join(' ')) === 'es' ? 'es' : 'en';
  const tidy = (text: string) => repairLigatures(cleanInline(text), spoken);
  const outline = bookmarks.map((entry) => ({ ...entry, title: tidy(entry.title) }));
  let characters = 0;
  let truncated = pageCount > EXTRACTION_LIMITS.maxPdfPages;
  const byPage = freeEdgeLines(
    ordered.map((page) => {
      const offPicture = readOffPictures(page);
      return page.blocks.flatMap((block): Working[] => {
        const length = textOf(block).length;
        if (characters + length > EXTRACTION_LIMITS.maxCharacters) {
          truncated = true;
          return [];
        }
        characters += length;
        return [{ ...block, text: tidy(block.text), ...(block.rows ? { rows: block.rows.map((row) => row.map(tidy)) } : {}), page: page.page, ocr: page.source === 'ocr', untitled: offPicture(block), level: 0 }];
      });
    }),
  );
  const all = byPage.flat();
  const typed = all.filter((block) => !block.ocr);
  // A few typed stamps on a scanned document do not set its text size.
  const typedLength = typed.reduce((sum, block) => sum + textOf(block).length, 0);
  levelScannedSizes(all, typedLength > characters * 0.2 ? bodySizeOf(typed) : null);
  const body = bodySizeOf(all) ?? 10;
  const inBody = all.filter((block) => block.type !== 'table' && Math.abs(block.size - body) < 0.6);
  const boldLength = inBody.filter((block) => block.bold).reduce((sum, block) => sum + block.text.length, 0);
  const bodyBold = boldLength > inBody.reduce((sum, block) => sum + block.text.length, 0) / 2;

  const noise = edgeNoise(all, ordered.length, body);
  let pages = byPage.map((blocks) => flattenLayoutTables(blocks.filter((block) => !noise.has(block))));
  const absorbed = findHeadings(pages, body, bodyBold, outline);
  const again = new Set([...repeatedChapters(pages), ...chapterLabels(pages)]);
  pages = pages.map((blocks) => blocks.filter((block) => !again.has(block) && !absorbed.has(block)));
  pages = joinOverPages(pages, (index) => !['ok', 'blank', 'picture'].includes(ordered[index]!.status));

  // Contents pages, front and back matter: the study pack's own page rules, on one line per block (per row of a table).
  const segments = ordered.map(({ page }): DocumentSegment => ({ index: page - 1, kind: 'page', label: label(page), text: '' }));
  // A reference list that starts in the middle of a page closes at its title; the page before it stays content.
  const closing = closingLists(pages);
  const onlyClosing = pages.map((blocks) => blocks.length > 0 && blocks.every((block) => closing.has(block)));
  const lines = pages.flatMap((blocks, index): Line[] => {
    const rows = (onlyClosing[index] ? blocks : blocks.filter((block) => !closing.has(block))).flatMap((block) => (block.type === 'table' ? (block.rows ?? []).map((row) => ({ text: row.filter(Boolean).join(' '), heading: 0 as const })) : [{ text: headingText(block), heading: block.level }]));
    return rows.map(({ text, heading }, position) => ({ text: cleanInline(text), segment: segments[index]!, position, total: rows.length, size: 0, font: -1, heading }));
  });
  const linesByPage = new Map<number, Line[]>();
  for (const line of lines) linesByPage.set(line.segment.index, [...(linesByPage.get(line.segment.index) ?? []), line]);
  const chapterPages = outlineChapters({ version: 1, outline, lineHints: [], headings: [], slideTitles: [] }).map((entry) => entry.page);
  const { pageReason } = pageReasons(segments, lines, chapterPages, (index) => linesByPage.get(index) ?? []);
  const roles = ordered.map(({ page }, index): PageRole => (pageReason.get(page - 1) as PageRole | undefined) ?? (onlyClosing[index] ? 'back_matter' : 'content'));

  const removed: Removal[] = [];
  const counted = new Map<string, Removal>();
  const remove = (reason: RemovalReason, key: string, block: Working) => {
    const known = counted.get(key);
    if (known) known.count += 1;
    else {
      const entry: Removal = { scope: 'line', reason, source: sourceOfPage(block.page), sample: sample(headingText(block)), count: 1 };
      counted.set(key, entry);
      if (removed.length < 200) removed.push(entry);
    }
  };
  for (const [block, reason] of noise) remove(reason, reason === 'page_number' ? reason : `${reason}:${repeatKey(block.text)}`, block);
  for (const block of again) remove('header_footer', `header_footer:${repeatKey(block.text)}`, block);
  // Pages that are left out keep all their blocks, so that staff can put them back.
  const kept = pages.map((blocks, index) => (roles[index] === 'content' ? blocks.filter((block) => !closing.has(block)) : blocks));
  pages.forEach((blocks, index) => {
    const title = roles[index] === 'content' ? blocks.find((block) => closing.has(block)) : undefined;
    if (title) remove('back_matter', `back_matter:${title.page}:${title.text}`, title);
  });

  const content = kept.filter((_, index) => roles[index] === 'content').flat();
  const language = detectLanguage(content.slice(0, 1500).map(textOf).join(' '));
  return {
    version: EXTRACTION_VERSION,
    structurer: rulesStructurer.id,
    pageCount,
    language: language === 'es' ? 'es' : 'en',
    outline,
    pages: ordered.map(({ page, source, status, confidence }, index) => ({
      page,
      source,
      status,
      confidence,
      role: roles[index]!,
      blocks: kept[index]!.map(toBlock),
    })),
    removed,
    truncated,
  };
}

export const rulesStructurer: DocumentStructurer = { id: 'rules-v1', structure };

/** One line per block, for search, the tutor's quotes and the staff view of the text. */
function lineOfBlock(block: ExtractedBlock): string {
  if (block.type === 'table') return (block.rows ?? []).map((row) => row.join(' | ')).join('\n');
  if (block.type === 'list_item') return `${block.ordered && block.number ? `${block.number}.` : '•'} ${block.text}`;
  return block.text;
}

/** The document's text page by page, as stored for every document (pages without text have no segment). */
export function segmentsOf(document: ExtractedDocument): DocumentSegment[] {
  const out: DocumentSegment[] = [];
  for (const page of document.pages) {
    const text = page.blocks.map(lineOfBlock).filter(Boolean).join('\n');
    if (text) out.push({ index: out.length, kind: 'page', label: label(page.page), text });
  }
  return out;
}
