/**
 * AP-PROG-02 the course home, by program type. Everything here is the student's view of the course, whoever asks:
 * approved and visible activities of visible sections, published classes, approved study packs. For a student it follows
 * their own prerequisites and progress; for the course's staff it is a preview without personal progress or locks.
 *
 * - GET /courses/:id/home                                the whole home page in one response.
 * - GET /courses/:id/cheat-sheet                         key points and terms of the approved study packs.
 * - GET /courses/:id/exam-facts                          the exam facts students see (the mock exam's, else the setting).
 * - PUT /courses/:id/exam-facts                          set them for a certification course without a mock exam.
 * - GET /courses/:id/activities/:activityId/position     where an activity stands in the course, with its neighbours.
 */
import { and, asc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { courseProgramType } from '../academics/program-type.js';
import { readAssignment } from '../assignments/model.js';
import { recordAudit } from '../audit.js';
import { canAsCourseRole, canInCourse, getCourseAccess, type CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { sessionViews, type SessionViewer } from '../calendar/sessions.js';
import { cheatSheet, confusedPairs, isFinalTitle, mockExamFacts, tackleAdvice, type ExamFactValues } from '../course-home/exam-prep.js';
import { studyHome } from '../course-home/study.js';
import type { Database } from '../db/client.js';
import { activities, calendarEvents, calendarEventUnits, courseExamFacts, resourceFolders, sections } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { learnerProgress, lockedSectionsFor } from '../progress/model.js';
import { closeExpiredAttempts } from '../quizzes/attempts.js';
import { packSummaries, readableCoursePacks, type CoursePack } from '../study-packs/course-packs.js';
import { offeredActivity } from '../scorm/switch.js';
import { findActivity, studentActivity } from './activities.js';
import { CONTENT_TYPES, courseActivityParamsSchema } from './activity-schemas.js';
import { calendarEventView } from './calendar.js';
import { activityPositionQuerySchema, activityPositionSchema, cheatSheetSchema, courseHomeSchema, examFactsInputSchema, examFactsSchema } from './course-home-schemas.js';
import { courseIdParamsSchema } from './course-schemas.js';
import { activityProgressView, courseProgressView } from './progress.js';

type Reader = Pick<Database, 'select' | 'selectDistinct'>;
type CourseParams = { id: string };
type ActivityParams = { id: string; activityId: string };

const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const notCertification = () => new ApiProblem(409, 'EXAM_FACTS_NOT_AVAILABLE', 'This course belongs to an academic program: it has no exam facts.');
const fromMockExam = () => new ApiProblem(409, 'EXAM_FACTS_FROM_MOCK_EXAM', 'The exam facts come from the settings of the approved mock exam. Change them there.');

/** What students may see of a class: visible units, published links and recordings. Its linked activity is not shown here. */
const studentClasses = (lockedSections: Set<string>): SessionViewer => ({ hiddenUnits: false, unapprovedActivities: false, lockedSections, anyJoinUrl: false, anyRecordings: false });
const studentReadable = and(eq(activities.isVisible, true), isNotNull(activities.approvedConfig), inArray(activities.type, CONTENT_TYPES), offeredActivity());

export const courseHomeRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  // Personal progress: never cached.
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  /** Default deny: 404 unless the caller may see the course (draft courses are invisible to students). */
  async function courseAccess(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw notFound('Course');
    return access;
  }

  /** The approved mock exam's settings, else the course's own setting (certification courses only). */
  async function examFactsOf(reader: Reader, courseId: string, packs: readonly CoursePack[]) {
    const mock = mockExamFacts(packs);
    if (mock) {
      const { activityId, title, modules, ...values } = mock;
      return { ...values, source: 'mock_exam' as const, mockExam: { activityId, title, modules } };
    }
    const [row] = await reader.select().from(courseExamFacts).where(eq(courseExamFacts.courseId, courseId));
    if (!row) return null;
    const { questionCount, timeLimitMinutes, passPercent, answersPerQuestion } = row;
    return { questionCount, timeLimitMinutes, passPercent, answersPerQuestion, source: 'course_setting' as const, mockExam: null };
  }

  const studentPacks = (reader: Reader, access: CourseAccess, locked: ReadonlySet<string>) => readableCoursePacks(reader, access, { studentView: true, locked });

  app.get<{ Params: CourseParams }>(
    '/courses/:id/home',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: courseHomeSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      const courseId = access.course.id;
      const now = app.now();
      const student = canAsCourseRole(access, 'progress.own');
      // AP-022: an expired quiz attempt counts as completed as soon as its student looks.
      if (student) await db.transaction((tx) => closeExpiredAttempts(tx, request, { courseId, userId: access.userId }));
      return db.transaction(async (tx) => {
        const programType = await courseProgramType(tx, courseId);
        const progress = student ? await learnerProgress(tx, courseId, access.userId) : null;
        const mine = new Map(progress?.sections.map((section) => [section.id, section]) ?? []);
        const locked = new Set(progress?.sections.filter((section) => section.locked).map((section) => section.id) ?? []);

        const sectionRows = await tx
          .select({ id: sections.id, title: sections.title, summary: sections.summary, position: sections.position })
          .from(sections)
          .where(and(eq(sections.courseId, courseId), eq(sections.isVisible, true)))
          .orderBy(asc(sections.position), asc(sections.id));
        const readable = (
          await tx
            .select({ activity: activities })
            .from(activities)
            .innerJoin(sections, eq(sections.id, activities.sectionId))
            .where(and(eq(sections.courseId, courseId), eq(sections.isVisible, true), studentReadable))
            .orderBy(asc(sections.position), asc(sections.id), asc(activities.position), asc(activities.id))
        ).map((row) => row.activity);
        const activityRows = readable.filter((row) => !locked.has(row.sectionId));
        const usedFolders = new Set(activityRows.map((row) => row.folderId));
        const folderRows = (
          await tx
            .select({ id: resourceFolders.id, sectionId: resourceFolders.sectionId, title: resourceFolders.title, position: resourceFolders.position })
            .from(resourceFolders)
            .where(eq(resourceFolders.courseId, courseId))
            .orderBy(asc(resourceFolders.position), asc(resourceFolders.id))
        ).filter((folder) => usedFolders.has(folder.id));

        // Published classes only: the next one, and those whose recordings staff linked to a section (their units).
        const viewer = studentClasses(locked);
        const published = and(eq(calendarEvents.courseId, courseId), eq(calendarEvents.status, 'published'), isNotNull(calendarEvents.sessionMode));
        const [next] = await tx.select().from(calendarEvents).where(and(published, gt(calendarEvents.endsAt, now))).orderBy(asc(calendarEvents.startsAt), asc(calendarEvents.id)).limit(1);
        const recorded = await tx
          .select()
          .from(calendarEvents)
          .where(and(published, sql`EXISTS (SELECT 1 FROM session_recordings sr WHERE sr.event_id = ${calendarEvents.id} AND sr.visible_to_students)`, sql`EXISTS (SELECT 1 FROM ${calendarEventUnits} cu WHERE cu.event_id = ${calendarEvents.id})`))
          .orderBy(asc(calendarEvents.sessionNumber), asc(calendarEvents.startsAt), asc(calendarEvents.id));
        const sessions = await sessionViews(tx, [...new Map([...(next ? [next] : []), ...recorded].map((row) => [row.id, row])).values()], () => viewer);

        // AP-REBUILD-01 C1: students never see a section without content (a locked one with content stays, with its lock).
        const recordedUnits = recorded.length ? await tx.selectDistinct({ sectionId: calendarEventUnits.sectionId }).from(calendarEventUnits).where(inArray(calendarEventUnits.eventId, recorded.map((row) => row.id))) : [];
        const withContent = new Set([...readable.map((row) => row.sectionId), ...recordedUnits.map((row) => row.sectionId)]);

        const packs = await studentPacks(tx, access, locked);
        const packViews = await packSummaries(tx, access.userId, packs, now);
        const summaries = new Map(packViews.map(({ summary }) => [summary.activityId, summary]));
        const certification = programType === 'certification';

        // The next assignment due that the student has not submitted (quizzes have no due date).
        const completed = new Set(progress?.sections.flatMap((section) => section.activities).filter((activity) => activity.completedAt !== null).map((activity) => activity.activityId) ?? []);
        const [due] = activityRows
          .filter((row) => row.type === 'assignment' && !completed.has(row.id))
          .map((row) => ({ activityId: row.id, title: row.approvedTitle ?? '', dueAt: new Date(readAssignment(row.approvedConfig).dueAt) }))
          .filter((item) => item.dueAt.getTime() >= now.getTime())
          .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());

        const course = { id: access.course.id, title: access.course.title, code: access.course.code };
        const sectionTitles = new Map(sectionRows.map((section) => [section.id, section.title]));
        return {
          courseId,
          programType,
          preview: !student,
          timeZone: app.config.institution.timeZone,
          progress: progress ? courseProgressView(courseId, progress) : null,
          nextClass: next ? calendarEventView(next, course, sessions.get(next.id) ?? null) : null,
          nextDue: due ?? null,
          sections: sectionRows.filter((section) => withContent.has(section.id)).map((section) => {
            const own = mine.get(section.id);
            const isLocked = locked.has(section.id);
            const pack = packs.find((entry) => entry.sectionId === section.id);
            const studyPack = pack ? (summaries.get(pack.activityId) ?? null) : null;
            const started = own?.summary.state === 'in_progress' || (own !== undefined && studyPack?.started === true);
            return {
              ...section,
              locked: isLocked,
              // Nothing to complete (or a staff preview): no status is invented.
              status: !own || own.summary.state === 'no_activities' ? null : own.summary.state === 'completed' ? ('done' as const) : started ? ('in_progress' as const) : ('not_started' as const),
              activities: activityRows.filter((row) => row.sectionId === section.id).map((row) => studentActivity(row, courseId)),
              folders: isLocked ? [] : folderRows.filter((folder) => folder.sectionId === section.id),
              completion: isLocked || !own ? [] : own.activities.map(activityProgressView),
              classes: isLocked
                ? []
                : recorded.flatMap((row) => {
                    const session = sessions.get(row.id);
                    if (!session?.recordings.length || !session.units.some((unit) => unit.id === section.id)) return [];
                    const { id: eventId, title, allDay, startsAt, endsAt, startDate, endDate, timeZone } = row;
                    return [{ eventId, number: session.number, title, allDay, startsAt, endsAt, startDate, endDate, timeZone, recordings: session.recordings }];
                  }),
              studyPack,
            };
          }),
          closingActivityIds: activityRows
            .filter((row) => (row.type === 'quiz' || row.type === 'assignment') && (isFinalTitle(row.approvedTitle ?? '') || isFinalTitle(sectionTitles.get(row.sectionId) ?? '')))
            .map((row) => row.id),
          study: studyHome(packs, packViews),
          examFacts: certification ? await examFactsOf(tx, courseId, packs) : null,
          tackle: certification ? tackleAdvice(packs) : [],
          confusedPairs: certification ? confusedPairs(packs) : [],
        };
      }, SNAPSHOT);
    },
  );

  app.get<{ Params: CourseParams }>(
    '/courses/:id/cheat-sheet',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: cheatSheetSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      const packs = await studentPacks(db, access, await lockedSectionsFor(db, access));
      const titles = new Map(
        (await db.select({ id: sections.id, title: sections.title }).from(sections).where(and(eq(sections.courseId, access.course.id), eq(sections.isVisible, true)))).map((section) => [section.id, section.title]),
      );
      return { items: cheatSheet(packs).map((item) => ({ ...item, courseSectionTitle: titles.get(item.courseSectionId) ?? '' })) };
    },
  );

  // ---- Exam facts ----

  app.get<{ Params: CourseParams }>(
    '/courses/:id/exam-facts',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: examFactsSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if ((await courseProgramType(db, access.course.id)) !== 'certification') return { examFacts: null };
      return { examFacts: await examFactsOf(db, access.course.id, await studentPacks(db, access, await lockedSectionsFor(db, access))) };
    },
  );

  app.put<{ Params: CourseParams; Body: ExamFactValues }>(
    '/courses/:id/exam-facts',
    { ...authenticatedWrite, schema: { params: courseIdParamsSchema, body: examFactsInputSchema, response: { 200: examFactsSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'content.edit')) throw forbidden();
      const courseId = access.course.id;
      const { questionCount, timeLimitMinutes, passPercent, answersPerQuestion } = request.body;
      const values = { questionCount, timeLimitMinutes, passPercent, answersPerQuestion };
      return db.transaction(async (tx) => {
        if ((await courseProgramType(tx, courseId)) !== 'certification') throw notCertification();
        if (mockExamFacts(await studentPacks(tx, access, new Set()))) throw fromMockExam();
        const [current] = await tx.select().from(courseExamFacts).where(eq(courseExamFacts.courseId, courseId)).for('update');
        const before = current
          ? { questionCount: current.questionCount, timeLimitMinutes: current.timeLimitMinutes, passPercent: current.passPercent, answersPerQuestion: current.answersPerQuestion }
          : null;
        await tx
          .insert(courseExamFacts)
          .values({ courseId, ...values, updatedByUserId: access.userId })
          .onConflictDoUpdate({ target: courseExamFacts.courseId, set: { ...values, updatedByUserId: access.userId, updatedAt: new Date() } });
        await recordAudit(tx, request, { action: 'course_exam_facts.updated', entityType: 'course', entityId: courseId, before, after: values });
        return { examFacts: { ...values, source: 'course_setting' as const, mockExam: null } };
      });
    },
  );

  // ---- Reading view: Previous and Next ----

  app.get<{ Params: ActivityParams; Querystring: { view?: 'student' } }>(
    '/courses/:id/activities/:activityId/position',
    { ...authenticated, schema: { params: courseActivityParamsSchema, querystring: activityPositionQuerySchema, response: { 200: activityPositionSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      // The activity's own rule first: 404, or 403 SECTION_LOCKED.
      const activity = await findActivity(db, access, request.params.activityId, false);
      const staffView = canInCourse(access, 'content.viewUnapproved') && request.query.view !== 'student';
      const locked = await lockedSectionsFor(db, access);
      // The order of the course home: sections in order; in each, activities outside folders, then folder by folder.
      const rows = (
        await db
          .select({
            activityId: activities.id,
            title: staffView ? activities.title : activities.approvedTitle,
            type: activities.type,
            sectionId: sections.id,
            sectionTitle: sections.title,
          })
          .from(activities)
          .innerJoin(sections, eq(sections.id, activities.sectionId))
          .leftJoin(resourceFolders, eq(resourceFolders.id, activities.folderId))
          .where(and(eq(sections.courseId, access.course.id), staffView ? and(inArray(activities.type, CONTENT_TYPES), offeredActivity()) : and(eq(sections.isVisible, true), studentReadable)))
          .orderBy(asc(sections.position), asc(sections.id), sql`${resourceFolders.position} ASC NULLS FIRST`, sql`${resourceFolders.id} ASC NULLS FIRST`, asc(activities.position), asc(activities.id))
      ).filter((row) => !locked.has(row.sectionId));
      const index = rows.findIndex((row) => row.activityId === activity.id);
      const current = rows[index];
      if (!current) throw notFound('Activity');
      const at = (offset: number) => {
        const row = rows[index + offset];
        return row ? { ...row, title: row.title ?? '' } : null;
      };
      return { position: index + 1, total: rows.length, sectionTitle: current.sectionTitle, previous: at(-1), next: at(1) };
    },
  );
};
