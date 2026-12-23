/**
 * AP-TERM-01 "Copy content from another offering": administrators and the target course's design team copy a course's
 * content (another course they can edit) into this one. The preview shows what would be copied; a copy is planned when it
 * starts and then runs in batches of ordinary requests (course-copy/run.ts), resumable at any point, with one audit
 * record (`course.content_copied`) when it completes.
 */
import { and, asc, count, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, COURSE_ROLE_PERMISSIONS, getCourseAccess, type CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { activities, courseCopies, courseRoleEnum, courses, enrollments, sections, terms } from '../db/schema/index.js';
import { getPgError } from '../db/errors.js';
import type { DocumentStorage } from '../documents/storage.js';
import { ApiProblem } from '../http/errors.js';
import { clientAddress } from '../http/client-address.js';
import { activityCount, EMPTY_COUNTS, loadCopyCourse, planSteps, previewCopy, sourceActivities, daysBetween, type CopyCourse } from '../course-copy/preview.js';
import { CopyStorageError, runCopyBatch, type CopyRecord } from '../course-copy/run.js';
import { offeredActivity } from '../scorm/switch.js';
import { courseIdParamsSchema } from './course-schemas.js';
import { courseCopyBatchSchema, courseCopyPreviewQuerySchema, courseCopyPreviewSchema, courseCopySchema, courseCopySourceListSchema, courseCopyStartSchema, courseCopyStateSchema } from './course-copy-schemas.js';

/** Batches per person (each copies at most a few seconds' worth of steps). */
export const COURSE_COPY_BATCH_RATE_LIMIT = { max: 120, timeWindow: 60_000 };
/** At most this many steps per batch request, and no new step after this long. */
export const COURSE_COPY_BATCH_MAX_STEPS = 20;
export const COURSE_COPY_BATCH_BUDGET_MS = 6000;
const SOURCE_LIMIT = 200;

/** Course roles that may edit content: their courses can be copied from. */
const EDITOR_ROLES = courseRoleEnum.enumValues.filter((role) => COURSE_ROLE_PERMISSIONS[role].has('content.edit'));

type Params = { id: string };
type PreviewQuery = { sourceCourseId: string; announcements?: boolean; calendarEvents?: boolean };
type StartBody = { sourceCourseId: string; append?: boolean; announcements?: boolean; calendarEvents?: boolean };

const notFound = () => new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const sourceUnavailable = () => new ApiProblem(422, 'COPY_SOURCE_UNAVAILABLE', 'Choose a course whose content you can edit.');
const storageUnavailable = () => new ApiProblem(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Document storage is temporarily unavailable. Try again later or contact an administrator.');

export type CourseCopyRouteOptions = {
  storage: Pick<DocumentStorage, 'read' | 'put' | 'remove' | 'exists'>;
  /** Tests make batches smaller to exercise resuming. */
  batchMaxSteps?: number;
  batchBudgetMs?: number;
};

export const courseCopyRoutes: FastifyPluginAsync<CourseCopyRouteOptions> = async (app, options) => {
  const { db, config } = app;
  const read = { preValidation: [app.requireAuth] };
  const write = { preValidation: [app.requireAuth, app.requireCsrf] };

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  /** The target: administrators and its design team only (404 when the caller cannot see it). */
  async function copyTarget(request: FastifyRequest<{ Params: Params }>): Promise<{ access: CourseAccess; course: CopyCourse }> {
    const access = await getCourseAccess(db, getAuth(request).user, request.params.id);
    if (!access) throw notFound();
    if (!access.isAdministrator && access.viewerRole !== 'design_team') throw forbidden();
    const course = await loadCopyCourse(db, access.course.id);
    if (!course) throw notFound();
    return { access, course };
  }

  /** The source: another course the caller can edit (422 otherwise, without saying whether it exists). */
  async function copySource(request: FastifyRequest, target: CopyCourse, sourceId: string): Promise<CopyCourse> {
    if (sourceId === target.id) throw new ApiProblem(422, 'COPY_SOURCE_INVALID', 'Choose another course to copy from.');
    const access = await getCourseAccess(db, getAuth(request).user, sourceId);
    if (!access || !canInCourse(access, 'content.edit')) throw sourceUnavailable();
    const course = await loadCopyCourse(db, sourceId);
    if (!course) throw sourceUnavailable();
    return course;
  }

  async function present(copy: CopyRecord) {
    const [source] = await db.select({ id: courses.id, code: courses.code, title: courses.title }).from(courses).where(eq(courses.id, copy.sourceCourseId));
    return {
      id: copy.id,
      status: copy.status as 'running' | 'completed',
      source: source ?? { id: copy.sourceCourseId, code: '', title: '' },
      shiftDays: copy.shiftDays,
      options: { append: copy.append, announcements: copy.includeAnnouncements, calendarEvents: copy.includeCalendarEvents },
      done: copy.nextStep,
      total: copy.plan.length,
      counts: { ...EMPTY_COUNTS, ...copy.counts },
      skipped: copy.skipped,
      createdAt: copy.createdAt.toISOString(),
      completedAt: copy.completedAt ? copy.completedAt.toISOString() : null,
    };
  }

  app.get<{ Params: Params }>(
    '/courses/:id/content-copy/sources',
    { ...read, schema: { params: courseIdParamsSchema, response: { 200: courseCopySourceListSchema } } },
    async (request) => {
      const { access, course } = await copyTarget(request);
      const activityTotal = db
        .select({ courseId: sections.courseId, n: count(activities.id).as('n') })
        .from(sections)
        .leftJoin(activities, and(eq(activities.sectionId, sections.id), offeredActivity()))
        .groupBy(sections.courseId)
        .as('activity_total');
      const sameSubject = course.templateId ? sql<boolean>`${courses.templateId} IS NOT DISTINCT FROM ${course.templateId}::uuid` : sql<boolean>`false`;
      const editable = access.isAdministrator
        ? undefined
        : inArray(
            courses.id,
            db
              .select({ id: enrollments.courseId })
              .from(enrollments)
              .where(and(eq(enrollments.userId, access.userId), eq(enrollments.status, 'active'), inArray(enrollments.role, EDITOR_ROLES))),
          );
      const rows = await db
        .select({
          id: courses.id,
          code: courses.code,
          title: courses.title,
          status: courses.status,
          term: { id: terms.id, code: terms.code, name: terms.name, startsOn: terms.startsOn },
          sameSubject,
          activityCount: sql<number>`coalesce(${activityTotal.n}, 0)::int`,
        })
        .from(courses)
        .innerJoin(terms, eq(terms.id, courses.termId))
        .leftJoin(activityTotal, eq(activityTotal.courseId, courses.id))
        .where(and(ne(courses.id, course.id), editable))
        .orderBy(desc(sameSubject), desc(terms.startsOn), asc(courses.code), asc(courses.id))
        .limit(SOURCE_LIMIT);
      return { items: rows };
    },
  );

  app.get<{ Params: Params; Querystring: PreviewQuery }>(
    '/courses/:id/content-copy/preview',
    { ...read, schema: { params: courseIdParamsSchema, querystring: courseCopyPreviewQuerySchema, response: { 200: courseCopyPreviewSchema } } },
    async (request) => {
      const { course } = await copyTarget(request);
      const source = await copySource(request, course, request.query.sourceCourseId);
      return previewCopy(db, source, course, { announcements: request.query.announcements === true, calendarEvents: request.query.calendarEvents === true }, config.institution.timeZone);
    },
  );

  app.get<{ Params: Params }>(
    '/courses/:id/content-copy',
    { ...read, schema: { params: courseIdParamsSchema, response: { 200: courseCopyStateSchema } } },
    async (request) => {
      const { course } = await copyTarget(request);
      const [latest] = await db.select().from(courseCopies).where(eq(courseCopies.targetCourseId, course.id)).orderBy(desc(courseCopies.createdAt), desc(courseCopies.id)).limit(1);
      return { copy: latest ? await present(latest) : null };
    },
  );

  app.post<{ Params: Params; Body: StartBody }>(
    '/courses/:id/content-copy',
    { ...write, schema: { params: courseIdParamsSchema, body: courseCopyStartSchema, response: { 201: courseCopySchema } } },
    async (request, reply) => {
      const { access, course } = await copyTarget(request);
      if (course.status === 'archived') throw new ApiProblem(409, 'COURSE_ARCHIVED', 'This course is archived: its content can no longer change.');
      const source = await copySource(request, course, request.body.sourceCourseId);
      const options = { announcements: request.body.announcements === true, calendarEvents: request.body.calendarEvents === true };
      const append = request.body.append === true;
      if (!append && (await activityCount(db, course.id)) > 0) {
        throw new ApiProblem(409, 'COPY_APPEND_REQUIRED', 'This course already has content: choose "Add after the existing content" to copy into it.');
      }
      const plan = planSteps(await sourceActivities(db, source.id), options);
      let created: CopyRecord | undefined;
      try {
        [created] = await db
          .insert(courseCopies)
          .values({
            targetCourseId: course.id,
            sourceCourseId: source.id,
            requestedByUserId: access.userId,
            append,
            includeAnnouncements: options.announcements,
            includeCalendarEvents: options.calendarEvents,
            shiftDays: daysBetween(source.term.startsOn, course.term.startsOn),
            plan,
            counts: EMPTY_COUNTS,
          })
          .returning();
      } catch (error) {
        const pg = getPgError(error);
        if (pg?.code === '23505' && pg.constraint === 'course_copies_one_running_idx') throw new ApiProblem(409, 'COPY_IN_PROGRESS', 'A copy into this course is not finished yet: resume it first.');
        throw error;
      }
      return reply.code(201).send(await present(created!));
    },
  );

  app.post<{ Params: Params; Body: { copyId: string } }>(
    '/courses/:id/content-copy/batches',
    {
      ...write,
      config: {
        rateLimit: {
          ...COURSE_COPY_BATCH_RATE_LIMIT,
          hook: 'preHandler',
          keyGenerator: (request: FastifyRequest) => `course-copy-batch:${request.auth?.user.id ?? clientAddress(request)}`,
        },
      },
      schema: { params: courseIdParamsSchema, body: courseCopyBatchSchema, response: { 200: courseCopySchema } },
    },
    async (request) => {
      const { access, course } = await copyTarget(request);
      const [copy] = await db.select().from(courseCopies).where(and(eq(courseCopies.id, request.body.copyId), eq(courseCopies.targetCourseId, course.id)));
      if (!copy) throw new ApiProblem(404, 'NOT_FOUND', 'Content copy not found.');
      if (copy.status !== 'running') return present(copy);
      if (course.status === 'archived') throw new ApiProblem(409, 'COURSE_ARCHIVED', 'This course is archived: its content can no longer change.');
      // The caller must still be able to edit the source.
      await copySource(request, course, copy.sourceCourseId);
      try {
        const after = await runCopyBatch(
          {
            db,
            storage: options.storage,
            timeZone: config.institution.timeZone,
            actorUserId: access.userId,
            audit: (tx, current, counts, skipped) =>
              recordAudit(tx, request, {
                action: 'course.content_copied',
                entityType: 'course',
                entityId: course.id,
                before: null,
                after: {
                  copyId: current.id,
                  sourceCourseId: current.sourceCourseId,
                  shiftDays: current.shiftDays,
                  options: { append: current.append, announcements: current.includeAnnouncements, calendarEvents: current.includeCalendarEvents },
                  counts,
                  skipped: skipped.length,
                },
              }),
            onCleanupFailure: (files) => request.log.error({ courseId: course.id, files }, 'Content copy clean-up could not remove copied files; they stay journaled for storage recovery'),
          },
          copy.id,
          { deadline: Date.now() + (options.batchBudgetMs ?? COURSE_COPY_BATCH_BUDGET_MS), maxSteps: options.batchMaxSteps ?? COURSE_COPY_BATCH_MAX_STEPS },
        );
        return present(after);
      } catch (error) {
        if (error instanceof CopyStorageError) {
          request.log.error({ courseId: course.id, copyId: copy.id, reason: error.message }, 'Content copy batch stopped: document storage failed');
          throw storageUnavailable();
        }
        throw error;
      }
    },
  );
};
