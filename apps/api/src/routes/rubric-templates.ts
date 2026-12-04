/**
 * AP-RUBRIC-02 reusable rubric templates.
 *
 * - Course templates (`/courses/:id/rubric-templates`): whoever authors assignments in the course (`content.edit`:
 *   instructors, the design team and administrators) lists, creates, reads, edits and deletes them. The list also
 *   returns the shared templates (read-only there). Callers without access to the course get 404; course members who do
 *   not author content (non-editing instructors, students) get 403, so students never see templates.
 * - Shared templates (`/rubric-templates`): administrators only (everyone else 403).
 *
 * Criteria are validated by the assignment rubric rules (`rubricFromInput`, the same function and request schema) and
 * stored with new ids. Changes are audited as rubric_template.created / updated / deleted.
 *
 * AP-FIX-01: at most 200 templates per course and 200 shared templates; one more is 409 RUBRIC_TEMPLATE_LIMIT.
 */
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { rubricFromInput, type CriterionInput } from '../assignments/model.js';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, isAdministrator, type CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import type { Database } from '../db/client.js';
import { rubricTemplates } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { templateAuditView, templateNotFound, templateView, usableTemplate, type TemplateRecord } from '../rubrics/templates.js';
import { courseParamsSchema } from './grading-schemas.js';
import {
  courseTemplateParamsSchema,
  rubricTemplateInputSchema,
  rubricTemplateListSchema,
  rubricTemplateSchema,
  sharedTemplateParamsSchema,
} from './rubric-template-schemas.js';

type TemplateBody = { title: string; description?: string | null; criteria: CriterionInput[] };
type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;

/** AP-FIX-01: the most templates one course may hold, and the most shared templates. */
export const MAX_RUBRIC_TEMPLATES = 200;

const authorsOnly = () => new ApiProblem(403, 'FORBIDDEN', 'Only the people who author assignments in this course can use its rubric templates.');
const adminsOnly = () => new ApiProblem(403, 'FORBIDDEN', 'Only administrators manage shared rubric templates.');
/** Course first, then shared; alphabetical within each. */
const listOrder = [sql`${rubricTemplates.scope} = 'shared'`, asc(sql`lower(${rubricTemplates.title})`), asc(rubricTemplates.id)];

/** The stored fields of a template body: criteria checked by the assignment rubric rules, with new ids. */
const fieldsOf = (body: TemplateBody) => ({
  title: body.title.trim(),
  description: body.description?.trim() || null,
  criteria: rubricFromInput(body.criteria, '/body/criteria'),
});

