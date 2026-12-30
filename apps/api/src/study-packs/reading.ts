/**
 * AP-REBUILD-01B: reading a PDF in steps and what follows. A step reads the next pages with the PDF reader and stores them;
 * the request that finds every page read structures them, builds the study content and does what the upload (or rebuild)
 * asked for. Steps are driven by requests only (the page asks again until the reading is finished), each within the time
 * one request may take; nothing runs after a response. A lease keeps two requests from reading the same pages, and a
 * reading left behind goes on where it stopped, whoever opens the module next.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import type { CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import type { AppConfig } from '../config.js';
import { publishActivity, publishPack } from '../content/publish.js';
import { contentReviewRequired } from '../content/review-setting.js';
import type { Database } from '../db/client.js';
import { activities, courseDocuments, documentExtractionPages, documentExtractions, sections, studyPacks, type DocumentStructure, type ReadingPlan } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { unreadableFile } from '../documents/pdf-quality.js';
import type { RawPage, ReadPages, ReadPagesResult } from '../documents/pdf-reader.js';
import { EXTRACTION_VERSION, rulesStructurer } from '../documents/pdf-structure.js';
import { findReading, needsReading, pagesToRead, structureInWorker, type ReadDocument, type Reading } from '../documents/reading.js';
import type { DocumentStorage } from '../documents/storage.js';
import { readStoredDocument } from '../documents/stored-file.js';
import { EXTRACTION_LIMITS } from '../documents/formats.js';
import { ApiProblem } from '../http/errors.js';
import { findActivity, type ActivityRecord, type ContentTransaction } from '../routes/activities.js';
import { courseTermsFor } from './course-terms.js';
import { buildFrom, readingFailure, type buildInWorker, type BuildOutcome } from './build.js';
import { storeMainBuild } from './main-document.js';
import { buildAudit, insertRevision, packRevisions } from './store.js';

/** Kept free at the end of a request for storing and answering. */
const MARGIN_MS = 1500;
/** Structuring and building start in the request that read the last pages only with this much time left. */
export const FINISH_MS = 8000;
/** Runs in a row that read no page before the reading is given up. */
const MAX_ATTEMPTS = 3;
const READER_LIMITS = { stepMs: 10_000, killMs: 24_000 };

export type ReadingDeps = {
  db: Database;
  config: AppConfig;
  storage: DocumentStorage;
  readPages: ReadPages;
  buildPack: typeof buildInWorker;
  now: () => Date;
};
type DocumentRow = typeof courseDocuments.$inferSelect;

/** A file the reader refuses: nothing in it, and a report that says so. */
function unreadableDocument(): ReadDocument {
  return { content: rulesStructurer.structure({ pages: [], pageCount: 0, outline: [] }), segments: [], quality: unreadableFile() };
}
/** The reader's answer about the file itself, or null (it can be tried again). */
const isRefusal = (result: ReadPagesResult) => !result.ok && (result.reason === 'encrypted' || result.reason === 'malformed');

const readingAudit = (documentId: string, quality: ReadDocument['quality']) => ({
  documentId,
  verdict: quality.verdict,
  reasons: quality.reasons,
  pages: quality.pages.total,
  pagesRead: quality.pages.read,
  pagesByOcr: quality.ocr.pages.length,
  pagesLeftOut: quality.leftOut.length,
});

export type UploadReading = { read: ReadDocument | null; pages: RawPage[]; pageCount: number | null };
/**
 * What an upload reads of its PDF before `deadline`: the whole document (`read`), or the pages so far, which the
 * reading goes on from. Never fails the upload.
 */
export async function readUpload(deps: ReadingDeps, bytes: Uint8Array, outline: DocumentStructure['outline'], deadline: number, signal: AbortSignal): Promise<UploadReading> {
  const { stepMs, killMs } = deps.config.documents.pdfReader ?? READER_LIMITS;
  const result = await deps.readPages(bytes, { first: 1, last: EXTRACTION_LIMITS.maxPdfPages, stepMs, killMs: Math.max(1, Math.min(killMs, deadline - Date.now() - MARGIN_MS)), signal });
  if (isRefusal(result)) return { read: unreadableDocument(), pages: [], pageCount: null };
  if (!result.ok) return { read: null, pages: [], pageCount: null };
  const { pages, pageCount } = result;
  const left = deadline - Date.now() - MARGIN_MS;
  const all = pages.length >= pagesToRead(pageCount)!;
  return { read: all && left > 0 ? await structureInWorker({ pages, pageCount, outline }, left) : null, pages, pageCount };
}

