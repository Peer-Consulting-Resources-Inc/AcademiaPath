import { sql } from 'drizzle-orm';
import { boolean, check, customType, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { primaryId } from './columns.js';
import { activities } from './content.js';
import { documentExtractionStatusEnum, documentFormatEnum, documentSummaryStatusEnum, malwareScanStatusEnum } from './enums.js';
import type { RawPage } from '../../documents/pdf-reader.js';
import type { QualityReport } from '../../documents/pdf-quality.js';
import type { ExtractedDocument } from '../../documents/pdf-structure.js';
import { users } from './users.js';

/** One block of extracted text: a PDF page, a PPTX slide or a DOCX paragraph. */
export type DocumentSegment = { index: number; kind: 'page' | 'slide' | 'paragraph'; label: string; text: string };

/**
 * AP-STUDY-01: layout hints captured at extraction, used to find modules and sections. Older documents have none (the
 * study pack then falls back to text-only heuristics). PDF: the outline (bookmarks, flattened, with their page) and, per
 * page segment, one `[fontSize, fontId]` pair per non-empty line of the segment's text (fontId is a per-document number;
 * pdf.js does not expose bold for standard fonts, so a line in a font other than the body font is the emphasis hint).
 * DOCX: heading levels from paragraph styles. PPTX: slide titles. AP-REBUILD-01 C1, PDF only: the tables of its pages
 * (`lines`: which non-empty lines of the segment they replace); absent in documents extracted before it.
 */
export type DocumentStructure = {
  version: 1;
  outline: Array<{ title: string; level: number; page: number }>;
  lineHints: Array<Array<[number, number]> | null>;
  headings: Array<{ segmentIndex: number; level: number }>;
  slideTitles: Array<{ segmentIndex: number; title: string }>;
  tables?: Array<{ segmentIndex: number; lines: number[]; rows: string[][]; header: boolean; reliable: boolean }>;
};

/** A summary point and the original-text evidence it was taken from. */
export type DocumentSummaryPoint = { text: string; evidence: { segmentIndex: number; label: string; quote: string } };

/**
 * An uploaded file attached to a `file` activity. Rows are immutable (enforced by a trigger): the
 * activity's working copy and approved copy point at a specific document, so nothing a reviewer
 * approved can change afterwards. The original bytes live in private local storage under the opaque
 * `storage_key`; PostgreSQL holds metadata and extracted text only.
 */
export const courseDocuments = pgTable(
  'course_documents',
  {
    id: primaryId(),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    /** Server-generated file name in storage; never derived from user input. */
    storageKey: uuid('storage_key').notNull().unique(),
    /** Sanitized original name, for display and downloads only. */
    fileName: text('file_name').notNull(),
    format: documentFormatEnum('format').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    extractionStatus: documentExtractionStatusEnum('extraction_status').notNull(),
    extractionDetail: text('extraction_detail'),
    segments: jsonb('segments').$type<DocumentSegment[]>().notNull(),
    characterCount: integer('character_count').notNull(),
    /** True when extraction stopped at a size limit (the stored text is a prefix of the document). */
    truncated: boolean('truncated').notNull().default(false),
    /** AP-STUDY-01: layout hints for study packs; null for documents extracted before it. */
    structure: jsonb('structure').$type<DocumentStructure>(),
    malwareScanStatus: malwareScanStatusEnum('malware_scan_status').notNull(),
    malwareScanner: text('malware_scanner').notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('course_documents_activity_id_idx').on(t.activityId),
    check('course_documents_byte_size_check', sql`${t.byteSize} > 0`),
    check('course_documents_sha256_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('course_documents_character_count_check', sql`${t.characterCount} >= 0`),
    check('course_documents_segments_check', sql`jsonb_typeof(${t.segments}) = 'array'`),
  ],
);

/**
 * Summary revisions of a document (immutable). Refreshing creates the next revision; the activity's
 * working copy points at the newest one, and students only ever see the revision that was approved.
 */
export const documentSummaries = pgTable(
  'document_summaries',
  {
    id: primaryId(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => courseDocuments.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    /** Provider identifier, e.g. `mock-extractive-v1`. */
    provider: text('provider').notNull(),
    /** `mock` for the local simulated provider. */
    mode: text('mode').notNull(),
    strategy: text('strategy').notNull(),
    status: documentSummaryStatusEnum('status').notNull(),
    points: jsonb('points').$type<DocumentSummaryPoint[]>().notNull(),
    sourceCharacterCount: integer('source_character_count').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('document_summaries_document_revision_unique').on(t.documentId, t.revision),
    check('document_summaries_revision_check', sql`${t.revision} >= 1`),
    check('document_summaries_points_check', sql`jsonb_typeof(${t.points}) = 'array'`),
    check('document_summaries_status_points_check', sql`${t.status} = 'ready' OR jsonb_array_length(${t.points}) = 0`),
  ],
);

/**
 * AP-040R write-ahead journal for document files (course archive imports, and document uploads since AP-040R2). Before a file is written to document storage, its (pre-chosen)
 * storage key is recorded here in its own committed statement, with a lease. The transaction that makes the file
 * referenced (a course_documents row) deletes the entry in the same commit, and a handled failure removes the file and
 * then the entry. An entry that outlives its lease therefore marks a file whose writer died, failed to clean up or gave
 * up: storage recovery (documents/storage-recovery.ts) removes such files when no document references them. Storage
 * keys stay server-side; nothing here is returned to API clients.
 */
export const documentStorageIntents = pgTable(
  'document_storage_intents',
  {
    id: primaryId(),
    storageKey: uuid('storage_key').notNull().unique(),
    /** What wrote the file: `archive_import`, `document_upload` or (AP-TERM-01) `course_copy`. */
    operation: text('operation').notNull(),
    /** Groups the files of one operation (one archive import, or one upload). */
    operationId: uuid('operation_id').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The writer renews this while it works; only entries past it may be recovered. */
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }).notNull(),
    /** Failed recovery attempts (a removal that failed), with the last error code and time. */
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
  },
  (t) => [
    index('document_storage_intents_lease_idx').on(t.leaseExpiresAt),
    index('document_storage_intents_operation_idx').on(t.operationId),
    check('document_storage_intents_operation_check', sql`${t.operation} IN ('archive_import', 'document_upload', 'course_copy')`),
    check('document_storage_intents_attempts_check', sql`${t.attempts} >= 0`),
  ],
);

/** What becomes of a document once its reading is finished (AP-REBUILD-01B). */
export type ReadingPlan = {
  /** Make it its section's main study document, in place of the current one (when study content can be built from it). */
  makeMain: boolean;
  /** While content review is off, publish the document with its study content, only the study content, or nothing. */
  publish: 'document' | 'content' | 'none';
  /** Pages the rules leave out that staff want kept. */
  restoredPages: number[];
};

/**
 * AP-REBUILD-01B: a PDF read by the PDF reader (documents/pdf-reader.ts), page by page over several requests when it is
 * long or scanned. `reading`: pages still to come (kept in document_extraction_pages; whoever holds the lease reads the
 * next ones); `complete`: `content`, `segments` and `quality` are set; `failed`: the reader gave up, and can be started
 * again. The original document row never changes: where a reading has `segments`, they are the document's text (search,
 * study content, study brief), otherwise course_documents.segments. While a document is read again, its last complete
 * reading stays in use.
 */
export const documentExtractions = pgTable(
  'document_extractions',
  {
    documentId: uuid('document_id')
      .primaryKey()
      .references(() => courseDocuments.id, { onDelete: 'cascade' }),
    status: text('status').$type<'reading' | 'complete' | 'failed'>().notNull(),
    /** EXTRACTION_VERSION of the reading in progress, or of the finished one. */
    version: integer('version').notNull(),
    pageCount: integer('page_count'),
    pagesRead: integer('pages_read').notNull().default(0),
    /** The structured document study content is built from. */
    content: jsonb('content').$type<ExtractedDocument>(),
    /** Its text, one segment per page with content. */
    segments: jsonb('segments').$type<DocumentSegment[]>(),
    quality: jsonb('quality').$type<QualityReport>(),
    plan: jsonb('plan').$type<ReadingPlan>().notNull(),
    /** Runs in a row that read no page. */
    attempts: integer('attempts').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    startedByUserId: uuid('started_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    check('document_extractions_status_check', sql`${t.status} IN ('reading', 'complete', 'failed')`),
    check('document_extractions_pages_check', sql`${t.pagesRead} >= 0 AND (${t.pageCount} IS NULL OR ${t.pageCount} >= 0)`),
    check('document_extractions_attempts_check', sql`${t.attempts} >= 0`),
    check('document_extractions_result_check', sql`(${t.content} IS NULL) = (${t.segments} IS NULL) AND (${t.content} IS NULL) = (${t.quality} IS NULL) AND (${t.status} <> 'complete' OR ${t.content} IS NOT NULL)`),
    check('document_extractions_segments_check', sql`${t.segments} IS NULL OR jsonb_typeof(${t.segments}) = 'array'`),
  ],
);

/** AP-REBUILD-01B: the pages read so far of a document that is being read; removed when the reading is finished. */
export const documentExtractionPages = pgTable(
  'document_extraction_pages',
  {
    documentId: uuid('document_id').notNull(),
    page: integer('page').notNull(),
    content: jsonb('content').$type<RawPage>().notNull(),
  },
  (t) => [
    primaryKey({ name: 'document_extraction_pages_pkey', columns: [t.documentId, t.page] }),
    foreignKey({ name: 'document_extraction_pages_document_fk', columns: [t.documentId], foreignColumns: [documentExtractions.documentId] }).onDelete('cascade'),
    check('document_extraction_pages_page_check', sql`${t.page} >= 1`),
  ],
);

/** PostgreSQL full-text search vector (read-only here: always generated by the database). */
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** Accent folding (both cases, as lower() may not fold non-ASCII under the C collation); same as the lesson search. */
export const SEARCH_ACCENTED = 'áàäâéèëêíìïîóòöôúùüûñçÁÀÄÂÉÈËÊÍÌÏÎÓÒÖÔÚÙÜÛÑÇ';
export const SEARCH_UNACCENTED = 'aaaaeeeeiiiioooouuuuncaaaaeeeeiiiioooouuuunc';

/**
 * AP-TUTOR-02: the pages (slides, paragraphs) of the document each file activity's APPROVED version points at, for the
 * guided tutor's search across whole documents. Maintained by the database (migration 0046): a trigger on
 * activities.approved_config replaces an activity's rows whenever its approved document changes, another (migration
 * 0063) when that document's reading is finished, and the rows go with the activity or document. Drafts, returned and replaced versions are never here. `search` is the accent-folded
 * 'simple' text-search vector of the page text (generated, GIN-indexed).
 */
export const documentSearchPages = pgTable(
  'document_search_pages',
  {
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => courseDocuments.id, { onDelete: 'cascade' }),
    /** The segment's index in the document's text (also the document view's #segment-N anchor). */
    segmentIndex: integer('segment_index').notNull(),
    kind: text('kind').notNull(),
    /** The extraction's own label ("Page 150", "Slide 3", "Paragraph 12"). */
    label: text('label').notNull(),
    text: text('text').notNull(),
    search: tsvector('search')
      .notNull()
      .generatedAlwaysAs(sql.raw(`to_tsvector('simple'::regconfig, lower(translate(text, '${SEARCH_ACCENTED}', '${SEARCH_UNACCENTED}')))`)),
  },
  (t) => [
    primaryKey({ name: 'document_search_pages_pkey', columns: [t.activityId, t.segmentIndex] }),
    index('document_search_pages_document_id_idx').on(t.documentId),
    index('document_search_pages_search_idx').using('gin', t.search),
    check('document_search_pages_kind_check', sql`${t.kind} IN ('page', 'slide', 'paragraph')`),
  ],
);
