/**
 * AP-REBUILD-01 publishing without a second person.
 *
 * - The institution's "Content review before students see it" setting: any signed-in person reads it (the pages follow
 *   it), administrators change it (audited). Off by default.
 * - While it is off, whoever may edit a course's content publishes an activity in one step, also one left "in review". A
 *   module's main study document is published with its study content (content/publish.ts).
 * - The module documents of a course: for each section, whether its main study document reaches students, and why not.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { publishActivity } from '../content/publish.js';
import { contentReviewRequired, reviewRequired } from '../content/review-setting.js';
import { activities, contentReviewSettings, courseDocuments, sections, studyPacks, type StudyPackStatus } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { findReadings, presentReading } from '../documents/reading.js';
import { ApiProblem } from '../http/errors.js';
import type { StudyPack } from '../study-packs/types.js';
import { WORKING_STATUSES } from '../study-packs/store.js';
import { activitySchema, courseActivityParamsSchema } from './activity-schemas.js';
import { findActivity, toResponse, workingQuizStats } from './activities.js';
import { contentReviewSchema, moduleDocumentListSchema } from './content-publishing-schemas.js';
import { courseIdParamsSchema } from './course-schemas.js';

/** The audit records' entity: the one content review setting (a fixed id). */
const ENTITY_ID = '00000000-0000-4000-8000-00000000ae06';
const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');

/** A revision as the module card needs it: its counts, never the pack itself (it can be large). */
type Revision = {
  activityId: string;
  documentId: string;
  revision: number;
  status: StudyPackStatus;
  failureCode: string | null;
  failureMessage: string | null;
  updatedAt: Date;
  stats: StudyPack['stats'] | null;
};
export type ModuleDocumentState = 'published' | 'draft' | 'in_review' | 'failed' | 'none';