/** Stores a finished reading; true unless another request already did. `token`: the lease of the reading in progress. */
export async function storeFinishedReading(
  tx: ContentTransaction,
  request: FastifyRequest,
  values: { activityId: string; documentId: string; read: ReadDocument; plan: ReadingPlan; now: Date; token?: string },
): Promise<boolean> {
  const { read, documentId, now } = values;
  const result = {
    status: 'complete' as const,
    version: EXTRACTION_VERSION,
    pageCount: read.quality.pages.total,
    pagesRead: pagesToRead(read.quality.pages.total) ?? 0,
    content: read.content,
    segments: read.segments,
    quality: read.quality,
    attempts: 0,
    leaseToken: null,
    leaseUntil: null,
    updatedAt: now,
    completedAt: now,
  };
  const [row] = values.token
    ? await tx.update(documentExtractions).set(result).where(and(eq(documentExtractions.documentId, documentId), eq(documentExtractions.leaseToken, values.token))).returning({ id: documentExtractions.documentId })
    : await tx
        .insert(documentExtractions)
        .values({ ...result, documentId, plan: values.plan, startedByUserId: getAuth(request).user.id })
        .returning({ id: documentExtractions.documentId });
  if (!row) return false;
  if (values.token) await tx.delete(documentExtractionPages).where(eq(documentExtractionPages.documentId, documentId));
  await recordAudit(tx, request, { action: 'document.read', entityType: 'document', entityId: documentId, before: null, after: { activityId: values.activityId, ...readingAudit(documentId, read.quality) } });
  return true;
}

/**
 * Starts reading a document (from the first page, or after the pages the upload already read). A reading in progress goes
 * on, and does what both asked for. The last finished reading stays in use until the new one is finished.
 */
export async function startReading(tx: ContentTransaction, values: { documentId: string; plan: ReadingPlan; userId: string; now: Date; pages?: RawPage[]; pageCount?: number | null }): Promise<void> {
  const { documentId, plan, userId, now, pages = [], pageCount = null } = values;
  const start = { status: 'reading' as const, version: EXTRACTION_VERSION, pageCount, pagesRead: pages.length, plan, attempts: 0, leaseToken: null, leaseUntil: null, startedByUserId: userId, startedAt: now, updatedAt: now };
  const [started] = await tx
    .insert(documentExtractions)
    .values({ documentId, ...start })
    .onConflictDoUpdate({ target: documentExtractions.documentId, set: start, setWhere: ne(documentExtractions.status, 'reading') })
    .returning({ id: documentExtractions.documentId });
  if (!started) {
    const [current] = await tx.select({ plan: documentExtractions.plan }).from(documentExtractions).where(eq(documentExtractions.documentId, documentId)).for('update');
    const stronger = [plan.publish, current!.plan.publish].includes('document') ? 'document' : [plan.publish, current!.plan.publish].includes('content') ? 'content' : 'none';
    const both: ReadingPlan = { makeMain: plan.makeMain || current!.plan.makeMain, publish: stronger, restoredPages: plan.restoredPages };
    await tx.update(documentExtractions).set({ plan: both }).where(and(eq(documentExtractions.documentId, documentId), eq(documentExtractions.status, 'reading')));
    return;
  }
  await tx.delete(documentExtractionPages).where(eq(documentExtractionPages.documentId, documentId));
  if (pages.length) await tx.insert(documentExtractionPages).values(pages.map((page) => ({ documentId, page: page.page, content: page })));
}

/**
 * One step of a document's reading, within `budgetMs`: the next pages, and once all are read the study content. Returns
 * the reading afterwards, or null when the document has none. A finished reading, or one another request holds, is only
 * returned.
 */
