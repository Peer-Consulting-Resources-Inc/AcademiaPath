/**
 * AP-STUDY-01 study packs: the staff view and review flow, and the student views (no answer keys). See
 * docs/study-packs.md and packages/contract/openapi.yaml (tag "Study packs").
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, type CourseAccess, type CoursePermission } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { courseDocuments, studyPackNotes, studyPackProgress, studyPacks } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { ApiProblem } from '../http/errors.js';
import { clientAddress } from '../http/client-address.js';
import { buildInWorker, studyPackInput } from '../study-packs/build.js';
import { applyEdits, StudyPackEditError, type StudyPackEdit } from '../study-packs/edits.js';
import { buildAudit, insertRevision, packRevisions, type StudyPackRow } from '../study-packs/store.js';
import { PACK_LIMITS, type StudyPack } from '../study-packs/types.js';
import { checkAnswer, studentModule, studentOutline, visibleSectionIds } from '../study-packs/views.js';
import { courseActivityParamsSchema } from './activity-schemas.js';
import { findActivity } from './activities.js';
import {
  studyPackAnswerResultSchema,
  studyPackAnswerSchema,
  studyPackBuildSchema,
  studyPackEditSchema,
  studyPackModuleParamsSchema,
  studyPackModuleSchema,
  studyPackOutlineSchema,
  studyPackQuestionParamsSchema,
  studyPackReviewSchema,
  studyPackStaffViewSchema,
  studyPackVersionQuerySchema,
  studyPackNoteListQuerySchema,
  studyPackNoteListSchema,
  studyPackNoteRequestSchema,
  studyPackNoteSchema,
  studyPackPositionSchema,
  studyPackProgressSchema,
  studyPackReadSchema,
  studyPackSectionParamsSchema,
} from './study-pack-schemas.js';

type Params = { id: string; activityId: string };
type Version = { version?: 'approved' | 'working' };

/** Rebuilding is CPU work: a few per person per ten minutes. */
export const STUDY_PACK_BUILD_RATE_LIMIT = { max: 10, timeWindow: 10 * 60_000 };
/** Checking answers: the same per-person limit as the guided tutor's practice check. */
export const STUDY_PACK_CHECK_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** AP-STUDY-02: Mark read, resume position and note autosave, per person (the same limit as the practice check). */
export const STUDY_PACK_READER_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** Longest private note, in characters. */
export const NOTE_MAX_CHARS = 5000;

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const notAvailable = () => new ApiProblem(404, 'STUDY_PACK_NOT_AVAILABLE', 'No study pack is available for this document.');
const iso = (value: Date | null) => (value ? value.toISOString() : null);

function presentRevision(row: StudyPackRow | null, includePack: boolean) {
  if (!row) return null;
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    generator: row.generator,
    generatorVersion: row.generatorVersion,
    buildMs: row.buildMs,
    packBytes: row.packBytes,
    failure: row.failureCode ? { code: row.failureCode, message: row.failureMessage ?? '' } : null,
    restoredPages: row.restoredPages,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdByUserId: row.createdByUserId,
    submittedAt: iso(row.submittedAt),
    submittedByUserId: row.submittedByUserId,
    reviewedAt: iso(row.reviewedAt),
    reviewedByUserId: row.reviewedByUserId,
    reviewComment: row.reviewComment,
    stats: row.pack?.stats ?? null,
    pack: includePack ? row.pack : null,
  };
}

