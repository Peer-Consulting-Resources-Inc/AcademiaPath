/**
 * AP-STUDY-01 study packs: the staff view and review flow, and the student views (no answer keys). See
 * docs/study-packs.md and packages/contract/openapi.yaml (tag "Study packs").
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, type CourseAccess, type CoursePermission } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { activities, courseDocuments, documentExtractions, enrollments, sections, studyPackAttempts, studyPackCardStates, studyPackNotes, studyPackProgress, studyPacks } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { ApiProblem } from '../http/errors.js';
import { clientAddress } from '../http/client-address.js';
import { findReading, presentReading } from '../documents/reading.js';
import type { BuildOutcome } from '../study-packs/build.js';
import { storedPackBuilder, type PackBuildOptions } from '../study-packs/build-stored.js';
import { advanceReading, readFirst } from '../study-packs/reading.js';
import { applyEdits, StudyPackEditError, type StudyPackEdit } from '../study-packs/edits.js';
import { buildAudit, draftFromLive, insertRevision, packRevisions, type StudyPackRow } from '../study-packs/store.js';
import { publishActivity, publishPack, publishStudyContent } from '../content/publish.js';
import { contentReviewRequired, reviewRequired } from '../content/review-setting.js';
import { storeMainBuild } from '../study-packs/main-document.js';
import { PACK_LIMITS, type SourceRef, type StudyPack } from '../study-packs/types.js';
import { weakTerms } from '../study-packs/weak-terms.js';
import { courseMockExam, examBank, foreignQuestionId, packOfQuestion, type ExamPack } from '../study-packs/course-exam.js';
import { courseTermsFor } from '../study-packs/course-terms.js';
import { DOCUMENT_MODULE, studentPack } from '../study-packs/student-pack.js';
import { checkAnswer, EXAM_BANK_MODULE, practiceIndex, studentModule, studentOutline, studentQuestion, visibleSectionIds } from '../study-packs/views.js';
import { modulePracticeId, moduleState, reviewCard, scoreAttempt, selectMockQuestions, selectModuleQuestions, type AskedQuestion } from '../study-packs/practice.js';
import { packSummaries, readableCoursePacks } from '../study-packs/course-packs.js';
import { moduleInsights, practiceMistakeCards } from '../study-packs/insights.js';
import { lockedSectionsFor } from '../progress/model.js';
import { courseActivityParamsSchema } from './activity-schemas.js';
import { documentReadingSchema } from './document-schemas.js';
import { courseIdParamsSchema } from './course-schemas.js';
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
  studyPackReadSchema,
  studyPackSectionParamsSchema,
  studyPackAnswerOutcomeSchema,
  studyPackAnswerSaveSchema,
  studyPackAttemptAnswerParamsSchema,
  studyPackAttemptListQuerySchema,
  studyPackAttemptParamsSchema,
  studyPackAttemptSchema,
  studyPackAttemptStartSchema,
  studyPackAttemptSummaryListSchema,
  studyPackCardParamsSchema,
  studyPackCardReviewSchema,
  studyPackCardStateListSchema,
  studyPackCardStateSchema,
  studyPackProgressWithModulesSchema,
  studyPackCourseSummarySchema,
  studyPackInsightsSchema,
  studyPackCourseSummaryQuerySchema,
  studyPackInReviewSchema,
  studyPackQuestionImportSchema,
  studyPackTeamQuestionSchema,
  studyPackTeamTermSchema,
  studyPackUnplacedMoveSchema,
  studyPackUnplacedParamsSchema,
} from './study-pack-schemas.js';
import { questionTextImportResultSchema } from './quiz-schemas.js';
import { IMPORT_LIMITS, parseAiken, parseQuestionCsv } from '../quizzes/question-import.js';
import { addTeamQuestions, addTeamTerm, EXAM_TARGET, importedInput, moveUnplaced, packImportErrors, TeamItemError } from '../study-packs/team.js';

type Params = { id: string; activityId: string };
type Version = { version?: 'approved' | 'working' };

/** Rebuilding is CPU work: a few per person per ten minutes. */
export const STUDY_PACK_BUILD_RATE_LIMIT = { max: 10, timeWindow: 10 * 60_000 };
/** AP-REBUILD-01B: the page asks for the next pages of a PDF being read until it is finished. */
export const DOCUMENT_READING_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** Checking answers: the same per-person limit as the guided tutor's practice check. */
export const STUDY_PACK_CHECK_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** AP-STUDY-02: Mark read, resume position and note autosave, per person (the same limit as the practice check). */
export const STUDY_PACK_READER_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** AP-STUDY-03: starting practice tests and mock exams, per person. */
export const STUDY_PACK_ATTEMPT_START_RATE_LIMIT = { max: 30, timeWindow: 10 * 60_000 };
/** A mock exam answer saved within this long after the deadline still counts (network delays). */
const DEADLINE_GRACE_MS = 30_000;
/** Longest private note, in characters. */
export const NOTE_MAX_CHARS = 5000;

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const notAvailable = () => new ApiProblem(404, 'STUDY_PACK_NOT_AVAILABLE', 'No study pack is available for this document.');
/** AP-STUDY-07A: only a section's main study document gets a study pack. */
const notMainDocument = () =>
  new ApiProblem(409, 'STUDY_PACK_NOT_MAIN_DOCUMENT', "Only the section's main study document has a study pack. Make this document the main study document first.");
const waitingForReview = () => new ApiProblem(409, 'INVALID_REVIEW_STATE', 'A study pack waiting for review cannot be rebuilt. Approve or return it first.');
/** AP-REBUILD-01: while content review is off, a document without usable study content never replaces one that has it. */
const notUsable = (reason: string) => new ApiProblem(422, 'STUDY_PACK_NOT_USABLE', `No study content can be built from this document, so the module keeps its current one. ${reason}`.trim());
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
    weakTermIds: includePack && row.pack ? row.pack.modules.flatMap((module) => [...weakTerms(module).keys()]) : [],
    pack: includePack ? row.pack : null,
  };
}

