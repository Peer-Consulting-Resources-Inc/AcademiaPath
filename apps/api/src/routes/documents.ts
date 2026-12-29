import { createHash, randomUUID } from 'node:crypto';
import multipart from '@fastify/multipart';
import { and, desc, eq, max, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, type CourseAccess, type CoursePermission } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { publishActivity } from '../content/publish.js';
import { assertNotUnderReview, contentReviewRequired } from '../content/review-setting.js';
import type { Database } from '../db/client.js';
import { activities, courseDocuments, documentSummaries, sections, studyPacks } from '../db/schema/index.js';
import { ExtractionAborted, extractInWorker } from '../documents/extraction.js';
import {
  DOCUMENT_MEDIA_TYPES,
  formatFromFileName,
  REJECTION_STATUS,
  sanitizeFileName,
  type RejectionCode,
} from '../documents/formats.js';
import { buildStudyBrief } from '../documents/brief.js';
import { readDocumentConfig, type DocumentConfig } from '../documents/model.js';
import { acceptsUploads } from '../documents/readiness.js';
import { decideScan, scanWithin, type MalwareScanner } from '../documents/scanner.js';
import type { DocumentStorage } from '../documents/storage.js';
import { openStorageJournal, StorageJournalError } from '../documents/storage-journal.js';
import { UploadBudget } from '../documents/upload-budget.js';
import { buildInWorker, studyPackInput } from '../study-packs/build.js';
import { courseTermsFor } from '../study-packs/course-terms.js';
import { buildAudit, insertRevision, packRevisions } from '../study-packs/store.js';
import type { DocumentSummaryProvider } from '../documents/summary.js';
import { ApiProblem } from '../http/errors.js';
import { readUploadedFile } from '../http/uploads.js';
import { registerSyllabusRoutes } from './syllabus.js';
import { courseActivityParamsSchema, courseSectionParamsSchema } from './activity-schemas.js';
import { findActivity, type ContentTransaction } from './activities.js';
import { documentDetailSchema, studyBriefSchema } from './document-schemas.js';

type SectionParams = { id: string; sectionId: string };
type ActivityParams = { id: string; activityId: string };
type DocumentRow = typeof courseDocuments.$inferSelect;
type SummaryRow = typeof documentSummaries.$inferSelect;
type Executor = Pick<Database, 'select' | 'insert' | 'update'>;

export type DocumentRouteOptions = {
  storage: DocumentStorage;
  scanner: MalwareScanner;
  provider: DocumentSummaryProvider;
  /** Validation and extraction (default: the isolated worker). Tests wrap it to control its timing. */
  extract?: typeof extractInWorker;
  /** AP-STUDY-01 study pack build (default: the isolated worker). Tests wrap it to control its outcome and timing. */
  buildPack?: typeof buildInWorker;
};

/** AP-STUDY-01: time kept free after the study pack build, before storing starts (on top of the upload's reserve). */
const STUDY_PACK_MARGIN_MS = 1500;

/** A repeated upload matched a document committed meanwhile (inside the upload's transaction). */
class UploadReplay extends Error {
  constructor(readonly found: { activity: typeof activities.$inferSelect; document: DocumentRow; summary: SummaryRow | null }) {
    super('The same upload was committed meanwhile');
  }
}

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const MODE_LABELS: Record<string, string> = { mock: 'Mock AI summary — local demonstration' };

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** AP-040B: storage that cannot be used right now (missing or unwritable directory, not mounted when enforced, I/O errors). */
const storageUnavailable = () =>
  new ApiProblem(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Document storage is temporarily unavailable. Try again later or contact an administrator.');
/** AP-040B: the record exists but its stored file does not: the file is never served, and the cause is logged. */
const fileMissing = () => new ApiProblem(500, 'DOCUMENT_FILE_MISSING', 'The stored file of this document is missing. Contact an administrator.');
/** AP-040B: the stored file no longer matches the SHA-256 recorded at upload: nothing is sent. */
const fileCorrupt = () => new ApiProblem(500, 'DOCUMENT_FILE_CORRUPT', 'The stored file of this document failed its integrity check and cannot be downloaded. Contact an administrator.');
const errorCode = (error: unknown) => (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'UNKNOWN');

function presentSummary(row: SummaryRow | null) {
  if (!row) return null;
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    provider: { id: row.provider, mode: row.mode, label: MODE_LABELS[row.mode] ?? row.provider },
    strategy: row.strategy,
    points: row.points,
    sourceCharacterCount: row.sourceCharacterCount,
    createdAt: row.createdAt,
  };
}

