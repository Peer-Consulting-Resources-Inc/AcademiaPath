/**
 * AP-REBUILD-01B: what a document's reading (document_extractions) means for the rest of the API: its text, its state as
 * shown to staff, and whether a document has to be read (again). Reading itself is in study-packs/reading.ts.
 */
import { eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { documentExtractions, type courseDocuments, type DocumentSegment } from '../db/schema/index.js';
import { createSlots, runIsolated, siblingWorker } from '../workers/isolated.js';
import { EXTRACTION_LIMITS } from './formats.js';
import type { QualityReport } from './pdf-quality.js';
import { EXTRACTION_VERSION, type ExtractedDocument, type StructureInput } from './pdf-structure.js';

/** A reading's progress and result, without the text itself (it can be large). */
const stateColumns = {
  documentId: documentExtractions.documentId,
  status: documentExtractions.status,
  version: documentExtractions.version,
  pageCount: documentExtractions.pageCount,
  pagesRead: documentExtractions.pagesRead,
  quality: documentExtractions.quality,
  plan: documentExtractions.plan,
} as const;
export type Reading = Pick<typeof documentExtractions.$inferSelect, keyof typeof stateColumns>;
/** What a finished reading gives. */
export type ReadDocument = { content: ExtractedDocument; segments: DocumentSegment[]; quality: QualityReport };
type DocumentRow = typeof courseDocuments.$inferSelect;
type Reader = Pick<Database, 'select'>;

const WORKER_URL = siblingWorker('structure-worker', import.meta.url);
const withSlot = createSlots(2);

/** Structures the pages in a worker thread; null when that did not finish in time or failed. */
export async function structureInWorker(input: StructureInput, timeoutMs: number): Promise<ReadDocument | null> {
  const result = await withSlot(() => runIsolated<ReadDocument>(WORKER_URL, { input }, [], { timeoutMs, heapMb: 256 }));
  return result.ok ? result.value : null;
}

/** How many of the document's pages are read (the first 500 of a longer one); null until the reader has opened it. */
export const pagesToRead = (pageCount: number | null) => (pageCount === null ? null : Math.min(pageCount, EXTRACTION_LIMITS.maxPdfPages));

export async function findReading(reader: Reader, documentId: string): Promise<Reading | null> {
  const [row] = await reader.select(stateColumns).from(documentExtractions).where(eq(documentExtractions.documentId, documentId));
  return row ?? null;
}

export async function findReadings(reader: Reader, documentIds: string[]): Promise<Map<string, Reading>> {
  const rows = documentIds.length ? await reader.select(stateColumns).from(documentExtractions).where(inArray(documentExtractions.documentId, documentIds)) : [];
  return new Map(rows.map((row) => [row.documentId, row]));
}

/** What was read of the document the last time its reading finished; null when it never did. */
export async function loadRead(reader: Reader, documentId: string): Promise<ReadDocument | null> {
  const [row] = await reader
    .select({ content: documentExtractions.content, segments: documentExtractions.segments, quality: documentExtractions.quality })
    .from(documentExtractions)
    .where(eq(documentExtractions.documentId, documentId));
  return row?.content && row.segments && row.quality ? { content: row.content, segments: row.segments, quality: row.quality } : null;
}

/** The reading as staff see it (never its content). */
export function presentReading(reading: Pick<Reading, 'status' | 'pagesRead' | 'pageCount' | 'quality'> | null | undefined) {
  if (!reading) return null;
  const { status, pagesRead, pageCount, quality } = reading;
  if (status !== 'complete' || !quality) return { status, pagesRead, pageCount: pagesToRead(pageCount), quality: null };
  const { version: _version, ...report } = quality;
  return { status, pagesRead, pageCount: pagesToRead(pageCount), quality: report };
}

/** The document with the text of its finished reading, when it has one. */
export async function withText<T extends Pick<DocumentRow, 'id' | 'format' | 'segments' | 'characterCount' | 'extractionStatus' | 'extractionDetail' | 'truncated'>>(reader: Reader, document: T): Promise<T> {
  if (document.format !== 'pdf') return document;
  const [read] = await reader
    .select({ segments: documentExtractions.segments, quality: documentExtractions.quality })
    .from(documentExtractions)
    .where(eq(documentExtractions.documentId, document.id));
  if (!read?.segments) return document;
  return {
    ...document,
    segments: read.segments,
    characterCount: read.segments.reduce((sum, segment) => sum + segment.text.length, 0),
    ...readStatus(read.segments.length > 0, read.quality),
    extractionDetail: null,
  };
}

/** The extraction status of a document whose reading is finished. */
export function readStatus(hasText: boolean, quality: QualityReport | null) {
  return { extractionStatus: hasText ? ('extracted' as const) : ('no_text' as const), truncated: quality?.reasons.includes('truncated') ?? false };
}

/**
 * Whether a PDF has to be read before study content is built from it: it never was, by an older version, or the reading
 * did not finish. `again` (staff asked for a rebuild) also reads a document whose pages were lost to time or an error.
 */
export function needsReading(document: Pick<DocumentRow, 'format'>, reading: Reading | null, again = false): boolean {
  if (document.format !== 'pdf') return false;
  if (reading?.status !== 'complete' || reading.version !== EXTRACTION_VERSION) return true;
  return again && (reading.quality?.leftOut ?? []).some((page) => page.reason === 'timeout' || page.reason === 'error');
}