export async function advanceReading(deps: ReadingDeps, request: FastifyRequest, access: CourseAccess, documentId: string, budgetMs: number): Promise<Reading | null> {
  const { db } = deps;
  const deadline = Date.now() + budgetMs;
  const token = randomUUID();
  const mine = and(eq(documentExtractions.documentId, documentId), eq(documentExtractions.leaseToken, token));
  // The lease outlives the request that holds it, so it only runs out when its instance is gone.
  const [claimed] = await db
    .update(documentExtractions)
    .set({ leaseToken: token, leaseUntil: sql`now() + make_interval(secs => ${budgetMs / 1000 + 10})` })
    .where(and(eq(documentExtractions.documentId, documentId), eq(documentExtractions.status, 'reading'), or(isNull(documentExtractions.leaseUntil), lt(documentExtractions.leaseUntil, sql`now()`))))
    .returning();
  if (!claimed) return findReading(db, documentId);
  try {
    const [document] = await db.select().from(courseDocuments).where(eq(courseDocuments.id, documentId));
    if (!document) return null;
    const where = { courseId: access.course.id, activityId: document.activityId, documentId };
    const finish = (read: ReadDocument | null, outcome: BuildOutcome) => finishReading(deps, request, access, document, token, read, outcome, claimed.plan.restoredPages);
    /** A run without progress: the reading is given up after a few in a row. */
    const noProgress = async (reason: string) => {
      const attempts = claimed.attempts + 1;
      request.log.warn({ ...where, reading: { reason, attempts, pagesRead: claimed.pagesRead } }, 'Reading a PDF made no progress');
      if (attempts >= MAX_ATTEMPTS) await finish(null, readingFailure('reading_failed'));
      else await db.update(documentExtractions).set({ attempts, updatedAt: deps.now() }).where(mine);
    };

    let pageCount = claimed.pageCount;
    let pagesRead = claimed.pagesRead;
    const allRead = () => pageCount !== null && pagesRead >= pagesToRead(pageCount)!;
    const readNow = !allRead();
    if (readNow) {
      const started = Date.now();
      const bytes = await readStoredDocument(deps.storage, document, request.log, where);
      const { stepMs, killMs } = deps.config.documents.pdfReader ?? READER_LIMITS;
      const result = await deps.readPages(bytes, {
        first: pagesRead + 1,
        last: EXTRACTION_LIMITS.maxPdfPages,
        stepMs,
        killMs: Math.max(1, Math.min(killMs, deadline - Date.now() - 1000)),
      });
      if (isRefusal(result)) {
        const read = unreadableDocument();
        await finish(read, readingFailure('not_usable'));
        return findReading(db, documentId);
      }
      if (!result.ok) {
        // Waiting behind other documents is not this document's fault.
        if (result.reason !== 'busy') await noProgress(result.reason);
        return findReading(db, documentId);
      }
      if (!result.pages.length) {
        await noProgress('no_page');
        return findReading(db, documentId);
      }
      const saved = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(documentExtractions)
          .set({ pageCount: result.pageCount, pagesRead: pagesRead + result.pages.length, attempts: 0, updatedAt: deps.now() })
          .where(mine)
          .returning();
        if (row) await tx.insert(documentExtractionPages).values(result.pages.map((page) => ({ documentId, page: page.page, content: page })));
        return row;
      });
      if (!saved) return findReading(db, documentId);
      pageCount = saved.pageCount;
      pagesRead = saved.pagesRead;
      request.log.info({ ...where, reading: { pages: result.pages.length, pagesRead, pageCount, ms: Date.now() - started } }, 'Read pages of a PDF');
    }
    if (!allRead() || (readNow && deadline - Date.now() < FINISH_MS)) return findReading(db, documentId);

    const rows = await db.select({ content: documentExtractionPages.content }).from(documentExtractionPages).where(eq(documentExtractionPages.documentId, documentId)).orderBy(asc(documentExtractionPages.page));
    const read = await structureInWorker({ pages: rows.map((row) => row.content), pageCount: pageCount!, outline: document.structure?.outline ?? [] }, Math.max(1, deadline - Date.now() - MARGIN_MS));
    if (!read) {
      await noProgress('structure');
      return findReading(db, documentId);
    }
    const [place] = await db.select({ sectionId: activities.sectionId }).from(activities).where(eq(activities.id, document.activityId));
    const courseTerms = place ? await courseTermsFor(db, access.course.id, place.sectionId) : [];
    const outcome = await buildFrom(deps.buildPack, document, read, { restoredPages: claimed.plan.restoredPages, courseTerms }, Math.min(deps.config.documents.studyPackTimeoutMs, deadline - Date.now() - MARGIN_MS));
    // Out of time because the pages were read in the same request: the next one has all of it.
    if (!outcome.ok && outcome.code === 'timeout' && readNow) return findReading(db, documentId);
    await finish(read, outcome);
    return findReading(db, documentId);
  } finally {
    await db.update(documentExtractions).set({ leaseToken: null, leaseUntil: null }).where(and(mine, eq(documentExtractions.status, 'reading')));
  }
}

/**
 * Before study content is built from a stored PDF: whether it has to be read (again) first. If so, reading starts or goes
 * on within this request, and the study content follows from it as `plan` says: in this request, or in a later one.
 */
export async function readFirst(deps: ReadingDeps | null, request: FastifyRequest, access: CourseAccess, document: Pick<DocumentRow, 'id' | 'format'>, plan: ReadingPlan, options: { again?: boolean; budgetMs?: number } = {}): Promise<Reading | null> {
  if (!deps || !needsReading(document, await findReading(deps.db, document.id), options.again)) return null;
  const userId = getAuth(request).user.id;
  await deps.db.transaction((tx) => startReading(tx, { documentId: document.id, plan, userId, now: deps.now() }));
  return advanceReading(deps, request, access, document.id, options.budgetMs ?? deps.config.documents.uploadTimeoutMs);
}

