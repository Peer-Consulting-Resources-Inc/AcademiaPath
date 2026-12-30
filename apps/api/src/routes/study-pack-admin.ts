/**
 * AP-STUDY-07A Administration › Study packs: every main study document across courses with its pack status, and the
 * batches that give existing courses their packs ("Build missing packs", "Rebuild outdated packs") a few documents per
 * request, plus Retry for one document. Administrators only. Approval stays per pack, through the usual review flow;
 * while content review is off (AP-REBUILD-01), a pack that builds is published. AP-REBUILD-01 C1: a course's editors can
 * rebuild all of their course's packs the same way.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { courseDocuments, courses, activities, sections, studyPacks, type StudyPackStatus } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { ApiProblem } from '../http/errors.js';
import { clientAddress } from '../http/client-address.js';
import { getAuth } from '../auth/hooks.js';
import { findReadings, pagesToRead, type Reading } from '../documents/reading.js';
import { canInCourse, getCourseAccess, type CourseAccess } from '../auth/authorization.js';
import { BUILD_MARGIN_MS, storedPackBuilder, type PackBuildOptions } from '../study-packs/build-stored.js';
import { courseTermsFor } from '../study-packs/course-terms.js';
import { readFirst } from '../study-packs/reading.js';
import { batchCandidate, CURRENT_GENERATOR_VERSION, isOutdated, overviewStatus, storeMainBuild, type BatchMode, type OverviewStatus } from '../study-packs/main-document.js';
import { packRevisions, WORKING_STATUSES, type StudyPackRow } from '../study-packs/store.js';
import { publishPack } from '../content/publish.js';
import { contentReviewRequired } from '../content/review-setting.js';
import { courseIdParamsSchema } from './course-schemas.js';
import {
  studyPackActivityParamsSchema,
  studyPackBatchRequestSchema,
  studyPackBatchResultSchema,
  studyPackCourseRebuildResultSchema,
  studyPackCourseRebuildSchema,
  studyPackOverviewPageSchema,
  studyPackOverviewQuerySchema,
  studyPackOverviewRowSchema,
} from './study-pack-schemas.js';

/** Batches and retries, per administrator: each request builds at most a few documents. */
export const STUDY_PACK_BATCH_RATE_LIMIT = { max: 60, timeWindow: 60_000 };
/** At most this many documents per batch request ("small batches"). */
export const STUDY_PACK_BATCH_MAX = 5;

/** A revision as the overview needs it: never the pack JSON itself (it can be large). */
type RevisionInfo = {
  id: string;
  activityId: string;
  revision: number;
  status: StudyPackStatus;
  generatorVersion: string;
  failureCode: string | null;
  failureMessage: string | null;
  restoredPages: number[];
  updatedAt: Date;
};
type MainDocument = {
  activityId: string;
  title: string;
  config: Record<string, unknown>;
  course: { id: string; code: string; title: string };
  section: { id: string; title: string };
  working: RevisionInfo | null;
  live: RevisionInfo | null;
  reading: Reading | null;
};

function presentRow(entry: MainDocument) {
  const pointer = readDocumentConfig(entry.config);
  const status = overviewStatus(entry.working, entry.live);
  const shown = entry.working ?? entry.live;
  return {
    activityId: entry.activityId,
    documentId: pointer?.documentId ?? entry.activityId,
    course: entry.course,
    section: entry.section,
    title: entry.title,
    fileName: pointer?.fileName ?? '',
    status,
    revision: shown?.revision ?? null,
    generatorVersion: shown?.generatorVersion ?? null,
    outdated: isOutdated(entry.working, entry.live),
    live: entry.live ? { revision: entry.live.revision, generatorVersion: entry.live.generatorVersion } : null,
    failure: entry.working?.status === 'failed' && entry.working.failureCode ? { code: entry.working.failureCode, message: entry.working.failureMessage ?? '' } : null,
    reading: entry.reading?.status === 'reading' ? { pagesRead: entry.reading.pagesRead, pageCount: pagesToRead(entry.reading.pageCount) } : null,
    updatedAt: shown ? shown.updatedAt.toISOString() : null,
  };
}