function toDetail(
  courseId: string,
  activity: Pick<typeof activities.$inferSelect, 'id' | 'studyMain'>,
  document: DocumentRow,
  summary: SummaryRow | null,
  liveSummary: SummaryRow | null,
  studyPack: { revision: number } | null = null,
) {
  return {
    activityId: activity.id,
    courseId,
    mainStudyDocument: activity.studyMain,
    studyPack,
    document: {
      id: document.id,
      fileName: document.fileName,
      format: document.format,
      byteSize: document.byteSize,
      uploadedAt: document.createdAt,
      extraction: {
        status: document.extractionStatus,
        detail: document.extractionDetail,
        characterCount: document.characterCount,
        segmentCount: document.segments.length,
        truncated: document.truncated,
      },
      malwareScan: { status: document.malwareScanStatus, scanner: document.malwareScanner },
      segments: document.segments,
    },
    summary: presentSummary(summary),
    liveSummary: presentSummary(liveSummary),
  };
}

/** `attachment` with an ASCII fallback and the UTF-8 name (RFC 6266 / RFC 8187). */
function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\%;]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** An optional yes/no field (`mainStudyDocument`, `publish`): `true`, `false`, or absent (undefined). */
function flagFrom(field: unknown, name: string): boolean | undefined {
  if (field === undefined) return undefined;
  const value = field && typeof field === 'object' && 'value' in field && typeof field.value === 'string' ? field.value.trim() : null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ApiProblem(400, 'VALIDATION_ERROR', `${name} must be "true" or "false".`);
}

/** Display title from the optional `title` field, or the file name without its extension. */
function titleFrom(field: unknown, fileName: string): string {
  const value = field && typeof field === 'object' && 'value' in field && typeof field.value === 'string' ? field.value.trim() : '';
  if (value.length > 200) throw new ApiProblem(400, 'VALIDATION_ERROR', 'The title can have at most 200 characters.');
  return value || fileName.replace(/\.(pdf|docx|pptx)$/i, '').trim().slice(0, 200) || 'Document';
}

/**
 * Course documents (PDF, DOCX, PPTX) with extracted text and mock summaries. Uploads become `file`
 * activities and use the existing content review endpoints (submit, approve, return), so students only
 * ever see an approved document together with the approved summary revision.
 *
 * AP-REBUILD-01: while content review is off, a module's main study document whose study content was built is published
 * by its upload, document and study content together (`publish=false` keeps it a draft), and any other document when the
 * upload asks for it (`publish=true`). A file no study content can be built from never replaces what students have: it is
 * kept as a draft next to the module's current main document, with the reason.
 */
