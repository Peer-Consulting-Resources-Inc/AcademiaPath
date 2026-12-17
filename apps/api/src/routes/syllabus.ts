/**
 * AP-SETUP-01: a course structure from a syllabus. Preview reads the uploaded syllabus exactly like a document upload
 * (size limit, format checks, malware scan, extraction in the isolated worker; refusals audited as
 * `document.upload_rejected`) but never stores it, and returns the modules and topics found by fixed rules
 * (`syllabus/detect.ts`, no AI model). Apply adds one section per module after the existing ones, never deleting or
 * changing them: on a course for content editors (`content.edit`, administrators via the override), and on a subject
 * as a new version for administrators and the program's managers. Registered inside the document routes, so the same
 * multipart limits apply.
 */
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { assertCanManageProgram, canReadProgram, notProgramManager } from '../academics/program-access.js';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { withUniqueConflict } from '../db/errors.js';
import { courses, courseTemplateSections, courseTemplateVersions, courseTemplates, sections } from '../db/schema/index.js';
import { ExtractionAborted, type extractInWorker } from '../documents/extraction.js';
import { formatFromFileName, REJECTION_STATUS, sanitizeFileName, type RejectionCode } from '../documents/formats.js';
import { decideScan, scanWithin, type MalwareScanner } from '../documents/scanner.js';
import { UploadBudget } from '../documents/upload-budget.js';
import { ApiProblem } from '../http/errors.js';
import { readUploadedFile } from '../http/uploads.js';
import { detectSyllabus, type SyllabusDetection } from '../syllabus/detect.js';
import { courseIdParamsSchema, templateParamsSchema } from './course-schemas.js';
import { syllabusAppliedCourseSchema, syllabusAppliedSubjectSchema, syllabusApplySchema, syllabusApplySubjectSchema, syllabusPreviewSchema } from './syllabus-schemas.js';

type Language = 'en' | 'es';
type ApplyModule = { title: string; topics: string[] };
type ApplyBody = { language: Language; modules: ApplyModule[] };

export type SyllabusRouteOptions = { scanner: MalwareScanner; extract: typeof extractInWorker };

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const SUMMARY_MAX = 2000;
const SUBJECT_MAX_SECTIONS = 100;

/** The sections to add: "Module N: Title" / "Módulo N: Título", the topics one per line as the summary. */
export function sectionsFromModules({ language, modules }: ApplyBody): Array<{ title: string; summary: string | null }> {
  const word = language === 'es' ? 'Módulo' : 'Module';
  return modules.map((module, index) => {
    const topics = module.topics.map((topic) => topic.trim()).filter(Boolean);
    const summary = topics.join('\n');
    if (summary.length > SUMMARY_MAX) {
      throw new ApiProblem(422, 'SYLLABUS_TOPICS_TOO_LONG', `The topics of module ${index + 1} are longer than ${SUMMARY_MAX} characters in total; shorten or remove some.`);
    }
    return { title: `${word} ${index + 1}: ${module.title.trim()}`, summary: summary || null };
  });
}

function toPreview(fileName: string, detected: SyllabusDetection, existingSections: number) {
  return {
    fileName,
    language: detected.language,
    existingSections,
    modules: detected.modules.slice(0, 50).map((module) => ({ number: module.number, kind: module.kind, title: module.title, topics: module.topics, truncated: module.truncated, page: module.source.page })),
    unused: detected.unused.slice(0, 30).map((part) => ({ title: part.title, lines: part.lines.slice(0, 50), page: part.source.page })),
  };
}