/** Stores the finished (or given up) reading with the study content built from it, and publishes as the plan says. */
async function finishReading(deps: ReadingDeps, request: FastifyRequest, access: CourseAccess, document: DocumentRow, token: string, read: ReadDocument | null, outcome: BuildOutcome, restoredPages: number[]): Promise<void> {
  const documentId = document.id;
  await deps.db.transaction(async (tx) => {
    const [place] = await tx.select({ sectionId: activities.sectionId }).from(activities).where(eq(activities.id, document.activityId));
    if (!place) return;
    // The section lock serializes changes of the section's main document (and uploads to the section).
    await tx.select({ id: sections.id }).from(sections).where(eq(sections.id, place.sectionId)).for('update');
    const activity = await findActivity(tx, access, document.activityId, true);
    const now = deps.now();
    // The plan as it is now: a rebuild asked for meanwhile added to it. With other pages to keep, the next request
    // builds it again.
    const [mine] = await tx.select({ plan: documentExtractions.plan }).from(documentExtractions).where(and(eq(documentExtractions.documentId, documentId), eq(documentExtractions.leaseToken, token))).for('update');
    if (!mine) return;
    const { plan } = mine;
    if (outcome.ok && plan.restoredPages.join() !== restoredPages.join()) return;
    if (read) {
      if (!(await storeFinishedReading(tx, request, { activityId: activity.id, documentId, read, plan, now, token }))) return;
    } else {
      await tx.update(documentExtractions).set({ status: 'failed', attempts: 0, leaseToken: null, leaseUntil: null, updatedAt: now }).where(eq(documentExtractions.documentId, documentId));
      await tx.delete(documentExtractionPages).where(eq(documentExtractionPages.documentId, documentId));
    }
    // The activity shows another file by now: its study content is not this document's.
    if (readDocumentConfig(activity.config)?.documentId !== documentId) return;
    await applyPlan(tx, deps, request, access, activity, documentId, plan, outcome);
  });
}

async function applyPlan(tx: ContentTransaction, deps: ReadingDeps, request: FastifyRequest, access: CourseAccess, activity: ActivityRecord, documentId: string, plan: ReadingPlan, outcome: BuildOutcome): Promise<void> {
  const userId = getAuth(request).user.id;
  const direct = !(await contentReviewRequired(tx));
  let main = activity;
  if (!activity.studyMain) {
    if (!plan.makeMain) return;
    const [current] = await tx.select({ id: activities.id }).from(activities).where(and(eq(activities.sectionId, activity.sectionId), eq(activities.studyMain, true))).limit(1);
    if (direct && current && !outcome.ok) {
      const kept = await packRevisions(tx, current.id);
      if (kept.working?.pack ?? kept.live) {
        // Nothing usable never takes the place of what students have: the document keeps its failure, so staff see why.
        const { working } = await packRevisions(tx, activity.id, true);
        if (working) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: deps.now() }).where(eq(studyPacks.id, working.id));
        const row = await insertRevision(tx, { activityId: activity.id, documentId, outcome, restoredPages: plan.restoredPages, userId });
        await recordAudit(tx, request, { action: 'study_pack.built', entityType: 'activity', entityId: activity.id, before: null, after: buildAudit(row) });
        return;
      }
    }
    if (current) await tx.update(activities).set({ studyMain: false }).where(eq(activities.id, current.id));
    const [updated] = await tx.update(activities).set({ studyMain: true }).where(eq(activities.id, activity.id)).returning();
    main = updated!;
    await recordAudit(tx, request, {
      action: 'study_pack.main_document_set',
      entityType: 'activity',
      entityId: activity.id,
      before: { sectionId: activity.sectionId, mainActivityId: current?.id ?? null },
      after: { sectionId: activity.sectionId, mainActivityId: activity.id, via: 'reading' },
    });
  }
  const row = await storeMainBuild(tx, request, {
    activityId: main.id,
    documentId,
    outcome,
    restoredPages: plan.restoredPages,
    userId,
    stillWanted: () => true,
    replaceSubmitted: direct,
    ...(direct && plan.publish === 'content' ? { publish: (built, live) => publishPack(tx, request, built, live, deps.now()) } : {}),
  });
  if (direct && plan.publish === 'document' && row?.status === 'draft') await publishUnlessBlocked(tx, request, access, main, deps.now());
}

/** AP-REBUILD-01: publishes what was just built; with a blocking quality finding it stays a draft. */
export async function publishUnlessBlocked(tx: ContentTransaction, request: FastifyRequest, access: CourseAccess, activity: ActivityRecord, now: Date): Promise<boolean> {
  try {
    await publishActivity(tx, request, access, activity, now);
    return true;
  } catch (error) {
    if (!(error instanceof ApiProblem && error.code === 'QUALITY_CHECK_BLOCKED')) throw error;
    return false;
  }
}