export const studyPackRoutes: FastifyPluginAsync<{ buildPack?: typeof buildInWorker }> = async (app, { buildPack = buildInWorker }) => {
  const { db, config } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };
  const perPerson = (limit: { max: number; timeWindow: number }, name: string) => ({
    rateLimit: { ...limit, hook: 'preHandler' as const, keyGenerator: (request: FastifyRequest) => `${name}:${request.auth?.user.id ?? clientAddress(request)}` },
  });

  async function courseAccess(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw notFound('Course');
    return access;
  }

  /** A document activity the caller may manage (staff permission checked before anything is read). */
  async function staffDocument(request: FastifyRequest, params: Params, permission: CoursePermission) {
    const access = await courseAccess(request, params.id);
    if (!canInCourse(access, permission)) throw forbidden();
    const activity = await findActivity(db, access, params.activityId, false);
    if (activity.type !== 'file') throw notFound('Document');
    const pointer = readDocumentConfig(activity.config);
    if (!pointer) throw notFound('Document');
    return { access, activity, pointer };
  }

  async function staffView(request: FastifyRequest, access: CourseAccess, activityId: string, documentId: string) {
    const { working, live } = await packRevisions(db, activityId);
    const { user } = getAuth(request);
    return {
      activityId,
      documentId,
      working: presentRevision(working, true),
      live: presentRevision(live, false),
      permissions: {
        edit: canInCourse(access, 'content.edit'),
        submit: canInCourse(access, 'content.submit'),
        review: canInCourse(access, 'content.review') && working?.status === 'submitted' && working.submittedByUserId !== user.id,
      },
    };
  }

  /**
   * The pack a caller may read as a student: the approved revision of a document they may read (students: approved,
   * visible, open section). `working` is a staff preview of the working revision; for anyone else it does not exist.
   */
  async function readablePack(request: FastifyRequest, params: Params, version: 'approved' | 'working'): Promise<{ row: StudyPackRow; pack: StudyPack }> {
    const access = await courseAccess(request, params.id);
    const activity = await findActivity(db, access, params.activityId, false);
    if (activity.type !== 'file') throw notFound('Document');
    const staff = canInCourse(access, 'content.viewUnapproved');
    const { working, live } = await packRevisions(db, activity.id);
    if (version === 'working') {
      if (!staff) throw notAvailable();
      if (!working?.pack) throw notAvailable();
      return { row: working, pack: working.pack };
    }
    const pointer = readDocumentConfig(staff ? (activity.approvedConfig ?? activity.config) : activity.approvedConfig);
    if (!live?.pack || !pointer || live.documentId !== pointer.documentId) throw notAvailable();
    return { row: live, pack: live.pack };
  }

  // ---- Staff ----

  app.get<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.viewUnapproved');
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  app.post<{ Params: Params; Body: { restoredPages?: number[] } | null }>(
    '/courses/:id/activities/:activityId/study-pack/build',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_BUILD_RATE_LIMIT, 'study-pack-build'),
      schema: { params: courseActivityParamsSchema, body: studyPackBuildSchema, response: { 201: studyPackStaffViewSchema } },
    },
    async (request, reply) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { user } = getAuth(request);
      const { working: before } = await packRevisions(db, activity.id);
      if (before?.status === 'submitted') throw new ApiProblem(409, 'INVALID_REVIEW_STATE', 'A study pack waiting for review cannot be rebuilt. Approve or return it first.');
      const [document] = await db
        .select()
        .from(courseDocuments)
        .where(and(eq(courseDocuments.id, pointer.documentId), eq(courseDocuments.activityId, activity.id)));
      if (!document) throw notFound('Document');
      const restoredPages = request.body?.restoredPages ?? before?.restoredPages ?? [];
      // Built outside the transaction (CPU work in a worker); stored only if nothing was submitted meanwhile.
      const outcome = await buildPack(studyPackInput(document, restoredPages), config.documents.studyPackTimeoutMs);
      await db.transaction(async (tx) => {
        await findActivity(tx, access, activity.id, true);
        const { working } = await packRevisions(tx, activity.id, true);
        if (working?.status === 'submitted') throw new ApiProblem(409, 'INVALID_REVIEW_STATE', 'A study pack waiting for review cannot be rebuilt. Approve or return it first.');
        const [prior] = await tx.select({ id: studyPacks.id }).from(studyPacks).where(eq(studyPacks.activityId, activity.id)).limit(1);
        if (working) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: new Date() }).where(eq(studyPacks.id, working.id));
        const row = await insertRevision(tx, { activityId: activity.id, documentId: document.id, outcome, restoredPages, userId: user.id });
        await recordAudit(tx, request, { action: prior ? 'study_pack.regenerated' : 'study_pack.built', entityType: 'activity', entityId: activity.id, before: working ? { revision: working.revision, status: working.status } : null, after: buildAudit(row) });
      });
      return reply.code(201).send(await staffView(request, access, activity.id, document.id));
    },
  );

  app.patch<{ Params: Params; Body: { revision: number; edits: StudyPackEdit[] } }>(
    '/courses/:id/activities/:activityId/study-pack',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, body: studyPackEditSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      await db.transaction(async (tx) => {
        await findActivity(tx, access, activity.id, true);
        const { working } = await packRevisions(tx, activity.id, true);
        if (!working || working.status !== 'draft' || !working.pack) throw new ApiProblem(409, 'STUDY_PACK_NOT_EDITABLE', 'Only a draft study pack can be edited.');
        if (working.revision !== request.body.revision) throw new ApiProblem(409, 'STUDY_PACK_STALE', 'The study pack changed since it was loaded. Reload and try again.');
        let result: ReturnType<typeof applyEdits>;
        try {
          result = applyEdits(working.pack, request.body.edits);
        } catch (error) {
          if (error instanceof StudyPackEditError) throw new ApiProblem(422, 'STUDY_PACK_EDIT_INVALID', error.message);
          throw error;
        }
        const bytes = Buffer.byteLength(JSON.stringify(result.pack));
        if (bytes > PACK_LIMITS.maxBytes) throw new ApiProblem(422, 'STUDY_PACK_TOO_LARGE', 'The study pack would be larger than 2 MB.');
        await tx.update(studyPacks).set({ pack: result.pack, packBytes: bytes, updatedAt: new Date() }).where(eq(studyPacks.id, working.id));
        await recordAudit(tx, request, { action: 'study_pack.edited', entityType: 'activity', entityId: activity.id, before: null, after: { revision: working.revision, edits: result.summary } });
      });
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  app.post<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/submit',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.submit');
      const { user } = getAuth(request);
      await db.transaction(async (tx) => {
        await findActivity(tx, access, activity.id, true);
        const { working } = await packRevisions(tx, activity.id, true);
        if (!working || working.status !== 'draft') throw new ApiProblem(409, 'INVALID_REVIEW_STATE', `Only a draft study pack can be submitted (current status: ${working?.status ?? 'none'}).`);
        await tx.update(studyPacks).set({ status: 'submitted', submittedByUserId: user.id, submittedAt: new Date(), updatedAt: new Date() }).where(eq(studyPacks.id, working.id));
        await recordAudit(tx, request, { action: 'study_pack.submitted', entityType: 'activity', entityId: activity.id, before: { revision: working.revision, status: 'draft' }, after: { revision: working.revision, status: 'submitted' } });
      });
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  app.post<{ Params: Params; Body: { decision: 'approve' | 'return'; comment?: string } }>(
    '/courses/:id/activities/:activityId/study-pack/review',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, body: studyPackReviewSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.review');
      const { user } = getAuth(request);
      const { decision } = request.body;
      const comment = request.body.comment?.trim() || null;
      if (decision === 'return' && !comment) throw new ApiProblem(422, 'REVIEW_COMMENT_REQUIRED', 'Explain what needs to change when returning a study pack.');
      await db.transaction(async (tx) => {
        await findActivity(tx, access, activity.id, true);
        const { working, live } = await packRevisions(tx, activity.id, true);
        if (!working || working.status !== 'submitted') throw new ApiProblem(409, 'INVALID_REVIEW_STATE', `Only a submitted study pack can be reviewed (current status: ${working?.status ?? 'none'}).`);
        if (decision === 'approve' && working.submittedByUserId === user.id) {
          throw new ApiProblem(403, 'SELF_REVIEW_NOT_ALLOWED', 'A study pack must be approved by someone other than the person who submitted it.');
        }
        const now = new Date();
        if (decision === 'approve') {
          if (live) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: now }).where(eq(studyPacks.id, live.id));
          await tx.update(studyPacks).set({ status: 'approved', reviewedByUserId: user.id, reviewedAt: now, reviewComment: comment, updatedAt: now }).where(eq(studyPacks.id, working.id));
        } else {
          await tx.update(studyPacks).set({ status: 'draft', reviewedByUserId: user.id, reviewedAt: now, reviewComment: comment, updatedAt: now }).where(eq(studyPacks.id, working.id));
        }
        await recordAudit(tx, request, {
          action: decision === 'approve' ? 'study_pack.approved' : 'study_pack.returned',
          entityType: 'activity',
          entityId: activity.id,
          before: { revision: working.revision, status: 'submitted', liveRevision: live?.revision ?? null },
          after: { revision: working.revision, status: decision === 'approve' ? 'approved' : 'draft', commentLength: comment?.length ?? 0 },
        });
      });
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  // ---- Student views (no answer keys) ----

  app.get<{ Params: Params; Querystring: Version }>(
    '/courses/:id/activities/:activityId/study-pack/student',
    { ...authenticated, schema: { params: courseActivityParamsSchema, querystring: studyPackVersionQuerySchema, response: { 200: studyPackOutlineSchema } } },
    async (request) => {
      const version = request.query.version ?? 'approved';
      const { row, pack } = await readablePack(request, request.params, version);
      return { activityId: request.params.activityId, version, revision: row.revision, ...studentOutline(pack) };
    },
  );

  app.get<{ Params: Params & { moduleId: string }; Querystring: Version }>(
    '/courses/:id/activities/:activityId/study-pack/student/modules/:moduleId',
    { ...authenticated, schema: { params: studyPackModuleParamsSchema, querystring: studyPackVersionQuerySchema, response: { 200: studyPackModuleSchema } } },
    async (request) => {
      const version = request.query.version ?? 'approved';
      const { row, pack } = await readablePack(request, request.params, version);
      const module = studentModule(pack, request.params.moduleId);
      if (!module) throw notFound('Module');
      return { activityId: request.params.activityId, version, revision: row.revision, module };
    },
  );

  app.post<{ Params: Params & { questionId: string }; Querystring: Version; Body: { choice: number } }>(
    '/courses/:id/activities/:activityId/study-pack/student/questions/:questionId/check',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_CHECK_RATE_LIMIT, 'study-pack-check'),
      schema: { params: studyPackQuestionParamsSchema, querystring: studyPackVersionQuerySchema, body: studyPackAnswerSchema, response: { 200: studyPackAnswerResultSchema } },
    },
    async (request) => {
      const { pack } = await readablePack(request, request.params, request.query.version ?? 'approved');
      // Nothing is stored and nothing is graded.
      const result = checkAnswer(pack, request.params.questionId, request.body.choice);
      if (!result) throw notFound('Question');
      return result;
    },
  );

  // ---- AP-STUDY-02 reader: the caller's own progress and private notes (never anyone else's) ----

  /** The approved pack the caller may read, and the section ids they can read in it. */
  async function readerContext(request: FastifyRequest, params: Params) {
    const { row, pack } = await readablePack(request, params, 'approved');
    return { row, pack, sections: visibleSectionIds(pack), userId: getAuth(request).user.id };
  }
  const requireSection = (sections: string[], sectionId: string) => {
    if (!sections.includes(sectionId)) throw notFound('Section');
  };

  async function progressView(userId: string, activityId: string, revision: number, sections: string[]) {
    const [progress] = await db
      .select()
      .from(studyPackProgress)
      .where(and(eq(studyPackProgress.userId, userId), eq(studyPackProgress.activityId, activityId)));
    const notes = await db
      .select({ sectionId: studyPackNotes.sectionId })
      .from(studyPackNotes)
      .where(and(eq(studyPackNotes.userId, userId), eq(studyPackNotes.activityId, activityId)));
    const known = new Set(sections);
    const read = new Set(progress?.readSections ?? []);
    const noted = new Set(notes.map((entry) => entry.sectionId));
    return {
      revision,
      // Only sections of the current pack, in reading order.
      readSectionIds: sections.filter((id) => read.has(id)),
      lastSectionId: progress?.lastSectionId && known.has(progress.lastSectionId) ? progress.lastSectionId : null,
      noteSectionIds: sections.filter((id) => noted.has(id)),
    };
  }

  /** Upserts the caller's progress row: the resume position and, optionally, one section marked read or unread. */
  async function saveProgress(userId: string, activityId: string, sectionId: string, sections: string[], read?: boolean) {
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(studyPackProgress)
        .where(and(eq(studyPackProgress.userId, userId), eq(studyPackProgress.activityId, activityId)))
        .for('update');
      let readSections = current?.readSections ?? [];
      if (read !== undefined) {
        const set = new Set(readSections);
        if (read) set.add(sectionId);
        else set.delete(sectionId);
        // Kept small: only sections of the current pack, in reading order.
        readSections = sections.filter((id) => set.has(id));
      }
      await tx
        .insert(studyPackProgress)
        .values({ userId, activityId, readSections, lastSectionId: sectionId })
        .onConflictDoUpdate({ target: [studyPackProgress.userId, studyPackProgress.activityId], set: { readSections, lastSectionId: sectionId, updatedAt: new Date() } });
    });
  }

  app.get<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/student/me',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: studyPackProgressSchema } } },
    async (request) => {
      const { row, sections, userId } = await readerContext(request, request.params);
      return progressView(userId, row.activityId, row.revision, sections);
    },
  );

  app.put<{ Params: Params & { sectionId: string }; Body: { read: boolean } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/sections/:sectionId',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_READER_RATE_LIMIT, 'study-pack-progress'),
      schema: { params: studyPackSectionParamsSchema, body: studyPackReadSchema, response: { 200: studyPackProgressSchema } },
    },
    async (request) => {
      const { row, sections, userId } = await readerContext(request, request.params);
      requireSection(sections, request.params.sectionId);
      await saveProgress(userId, row.activityId, request.params.sectionId, sections, request.body.read);
      return progressView(userId, row.activityId, row.revision, sections);
    },
  );

  app.put<{ Params: Params; Body: { sectionId: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/position',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_READER_RATE_LIMIT, 'study-pack-progress'),
      schema: { params: courseActivityParamsSchema, body: studyPackPositionSchema },
    },
    async (request, reply) => {
      const { row, sections, userId } = await readerContext(request, request.params);
      requireSection(sections, request.body.sectionId);
      await saveProgress(userId, row.activityId, request.body.sectionId, sections);
      return reply.code(204).send();
    },
  );

  app.get<{ Params: Params; Querystring: { moduleId: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/notes',
    { ...authenticated, schema: { params: courseActivityParamsSchema, querystring: studyPackNoteListQuerySchema, response: { 200: studyPackNoteListSchema } } },
    async (request) => {
      const { row, pack, userId } = await readerContext(request, request.params);
      const sections = visibleSectionIds(pack, request.query.moduleId);
      if (!sections.length) throw notFound('Module');
      const rows = await db
        .select()
        .from(studyPackNotes)
        .where(and(eq(studyPackNotes.userId, userId), eq(studyPackNotes.activityId, row.activityId), inArray(studyPackNotes.sectionId, sections)));
      const bySection = new Map(rows.map((entry) => [entry.sectionId, entry]));
      return {
        items: sections.flatMap((sectionId) => {
          const entry = bySection.get(sectionId);
          return entry ? [{ sectionId, body: entry.body, updatedAt: entry.updatedAt.toISOString() }] : [];
        }),
      };
    },
  );

  app.put<{ Params: Params & { sectionId: string }; Body: { body: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/notes/:sectionId',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_READER_RATE_LIMIT, 'study-pack-notes'),
      schema: { params: studyPackSectionParamsSchema, body: studyPackNoteRequestSchema, response: { 200: studyPackNoteSchema } },
    },
    async (request) => {
      const { row, sections, userId } = await readerContext(request, request.params);
      const { sectionId } = request.params;
      requireSection(sections, sectionId);
      const where = and(eq(studyPackNotes.userId, userId), eq(studyPackNotes.activityId, row.activityId), eq(studyPackNotes.sectionId, sectionId));
      // Private text: never logged or audited. An empty note is removed.
      if (!request.body.body.trim()) {
        await db.delete(studyPackNotes).where(where);
        return { sectionId, body: '', updatedAt: null };
      }
      const [saved] = await db
        .insert(studyPackNotes)
        .values({ userId, activityId: row.activityId, sectionId, body: request.body.body })
        .onConflictDoUpdate({ target: [studyPackNotes.userId, studyPackNotes.activityId, studyPackNotes.sectionId], set: { body: request.body.body, updatedAt: sql`now()` } })
        .returning();
      return { sectionId, body: saved!.body, updatedAt: saved!.updatedAt.toISOString() };
    },
  );
};