export const contentPublishingRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  // ---- The setting ----

  app.get('/content-review', { ...authenticated, schema: { response: { 200: contentReviewSchema } } }, async () => ({ required: await contentReviewRequired(db) }));

  app.put<{ Body: { required: boolean } }>('/content-review', { ...adminWrite, schema: { body: contentReviewSchema, response: { 200: contentReviewSchema } } }, async (request) => {
    const { required } = request.body;
    await db.transaction(async (tx) => {
      await tx.insert(contentReviewSettings).values({ id: 1 }).onConflictDoNothing();
      const [before] = await tx.select().from(contentReviewSettings).where(eq(contentReviewSettings.id, 1)).for('update');
      if (before!.required === required) return;
      await tx.update(contentReviewSettings).set({ required, updatedAt: app.now(), updatedByUserId: getAuth(request).user.id }).where(eq(contentReviewSettings.id, 1));
      await recordAudit(tx, request, { action: 'content_review.changed', entityType: 'setting', entityId: ENTITY_ID, before: { required: before!.required }, after: { required } });
    });
    return { required: await contentReviewRequired(db) };
  });

  // ---- Publishing an activity ----

  app.post<{ Params: { id: string; activityId: string } }>(
    '/courses/:id/activities/:activityId/publish',
    { ...authenticatedWrite, schema: { params: courseActivityParamsSchema, response: { 200: activitySchema } } },
    async (request) => {
      const access = await getCourseAccess(db, getAuth(request).user, request.params.id);
      if (!access) throw notFound('Course');
      if (!canInCourse(access, 'content.edit')) throw forbidden();
      const published = await db.transaction(async (tx) => {
        if (await contentReviewRequired(tx)) throw reviewRequired();
        return publishActivity(tx, request, access, await findActivity(tx, access, request.params.activityId, true), app.now());
      });
      return toResponse(published, access.course.id, true, (await workingQuizStats(db, [published])).get(published.id));
    },
  );

  // ---- The module documents of a course ----

  app.get<{ Params: { id: string } }>(
    '/courses/:id/module-documents',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: moduleDocumentListSchema } } },
    async (request) => {
      const access = await getCourseAccess(db, getAuth(request).user, request.params.id);
      if (!access) throw notFound('Course');
      if (!canInCourse(access, 'content.viewUnapproved')) throw forbidden();
      const rows = await db
        .select({ activity: activities, sectionVisible: sections.isVisible, uploadedAt: courseDocuments.createdAt, documentId: courseDocuments.id, fileName: courseDocuments.fileName })
        .from(activities)
        .innerJoin(sections, eq(sections.id, activities.sectionId))
        .innerJoin(courseDocuments, and(eq(courseDocuments.activityId, activities.id), sql`${courseDocuments.id}::text = ${activities.config} ->> 'documentId'`))
        .where(and(eq(sections.courseId, access.course.id), eq(activities.type, 'file')))
        .orderBy(asc(sections.position), asc(sections.id), desc(courseDocuments.createdAt), asc(activities.id));
      const revisions: Revision[] = rows.length
        ? await db
            .select({
              activityId: studyPacks.activityId,
              documentId: studyPacks.documentId,
              revision: studyPacks.revision,
              status: studyPacks.status,
              failureCode: studyPacks.failureCode,
              failureMessage: studyPacks.failureMessage,
              updatedAt: studyPacks.updatedAt,
              stats: sql<StudyPack['stats'] | null>`${studyPacks.pack} -> 'stats'`,
            })
            .from(studyPacks)
            .where(and(inArray(studyPacks.activityId, rows.map((row) => row.activity.id)), inArray(studyPacks.status, [...WORKING_STATUSES, 'approved'])))
        : [];
      const working = new Map(revisions.filter((row) => row.status !== 'approved').map((row) => [row.activityId, row]));
      const live = new Map(revisions.filter((row) => row.status === 'approved').map((row) => [row.activityId, row]));
      const readings = await findReadings(db, rows.map((row) => row.documentId));
      const failureOf = (row: Revision | undefined) => (row?.status === 'failed' && row.failureCode ? { code: row.failureCode, message: row.failureMessage ?? '' } : null);

      const mainOf = (row: (typeof rows)[number]) => {
        const { activity } = row;
        const draft = working.get(activity.id);
        const current = live.get(activity.id);
        // Exactly the student rule (study-packs/course-packs.ts): the published file and the study content built from it.
        const published = Boolean(current && current.documentId === readDocumentConfig(activity.approvedConfig)?.documentId);
        const state: ModuleDocumentState = published
          ? 'published'
          : draft?.status === 'failed'
            ? 'failed'
            : draft?.status === 'submitted' || activity.reviewStatus === 'submitted'
              ? 'in_review'
              : draft || current
                ? 'draft'
                : 'none';
        const shown = published ? current : (draft ?? current);
        const stats = shown?.stats;
        return {
          activityId: activity.id,
          title: activity.title,
          fileName: row.fileName,
          uploadedAt: row.uploadedAt,
          state,
          /** A newer revision than the one students see waits to be published. */
          pendingChanges: published && (Boolean(draft && draft.status !== 'failed') || activity.reviewStatus !== 'approved'),
          failure: failureOf(draft),
          reading: presentReading(readings.get(row.documentId)),
          visibleToStudents: published && activity.isVisible && row.sectionVisible,
          hiddenBecause: published ? (!row.sectionVisible ? ('section_hidden' as const) : !activity.isVisible ? ('document_hidden' as const) : null) : null,
          counts: stats ? { sections: stats.sections, terms: stats.terms, flashcards: stats.flashcards, questions: stats.questions } : null,
        };
      };
      const bySection = new Map<string, typeof rows>();
      for (const row of rows) bySection.set(row.activity.sectionId, [...(bySection.get(row.activity.sectionId) ?? []), row]);
      return {
        items: [...bySection].flatMap(([sectionId, documents]) => {
          const main = documents.find((row) => row.activity.studyMain);
          // AP-REBUILD-01B: an upload that takes the module over once it is read; the module keeps its document until then.
          const incoming = documents.find((row) => {
            const reading = readings.get(row.documentId);
            return !row.activity.studyMain && reading?.status === 'reading' && reading.plan.makeMain;
          });
          // The newest upload that was meant for the module but has no usable study content, while the module kept its document.
          const newest = documents.find((row) => !row.activity.studyMain && failureOf(working.get(row.activity.id)));
          const refused = newest && main && !incoming && newest.uploadedAt > main.uploadedAt ? newest : undefined;
          if (!main) return [];
          const upload = (row: (typeof rows)[number]) => ({ activityId: row.activity.id, title: row.activity.title, fileName: row.fileName, uploadedAt: row.uploadedAt, reading: presentReading(readings.get(row.documentId)) });
          return [
            {
              sectionId,
              main: mainOf(main),
              incomingUpload: incoming ? upload(incoming) : null,
              refusedUpload: refused ? { ...upload(refused), failure: failureOf(working.get(refused.activity.id))! } : null,
            },
          ];
        }),
      };
    },
  );
};