export const documentRoutes: FastifyPluginAsync<DocumentRouteOptions> = async (app, { storage, scanner, provider, extract = extractInWorker, buildPack = buildInWorker }) => {
  const { db, config } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  // Guards run before the body is read, so unauthenticated or forged uploads are rejected first.
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  // Multipart parsing is registered for these routes only. One file part plus the optional `title`, (AP-STUDY-07A)
  // `mainStudyDocument` and (AP-REBUILD-01) `publish` fields.
  await app.register(multipart, {
    throwFileSizeLimit: true,
    limits: { fileSize: config.documents.maxUploadBytes, files: 1, fields: 3, parts: 4, fieldSize: 1024, fieldNameSize: 64, headerPairs: 50 },
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  // AP-SETUP-01: syllabus previews read the file with the same multipart limits, scanner and extraction (never stored).
  await registerSyllabusRoutes(app, { scanner, extract });

  async function courseAccess(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw notFound('Course');
    return access;
  }

  function requirePermission(access: CourseAccess, permission: CoursePermission) {
    if (!canInCourse(access, permission)) throw forbidden();
  }

  async function loadDocument(executor: Executor, activityId: string, documentId: string) {
    const [row] = await executor
      .select()
      .from(courseDocuments)
      .where(and(eq(courseDocuments.id, documentId), eq(courseDocuments.activityId, activityId)));
    if (!row) throw notFound('Document');
    return row;
  }

  async function loadSummary(executor: Executor, documentId: string, summaryId: string) {
    const [row] = await executor
      .select()
      .from(documentSummaries)
      .where(and(eq(documentSummaries.id, summaryId), eq(documentSummaries.documentId, documentId)));
    return row ?? null;
  }

  /**
   * AP-SEC-05A: the document this user created from the same file (same SHA-256, name and title) in the same section
   * within `uploadReplayWindowMs`, if its activity still shows it. A repeated upload returns it instead of a duplicate.
   */
  async function findReplay(executor: Executor, criteria: { sectionId: string; userId: string; digest: string; fileName: string; title: string }) {
    const [match] = await executor
      .select({ activity: activities, document: courseDocuments })
      .from(courseDocuments)
      .innerJoin(activities, eq(activities.id, courseDocuments.activityId))
      .where(
        and(
          eq(activities.sectionId, criteria.sectionId),
          eq(activities.type, 'file'),
          eq(activities.title, criteria.title),
          eq(courseDocuments.uploadedByUserId, criteria.userId),
          eq(courseDocuments.sha256, criteria.digest),
          eq(courseDocuments.fileName, criteria.fileName),
          sql`${courseDocuments.createdAt} > now() - make_interval(secs => ${config.documents.uploadReplayWindowMs / 1000})`,
        ),
      )
      .orderBy(desc(courseDocuments.createdAt))
      .limit(1);
    if (!match) return null;
    const pointer = readDocumentConfig(match.activity.config);
    if (!pointer || pointer.documentId !== match.document.id) return null;
    return { activity: match.activity, document: match.document, summary: await loadSummary(executor, match.document.id, pointer.summaryId) };
  }

  /**
   * The document version a caller may read: staff the working copy, students only the approved copy of approved,
   * visible documents in open sections (else 404 or 403 SECTION_LOCKED, as for any content).
   */
  async function readablePointer(request: FastifyRequest, params: ActivityParams) {
    const access = await courseAccess(request, params.id);
    const activity = await findActivity(db, access, params.activityId, false);
    if (activity.type !== 'file') throw notFound('Document');
    const staffView = canInCourse(access, 'content.viewUnapproved');
    const pointer = readDocumentConfig(staffView ? activity.config : activity.approvedConfig);
    if (!pointer) throw notFound('Document');
    return { access, activity, staffView, pointer };
  }

  /**
   * AP-STUDY-02: the approved study pack revision of the activity's approved document, if any. AP-STUDY-07A: only a
   * section's main study document has one students see.
   */
  async function livePackRevision(executor: Executor, activityId: string) {
    const [activity] = await executor.select({ approvedConfig: activities.approvedConfig, studyMain: activities.studyMain }).from(activities).where(eq(activities.id, activityId));
    const approved = readDocumentConfig(activity?.approvedConfig ?? null);
    if (!approved || !activity?.studyMain) return null;
    const [row] = await executor
      .select({ revision: studyPacks.revision })
      .from(studyPacks)
      .where(and(eq(studyPacks.activityId, activityId), eq(studyPacks.status, 'approved'), eq(studyPacks.documentId, approved.documentId)))
      .limit(1);
    return row ? { revision: row.revision } : null;
  }

  /** Whether a main document has study content (published, or a draft that could be). */
  async function hasStudyContent(executor: Executor, activityId: string): Promise<boolean> {
    const { working, live } = await packRevisions(executor, activityId);
    return Boolean(working?.pack ?? live);
  }

  /** AP-REBUILD-01: publishes what was just uploaded; with a blocking quality finding it stays a draft, never a failed upload. */
  async function publishUnlessBlocked(tx: ContentTransaction, request: FastifyRequest, access: CourseAccess, activity: typeof activities.$inferSelect): Promise<boolean> {
    try {
      await publishActivity(tx, request, access, activity, app.now());
      return true;
    } catch (error) {
      if (!(error instanceof ApiProblem && error.code === 'QUALITY_CHECK_BLOCKED')) throw error;
      return false;
    }
  }

  /**
   * The version a caller may read. Staff get the working copy (plus the approved summary as
   * `liveSummary`); students get only the approved copy of approved, visible documents (else 404).
   */
  async function readableDocument(request: FastifyRequest, params: ActivityParams) {
    const { access, activity, staffView, pointer } = await readablePointer(request, params);
    const live = staffView ? readDocumentConfig(activity.approvedConfig) : null;
    const document = await loadDocument(db, activity.id, pointer.documentId);
    const summary = await loadSummary(db, document.id, pointer.summaryId);
    const liveSummary = live ? await loadSummary(db, live.documentId, live.summaryId) : null;
    return { access, activity, document, summary, liveSummary };
  }

  app.post<{ Params: SectionParams }>(
    '/courses/:id/sections/:sectionId/documents',
    { ...authenticatedWrite, schema: { params: courseSectionParamsSchema, response: { 200: documentDetailSchema, 201: documentDetailSchema } } },
    async (request, reply) => {
      const access = await courseAccess(request, request.params.id);
      requirePermission(access, 'content.edit');
      const { user } = getAuth(request);
      const [section] = await db
        .select({ id: sections.id })
        .from(sections)
        .where(and(eq(sections.id, request.params.sectionId), eq(sections.courseId, access.course.id)));
      if (!section) throw notFound('Section');
      // AP-040B: never accept a file that could not be kept (no storage directory, or not ready when enforced).
      if (config.documents.mountCheck !== 'off') {
        const readiness = await app.storageReadiness();
        if (!acceptsUploads(readiness)) {
          request.log.error({ storage: { status: readiness.status, directory: readiness.directory, access: readiness.access, mount: readiness.mount } }, 'Upload refused: document storage is not usable');
          throw storageUnavailable();
        }
      }
      if (!request.isMultipart()) {
        throw new ApiProblem(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload the document as multipart/form-data with a "file" field.');
      }
      const part = await request.file();
      if (!part || part.fieldname !== 'file') {
        part?.file.resume();
        throw new ApiProblem(400, 'VALIDATION_ERROR', 'Attach exactly one file in the "file" field.');
      }
      const fileName = sanitizeFileName(part.filename);

      /** Refused uploads are audited (who, which section, which file and why) and never stored. */
      const reject = async (code: RejectionCode | 'PAYLOAD_TOO_LARGE', message: string, byteSize: number | null, extra: Record<string, unknown> = {}) => {
        await recordAudit(db, request, {
          action: 'document.upload_rejected',
          entityType: 'section',
          entityId: section.id,
          before: null,
          after: { courseId: access.course.id, fileName, byteSize, code, ...extra },
        });
        return new ApiProblem(code === 'PAYLOAD_TOO_LARGE' ? 413 : REJECTION_STATUS[code], code, message);
      };

      const format = formatFromFileName(fileName);
      if (!format) {
        part.file.resume();
        throw await reject('UNSUPPORTED_FILE_TYPE', 'Only PDF (.pdf), Word (.docx) and PowerPoint (.pptx) files are accepted.', null);
      }
      const title = titleFrom(part.fields.title, fileName);
      const requestedMain = flagFrom(part.fields.mainStudyDocument, 'mainStudyDocument');
      const requestedPublish = flagFrom(part.fields.publish, 'publish');
      // A file cut off at the limit is refused (and the refusal audited) before it is scanned, extracted, summarized or
      // stored: no document, activity, stored file or upload audit is ever created from incomplete bytes (AP-SEC-02).
      const limitMb = Math.round(config.documents.maxUploadBytes / (1024 * 1024));
      const bytes = await readUploadedFile(part, () => reject('PAYLOAD_TOO_LARGE', `The file exceeds the ${limitMb} MB upload limit.`, null));
      const digest = sha256(bytes);

      // AP-SEC-05A: from here, the upload has `uploadTimeoutMs` to answer, below the web proxy's own timeout. Waiting
      // stages are capped by the budget and stop when the client disconnects; nothing is stored once either happened.
      const budget = new UploadBudget(config.documents.uploadTimeoutMs, config.documents.uploadReserveMs, reply.raw);
      const replayCriteria = { sectionId: section.id, userId: user.id, digest, fileName, title };
      const replayed = async (found: UploadReplay['found'], stage: 'before_processing' | 'before_commit') => {
        request.log.info({ courseId: access.course.id, sectionId: section.id, documentId: found.document.id, stage }, 'Upload repeated a document just created from the same file: the existing document was returned');
        await recordAudit(db, request, {
          action: 'document.upload_replayed',
          entityType: 'document',
          entityId: found.document.id,
          before: null,
          after: { courseId: access.course.id, sectionId: section.id, activityId: found.activity.id, fileName, byteSize: bytes.length, sha256: digest, stage },
        });
        return reply.code(200).send(toDetail(access.course.id, found.activity, found.document, found.summary, null));
      };
      /** Before storing: a client that went away, or an exhausted budget, ends the upload with nothing stored. */
      const checkpoint = async (stage: string) => {
        const state = budget.state();
        if (state === 'ok') return;
        if (state === 'client_gone') {
          request.log.warn({ courseId: access.course.id, sectionId: section.id, stage }, 'Upload abandoned: the client disconnected before the document was stored; nothing was stored');
          await recordAudit(db, request, {
            action: 'document.upload_abandoned',
            entityType: 'section',
            entityId: section.id,
            before: null,
            after: { courseId: access.course.id, fileName, byteSize: bytes.length, stage },
          });
          throw new ApiProblem(499, 'UPLOAD_CANCELLED', 'The upload was cancelled before the document was stored; nothing was saved.');
        }
        request.log.error({ courseId: access.course.id, sectionId: section.id, stage, uploadTimeoutMs: config.documents.uploadTimeoutMs }, 'Upload refused: processing did not finish within the upload time budget; nothing was stored');
        throw await reject('UPLOAD_TIMEOUT', 'Processing the file took too long, so it was not uploaded. Try again later.', bytes.length, { stage });
      };

      // A retry of an upload that was stored although its response never arrived (a timeout, a lost connection) gets
      // that document back, without being processed or stored again.
      const earlier = await findReplay(db, replayCriteria);
      if (earlier) return replayed(earlier, 'before_processing');

      // AP-040E: the complete file is scanned before it is parsed or stored. Infected files are always refused; a file
      // that could not be verified is refused in strict mode, and kept as `not_scanned` (never clean) otherwise.
      const scanStarted = Date.now();
      const result = await scanWithin(scanner, bytes, { fileName, format }, { deadline: budget.stageDeadline(config.malwareScanning.timeoutMs), signal: budget.signal });
      const scan = decideScan(result, config.malwareScanning.enforcement);
      // Diagnostics only: ids, outcome and timing; never the file's name, content or storage key.
      const scanLog = {
        courseId: access.course.id,
        sectionId: section.id,
        malwareScan: {
          status: result.status,
          scanner: result.scanner,
          reason: 'reason' in result ? result.reason : undefined,
          signature: scan.action === 'reject_infected' ? scan.signature : undefined,
          byteSize: bytes.length,
          durationMs: Date.now() - scanStarted,
        },
      };
      if (scan.action === 'reject_infected') {
        request.log.warn(scanLog, 'Upload refused: the malware scanner detected a threat');
        throw await reject('MALWARE_DETECTED', 'The file was rejected by the malware scanner.', bytes.length, { malwareScan: { scanner: scan.scanner, signature: scan.signature } });
      }
      if (scan.action === 'refuse_unverified') {
        request.log.error(scanLog, 'Upload refused: the file could not be scanned for malware (strict enforcement)');
        throw await reject('MALWARE_SCAN_UNAVAILABLE', 'The file could not be checked for malware right now, so it was not accepted. Try again later.', bytes.length, {
          malwareScan: { scanner: scan.scanner, status: scan.status, reason: scan.reason },
        });
      }
      await checkpoint('scan');
      if (result.status !== 'clean' && result.status !== 'not_scanned') request.log.warn(scanLog, 'Upload accepted without a malware verdict (compatibility enforcement): recorded as not_scanned');
      let extraction: Awaited<ReturnType<typeof extractInWorker>>;
      try {
        extraction = await extract(bytes, format, budget.stageTimeout(config.documents.extractionTimeoutMs), budget.signal);
      } catch (error) {
        if (error instanceof ExtractionAborted) await checkpoint('extraction');
        throw error;
      }
      // An extraction cut short by the budget is reported as the budget's timeout, not as a problem with the file.
      await checkpoint('extraction');
      if (!extraction.ok) throw await reject(extraction.code, extraction.message, bytes.length);
      const summary = await provider.summarize({ segments: extraction.segments, revision: 1 });
      // AP-STUDY-07A: only a section's main study document gets a study pack. Without the field, the upload becomes the
      // main document when its section has none (checked again under the section lock before storing).
      const [existingMain] = requestedMain === undefined ? await db.select({ id: activities.id }).from(activities).where(and(eq(activities.sectionId, section.id), eq(activities.studyMain, true))).limit(1) : [];
      const likelyMain = requestedMain ?? !existingMain;
      // AP-STUDY-01: the study pack (a draft for staff review), built in a worker within what the budget leaves before
      // storing. It never fails the upload: a build that fails or runs out of time is stored as a failed revision.
      let pack: Awaited<ReturnType<typeof buildPack>> | null = null;
      if (likelyMain) {
        const packTimeout = Math.min(config.documents.studyPackTimeoutMs, budget.stageTimeout(config.documents.studyPackTimeoutMs) - STUDY_PACK_MARGIN_MS);
        const packInput = studyPackInput({ fileName, format: extraction.format, segments: extraction.segments, structure: extraction.structure ?? null, sha256: digest }, [], await courseTermsFor(db, access.course.id, section.id));
        pack = await buildPack(packInput, packTimeout, budget.signal);
      }

      // The point of no return: storing starts only now, and then completes even if the client disconnects.
      await checkpoint('before_storage');
      budget.commit();

      // Store the original only after it passed validation. AP-040R2: its key is journaled, with a lease, before the file
      // is written, so a file left by a crash or a failed clean-up is never untraceable: storage recovery removes it once
      // the lease has run out (documents/storage-recovery.ts). Storage keys are never logged or returned.
      const journal = openStorageJournal(db, 'document_upload', user.id);
      const storageKey = await journal.reserve();
      /** Removes the file (a missing one is fine), then forgets its entry; an entry whose file could not be removed stays. */
      const discard = async (reason: string) => {
        const removed = await Promise.resolve()
          .then(() => storage.remove(storageKey))
          .then(
            () => true,
            (error: unknown) => {
              request.log.error(
                { courseId: access.course.id, sectionId: section.id, errorCode: errorCode(error), reason },
                'Upload clean-up could not remove the file; it stays journaled for storage recovery',
              );
              return false;
            },
          );
        if (removed) await journal.release([storageKey]).catch(() => undefined);
      };
      try {
        if ((await storage.put(bytes, storageKey)) !== storageKey) throw new Error('The file was not stored under its journaled key');
      } catch (error) {
        request.log.error({ courseId: access.course.id, sectionId: section.id, errorCode: errorCode(error) }, 'Upload failed: the file could not be stored');
        // A failed write may have left part of the file.
        await discard('write_failed');
        throw storageUnavailable();
      }
      try {
        const detail = await db.transaction(async (tx) => {
          // First take back the journal entry, in the same commit that makes the file referenced. If storage recovery took
          // it (the lease ran out), the file may be gone: refuse instead of creating a document without its file.
          try {
            await journal.settle(tx, [storageKey]);
          } catch (error) {
            if (error instanceof StorageJournalError) {
              request.log.error({ courseId: access.course.id, sectionId: section.id }, 'Upload failed: its stored file was reclaimed by storage recovery before the commit');
              throw storageUnavailable();
            }
            throw error;
          }
          // Lock the section so concurrent additions get distinct positions.
          const [locked] = await tx.select({ id: sections.id }).from(sections).where(eq(sections.id, section.id)).for('update');
          if (!locked) throw notFound('Section');
          // AP-SEC-05A: under the section lock, the same upload committed meanwhile (a retry that overlapped the first
          // attempt) is returned instead of being created twice.
          const meanwhile = await findReplay(tx, replayCriteria);
          if (meanwhile) throw new UploadReplay(meanwhile);
          const [{ last } = { last: null }] = await tx
            .select({ last: max(activities.position) })
            .from(activities)
            .where(eq(activities.sectionId, locked.id));
          const documentId = randomUUID();
          const summaryId = randomUUID();
          const activityConfig: DocumentConfig = { documentId, summaryId, summaryRevision: 1, fileName, format: extraction.format };
          // AP-STUDY-07A: under the section lock, the main document as it is now. An explicit choice replaces it; without
          // one, the upload is the main document only if the section still has none.
          const [currentMain] = await tx
            .select({ id: activities.id })
            .from(activities)
            .where(and(eq(activities.sectionId, locked.id), eq(activities.studyMain, true)))
            .limit(1);
          const direct = !(await contentReviewRequired(tx));
          // AP-REBUILD-01: a file without usable study content never takes the place of one that has it.
          const keepsCurrent = direct && currentMain && !pack?.ok ? await hasStudyContent(tx, currentMain.id) : false;
          const studyMain = (requestedMain ?? !currentMain) && !keepsCurrent;
          if (studyMain && currentMain) await tx.update(activities).set({ studyMain: false }).where(eq(activities.id, currentMain.id));
          const [activity] = await tx
            .insert(activities)
            .values({ sectionId: locked.id, type: 'file', title, config: activityConfig, position: (last ?? -1) + 1, reviewStatus: 'draft', studyMain })
            .returning();
          if (!activity) throw new Error('Document activity was not created');
          const [document] = await tx
            .insert(courseDocuments)
            .values({
              id: documentId,
              activityId: activity.id,
              storageKey,
              fileName,
              format: extraction.format,
              byteSize: bytes.length,
              sha256: digest,
              extractionStatus: extraction.status,
              extractionDetail: extraction.detail,
              segments: extraction.segments,
              characterCount: extraction.characterCount,
              truncated: extraction.truncated,
              structure: extraction.structure ?? null,
              // Only the policy's decision: `clean` exclusively for a verified clean scan.
              malwareScanStatus: scan.status,
              malwareScanner: scan.scanner,
              uploadedByUserId: user.id,
            })
            .returning();
          const [summaryRow] = await tx
            .insert(documentSummaries)
            .values({
              id: summaryId,
              documentId,
              revision: 1,
              provider: provider.id,
              mode: provider.mode,
              strategy: summary.strategy,
              status: summary.status,
              points: summary.points,
              sourceCharacterCount: extraction.characterCount,
              createdByUserId: user.id,
            })
            .returning();
          if (!document || !summaryRow) throw new Error('Document was not stored');
          await recordAudit(tx, request, {
            action: 'activity.created',
            entityType: 'activity',
            entityId: activity.id,
            before: null,
            after: { courseId: access.course.id, sectionId: locked.id, type: 'file', title, content: activityConfig, reviewStatus: 'draft', mainStudyDocument: studyMain },
          });
          if (studyMain && currentMain) {
            await recordAudit(tx, request, {
              action: 'study_pack.main_document_set',
              entityType: 'activity',
              entityId: activity.id,
              before: { sectionId: locked.id, mainActivityId: currentMain.id },
              after: { sectionId: locked.id, mainActivityId: activity.id, via: 'upload' },
            });
          }
          // Metadata only: the extracted text is not copied into the append-only audit log.
          await recordAudit(tx, request, {
            action: 'document.uploaded',
            entityType: 'document',
            entityId: document.id,
            before: null,
            after: {
              courseId: access.course.id,
              activityId: activity.id,
              fileName,
              format: document.format,
              byteSize: document.byteSize,
              sha256: digest,
              extractionStatus: document.extractionStatus,
              characterCount: document.characterCount,
              segmentCount: extraction.segments.length,
              truncated: document.truncated,
              malwareScan: { status: document.malwareScanStatus, scanner: document.malwareScanner },
            },
          });
          await recordAudit(tx, request, {
            action: 'document.summary_generated',
            entityType: 'document',
            entityId: document.id,
            before: null,
            after: { activityId: activity.id, summaryId, revision: 1, provider: provider.id, status: summary.status, pointCount: summary.points.length },
          });
          // Materials get no study pack (a pack built for a default that changed meanwhile is dropped); a file that could
          // not become the main document keeps its failure, so staff see why.
          if (pack && (studyMain || (keepsCurrent && requestedMain && !pack.ok))) {
            const packRow = await insertRevision(tx, { activityId: activity.id, documentId, outcome: pack, restoredPages: [], userId: user.id });
            await recordAudit(tx, request, { action: 'study_pack.built', entityType: 'activity', entityId: activity.id, before: null, after: buildAudit(packRow) });
          }
          const publish = direct && (studyMain ? pack?.ok === true && requestedPublish !== false : requestedPublish === true && !(keepsCurrent && requestedMain));
          const published = publish && (await publishUnlessBlocked(tx, request, access, activity));
          return toDetail(access.course.id, activity, document, summaryRow, published ? summaryRow : null, studyMain ? await livePackRevision(tx, activity.id) : null);
        });
        if (budget.clientGone) {
          request.log.warn({ courseId: access.course.id, sectionId: section.id, documentId: detail.document.id }, 'Upload stored, but the client disconnected before the response: a retry of the same file returns this document');
        }
        return reply.code(201).send(detail);
      } catch (error) {
        await discard(error instanceof UploadReplay ? 'replayed' : 'transaction_failed');
        if (error instanceof UploadReplay) return replayed(error.found, 'before_commit');
        throw error;
      }
    },
  );

  app.get<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/document',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: documentDetailSchema } } },
    async (request) => {
      const { access, activity, document, summary, liveSummary } = await readableDocument(request, request.params);
      const studyPack = await livePackRevision(db, activity.id);
      const detail = toDetail(access.course.id, activity, document, summary, liveSummary, studyPack);
      // AP-STUDY-07A: students never receive the extracted text or the old summary on the document page: they open or
      // download the original file, and read a main document's approved study pack in the reader. Staff still get both
      // (to check the pack against the source text).
      if (!canInCourse(access, 'content.viewUnapproved')) return { ...detail, document: { ...detail.document, segments: [] }, summary: null, liveSummary: null };
      return detail;
    },
  );

  app.post<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/document/summaries',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, response: { 201: documentDetailSchema } } },
    async (request, reply) => {
      const access = await courseAccess(request, request.params.id);
      requirePermission(access, 'content.edit');
      const { user } = getAuth(request);
      const detail = await db.transaction(async (tx) => {
        const current = await findActivity(tx, access, request.params.activityId, true);
        if (current.type !== 'file') throw notFound('Document');
        await assertNotUnderReview(tx, current, 'Content that is waiting for review cannot be changed.');
        const working = readDocumentConfig(current.config);
        if (!working) throw notFound('Document');
        const document = await loadDocument(tx, current.id, working.documentId);
        const [{ last } = { last: null }] = await tx
          .select({ last: max(documentSummaries.revision) })
          .from(documentSummaries)
          .where(eq(documentSummaries.documentId, document.id));
        const revision = (last ?? 0) + 1;
        const result = await provider.summarize({ segments: document.segments, revision });
        const [summaryRow] = await tx
          .insert(documentSummaries)
          .values({
            documentId: document.id,
            revision,
            provider: provider.id,
            mode: provider.mode,
            strategy: result.strategy,
            status: result.status,
            points: result.points,
            sourceCharacterCount: document.characterCount,
            createdByUserId: user.id,
          })
          .returning();
        if (!summaryRow) throw new Error('Summary was not stored');
        const config: DocumentConfig = { ...working, summaryId: summaryRow.id, summaryRevision: revision };
        // Like editing: approved content becomes a new draft revision; the approved live version
        // (and its summary) stays exactly as approved until this revision is approved.
        const reviewStatus = current.reviewStatus === 'returned' ? 'returned' : 'draft';
        const [updated] = await tx.update(activities).set({ config, reviewStatus }).where(eq(activities.id, current.id)).returning();
        if (!updated) throw new Error('Activity was not updated');
        await recordAudit(tx, request, {
          action: 'document.summary_generated',
          entityType: 'document',
          entityId: document.id,
          before: { activityId: current.id, summaryRevision: working.summaryRevision, reviewStatus: current.reviewStatus },
          after: {
            activityId: current.id,
            summaryId: summaryRow.id,
            revision,
            provider: provider.id,
            status: result.status,
            pointCount: result.points.length,
            reviewStatus,
          },
        });
        const live = readDocumentConfig(updated.approvedConfig);
        const liveSummary = live ? await loadSummary(tx, live.documentId, live.summaryId) : null;
        return toDetail(access.course.id, updated, document, summaryRow, liveSummary, await livePackRevision(tx, updated.id));
      });
      return reply.code(201).send(detail);
    },
  );

  /**
   * AP-031D study brief of the document version the caller may read, computed on request from its stored extracted
   * text: no re-extraction, no file read, no model, nothing stored. The same access rules as reading the document.
   */
  app.get<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/document/brief',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: studyBriefSchema } } },
    async (request) => {
      const { access, activity, staffView, pointer } = await readablePointer(request, request.params);
      const [document] = await db
        .select({
          id: courseDocuments.id,
          fileName: courseDocuments.fileName,
          format: courseDocuments.format,
          extractionStatus: courseDocuments.extractionStatus,
          extractionDetail: courseDocuments.extractionDetail,
          characterCount: courseDocuments.characterCount,
          truncated: courseDocuments.truncated,
          segments: courseDocuments.segments,
        })
        .from(courseDocuments)
        .where(and(eq(courseDocuments.id, pointer.documentId), eq(courseDocuments.activityId, activity.id)));
      if (!document) throw notFound('Document');
      // Students see the approved title; staff the working copy's, matching the document they read.
      const title = (staffView ? activity.title : activity.approvedTitle) ?? activity.title;
      const brief = buildStudyBrief({
        title,
        fileName: document.fileName,
        format: document.format,
        extractionStatus: document.extractionStatus,
        extractionDetail: document.extractionDetail,
        truncated: document.truncated,
        segments: document.segments,
      });
      return {
        activityId: activity.id,
        courseId: access.course.id,
        title,
        version: staffView ? ('working' as const) : ('approved' as const),
        generator: { id: 'study-brief-v1', mode: 'extractive' as const },
        document: {
          id: document.id,
          fileName: document.fileName,
          format: document.format,
          extraction: { status: document.extractionStatus, characterCount: document.characterCount, segmentCount: document.segments.length, truncated: document.truncated },
        },
        brief,
      };
    },
  );

  app.get<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/document/file',
    { ...authenticated, schema: { params: courseActivityParamsSchema } },
    async (request, reply) => {
      // Access is decided first (unchanged); storage is only touched for callers who may read this document.
      const { access, activity, document } = await readableDocument(request, request.params);
      // Diagnostics name the records only: never the storage key, a path or the file's contents.
      const where = { courseId: access.course.id, activityId: activity.id, documentId: document.id };
      let bytes: Buffer;
      try {
        bytes = await storage.read(document.storageKey);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') {
          request.log.error({ ...where, problem: 'DOCUMENT_FILE_MISSING' }, 'Stored document file is missing');
          throw fileMissing();
        }
        request.log.error({ ...where, problem: 'DOCUMENT_STORAGE_UNAVAILABLE', errorCode: code }, 'Stored document file could not be read');
        throw storageUnavailable();
      }
      if (bytes.length !== document.byteSize || sha256(bytes) !== document.sha256) {
        request.log.error({ ...where, problem: 'DOCUMENT_FILE_CORRUPT', storedBytes: bytes.length, expectedBytes: document.byteSize }, 'Stored document file failed its integrity check');
        throw fileCorrupt();
      }
      return reply
        .header('content-type', DOCUMENT_MEDIA_TYPES[document.format])
        .header('content-disposition', contentDisposition(document.fileName))
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .send(bytes);
    },
  );
};