export const rubricTemplateRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  /** An assignment author of this course; no access to the course is 404 (as everywhere). */
  async function author(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
    if (!canInCourse(access, 'content.edit')) throw authorsOnly();
    return access;
  }
  function administrator(request: FastifyRequest) {
    if (!isAdministrator(getAuth(request).user)) throw adminsOnly();
  }

  async function create(request: FastifyRequest, scope: 'course' | 'shared', courseId: string | null, body: TemplateBody) {
    const fields = fieldsOf(body);
    return db.transaction(async (tx) => {
      // One creation at a time per course (or for shared templates), so two requests cannot both take the last place.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rubric-templates:${courseId ?? 'shared'}`}, 0))`);
      const [held] = await tx
        .select({ n: count() })
        .from(rubricTemplates)
        .where(courseId ? eq(rubricTemplates.courseId, courseId) : eq(rubricTemplates.scope, 'shared'));
      if ((held?.n ?? 0) >= MAX_RUBRIC_TEMPLATES) {
        throw new ApiProblem(
          409,
          'RUBRIC_TEMPLATE_LIMIT',
          `${courseId ? 'A course' : 'The institution'} can have at most ${MAX_RUBRIC_TEMPLATES} ${courseId ? 'rubric templates' : 'shared rubric templates'}. Delete one first.`,
        );
      }
      const [row] = await tx
        .insert(rubricTemplates)
        .values({ scope, courseId, ...fields, createdByUserId: getAuth(request).user.id })
        .returning();
      if (!row) throw new Error('Rubric template was not recorded');
      await recordAudit(tx, request, { action: 'rubric_template.created', entityType: 'rubric_template', entityId: row.id, before: null, after: templateAuditView(row) });
      return row;
    });
  }

  /** Updates or deletes a locked template after `check` decides whether the caller may change it. */
  async function change(request: FastifyRequest, templateId: string, check: (row: TemplateRecord | undefined) => TemplateRecord, body: TemplateBody | null) {
    return db.transaction(async (tx: Executor) => {
      const [current] = await tx.select().from(rubricTemplates).where(eq(rubricTemplates.id, templateId)).for('update');
      const row = check(current);
      if (!body) {
        await tx.delete(rubricTemplates).where(eq(rubricTemplates.id, row.id));
        await recordAudit(tx, request, { action: 'rubric_template.deleted', entityType: 'rubric_template', entityId: row.id, before: templateAuditView(row), after: null });
        return null;
      }
      const [updated] = await tx
        .update(rubricTemplates)
        .set({ ...fieldsOf(body), updatedAt: app.now() })
        .where(eq(rubricTemplates.id, row.id))
        .returning();
      if (!updated) throw templateNotFound();
      await recordAudit(tx, request, { action: 'rubric_template.updated', entityType: 'rubric_template', entityId: row.id, before: templateAuditView(row), after: templateAuditView(updated) });
      return updated;
    });
  }

  // ---- Course templates ----

  /** For authors: the course's templates, then the shared ones. */
  app.get<{ Params: { id: string } }>(
    '/courses/:id/rubric-templates',
    { ...authenticated, schema: { params: courseParamsSchema, response: { 200: rubricTemplateListSchema } } },
    async (request) => {
      const access = await author(request, request.params.id);
      const rows = await db
        .select()
        .from(rubricTemplates)
        .where(sql`${rubricTemplates.courseId} = ${access.course.id} OR (${rubricTemplates.scope} = 'shared' AND ${rubricTemplates.courseId} IS NULL)`)
        .orderBy(...listOrder);
      return { items: rows.map(templateView) };
    },
  );

  app.post<{ Params: { id: string }; Body: TemplateBody }>(
    '/courses/:id/rubric-templates',
    { ...authenticatedWrite, schema: { params: courseParamsSchema, body: rubricTemplateInputSchema, response: { 201: rubricTemplateSchema } } },
    async (request, reply) => {
      const access = await author(request, request.params.id);
      return reply.code(201).send(templateView(await create(request, 'course', access.course.id, request.body)));
    },
  );

  app.get<{ Params: { id: string; templateId: string } }>(
    '/courses/:id/rubric-templates/:templateId',
    { ...authenticated, schema: { params: courseTemplateParamsSchema, response: { 200: rubricTemplateSchema } } },
    async (request) => {
      const access = await author(request, request.params.id);
      return templateView(await usableTemplate(db, access.course.id, request.params.templateId));
    },
  );

  /** Only this course's own templates change here; a shared template is visible but read-only (403). */
  const courseTemplateOf = (access: CourseAccess) => (row: TemplateRecord | undefined) => {
    if (row && row.scope === 'shared' && row.courseId === null) throw adminsOnly();
    if (!row || row.scope !== 'course' || row.courseId !== access.course.id) throw templateNotFound();
    return row;
  };

  app.put<{ Params: { id: string; templateId: string }; Body: TemplateBody }>(
    '/courses/:id/rubric-templates/:templateId',
    { ...authenticatedWrite, schema: { params: courseTemplateParamsSchema, body: rubricTemplateInputSchema, response: { 200: rubricTemplateSchema } } },
    async (request) => {
      const access = await author(request, request.params.id);
      return templateView((await change(request, request.params.templateId, courseTemplateOf(access), request.body))!);
    },
  );

  app.delete<{ Params: { id: string; templateId: string } }>(
    '/courses/:id/rubric-templates/:templateId',
    { ...authenticatedWrite, schema: { params: courseTemplateParamsSchema } },
    async (request, reply) => {
      const access = await author(request, request.params.id);
      await change(request, request.params.templateId, courseTemplateOf(access), null);
      return reply.code(204).send();
    },
  );

  // ---- Shared templates (administrators) ----

  const sharedTemplate = (row: TemplateRecord | undefined) => {
    if (!row || row.scope !== 'shared' || row.courseId !== null) throw templateNotFound();
    return row;
  };

  app.get('/rubric-templates', { ...authenticated, schema: { response: { 200: rubricTemplateListSchema } } }, async (request) => {
    administrator(request);
    const rows = await db.select().from(rubricTemplates).where(and(eq(rubricTemplates.scope, 'shared'), isNull(rubricTemplates.courseId))).orderBy(...listOrder);
    return { items: rows.map(templateView) };
  });

  app.post<{ Body: TemplateBody }>(
    '/rubric-templates',
    { ...authenticatedWrite, schema: { body: rubricTemplateInputSchema, response: { 201: rubricTemplateSchema } } },
    async (request, reply) => {
      administrator(request);
      return reply.code(201).send(templateView(await create(request, 'shared', null, request.body)));
    },
  );

  app.get<{ Params: { templateId: string } }>(
    '/rubric-templates/:templateId',
    { ...authenticated, schema: { params: sharedTemplateParamsSchema, response: { 200: rubricTemplateSchema } } },
    async (request) => {
      administrator(request);
      const [row] = await db.select().from(rubricTemplates).where(eq(rubricTemplates.id, request.params.templateId));
      return templateView(sharedTemplate(row));
    },
  );

  app.put<{ Params: { templateId: string }; Body: TemplateBody }>(
    '/rubric-templates/:templateId',
    { ...authenticatedWrite, schema: { params: sharedTemplateParamsSchema, body: rubricTemplateInputSchema, response: { 200: rubricTemplateSchema } } },
    async (request) => {
      administrator(request);
      return templateView((await change(request, request.params.templateId, sharedTemplate, request.body))!);
    },
  );

  app.delete<{ Params: { templateId: string } }>(
    '/rubric-templates/:templateId',
    { ...authenticatedWrite, schema: { params: sharedTemplateParamsSchema } },
    async (request, reply) => {
      administrator(request);
      await change(request, request.params.templateId, sharedTemplate, null);
      return reply.code(204).send();
    },
  );
};