export const studyPackRoutes: FastifyPluginAsync<PackBuildOptions> = async (app, options) => {
  const { db, config } = app;
  const buildStored = storedPackBuilder(options, db, config.documents);
  const reader = options.reading ?? null;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };
  const perPerson = (limit: { max: number; timeWindow: number }, name: string) => ({
    rateLimit: { ...limit, hook: 'preHandler' as const, keyGenerator: (request: FastifyRequest) => `${name}:${request.auth?.user.id ?? clientAddress(request)}` },
  });

  // Study packs carry a reader's own progress and notes: never cached (as the contract states for every route here).
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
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

  async function storedDocument(activityId: string, documentId: string) {
    const [document] = await db
      .select()
      .from(courseDocuments)
      .where(and(eq(courseDocuments.id, documentId), eq(courseDocuments.activityId, activityId)));
    if (!document) throw notFound('Document');
    return document;
  }

  async function staffView(request: FastifyRequest, access: CourseAccess, activityId: string, documentId: string) {
    const { working, live } = await packRevisions(db, activityId);
    const [main] = await db.select({ studyMain: activities.studyMain }).from(activities).where(eq(activities.id, activityId));
    const { user } = getAuth(request);
    return {
      activityId,
      documentId,
      mainStudyDocument: main?.studyMain ?? false,
      reading: presentReading(await findReading(db, documentId)),
      working: presentRevision(working, true),
      live: presentRevision(live, false),
      permissions: {
        edit: canInCourse(access, 'content.edit'),
        submit: canInCourse(access, 'content.submit'),
        review: canInCourse(access, 'content.review') && working?.status === 'submitted' && working.submittedByUserId !== user.id,
        // AP-STUDY-04: the insights per module (teaching staff and administrators, once a pack is approved).
        insights: canInCourse(access, 'progress.viewAll') && live !== null,
      },
    };
  }

  /**
   * The pack a caller may read as a student: the approved revision of a document they may read (students: approved,
   * visible, open section). `working` is a staff preview of the working revision; for anyone else it does not exist.
   * AP-REBUILD-01 C1: it has one module, named after the course section the document belongs to.
   */
  async function readablePack(request: FastifyRequest, params: Params, version: 'approved' | 'working'): Promise<{ access: CourseAccess; row: StudyPackRow; pack: StudyPack }> {
    const access = await courseAccess(request, params.id);
    const activity = await findActivity(db, access, params.activityId, false);
    if (activity.type !== 'file') throw notFound('Document');
    const staff = canInCourse(access, 'content.viewUnapproved');
    const { working, live } = await packRevisions(db, activity.id);
    const [section] = await db.select({ title: sections.title }).from(sections).where(eq(sections.id, activity.sectionId));
    const title = section?.title ?? '';
    if (version === 'working') {
      if (!staff) throw notAvailable();
      if (!working?.pack) throw notAvailable();
      return { access, row: working, pack: studentPack(working.pack, title) };
    }
    const pointer = readDocumentConfig(staff ? (activity.approvedConfig ?? activity.config) : activity.approvedConfig);
    // AP-STUDY-07A: an approved pack is only read while its document is the section's main study document (the pack of a
    // former main document stays stored, unseen).
    if (!activity.studyMain || !live?.pack || !pointer || live.documentId !== pointer.documentId) throw notAvailable();
    return { access, row: live, pack: studentPack(live.pack, title) };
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
      if (!activity.studyMain) throw notMainDocument();
      const { working: before } = await packRevisions(db, activity.id);
      if (before?.status === 'submitted' && (await contentReviewRequired(db))) throw waitingForReview();
      const document = await storedDocument(activity.id, pointer.documentId);
      const restoredPages = request.body?.restoredPages ?? before?.restoredPages ?? [];
      // AP-REBUILD-01B: a PDF that was never read by the PDF reader (or not completely) is read first. A long one takes
      // more than this request: `reading` says how far it is, and `POST …/document/reading` goes on.
      if (await readFirst(reader, request, access, document, { makeMain: false, publish: 'content', restoredPages }, { again: request.body?.restoredPages === undefined })) {
        return reply.code(201).send(await staffView(request, access, activity.id, document.id));
      }
      // Built outside the transaction (CPU work in a worker); stored only if nothing was submitted meanwhile.
      const outcome = await buildStored(document, { restoredPages, courseTerms: await courseTermsFor(db, access.course.id, activity.sectionId) }, request.log);
      await db.transaction(async (tx) => {
        const locked = await findActivity(tx, access, activity.id, true);
        if (!locked.studyMain) throw notMainDocument();
        const { working, live } = await packRevisions(tx, activity.id, true);
        const review = await contentReviewRequired(tx);
        if (working?.status === 'submitted' && review) throw waitingForReview();
        const [prior] = await tx.select({ id: studyPacks.id }).from(studyPacks).where(eq(studyPacks.activityId, activity.id)).limit(1);
        if (working) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: new Date() }).where(eq(studyPacks.id, working.id));
        const row = await insertRevision(tx, { activityId: activity.id, documentId: document.id, outcome, restoredPages, userId: user.id });
        await recordAudit(tx, request, { action: prior ? 'study_pack.regenerated' : 'study_pack.built', entityType: 'activity', entityId: activity.id, before: working ? { revision: working.revision, status: working.status } : null, after: buildAudit(row) });
        // AP-REBUILD-01: while content review is off, study content that builds is published. A document staff never
        // published stays a draft until they publish it.
        if (!review && row.status === 'draft') await publishPack(tx, request, row, live, app.now());
      });
      return reply.code(201).send(await staffView(request, access, activity.id, document.id));
    },
  );

  // AP-STUDY-07A: make a document its section's main study document (the only one with a study pack students see).
  app.post<{ Params: Params }>(
    '/courses/:id/activities/:activityId/document/main',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_BUILD_RATE_LIMIT, 'study-pack-main'),
      schema: { params: courseActivityParamsSchema, response: { 200: studyPackStaffViewSchema } },
    },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { user } = getAuth(request);
      // A document that never had a pack gets a draft, built outside the transaction (CPU work in a worker). A document
      // that was main before keeps its revisions: its approved pack is live again.
      const before = await packRevisions(db, activity.id);
      let outcome: BuildOutcome | null = null;
      if (!activity.studyMain && !before.working?.pack && !before.live) {
        const document = await storedDocument(activity.id, pointer.documentId);
        // AP-REBUILD-01B: a PDF is read first, and becomes the main document when that is finished.
        const read = await readFirst(reader, request, access, document, { makeMain: true, publish: 'document', restoredPages: [] });
        if (read) {
          const view = await staffView(request, access, activity.id, document.id);
          if (read.status !== 'reading' && !view.mainStudyDocument) throw notUsable(view.working?.failure?.message ?? '');
          return view;
        }
        if (!before.working) outcome = await buildStored(document, { restoredPages: [], courseTerms: await courseTermsFor(db, access.course.id, activity.sectionId) }, request.log);
      }
      await db.transaction(async (tx) => {
        // The section lock serializes changes of the section's main document (and uploads to the section).
        await tx.select({ id: sections.id }).from(sections).where(eq(sections.id, activity.sectionId)).for('update');
        const current = await findActivity(tx, access, activity.id, true);
        if (current.studyMain) return;
        const [previous] = await tx
          .select({ id: activities.id })
          .from(activities)
          .where(and(eq(activities.sectionId, current.sectionId), eq(activities.studyMain, true)))
          .limit(1);
        const direct = !(await contentReviewRequired(tx));
        if (direct && previous) {
          // Built just now, or by an earlier upload or choice (a failed build is kept with its reason).
          const own = await packRevisions(tx, current.id);
          const problem = outcome ? (outcome.ok ? null : outcome.message) : (own.working?.pack ?? own.live) ? null : (own.working?.failureMessage ?? '');
          const kept = await packRevisions(tx, previous.id);
          if (problem !== null && (kept.working?.pack ?? kept.live)) throw notUsable(problem);
        }
        if (previous) await tx.update(activities).set({ studyMain: false }).where(eq(activities.id, previous.id));
        const [main] = await tx.update(activities).set({ studyMain: true }).where(eq(activities.id, current.id)).returning();
        await recordAudit(tx, request, {
          action: 'study_pack.main_document_set',
          entityType: 'activity',
          entityId: current.id,
          before: { sectionId: current.sectionId, mainActivityId: previous?.id ?? null },
          after: { sectionId: current.sectionId, mainActivityId: current.id, via: 'document' },
        });
        if (outcome) {
          await storeMainBuild(tx, request, {
            activityId: current.id,
            documentId: pointer.documentId,
            outcome,
            restoredPages: [],
            userId: user.id,
            stillWanted: (working, live) => !working && !live,
          });
        }
        // AP-REBUILD-01: choosing the module's document puts it in front of students, with its study content.
        if (direct && main) {
          const revisions = await packRevisions(tx, main.id, true);
          if (revisions.working?.pack || revisions.live) await publishActivity(tx, request, access, main, app.now());
        }
      });
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  /**
   * AP-REBUILD-01B: goes on reading a PDF (the next pages, or the study content once every page is read) and returns how
   * far it is. The page repeats it until the reading is finished; repeating it afterwards changes nothing.
   */
  app.post<{ Params: Params }>(
    '/courses/:id/activities/:activityId/document/reading',
    {
      ...authenticatedWrite,
      config: perPerson(DOCUMENT_READING_RATE_LIMIT, 'document-reading'),
      schema: { params: courseActivityParamsSchema, response: { 200: documentReadingSchema } },
    },
    async (request) => {
      const { access, pointer } = await staffDocument(request, request.params, 'content.edit');
      const reading = reader ? await advanceReading(reader, request, access, pointer.documentId, config.documents.uploadTimeoutMs) : await findReading(db, pointer.documentId);
      if (!reading) throw new ApiProblem(404, 'NOT_FOUND', 'This document is not being read.');
      return presentReading(reading);
    },
  );

  // ---- AP-REBUILD-01 publishing without a second person (while content review is off) ----

  /**
   * Opens the published study content for changes: a draft copy, while students keep the published revision. A draft that
   * exists is used as it is; one left "in review" when content review was turned off becomes a draft again.
   */
  app.post<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/draft',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { user } = getAuth(request);
      await db.transaction(async (tx) => {
        await findActivity(tx, access, activity.id, true);
        const { working, live } = await packRevisions(tx, activity.id, true);
        if (working?.status === 'draft') return;
        const before = working ? { revision: working.revision, status: working.status } : null;
        let draft: Pick<StudyPackRow, 'revision'>;
        if (working?.status === 'submitted') {
          if (await contentReviewRequired(tx)) throw waitingForReview();
          await tx.update(studyPacks).set({ status: 'draft', updatedAt: app.now() }).where(eq(studyPacks.id, working.id));
          draft = working;
        } else {
          if (!live?.pack) throw notAvailable();
          if (working) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: app.now() }).where(eq(studyPacks.id, working.id));
          draft = await draftFromLive(tx, live, user.id);
        }
        await recordAudit(tx, request, { action: 'study_pack.draft_opened', entityType: 'activity', entityId: activity.id, before, after: { revision: draft.revision, status: 'draft', liveRevision: live?.revision ?? null } });
      });
      return staffView(request, access, activity.id, pointer.documentId);
    },
  );

  /** Publishes the working study content, and its document when students cannot open that yet. */
  app.post<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/publish',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      await db.transaction(async (tx) => {
        if (await contentReviewRequired(tx)) throw reviewRequired();
        const current = await findActivity(tx, access, activity.id, true);
        if (!current.studyMain) throw notMainDocument();
        const { working, live } = await packRevisions(tx, activity.id, true);
        if (!working?.pack) throw new ApiProblem(409, 'INVALID_REVIEW_STATE', 'There is no study content waiting to be published.');
        await publishStudyContent(tx, request, access, current, { working, live }, app.now());
      });
      return staffView(request, access, activity.id, pointer.documentId);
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

  // ---- AP-STUDY-07B course-team terms and questions (drafts only, through the usual review) ----

  /**
   * Changes the current draft with `change` (a pure function of the pack): only a draft, only the revision the editor
   * loaded (when given), within the size cap. Audited as `study_pack.edited` with ids and counts, never text.
   */
  async function changeDraft(request: FastifyRequest, access: CourseAccess, activityId: string, revision: number | undefined, change: (pack: StudyPack) => { pack: StudyPack; audit: Record<string, unknown> }) {
    await db.transaction(async (tx) => {
      await findActivity(tx, access, activityId, true);
      const { working } = await packRevisions(tx, activityId, true);
      if (!working || working.status !== 'draft' || !working.pack) throw new ApiProblem(409, 'STUDY_PACK_NOT_EDITABLE', 'Only a draft study pack can be edited.');
      if (revision !== undefined && working.revision !== revision) throw new ApiProblem(409, 'STUDY_PACK_STALE', 'The study pack changed since it was loaded. Reload and try again.');
      let result: { pack: StudyPack; audit: Record<string, unknown> };
      try {
        result = change(working.pack);
      } catch (error) {
        if (error instanceof TeamItemError) throw new ApiProblem(422, 'STUDY_PACK_EDIT_INVALID', error.message);
        throw error;
      }
      const bytes = Buffer.byteLength(JSON.stringify(result.pack));
      if (bytes > PACK_LIMITS.maxBytes) throw new ApiProblem(422, 'STUDY_PACK_TOO_LARGE', 'The study pack would be larger than 2 MB.');
      await tx.update(studyPacks).set({ pack: result.pack, packBytes: bytes, updatedAt: new Date() }).where(eq(studyPacks.id, working.id));
      await recordAudit(tx, request, { action: 'study_pack.edited', entityType: 'activity', entityId: activityId, before: null, after: { revision: working.revision, ...result.audit } });
    });
  }

  /** The source of a page (or slide) of the document a team item names; null without a page. */
  async function pageSource(documentId: string, page: number | undefined): Promise<SourceRef | null> {
    if (page === undefined) return null;
    const labels = [`Page ${page}`, `Slide ${page}`];
    const result = await db.execute<{ index: number; label: string }>(
      sql`SELECT (segment->>'index')::int AS index, segment->>'label' AS label FROM ${courseDocuments} LEFT JOIN ${documentExtractions} ON ${documentExtractions.documentId} = ${courseDocuments.id}, jsonb_array_elements(coalesce(${documentExtractions.segments}, ${courseDocuments.segments})) AS segment WHERE ${courseDocuments.id} = ${documentId} AND segment->>'label' IN (${labels[0]}, ${labels[1]}) LIMIT 1`,
    );
    const [row] = result.rows;
    if (!row) throw new ApiProblem(422, 'STUDY_PACK_EDIT_INVALID', `The document has no page ${page}.`);
    return { segmentIndex: Number(row.index), label: row.label, page };
  }

  app.post<{ Params: Params; Body: { revision: number; moduleId: string; term: string; definition: string; page?: number } }>(
    '/courses/:id/activities/:activityId/study-pack/terms',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, body: studyPackTeamTermSchema, response: { 201: studyPackStaffViewSchema } } },
    async (request, reply) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { revision, moduleId, term, definition, page } = request.body;
      const source = await pageSource(pointer.documentId, page);
      await changeDraft(request, access, activity.id, revision, (pack) => {
        const added = addTeamTerm(pack, { moduleId, term, definition, source });
        return { pack: added.pack, audit: { added: { kind: 'term', id: added.id, moduleId } } };
      });
      return reply.code(201).send(await staffView(request, access, activity.id, pointer.documentId));
    },
  );

  app.post<{ Params: Params; Body: { revision: number; target: string; prompt: string; options: string[]; correct: number; explanations?: Array<string | null>; page?: number } }>(
    '/courses/:id/activities/:activityId/study-pack/questions',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, body: studyPackTeamQuestionSchema, response: { 201: studyPackStaffViewSchema } } },
    async (request, reply) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { revision, target, prompt, options, correct, explanations, page } = request.body;
      const source = await pageSource(pointer.documentId, page);
      await changeDraft(request, access, activity.id, revision, (pack) => {
        const added = addTeamQuestions(pack, target, [{ prompt, options, correct, ...(explanations ? { explanations } : {}), source }]);
        return { pack: added.pack, audit: { added: { kind: 'question', id: added.ids[0], target } } };
      });
      return reply.code(201).send(await staffView(request, access, activity.id, pointer.documentId));
    },
  );

  /**
   * AP-STUDY-07B: course-team questions from Aiken or CSV text (the AP-QUIZ-02 parsers), into a module or the mock-exam
   * bank. `preview` changes nothing; `apply` is all-or-nothing, like quiz imports.
   */
  app.post<{ Params: Params; Body: { mode: 'preview' | 'apply'; format: 'aiken' | 'csv'; text: string; target: string; revision?: number } }>(
    '/courses/:id/activities/:activityId/study-pack/questions/import',
    {
      ...authenticatedWrite,
      bodyLimit: 3 * IMPORT_LIMITS.bytes,
      schema: { params: courseActivityParamsSchema, body: studyPackQuestionImportSchema, response: { 200: questionTextImportResultSchema } },
    },
    async (request) => {
      const { access, activity } = await staffDocument(request, request.params, 'content.edit');
      const { mode, format, text, target, revision } = request.body;
      if (Buffer.byteLength(text, 'utf8') > IMPORT_LIMITS.bytes) throw new ApiProblem(413, 'PAYLOAD_TOO_LARGE', `The file exceeds the ${IMPORT_LIMITS.bytes / (1024 * 1024)} MB import limit.`);
      const parsed = format === 'aiken' ? parseAiken(text) : parseQuestionCsv(text);
      if (parsed.questions.length > IMPORT_LIMITS.questions) throw new ApiProblem(422, 'QUESTION_IMPORT_TOO_MANY', `A file can have at most ${IMPORT_LIMITS.questions} questions.`);
      // A study pack question has four different options and one correct answer.
      const questions = parsed.questions.map((question) => {
        const extra = packImportErrors(question);
        return extra.length ? { ...question, errors: [...question.errors, ...extra], input: null } : question;
      });
      const valid = questions.filter((question) => question.input !== null);
      const { working } = await packRevisions(db, activity.id);
      if (!working || working.status !== 'draft' || !working.pack) throw new ApiProblem(409, 'STUDY_PACK_NOT_EDITABLE', 'Only a draft study pack can be edited.');
      const module = target === EXAM_TARGET ? null : working.pack.modules.find((entry) => entry.id === target);
      if (target !== EXAM_TARGET && !module) throw new ApiProblem(422, 'STUDY_PACK_EDIT_INVALID', `Unknown module "${target}".`);
      const existing = module ? module.questions.length : (working.pack.examBank?.length ?? 0);
      const result = (applied: boolean) => ({
        mode,
        format,
        questions: questions.map(({ line, type, prompt, points, options, errors }) => ({ line, type, prompt, points, options, errors })),
        fileErrors: parsed.fileErrors,
        summary: { total: questions.length, valid: valid.length, withErrors: questions.length - valid.length },
        existingQuestions: existing,
        questionLimit: IMPORT_LIMITS.questions,
        applied,
      });
      if (mode === 'preview') return result(false);
      if (revision === undefined) throw new ApiProblem(400, 'VALIDATION_ERROR', 'revision is required to apply an import.');
      if (parsed.fileErrors.length || !questions.length || valid.length !== questions.length) {
        throw new ApiProblem(422, 'QUESTION_IMPORT_HAS_ERRORS', 'The file has errors; nothing was imported. Fix every error shown in the preview and try again.');
      }
      await changeDraft(request, access, activity.id, revision, (pack) => {
        const added = addTeamQuestions(pack, target, valid.map(importedInput));
        return { pack: added.pack, audit: { imported: { source: format, target, questions: added.ids.length } } };
      });
      return result(true);
    },
  );

  app.post<{ Params: Params & { itemId: string }; Body: { revision: number; target: string } }>(
    '/courses/:id/activities/:activityId/study-pack/unplaced/:itemId/move',
    { ...authenticatedWrite, schema: { params: studyPackUnplacedParamsSchema, body: studyPackUnplacedMoveSchema, response: { 200: studyPackStaffViewSchema } } },
    async (request) => {
      const { access, activity, pointer } = await staffDocument(request, request.params, 'content.edit');
      const { revision, target } = request.body;
      await changeDraft(request, access, activity.id, revision, (pack) => ({ pack: moveUnplaced(pack, request.params.itemId, target), audit: { moved: { id: request.params.itemId, target } } }));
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
      const { access, row, pack } = await readablePack(request, request.params, version);
      const outline = studentOutline(pack);
      // Students take the course's mock exam; a preview of a draft shows its own.
      const mockExam = version === 'approved' ? courseMockExam(await examPacks(access, row, pack)) : { ...outline.mockExam, modules: outline.mockExam.questionCount ? [pack.modules[0]!.title] : [] };
      return { activityId: request.params.activityId, version, revision: row.revision, ...outline, mockExam };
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

  /** Every pack of the course the caller may open, in course order: what the course's mock exam draws on. */
  async function examPacks(access: CourseAccess, row: StudyPackRow, pack: StudyPack): Promise<ExamPack[]> {
    const packs = await readableCoursePacks(db, access, { studentView: !canInCourse(access, 'content.viewUnapproved'), locked: await lockedSectionsFor(db, access) });
    return packs.some((entry) => entry.packId === row.id) ? packs : [{ packId: row.id, activityId: row.activityId, pack }, ...packs];
  }

  /** The approved pack the caller may read, and the section ids they can read in it. */
  async function readerContext(request: FastifyRequest, params: Params) {
    const { access, row, pack } = await readablePack(request, params, 'approved');
    return { access, row, pack, sections: visibleSectionIds(pack), userId: getAuth(request).user.id };
  }
  const requireSection = (sections: string[], sectionId: string) => {
    if (!sections.includes(sectionId)) throw notFound('Section');
  };

  /** The best finished practice of the document (all pack revisions): the mastery rule's second half. */
  async function bestPracticeScores(userId: string, activityId: string) {
    const [row] = await db
      .select({ best: sql<number | null>`max(${studyPackAttempts.percent})::int` })
      .from(studyPackAttempts)
      .where(and(eq(studyPackAttempts.userId, userId), eq(studyPackAttempts.activityId, activityId), eq(studyPackAttempts.kind, 'practice'), isNotNull(studyPackAttempts.finishedAt)));
    return new Map(row && row.best !== null ? [[DOCUMENT_MODULE, row.best]] : []);
  }

  async function progressView(userId: string, activityId: string, revision: number, pack: StudyPack) {
    const sections = visibleSectionIds(pack);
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
    const best = await bestPracticeScores(userId, activityId);
    return {
      revision,
      // Only sections of the current pack, in reading order.
      readSectionIds: sections.filter((id) => read.has(id)),
      lastSectionId: progress?.lastSectionId && known.has(progress.lastSectionId) ? progress.lastSectionId : null,
      noteSectionIds: sections.filter((id) => noted.has(id)),
      // AP-STUDY-03: mastery = every section read and a practice test score of at least 80 %.
      modules: practiceIndex(pack).modules.map((module) => ({
        moduleId: module.id,
        state: moduleState(module.sections, read, best.get(module.id) ?? null),
        readCount: module.sections.filter((id) => read.has(id)).length,
        sectionCount: module.sections.length,
        bestPracticePercent: best.get(module.id) ?? null,
      })),
    };
  }

  /** Upserts the caller's progress row: the resume position and, optionally, one section marked read or unread. */
  async function saveProgress(userId: string, activityId: string, sectionId: string, sections: string[], read?: boolean) {
    await db.transaction(async (tx) => {
      // AP-STUDY-04 fix: create the row first, then lock it, so concurrent first writes (the reader saving its position
      // while a section is marked read) are serialized instead of one overwriting the other's read sections.
      await tx.insert(studyPackProgress).values({ userId, activityId, readSections: [], lastSectionId: null }).onConflictDoNothing();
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
        .update(studyPackProgress)
        .set({ readSections, lastSectionId: sectionId, updatedAt: new Date() })
        .where(and(eq(studyPackProgress.userId, userId), eq(studyPackProgress.activityId, activityId)));
    });
  }

  app.get<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/student/me',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: studyPackProgressWithModulesSchema } } },
    async (request) => {
      const { row, pack, userId } = await readerContext(request, request.params);
      return progressView(userId, row.activityId, row.revision, pack);
    },
  );

  app.put<{ Params: Params & { sectionId: string }; Body: { read: boolean } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/sections/:sectionId',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_READER_RATE_LIMIT, 'study-pack-progress'),
      schema: { params: studyPackSectionParamsSchema, body: studyPackReadSchema, response: { 200: studyPackProgressWithModulesSchema } },
    },
    async (request) => {
      const { row, pack, sections, userId } = await readerContext(request, request.params);
      requireSection(sections, request.params.sectionId);
      await saveProgress(userId, row.activityId, request.params.sectionId, sections, request.body.read);
      return progressView(userId, row.activityId, row.revision, pack);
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

  // ---- AP-STUDY-03 flashcards (Leitner boxes), practice tests and the mock exam: ungraded, the caller's own only ----

  const presentCard = (row: typeof studyPackCardStates.$inferSelect) => ({
    cardId: row.cardId,
    box: row.box,
    dueAt: row.dueAt.toISOString(),
    wrongCount: row.wrongCount,
    lastResult: row.lastResult,
    reviewedAt: row.reviewedAt.toISOString(),
  });

  app.get<{ Params: Params; Querystring: { moduleId: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/flashcards',
    { ...authenticated, schema: { params: courseActivityParamsSchema, querystring: studyPackNoteListQuerySchema, response: { 200: studyPackCardStateListSchema } } },
    async (request) => {
      const { row, pack, userId } = await readerContext(request, request.params);
      const index = practiceIndex(pack);
      const cards = [...index.cards].filter(([, moduleId]) => moduleId === request.query.moduleId).map(([cardId]) => cardId);
      if (!index.modules.some((module) => module.id === request.query.moduleId)) throw notFound('Module');
      const rows = cards.length
        ? await db
            .select()
            .from(studyPackCardStates)
            .where(and(eq(studyPackCardStates.userId, userId), eq(studyPackCardStates.activityId, row.activityId), inArray(studyPackCardStates.cardId, cards)))
        : [];
      // AP-STUDY-04 "My mistakes" also holds cards whose term was answered wrong in a practice test or mock exam (answers
      // count once final: in a finished attempt, or as soon as they are given with feedback).
      const attempts = await db
        .select({ answers: studyPackAttempts.answers, finishedAt: studyPackAttempts.finishedAt, updatedAt: studyPackAttempts.updatedAt })
        .from(studyPackAttempts)
        .where(and(eq(studyPackAttempts.userId, userId), eq(studyPackAttempts.activityId, row.activityId), or(isNotNull(studyPackAttempts.finishedAt), eq(studyPackAttempts.mode, 'practice'))));
      const answered = attempts.flatMap((attempt) =>
        Object.entries(attempt.answers).flatMap(([questionId, answer]) => (answer.choice === null ? [] : [{ questionId, choice: answer.choice, at: attempt.finishedAt ?? attempt.updatedAt }])),
      );
      const reviewed = new Map(rows.map((state) => [state.cardId, { reviewedAt: state.reviewedAt, lastResult: state.lastResult }]));
      const moduleCards = new Set(cards);
      const practiceMistakeCardIds = practiceMistakeCards(index, answered, reviewed).filter((cardId) => moduleCards.has(cardId));
      // Cards never reviewed have no state: they are due now, in box 1.
      return { now: new Date().toISOString(), items: rows.map(presentCard), practiceMistakeCardIds };
    },
  );

  app.put<{ Params: Params & { cardId: string }; Body: { known: boolean } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/flashcards/:cardId',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_READER_RATE_LIMIT, 'study-pack-cards'),
      schema: { params: studyPackCardParamsSchema, body: studyPackCardReviewSchema, response: { 200: studyPackCardStateSchema } },
    },
    async (request) => {
      const { row, pack, userId } = await readerContext(request, request.params);
      if (!practiceIndex(pack).cards.has(request.params.cardId)) throw notFound('Flashcard');
      const saved = await db.transaction(async (tx) => {
        const key = and(eq(studyPackCardStates.userId, userId), eq(studyPackCardStates.activityId, row.activityId), eq(studyPackCardStates.cardId, request.params.cardId));
        const [current] = await tx.select().from(studyPackCardStates).where(key).for('update');
        const next = reviewCard(current ?? null, request.body.known, new Date());
        const [result] = await tx
          .insert(studyPackCardStates)
          .values({ userId, activityId: row.activityId, cardId: request.params.cardId, ...next })
          .onConflictDoUpdate({ target: [studyPackCardStates.userId, studyPackCardStates.activityId, studyPackCardStates.cardId], set: next })
          .returning();
        return result!;
      });
      return presentCard(saved);
    },
  );

  // ---- AP-STUDY-07B the course home's "Waiting for review": study packs submitted for review ----

  app.get<{ Params: { id: string } }>(
    '/courses/:id/study-packs/in-review',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: studyPackInReviewSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'content.review')) throw forbidden();
      const rows = await db
        .select({ activityId: activities.id, title: activities.title, sectionId: sections.id, sectionTitle: sections.title, revision: studyPacks.revision, submittedAt: studyPacks.submittedAt })
        .from(studyPacks)
        .innerJoin(activities, eq(activities.id, studyPacks.activityId))
        .innerJoin(sections, eq(sections.id, activities.sectionId))
        .where(and(eq(sections.courseId, access.course.id), eq(studyPacks.status, 'submitted')))
        .orderBy(asc(sections.position), asc(activities.position), asc(activities.id));
      return { items: rows.map((row) => ({ ...row, submittedAt: iso(row.submittedAt) })) };
    },
  );

  // ---- AP-STUDY-04 the caller's own summary of the course's approved study packs, in course order ----

  app.get<{ Params: { id: string }; Querystring: { activityId?: string; view?: 'student' } }>(
    '/courses/:id/study-packs/me',
    { ...authenticated, schema: { params: courseIdParamsSchema, querystring: studyPackCourseSummaryQuerySchema, response: { 200: studyPackCourseSummarySchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      const packs = await readableCoursePacks(db, access, {
        // AP-REBUILD-01 C1: `view=student` numbers a staff preview's modules as students see them.
        studentView: request.query.view === 'student' || !canInCourse(access, 'content.viewUnapproved'),
        locked: await lockedSectionsFor(db, access),
        activityId: request.query.activityId,
      });
      return { items: (await packSummaries(db, getAuth(request).user.id, packs, new Date())).map((entry) => entry.summary) };
    },
  );

  // ---- AP-STUDY-04 the course team's insights per module (aggregates of active students only) ----

  app.get<{ Params: Params }>(
    '/courses/:id/activities/:activityId/study-pack/insights',
    { ...authenticated, schema: { params: courseActivityParamsSchema, response: { 200: studyPackInsightsSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      // Teaching staff and administrators (the student progress permission); never the design team or students.
      if (!canInCourse(access, 'progress.viewAll')) throw forbidden();
      const { row, pack } = await readablePack(request, request.params, 'approved');
      const students = await db
        .select({ userId: enrollments.userId })
        .from(enrollments)
        .where(and(eq(enrollments.courseId, access.course.id), eq(enrollments.role, 'student'), eq(enrollments.status, 'active')));
      const progress = await db.select({ userId: studyPackProgress.userId, readSections: studyPackProgress.readSections }).from(studyPackProgress).where(eq(studyPackProgress.activityId, row.activityId));
      const attempts = await db
        .select({
          userId: studyPackAttempts.userId,
          kind: studyPackAttempts.kind,
          mode: studyPackAttempts.mode,
          moduleId: studyPackAttempts.moduleId,
          percent: studyPackAttempts.percent,
          finishedAt: studyPackAttempts.finishedAt,
          answers: studyPackAttempts.answers,
        })
        .from(studyPackAttempts)
        .where(eq(studyPackAttempts.activityId, row.activityId));
      const cards = await db
        .selectDistinct({ userId: studyPackCardStates.userId, cardId: studyPackCardStates.cardId })
        .from(studyPackCardStates)
        .where(eq(studyPackCardStates.activityId, row.activityId));
      return {
        activityId: row.activityId,
        revision: row.revision,
        language: pack.language,
        ...moduleInsights(practiceIndex(pack), {
          students: new Set(students.map((entry) => entry.userId)),
          progress,
          attempts: attempts.map((attempt) => ({ ...attempt, moduleId: attempt.moduleId && DOCUMENT_MODULE, kind: attempt.kind as 'practice' | 'mock', mode: attempt.mode as 'exam' | 'practice', finished: attempt.finishedAt !== null })),
          cards,
        }),
      };
    },
  );

  type AttemptRow = typeof studyPackAttempts.$inferSelect;
  type Lookup = Map<string, AskedQuestion>;
  /** Every question of a pack revision by id (an attempt keeps its questions even if staff exclude one later). */
  const questionLookup = (pack: StudyPack, activityId: string): Lookup =>
    new Map<string, AskedQuestion>([
      ...pack.modules.flatMap((module) => module.questions.map((question) => [question.id, { question, moduleId: DOCUMENT_MODULE, activityId }] as const)),
      // AP-STUDY-07B: the mock-exam bank's questions.
      ...(pack.examBank ?? []).map((question) => [question.id, { question, moduleId: EXAM_BANK_MODULE, activityId }] as const),
    ]);

  /**
   * The revisions an attempt's questions come from: its own, and for the course's mock exam those of the other modules.
   * `questionIds` narrows it to what is needed.
   */
  async function sourceOf(attempt: AttemptRow, questionIds = attempt.questionIds): Promise<{ revision: number; lookup: Lookup }> {
    const packIds = new Set([attempt.packId, ...questionIds.flatMap((id) => packOfQuestion(id) ?? [])]);
    const rows = await db.select({ id: studyPacks.id, activityId: studyPacks.activityId, revision: studyPacks.revision, pack: studyPacks.pack }).from(studyPacks).where(inArray(studyPacks.id, [...packIds]));
    const own = rows.find((row) => row.id === attempt.packId);
    if (!own?.pack) throw notFound('Attempt');
    const lookup: Lookup = new Map();
    for (const row of rows) {
      if (!row.pack) continue;
      for (const [id, entry] of questionLookup(row.pack, row.activityId)) {
        if (row.id === attempt.packId) lookup.set(id, entry);
        else lookup.set(foreignQuestionId(row.id, id), { ...entry, question: { ...entry.question, id: foreignQuestionId(row.id, id) } });
      }
    }
    return { revision: own.revision, lookup };
  }

  /** The names of the course modules the documents belong to. */
  async function moduleTitles(activityIds: string[]): Promise<Map<string, string>> {
    if (!activityIds.length) return new Map();
    const rows = await db.select({ id: activities.id, title: sections.title }).from(activities).innerJoin(sections, eq(sections.id, activities.sectionId)).where(inArray(activities.id, activityIds));
    return new Map(rows.map((row) => [row.id, row.title]));
  }

  /** An attempt as its owner sees it: feedback only for answers already revealed (practice) or once finished. */
  async function presentAttempt(attempt: AttemptRow) {
    const { revision, lookup } = await sourceOf(attempt);
    const finished = attempt.finishedAt !== null;
    const reveal = (questionId: string) => finished || (attempt.mode === 'practice' && attempt.answers[questionId]?.choice != null);
    const feedbackFor = (questionId: string) => {
      const entry = lookup.get(questionId);
      if (!entry || !reveal(questionId)) return null;
      const choice = attempt.answers[questionId]?.choice ?? null;
      return { questionId, correct: choice === entry.question.correct, correctIndex: entry.question.correct, explanations: entry.question.explanations };
    };
    const score = finished ? scoreAttempt(attempt.questionIds, attempt.answers, (id) => lookup.get(id)) : null;
    const titles = await moduleTitles([...new Set([...lookup.values()].map((entry) => entry.activityId))]);
    return {
      ...summarizeAttempt(attempt, revision),
      now: new Date().toISOString(),
      questions: attempt.questionIds.flatMap((id) => {
        const entry = lookup.get(id);
        return entry ? [{ ...studentQuestion(entry.question), moduleId: entry.moduleId, activityId: entry.activityId, moduleTitle: titles.get(entry.activityId) ?? '' }] : [];
      }),
      answers: attempt.questionIds.map((questionId) => ({
        questionId,
        choice: attempt.answers[questionId]?.choice ?? null,
        flagged: attempt.answers[questionId]?.flagged ?? false,
        feedback: feedbackFor(questionId),
      })),
      result: score
        ? {
            correctCount: score.correctCount,
            total: score.total,
            percent: score.percent,
            passed: attempt.passed,
            modules: score.modules.map((module) => ({ ...module, title: module.activityId ? (titles.get(module.activityId) ?? '') : '' })),
          }
        : null,
    };
  }

  function summarizeAttempt(attempt: AttemptRow, revision: number) {
    return {
      id: attempt.id,
      activityId: attempt.activityId,
      kind: attempt.kind,
      mode: attempt.mode,
      testId: attempt.testId,
      moduleId: attempt.moduleId,
      revision,
      status: attempt.finishedAt ? ('finished' as const) : ('in_progress' as const),
      startedAt: attempt.startedAt.toISOString(),
      deadlineAt: attempt.deadlineAt?.toISOString() ?? null,
      finishedAt: attempt.finishedAt?.toISOString() ?? null,
      timedOut: attempt.timedOut,
      timeLimitMinutes: attempt.timeLimitMinutes,
      passPercent: attempt.passPercent,
      total: attempt.total,
      answered: Object.values(attempt.answers).filter((answer) => answer.choice !== null).length,
      percent: attempt.percent,
      passed: attempt.passed,
    };
  }

  type Writer = Parameters<Parameters<typeof db.transaction>[0]>[0];
  /** Scores and closes an attempt (unanswered questions count as wrong). */
  async function finishAttempt(tx: Writer, attempt: AttemptRow, timedOut: boolean) {
    const { lookup } = await sourceOf(attempt);
    const score = scoreAttempt(attempt.questionIds, attempt.answers, (id) => lookup.get(id));
    const [finished] = await tx
      .update(studyPackAttempts)
      .set({
        finishedAt: new Date(),
        timedOut,
        correctCount: score.correctCount,
        percent: score.percent,
        passed: attempt.kind === 'mock' ? score.percent >= (attempt.passPercent ?? 0) : null,
        updatedAt: new Date(),
      })
      .where(eq(studyPackAttempts.id, attempt.id))
      .returning();
    return finished!;
  }

  const timeIsUp = (attempt: AttemptRow) => attempt.finishedAt === null && attempt.deadlineAt !== null && Date.now() > attempt.deadlineAt.getTime() + DEADLINE_GRACE_MS;

  /** The course's documents: a mock exam started from any of them is the course's. */
  const courseActivities = (courseId: string) =>
    db.select({ id: activities.id }).from(activities).innerJoin(sections, eq(sections.id, activities.sectionId)).where(eq(sections.courseId, courseId));
  /** Attempts reached from a document: its own practices, and the course's mock exams. */
  const attemptsFrom = (access: CourseAccess, activityId: string) =>
    or(eq(studyPackAttempts.activityId, activityId), and(eq(studyPackAttempts.kind, 'mock'), inArray(studyPackAttempts.activityId, courseActivities(access.course.id))));

  /** The caller's own attempt, locked; a timed-out exam is finished on the way. */
  async function ownAttempt(tx: Writer, access: CourseAccess, activityId: string, attemptId: string) {
    const [attempt] = await tx
      .select()
      .from(studyPackAttempts)
      .where(and(eq(studyPackAttempts.id, attemptId), eq(studyPackAttempts.userId, access.userId), attemptsFrom(access, activityId)))
      .for('update');
    if (!attempt) throw notFound('Attempt');
    return timeIsUp(attempt) ? finishAttempt(tx, attempt, true) : attempt;
  }

  /** Whether the reader's last final answer to each question of this pack revision was right. */
  async function lastAnswers(userId: string, row: StudyPackRow) {
    const attempts = await db
      .select({ answers: studyPackAttempts.answers })
      .from(studyPackAttempts)
      .where(
        and(
          eq(studyPackAttempts.userId, userId),
          eq(studyPackAttempts.activityId, row.activityId),
          eq(studyPackAttempts.packId, row.id),
          or(eq(studyPackAttempts.mode, 'practice'), isNotNull(studyPackAttempts.finishedAt)),
        ),
      )
      .orderBy(asc(studyPackAttempts.startedAt));
    const lookup = questionLookup(row.pack!, row.activityId);
    const last = new Map<string, boolean>();
    for (const attempt of attempts) {
      for (const [questionId, answer] of Object.entries(attempt.answers)) {
        const entry = lookup.get(questionId);
        if (entry && answer.choice !== null) last.set(questionId, answer.choice === entry.question.correct);
      }
    }
    return last;
  }

  app.post<{ Params: Params; Body: { kind: 'practice' | 'mock'; testId?: string; moduleId?: string; mode?: 'exam' | 'practice'; restart?: boolean } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/attempts',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_ATTEMPT_START_RATE_LIMIT, 'study-pack-attempt-start'),
      schema: { params: courseActivityParamsSchema, body: studyPackAttemptStartSchema, response: { 200: studyPackAttemptSchema, 201: studyPackAttemptSchema } },
    },
    async (request, reply) => {
      const { access, row, pack, userId } = await readerContext(request, request.params);
      const { kind, restart = false } = request.body;
      const index = practiceIndex(pack);
      let questionIds: string[];
      let mode: 'exam' | 'practice';
      let testId: string | null = null;
      let moduleId: string | null = null;
      let exam: ReturnType<typeof courseMockExam> | null = null;
      if (kind === 'practice') {
        mode = 'practice';
        const test = request.body.testId ? index.tests.get(request.body.testId) : undefined;
        if (test) {
          ({ questionIds, moduleId } = test);
          testId = request.body.testId!;
        } else {
          // AP-REBUILD-01 C1: a practice of the whole module, up to 10 of its questions.
          if (request.body.testId || !request.body.moduleId) throw notFound('Practice test');
          moduleId = request.body.moduleId;
          testId = modulePracticeId(moduleId);
          const questions = [...index.questions.values()].filter((entry) => entry.moduleId === moduleId).map((entry) => entry.question);
          if (!questions.length) throw notFound('Module practice');
          questionIds = selectModuleQuestions(questions, await lastAnswers(userId, row), Math.random);
        }
      } else {
        if (!request.body.mode) throw new ApiProblem(422, 'MODE_REQUIRED', 'Choose exam mode or practice mode for the mock exam.');
        mode = request.body.mode;
        // AP-REBUILD-01 C1: the course's mock exam draws on every module the reader can open.
        const packs = await examPacks(access, row, pack);
        exam = courseMockExam(packs);
        if (!exam.questionCount) throw new ApiProblem(409, 'NO_QUESTIONS', 'This course has no questions for a mock exam.');
        questionIds = selectMockQuestions(examBank(packs, row.id), exam.questionCount, Math.random);
      }
      const result = await db.transaction(async (tx) => {
        // A module's practice also continues (or closes) a practice test of it left open; a mock exam, one left open from
        // any document of the course.
        const same = kind === 'mock' || !request.body.testId ? undefined : eq(studyPackAttempts.testId, testId!);
        const unfinished = await tx
          .select()
          .from(studyPackAttempts)
          .where(
            and(
              eq(studyPackAttempts.userId, userId),
              attemptsFrom(access, row.activityId),
              eq(studyPackAttempts.kind, kind),
              eq(studyPackAttempts.mode, mode),
              same,
              isNull(studyPackAttempts.finishedAt),
            ),
          )
          .orderBy(desc(studyPackAttempts.startedAt))
          .for('update');
        for (const open of unfinished) {
          // An unfinished attempt is resumed, unless the reader starts over or its time ran out.
          const expired = timeIsUp(open);
          if (!restart && !expired) return { status: 200, attempt: open };
          await finishAttempt(tx, open, expired);
        }
        const now = new Date();
        const timeLimit = exam && mode === 'exam' ? exam.timeLimitMinutes : null;
        const [created] = await tx
          .insert(studyPackAttempts)
          .values({
            userId,
            activityId: row.activityId,
            packId: row.id,
            kind,
            mode,
            testId,
            moduleId,
            questionIds,
            answers: {},
            timeLimitMinutes: timeLimit,
            passPercent: exam?.passPercent ?? null,
            startedAt: now,
            deadlineAt: timeLimit ? new Date(now.getTime() + timeLimit * 60_000) : null,
            total: questionIds.length,
          })
          .returning();
        return { status: 201, attempt: created! };
      });
      return reply.code(result.status).send(await presentAttempt(result.attempt));
    },
  );

  app.get<{ Params: Params; Querystring: { kind?: 'practice' | 'mock' } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/attempts',
    { ...authenticated, schema: { params: courseActivityParamsSchema, querystring: studyPackAttemptListQuerySchema, response: { 200: studyPackAttemptSummaryListSchema } } },
    async (request) => {
      const { access, row, userId } = await readerContext(request, request.params);
      const rows = await db
        .select({ attempt: studyPackAttempts, revision: studyPacks.revision })
        .from(studyPackAttempts)
        .innerJoin(studyPacks, eq(studyPacks.id, studyPackAttempts.packId))
        .where(
          and(
            eq(studyPackAttempts.userId, userId),
            attemptsFrom(access, row.activityId),
            request.query.kind ? eq(studyPackAttempts.kind, request.query.kind) : undefined,
          ),
        )
        .orderBy(desc(studyPackAttempts.startedAt))
        .limit(50);
      return { items: rows.map((entry) => summarizeAttempt(entry.attempt, entry.revision)) };
    },
  );

  app.get<{ Params: Params & { attemptId: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/attempts/:attemptId',
    { ...authenticated, schema: { params: studyPackAttemptParamsSchema, response: { 200: studyPackAttemptSchema } } },
    async (request) => {
      const { access, row } = await readerContext(request, request.params);
      return presentAttempt(await db.transaction((tx) => ownAttempt(tx, access, row.activityId, request.params.attemptId)));
    },
  );

  app.put<{ Params: Params & { attemptId: string; questionId: string }; Body: { choice: number | null; flagged?: boolean } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/attempts/:attemptId/answers/:questionId',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_CHECK_RATE_LIMIT, 'study-pack-answers'),
      schema: { params: studyPackAttemptAnswerParamsSchema, body: studyPackAnswerSaveSchema, response: { 200: studyPackAnswerOutcomeSchema } },
    },
    async (request) => {
      const { access, row } = await readerContext(request, request.params);
      const { questionId } = request.params;
      const { choice } = request.body;
      const outcome = await db.transaction(async (tx) => {
        const attempt = await ownAttempt(tx, access, row.activityId, request.params.attemptId);
        if (attempt.finishedAt) throw new ApiProblem(409, 'ATTEMPT_FINISHED', attempt.timedOut ? 'Time is up: the exam was finished.' : 'This attempt is finished.');
        if (!attempt.questionIds.includes(questionId)) throw notFound('Question');
        const current = attempt.answers[questionId];
        const reveals = attempt.mode === 'practice';
        // With feedback, an answer is final once given (the correct option has been shown).
        if (reveals && current?.choice != null) throw new ApiProblem(409, 'ANSWER_LOCKED', 'This question was already answered.');
        if (reveals && choice === null) throw new ApiProblem(422, 'ANSWER_REQUIRED', 'Choose an answer.');
        const saved = { choice, flagged: request.body.flagged ?? current?.flagged ?? false };
        await tx
          .update(studyPackAttempts)
          .set({ answers: { ...attempt.answers, [questionId]: saved }, updatedAt: new Date() })
          .where(eq(studyPackAttempts.id, attempt.id));
        if (!reveals) return { questionId, ...saved, feedback: null };
        const entry = (await sourceOf(attempt, [questionId])).lookup.get(questionId);
        if (!entry) throw notFound('Question');
        return { questionId, ...saved, feedback: { questionId, correct: choice === entry.question.correct, correctIndex: entry.question.correct, explanations: entry.question.explanations } };
      });
      return outcome;
    },
  );

  app.post<{ Params: Params & { attemptId: string } }>(
    '/courses/:id/activities/:activityId/study-pack/student/me/attempts/:attemptId/finish',
    {
      ...authenticatedWrite,
      config: perPerson(STUDY_PACK_CHECK_RATE_LIMIT, 'study-pack-answers'),
      schema: { params: studyPackAttemptParamsSchema, response: { 200: studyPackAttemptSchema } },
    },
    async (request) => {
      const { access, row } = await readerContext(request, request.params);
      const finished = await db.transaction(async (tx) => {
        const attempt = await ownAttempt(tx, access, row.activityId, request.params.attemptId);
        if (attempt.finishedAt) return attempt;
        // The exam page finishes the attempt itself when its timer reaches zero: that still counts as time up.
        const late = attempt.deadlineAt !== null && Date.now() >= attempt.deadlineAt.getTime();
        return finishAttempt(tx, attempt, late);
      });
      return presentAttempt(finished);
    },
  );
};