export const studyPackAdminRoutes: FastifyPluginAsync<PackBuildOptions> = async (app, options) => {
  const { db, config } = app;
  const buildStored = storedPackBuilder(options, db, config.documents);
  const adminRead = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireCsrf, app.requireAdministrator] };
  const perPerson = {
    rateLimit: {
      ...STUDY_PACK_BATCH_RATE_LIMIT,
      hook: 'preHandler' as const,
      keyGenerator: (request: FastifyRequest) => `study-pack-batch:${request.auth?.user.id ?? clientAddress(request)}`,
    },
  };

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  async function courseAccess(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
    return access;
  }

  /** Every main study document (optionally of one course, or one document), in course and section order. */
  async function mainDocuments(filter: { courseId?: string; activityId?: string } = {}): Promise<MainDocument[]> {
    const rows = await db
      .select({
        activityId: activities.id,
        title: activities.title,
        config: activities.config,
        courseId: courses.id,
        courseCode: courses.code,
        courseTitle: courses.title,
        sectionId: sections.id,
        sectionTitle: sections.title,
      })
      .from(activities)
      .innerJoin(sections, eq(sections.id, activities.sectionId))
      .innerJoin(courses, eq(courses.id, sections.courseId))
      .where(
        and(
          eq(activities.type, 'file'),
          eq(activities.studyMain, true),
          filter.courseId ? eq(courses.id, filter.courseId) : undefined,
          filter.activityId ? eq(activities.id, filter.activityId) : undefined,
        ),
      )
      .orderBy(asc(courses.code), asc(courses.title), asc(courses.id), asc(sections.position), asc(sections.id), asc(activities.position), asc(activities.id));
    if (!rows.length) return [];
    const revisions = await db
      .select({
        id: studyPacks.id,
        activityId: studyPacks.activityId,
        revision: studyPacks.revision,
        status: studyPacks.status,
        generatorVersion: studyPacks.generatorVersion,
        failureCode: studyPacks.failureCode,
        failureMessage: studyPacks.failureMessage,
        restoredPages: studyPacks.restoredPages,
        updatedAt: studyPacks.updatedAt,
      })
      .from(studyPacks)
      .where(and(inArray(studyPacks.status, [...WORKING_STATUSES, 'approved']), inArray(studyPacks.activityId, rows.map((row) => row.activityId))));
    const working = new Map<string, RevisionInfo>();
    const live = new Map<string, RevisionInfo>();
    for (const revision of revisions) (revision.status === 'approved' ? live : working).set(revision.activityId, revision);
    const documentIds = new Map(rows.map((row) => [row.activityId, readDocumentConfig(row.config)?.documentId]));
    const readings = await findReadings(db, [...documentIds.values()].filter((id): id is string => Boolean(id)));
    return rows.map((row) => ({
      activityId: row.activityId,
      title: row.title,
      config: row.config,
      course: { id: row.courseId, code: row.courseCode, title: row.courseTitle },
      section: { id: row.sectionId, title: row.sectionTitle },
      working: working.get(row.activityId) ?? null,
      live: live.get(row.activityId) ?? null,
      reading: readings.get(documentIds.get(row.activityId) ?? '') ?? null,
    }));
  }

  app.get<{ Querystring: { status?: OverviewStatus; courseId?: string; page?: number; pageSize?: number } }>(
    '/study-packs',
    { ...adminRead, schema: { querystring: studyPackOverviewQuerySchema, response: { 200: studyPackOverviewPageSchema } } },
    async (request) => {
      const { status, courseId, page = 1, pageSize = 50 } = request.query;
      const all = await mainDocuments();
      const seen = new Map<string, MainDocument['course']>();
      for (const entry of all) if (!seen.has(entry.course.id)) seen.set(entry.course.id, entry.course);
      const inCourse = courseId ? all.filter((entry) => entry.course.id === courseId) : all;
      const counts = { none: 0, draft: 0, submitted: 0, approved: 0, failed: 0, outdated: 0 };
      for (const entry of inCourse) {
        counts[overviewStatus(entry.working, entry.live)] += 1;
        if (isOutdated(entry.working, entry.live)) counts.outdated += 1;
      }
      const matching = status ? inCourse.filter((entry) => overviewStatus(entry.working, entry.live) === status) : inCourse;
      return {
        items: matching.slice((page - 1) * pageSize, page * pageSize).map(presentRow),
        total: matching.length,
        page,
        pageSize,
        generatorVersion: CURRENT_GENERATOR_VERSION,
        counts,
        courses: [...seen.values()],
      };
    },
  );

  /**
   * Builds one main document's pack outside any transaction, then stores it if it is still wanted. AP-REBUILD-01B: a PDF
   * the PDF reader has not read yet is read first, in steps: `reading` while there are pages to come.
   */
  async function buildOne(request: FastifyRequest, entry: MainDocument, stillWanted: (working: RevisionInfo | null, live: RevisionInfo | null) => boolean, audit: Record<string, unknown>, budgetMs: number): Promise<StudyPackRow | 'reading' | null> {
    const pointer = readDocumentConfig(entry.config);
    const [document] = pointer
      ? await db
          .select()
          .from(courseDocuments)
          .where(and(eq(courseDocuments.id, pointer.documentId), eq(courseDocuments.activityId, entry.activityId)))
      : [];
    if (!document) return null;
    const restoredPages = (entry.working ?? entry.live)?.restoredPages ?? [];
    const access = await courseAccess(request, entry.course.id);
    const read = await readFirst(options.reading ?? null, request, access, document, { makeMain: false, publish: 'content', restoredPages }, { again: audit.via === 'retry', budgetMs });
    if (read) {
      if (read.status === 'reading') return 'reading';
      const { working, live } = await packRevisions(db, entry.activityId);
      return working ?? live;
    }
    const outcome = await buildStored(document, { restoredPages, courseTerms: await courseTermsFor(db, entry.course.id, entry.section.id) }, request.log, budgetMs);
    const userId = getAuth(request).user.id;
    return db.transaction(async (tx) => {
      // AP-REBUILD-01: while content review is off, a successful build is published. The document itself is not: one that
      // staff never published stays a draft until they publish it.
      const publish = (await contentReviewRequired(tx)) ? {} : { publish: (row: StudyPackRow, live: StudyPackRow | null) => publishPack(tx, request, row, live, app.now()) };
      return storeMainBuild(tx, request, { activityId: entry.activityId, documentId: document.id, outcome, restoredPages, userId, stillWanted, audit, ...publish });
    });
  }

  type Processed = { activityId: string; courseId: string; title: string; outcome: 'published' | 'draft' | 'failed' | 'skipped' | 'reading'; revision: number | null; failure: { code: string; message: string } | null };
  /**
   * Builds the first few of `entries`. A request answers within the upload time budget (below the web proxy's timeout):
   * another build starts only while a whole build (its usual time limit) still fits.
   */
  async function buildSome(request: FastifyRequest, entries: MainDocument[], stillWanted: Parameters<typeof buildOne>[2], audit: Record<string, unknown>): Promise<Processed[]> {
    const started = Date.now();
    const processed: Processed[] = [];
    for (const entry of entries) {
      if (processed.length >= STUDY_PACK_BATCH_MAX) break;
      if (processed.length && Date.now() - started + config.documents.studyPackTimeoutMs + BUILD_MARGIN_MS > config.documents.uploadTimeoutMs) break;
      const result = await buildOne(request, entry, stillWanted, audit, config.documents.uploadTimeoutMs - BUILD_MARGIN_MS - (Date.now() - started));
      const row = result === 'reading' ? null : result;
      processed.push({
        activityId: entry.activityId,
        courseId: entry.course.id,
        title: entry.title,
        outcome: result === 'reading' ? result : row ? (row.status === 'failed' ? 'failed' : row.status === 'approved' ? 'published' : 'draft') : 'skipped',
        revision: row?.revision ?? null,
        failure: row?.failureCode ? { code: row.failureCode, message: row.failureMessage ?? '' } : null,
      });
      // The next request goes on with it.
      if (result === 'reading') break;
    }
    return processed;
  }

  app.post<{ Body: { mode: BatchMode; courseId?: string } }>(
    '/study-packs/batches',
    { ...adminWrite, config: perPerson, schema: { body: studyPackBatchRequestSchema, response: { 200: studyPackBatchResultSchema } } },
    async (request) => {
      const { mode, courseId } = request.body;
      const started = Date.now();
      const candidates = (await mainDocuments({ courseId })).filter((entry) => batchCandidate(mode, entry.working, entry.live));
      const processed = await buildSome(request, candidates, (working, live) => batchCandidate(mode, working, live), { via: 'batch', mode });
      const remaining = (await mainDocuments({ courseId })).filter((entry) => batchCandidate(mode, entry.working, entry.live)).length;
      request.log.info({ studyPackBatch: { mode, courseId: courseId ?? null, processed: processed.length, remaining, ms: Date.now() - started } }, 'Study pack batch');
      return { mode, processed, remaining };
    },
  );

  // AP-REBUILD-01 C1: "Rebuild study content" for a whole course, a few modules per request, in course order.
  app.post<{ Params: { id: string }; Body: { after?: string } | null }>(
    '/courses/:id/study-packs/rebuild',
    {
      preValidation: [app.requireAuth, app.requireCsrf],
      config: perPerson,
      schema: { params: courseIdParamsSchema, body: studyPackCourseRebuildSchema, response: { 200: studyPackCourseRebuildResultSchema } },
    },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'content.edit')) throw new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
      const all = await mainDocuments({ courseId: access.course.id });
      const after = request.body?.after;
      const from = after ? all.findIndex((entry) => entry.activityId === after) + 1 : 0;
      if (after && !from) throw new ApiProblem(404, 'NOT_FOUND', 'Main study document not found.');
      const processed = await buildSome(request, all.slice(from), (working) => working?.status !== 'submitted', { via: 'course' });
      // AP-REBUILD-01B: a PDF that is still being read is not done: the next request goes on with it.
      const done = processed.filter((entry) => entry.outcome !== 'reading').length;
      const remaining = all.length - from - done;
      return { processed, total: all.length, remaining, next: remaining ? (done ? all[from + done - 1]!.activityId : (after ?? null)) : null };
    },
  );

  app.post<{ Params: { activityId: string } }>(
    '/study-packs/:activityId/retry',
    { ...adminWrite, config: perPerson, schema: { params: studyPackActivityParamsSchema, response: { 201: studyPackOverviewRowSchema } } },
    async (request, reply) => {
      const [entry] = await mainDocuments({ activityId: request.params.activityId });
      if (!entry) throw new ApiProblem(404, 'NOT_FOUND', 'Main study document not found.');
      const waiting = () => new ApiProblem(409, 'INVALID_REVIEW_STATE', 'A study pack waiting for review cannot be rebuilt. Approve or return it first.');
      if (entry.working?.status === 'submitted') throw waiting();
      const row = await buildOne(request, entry, (working) => working?.status !== 'submitted', { via: 'retry' }, config.documents.uploadTimeoutMs - BUILD_MARGIN_MS);
      if (!row) {
        const [now] = await mainDocuments({ activityId: entry.activityId });
        if (!now) throw new ApiProblem(404, 'NOT_FOUND', 'Main study document not found.');
        throw waiting();
      }
      const [updated] = await mainDocuments({ activityId: entry.activityId });
      return reply.code(201).send(presentRow(updated!));
    },
  );
};
