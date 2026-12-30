/**
 * AP-REBUILD-01B: how well a PDF could be read, in facts a professor understands, and the verdict that decides what
 * happens with it: `good` and `needs_attention` are published (without the pages that could not be read, which are
 * listed), `not_usable` publishes nothing. Pure functions.
 */
import { wordCount } from '../study-packs/text.js';
import type { RawPage } from './pdf-reader.js';
import type { ExtractedDocument } from './pdf-structure.js';

export type QualityVerdict = 'good' | 'needs_attention' | 'not_usable';
/** Why the verdict is not `good`, most important first. */
export type QualityReason =
  /** The file does not open in the reader. */
  | 'unreadable_file'
  /** No page has text that could be read. */
  | 'no_readable_text'
  /** Less than half of the pages could be read. */
  | 'few_readable_pages'
  /** Too few words for study content. */
  | 'too_little_text'
  /** Some pages could not be read; they are listed and left out. */
  | 'pages_left_out'
  /** Many pages are only pictures, or scans too poor to find any text on them. */
  | 'picture_pages'
  /** Scanned pages were read, but with doubtful words. */
  | 'low_ocr_confidence'
  /** Part of the typed text is unreadable characters. */
  | 'garbled_text'
  /** No titles were found, so the content is one long section. */
  | 'no_headings'
  /** Only the first part of a very long document was read. */
  | 'truncated';
/** Why a page is not in the study content. A picture without text is listed, but is not a problem. */
export type LeftOutReason = 'low_confidence' | 'timeout' | 'error' | 'picture';

export type QualityReport = {
  version: 1;
  verdict: QualityVerdict;
  reasons: QualityReason[];
  pages: { total: number; read: number; blank: number; readablePercent: number };
  ocr: { pages: number[]; confidence: number | null };
  garbledPercent: number;
  words: number;
  headings: number;
  tables: number;
  leftOut: Array<{ page: number; reason: LeftOutReason; confidence: number | null }>;
};

export const QUALITY_LIMITS = {
  /** Below this many words there is nothing to study. */
  minWords: 25,
  minReadablePercent: 50,
  /** Mean confidence of the scanned pages below which staff should compare the content with the file. */
  goodOcrConfidence: 80,
  maxGarbledPercent: 2,
  maxPictureShare: 0.25,
  /** A document this long is expected to have titles. */
  headingsExpectedWords: 600,
} as const;

const round = (value: number) => Math.round(value * 10) / 10;

export function qualityOf(raw: RawPage[], document: ExtractedDocument): QualityReport {
  const pages = [...raw].sort((a, b) => a.page - b.page);
  const readable = pages.filter((page) => page.status === 'ok');
  const blank = pages.filter((page) => page.status === 'blank').length;
  const pictures = pages.filter((page) => page.status === 'picture');
  const failed = pages.filter((page) => page.status === 'low_confidence' || page.status === 'timeout' || page.status === 'error');
  const readablePercent = readable.length + failed.length ? Math.round((100 * readable.length) / (readable.length + failed.length)) : 0;
  const scanned = readable.filter((page) => page.source === 'ocr');
  const confidence = scanned.length ? Math.round(scanned.reduce((sum, page) => sum + (page.confidence ?? 0), 0) / scanned.length) : null;
  const typed = readable.filter((page) => page.source === 'text');
  const garbledPercent = typed.length ? round((100 * typed.reduce((sum, page) => sum + page.garbled, 0)) / typed.length) : 0;
  const blocks = document.pages.filter((page) => page.role === 'content').flatMap((page) => page.blocks);
  const words = blocks.reduce((sum, block) => sum + wordCount(block.type === 'table' ? (block.rows ?? []).flat().join(' ') : block.text), 0);
  const headings = blocks.filter((block) => block.type === 'heading').length;

  const blocking: QualityReason[] = [];
  if (!words) blocking.push('no_readable_text');
  else {
    if (readablePercent < QUALITY_LIMITS.minReadablePercent) blocking.push('few_readable_pages');
    if (words < QUALITY_LIMITS.minWords) blocking.push('too_little_text');
  }
  const concerns: QualityReason[] = [];
  if (failed.length && words) concerns.push('pages_left_out');
  if (pictures.length > (pages.length - blank) * QUALITY_LIMITS.maxPictureShare) concerns.push('picture_pages');
  if (confidence !== null && confidence < QUALITY_LIMITS.goodOcrConfidence) concerns.push('low_ocr_confidence');
  if (garbledPercent > QUALITY_LIMITS.maxGarbledPercent) concerns.push('garbled_text');
  if (!headings && words >= QUALITY_LIMITS.headingsExpectedWords) concerns.push('no_headings');
  if (document.truncated) concerns.push('truncated');
  return {
    version: 1,
    verdict: blocking.length ? 'not_usable' : concerns.length ? 'needs_attention' : 'good',
    reasons: [...blocking, ...concerns],
    pages: { total: document.pageCount, read: readable.length, blank, readablePercent },
    ocr: { pages: scanned.map((page) => page.page), confidence },
    garbledPercent,
    words,
    headings,
    tables: blocks.filter((block) => block.type === 'table').length,
    leftOut: [...failed, ...pictures].sort((a, b) => a.page - b.page).map((page) => ({ page: page.page, reason: page.status as LeftOutReason, confidence: page.confidence })),
  };
}

/** The report of a file that did not open in the reader at all. */
export const unreadableFile = (pageCount = 0): QualityReport => ({
  version: 1,
  verdict: 'not_usable',
  reasons: ['unreadable_file'],
  pages: { total: pageCount, read: 0, blank: 0, readablePercent: 0 },
  ocr: { pages: [], confidence: null },
  garbledPercent: 0,
  words: 0,
  headings: 0,
  tables: 0,
  leftOut: [],
});