export async function registerSyllabusRoutes(app: FastifyInstance, { scanner, extract }: SyllabusRouteOptions): Promise<void> {
  const { db, config } = app;
  const write = { preValidation: [app.requireAuth, app.requireCsrf] };

  /** Reads, scans and extracts the uploaded syllabus like a document upload; nothing is stored. */
  async function readSyllabus(request: FastifyRequest, reply: FastifyReply, target: { entityType: 'course' | 'course_template_version'; entityId: string }) {
    if (!request.isMultipart()) throw new ApiProblem(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload the syllabus as multipart/form-data with a "file" field.');
    const part = await request.file();
    if (!part || part.fieldname !== 'file') {
      part?.file.resume();
      throw new ApiProblem(400, 'VALIDATION_ERROR', 'Attach exactly one file in the "file" field.');
    }
    const fileName = sanitizeFileName(part.filename);
    const reject = async (code: RejectionCode | 'PAYLOAD_TOO_LARGE', message: string, byteSize: number | null) => {
      await recordAudit(db, request, {
        action: 'document.upload_rejected',
        entityType: target.entityType,
        entityId: target.entityId,
        before: null,
        after: { purpose: 'syllabus', fileName, byteSize, code },
      });
      return new ApiProblem(code === 'PAYLOAD_TOO_LARGE' ? 413 : REJECTION_STATUS[code], code, message);
    };
    const format = formatFromFileName(fileName);
    if (!format) {
      part.file.resume();
      throw await reject('UNSUPPORTED_FILE_TYPE', 'Only PDF (.pdf), Word (.docx) and PowerPoint (.pptx) files are accepted.', null);
    }
    const limitMb = Math.round(config.documents.maxUploadBytes / (1024 * 1024));
    const bytes = await readUploadedFile(part, () => reject('PAYLOAD_TOO_LARGE', `The file exceeds the ${limitMb} MB upload limit.`, null));
    const budget = new UploadBudget(config.documents.uploadTimeoutMs, config.documents.uploadReserveMs, reply.raw);
    const timedOut = () => reject('UPLOAD_TIMEOUT', 'Reading the syllabus took too long. Try again later.', bytes.length);

    const result = await scanWithin(scanner, bytes, { fileName, format }, { deadline: budget.stageDeadline(config.malwareScanning.timeoutMs), signal: budget.signal });
    const scan = decideScan(result, config.malwareScanning.enforcement);
    if (scan.action === 'reject_infected') throw await reject('MALWARE_DETECTED', 'The file was rejected by the malware scanner.', bytes.length);
    if (scan.action === 'refuse_unverified') throw await reject('MALWARE_SCAN_UNAVAILABLE', 'The file could not be checked for malware right now, so it was not accepted. Try again later.', bytes.length);
    if (budget.state() !== 'ok') throw await timedOut();
    let extraction: Awaited<ReturnType<typeof extractInWorker>>;
    try {
      extraction = await extract(bytes, format, budget.stageTimeout(config.documents.extractionTimeoutMs), budget.signal);
    } catch (error) {
      if (error instanceof ExtractionAborted) throw await timedOut();
      throw error;
    }
    if (!extraction.ok) throw await reject(extraction.code, extraction.message, bytes.length);
    return { fileName, extraction };
  }

  async function editableCourse(request: FastifyRequest<{ Params: { id: string } }>) {
    const access = await getCourseAccess(db, getAuth(request).user, request.params.id);
    if (!access) throw notFound('Course');
    if (!canInCourse(access, 'content.edit')) throw forbidden();
    return access.course;
  }

  /** A subject the caller may version: 404 when it does not exist, 403 unless administrator or program manager. */
  async function editableSubject(request: FastifyRequest<{ Params: { templateId: string } }>) {
    const { user } = getAuth(request);
    const [template] = await db.select().from(courseTemplates).where(eq(courseTemplates.id, request.params.templateId));
    if (!template) throw notFound('Subject');
    if (!(await canReadProgram(db, user, template.programId))) throw notProgramManager();
    await db.transaction((tx) => assertCanManageProgram(tx, user, template.programId));
    return template;
  }

  const latestVersionOf = async (executor: Pick<typeof db, 'select'>, templateId: string) =>
    (await executor.select().from(courseTemplateVersions).where(eq(courseTemplateVersions.templateId, templateId)).orderBy(desc(courseTemplateVersions.version)).limit(1))[0] ?? null;

  // ---- Courses ----

  app.post<{ Params: { id: string } }>(
    '/courses/:id/syllabus/preview',
    { ...write, schema: { params: courseIdParamsSchema, response: { 200: syllabusPreviewSchema } } },
    async (request, reply) => {
      const course = await editableCourse(request);
      const { fileName, extraction } = await readSyllabus(request, reply, { entityType: 'course', entityId: course.id });
      const [{ existing } = { existing: 0 }] = await db.select({ existing: count() }).from(sections).where(eq(sections.courseId, course.id));
      return toPreview(fileName, detectSyllabus(extraction.segments, extraction.structure ?? null), existing);
    },
  );

  app.post<{ Params: { id: string }; Body: ApplyBody }>(
    '/courses/:id/syllabus/apply',
    { ...write, schema: { params: courseIdParamsSchema, body: syllabusApplySchema, response: { 201: syllabusAppliedCourseSchema } } },
    async (request, reply) => {
      const course = await editableCourse(request);
      const rows = sectionsFromModules(request.body);
      const applied = await db.transaction(async (tx) => {
        // Serialized with the other changes to this course's sections (the same row lock).
        await tx.select({ id: courses.id }).from(courses).where(eq(courses.id, course.id)).for('update');
        const [{ existing, next } = { existing: 0, next: 0 }] = await tx
          .select({ existing: sql<number>`count(*)::int`, next: sql<number>`coalesce(max(${sections.position}) + 1, 0)::int` })
          .from(sections)
          .where(eq(sections.courseId, course.id));
        const inserted = await tx
          .insert(sections)
          .values(rows.map((row, index) => ({ courseId: course.id, title: row.title, summary: row.summary, position: next + index, isVisible: true })))
          .returning({ id: sections.id, title: sections.title, summary: sections.summary, position: sections.position, isVisible: sections.isVisible });
        const added = inserted.sort((a, b) => a.position - b.position);
        await recordAudit(tx, request, {
          action: 'syllabus.applied',
          entityType: 'course',
          entityId: course.id,
          before: { sectionCount: existing },
          after: { sectionCount: existing + added.length, sections: added.map((section) => ({ id: section.id, title: section.title })) },
        });
        return { existingCount: existing, sections: added };
      });
      return reply.code(201).send(applied);
    },
  );

  // ---- Subjects ----

  app.post<{ Params: { templateId: string } }>(
    '/course-templates/:templateId/syllabus/preview',
    { ...write, schema: { params: templateParamsSchema, response: { 200: syllabusPreviewSchema } } },
    async (request, reply) => {
      const template = await editableSubject(request);
      const latest = await latestVersionOf(db, template.id);
      const { fileName, extraction } = await readSyllabus(request, reply, { entityType: 'course_template_version', entityId: latest?.id ?? template.id });
      const [{ existing } = { existing: 0 }] = latest
        ? await db.select({ existing: count() }).from(courseTemplateSections).where(eq(courseTemplateSections.templateVersionId, latest.id))
        : [];
      return toPreview(fileName, detectSyllabus(extraction.segments, extraction.structure ?? null), existing);
    },
  );

  app.post<{ Params: { templateId: string }; Body: ApplyBody & { baseVersion: number } }>(
    '/course-templates/:templateId/syllabus/apply',
    { ...write, schema: { params: templateParamsSchema, body: syllabusApplySubjectSchema, response: { 201: syllabusAppliedSubjectSchema } } },
    async (request, reply) => {
      const { user } = getAuth(request);
      const rows = sectionsFromModules(request.body);
      const applied = await db.transaction(async (tx) => {
        const [template] = await tx.select().from(courseTemplates).where(eq(courseTemplates.id, request.params.templateId)).for('update');
        if (!template) throw notFound('Subject');
        if (!(await canReadProgram(tx, user, template.programId))) throw notProgramManager();
        await assertCanManageProgram(tx, user, template.programId);
        const latest = await latestVersionOf(tx, template.id);
        if (!latest || latest.version !== request.body.baseVersion) {
          throw new ApiProblem(409, 'TEMPLATE_VERSION_CONFLICT', `The subject is now at version ${latest?.version ?? 0}; reload it before saving a new version.`);
        }
        const existing = await tx.select().from(courseTemplateSections).where(eq(courseTemplateSections.templateVersionId, latest.id)).orderBy(asc(courseTemplateSections.position));
        if (existing.length + rows.length > SUBJECT_MAX_SECTIONS) {
          throw new ApiProblem(422, 'TOO_MANY_SECTIONS', `A subject has at most ${SUBJECT_MAX_SECTIONS} sections; it has ${existing.length} and the syllabus adds ${rows.length}.`);
        }
        const [versionRow] = await withUniqueConflict(
          () => tx.insert(courseTemplateVersions).values({ templateId: template.id, version: latest.version + 1, title: latest.title, description: latest.description }).returning(),
          'course_template_versions_template_id_version_unique',
          'TEMPLATE_VERSION_CONFLICT',
          'The subject was changed concurrently. Retry the request.',
        );
        if (!versionRow) throw new Error('Subject version was not created');
        const all = [...existing.map((section) => ({ title: section.title, summary: section.summary, isVisible: section.isVisible })), ...rows.map((row) => ({ ...row, isVisible: true }))];
        const inserted = await tx
          .insert(courseTemplateSections)
          .values(all.map((section, position) => ({ templateVersionId: versionRow.id, title: section.title, summary: section.summary, position, isVisible: section.isVisible })))
          .returning();
        const sorted = inserted.sort((a, b) => a.position - b.position);
        await recordAudit(tx, request, {
          action: 'syllabus.applied',
          entityType: 'course_template_version',
          entityId: versionRow.id,
          before: { templateId: template.id, version: latest.version, sectionCount: existing.length },
          after: { templateId: template.id, code: template.code, version: versionRow.version, sectionCount: sorted.length, addedTitles: rows.map((row) => row.title) },
        });
        return {
          existingCount: existing.length,
          addedCount: rows.length,
          version: {
            id: versionRow.id,
            templateId: template.id,
            programId: template.programId,
            code: template.code,
            version: versionRow.version,
            title: versionRow.title,
            description: versionRow.description,
            sections: sorted,
            createdAt: versionRow.createdAt,
          },
        };
      });
      return reply.code(201).send(applied);
    },
  );
}
