/**
 * AP-SCORM-02 SCORM packages as course activities: the institution's switch, adding or replacing a package, opening it
 * (a launch), storing what it reports, and the staff report. Everything except the switch answers "not found" while
 * SCORM is off. The package's own files are served by scorm-content.ts, without the session.
 */
import multipart, { type MultipartFile } from '@fastify/multipart';
import { and, asc, eq, max, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { canAsCourseRole, canInCourse, getCourseAccess, type CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import type { Database } from '../db/client.js';
import { activities, enrollments, scormPackageFiles, scormPackages, scormSettings, sections, users } from '../db/schema/index.js';
import { sanitizeFileName } from '../documents/formats.js';
import { acceptsUploads } from '../documents/readiness.js';
import { decideScan, scanWithin, type MalwareScanner, type ScanDecision } from '../documents/scanner.js';
import type { DocumentStorage } from '../documents/storage.js';
import { openStorageJournal, StorageJournalError } from '../documents/storage-journal.js';
import { UploadBudget } from '../documents/upload-budget.js';
import { toScale20 } from '../grading/scale.js';
import { ApiProblem, type FieldError } from '../http/errors.js';
import { decodeCursor, paginationQuerySchema, toPage, type PaginationQuery } from '../http/pagination.js';
import { readUploadedFile } from '../http/uploads.js';
import { DEFAULT_GRADING_METHOD, GRADING_METHODS, readScormConfig, type GradingMethod, type ScormConfig } from '../scorm/activity.js';
import { attemptItems, attemptsOf, latestAttempt, loadPackage, openAttempt, openPreview, resetAttempt, saveValues } from '../scorm/attempts.js';
import { countedAttempt, pointsOf } from '../scorm/grades.js';
import { inspectForPlaybackInWorker } from '../scorm/inspection.js';
import { SCORM_LIMITS } from '../scorm/limits.js';
import { hasTooLargeHtml, HTML_TOO_LARGE, type PlaybackPlan } from '../scorm/playback.js';
import type { ScormInspectionReport } from '../scorm/report.js';
import { scormEnabled } from '../scorm/switch.js';
import type { ItemStatus, ScormValue } from '../scorm/tracking.js';
import { assertNotUnderReview } from '../content/review-setting.js';
import { findActivity, snapshot, toResponse } from './activities.js';
import { activitySchema, courseActivityParamsSchema, courseSectionParamsSchema } from './activity-schemas.js';
import {
  scormAvailabilitySchema,
  scormIntegrationSchema,
  scormLaunchInputSchema,
  scormLaunchParamsSchema,
  scormLaunchSchema,
  scormOverviewSchema,
  scormReportParamsSchema,
  scormReportSchema,
  scormResetResultSchema,
  scormSaveInputSchema,
  scormSaveResultSchema,
  scormSwitchSchema,
} from './scorm-activity-schemas.js';
import { SCORM_CONTENT_PATH } from './scorm-content.js';

type SectionParams = { id: string; sectionId: string };
type ActivityParams = { id: string; activityId: string };
type ActivityRecord = typeof activities.$inferSelect;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type ReceivedPackage = { bytes: Buffer; fileName: string; title: string; gradingMethod: GradingMethod; report: ScormInspectionReport; plan: PlaybackPlan; scan: Extract<ScanDecision, { action: 'accept' }> };

export type ScormActivityRouteOptions = { storage: DocumentStorage; scanner: MalwareScanner };

/** The audit records' entity: the one SCORM setting (a fixed id). */
const ENTITY_ID = '00000000-0000-4000-8000-00000000ae05';
/** Each upload decompresses up to 250 MB in a worker, like an inspection. */
const UPLOAD_LIMIT = { max: 30, timeWindow: 10 * 60_000 };
const LAUNCH_LIMIT = { max: 120, timeWindow: 10 * 60_000 };
/** Rows per INSERT of a package's file list. */
const FILE_ROWS = 1000;

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const forbidden = (detail = 'You do not have permission to perform this action.') => new ApiProblem(403, 'FORBIDDEN', detail);
const storageUnavailable = () => new ApiProblem(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Document storage is temporarily unavailable. Try again later or contact an administrator.');
const UNDER_REVIEW = 'Content that is waiting for review cannot be changed.';

const fieldText = (field: unknown): string | null => (field && typeof field === 'object' && 'value' in field && typeof field.value === 'string' ? field.value.trim() : null);
const studentStatus = (status: ItemStatus | undefined) => (status === undefined ? ('not_started' as const) : status === 'in_progress' ? ('in_progress' as const) : ('completed' as const));

export const scormActivityRoutes: FastifyPluginAsync<ScormActivityRouteOptions> = async (app, { storage, scanner }) => {
  const { db, config } = app;
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };
  /** While SCORM is off, these addresses do not exist. */
  const requireScorm = async () => {
    if (!(await scormEnabled(db))) throw new ApiProblem(404, 'NOT_FOUND', 'Route not found.');
  };
  const read = { preValidation: [app.requireAuth, requireScorm] };
  const write = { preValidation: [app.requireAuth, app.requireCsrf, requireScorm] };
  const perUser = (name: string) => (request: FastifyRequest) => `${name}:${getAuth(request).user.id}`;

  // One package file, plus the optional title and gradingMethod fields (sent before the file).
  await app.register(multipart, {
    throwFileSizeLimit: true,
    limits: { fileSize: SCORM_LIMITS.maxPackageBytes, files: 1, fields: 2, parts: 3, fieldSize: 1024, fieldNameSize: 64, headerPairs: 50 },
  });
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  // ---- The switch (administrators) ----

  const describe = async () => {
    const [row] = await db.select({ enabled: scormSettings.enabled, updatedAt: scormSettings.updatedAt }).from(scormSettings).where(eq(scormSettings.id, 1));
    return { enabled: row?.enabled ?? false, updatedAt: row?.updatedAt ?? null };
  };

  app.get('/integrations/scorm', { ...admin, schema: { response: { 200: scormIntegrationSchema } } }, async () => describe());

  app.put<{ Body: { enabled: boolean } }>('/integrations/scorm', { ...adminWrite, schema: { body: scormSwitchSchema, response: { 200: scormIntegrationSchema } } }, async (request) => {
    const { enabled } = request.body;
    await db.transaction(async (tx) => {
      await tx.insert(scormSettings).values({ id: 1 }).onConflictDoNothing();
      const [before] = await tx.select().from(scormSettings).where(eq(scormSettings.id, 1)).for('update');
      if (before!.enabled === enabled) return;
      await tx.update(scormSettings).set({ enabled, updatedAt: app.now(), updatedByUserId: getAuth(request).user.id }).where(eq(scormSettings.id, 1));
      await recordAudit(tx, request, { action: enabled ? 'scorm.enabled' : 'scorm.disabled', entityType: 'integration', entityId: ENTITY_ID, before: { enabled: before!.enabled }, after: { enabled } });
    });
    return describe();
  });

  app.get('/integrations/scorm/availability', { preValidation: [app.requireAuth], schema: { response: { 200: scormAvailabilitySchema } } }, async () => ({ available: await scormEnabled(db) }));

  // ---- Helpers ----

  async function courseAccess(request: FastifyRequest, courseId: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw notFound('Course');
    return access;
  }

  async function findScorm(executor: Parameters<typeof findActivity>[0], access: CourseAccess, activityId: string, lock = false): Promise<ActivityRecord> {
    const activity = await findActivity(executor, access, activityId, lock);
    if (activity.type !== 'scorm') throw notFound('Activity');
    return activity;
  }

  const isStudent = (access: CourseAccess) => canAsCourseRole(access, 'quiz.attempt');

  /** Students get the approved settings; staff look at the working copy. */
  function configFor(access: CourseAccess, activity: ActivityRecord): ScormConfig {
    const scorm = readScormConfig(canInCourse(access, 'content.viewUnapproved') ? activity.config : activity.approvedConfig);
    if (!scorm) throw notFound('Activity');
    return scorm;
  }

  /** Reads, scans and inspects one uploaded package. Nothing is stored; a refusal is audited (which file and why). */
  async function receivePackage(request: FastifyRequest, reply: FastifyReply, access: CourseAccess, target: { entityType: 'section' | 'activity'; entityId: string }): Promise<{ received: ReceivedPackage; budget: UploadBudget }> {
    if (config.documents.mountCheck !== 'off') {
      const readiness = await app.storageReadiness();
      if (!acceptsUploads(readiness)) {
        request.log.error({ storage: { status: readiness.status, access: readiness.access, mount: readiness.mount } }, 'SCORM upload refused: document storage is not usable');
        throw storageUnavailable();
      }
    }
    if (!request.isMultipart()) throw new ApiProblem(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload the SCORM package as multipart/form-data with a "file" field.');
    const part: MultipartFile | undefined = await request.file();
    if (!part || part.fieldname !== 'file') {
      part?.file.resume();
      throw new ApiProblem(400, 'VALIDATION_ERROR', 'Attach exactly one file in the "file" field.');
    }
    const fileName = sanitizeFileName(part.filename);
    const title = fieldText(part.fields.title);
    const method = fieldText(part.fields.gradingMethod) || DEFAULT_GRADING_METHOD;
    const refuse = async (status: number, code: string, message: string, byteSize: number | null, errors?: FieldError[]) => {
      await recordAudit(db, request, {
        action: 'scorm.package_rejected',
        ...target,
        before: null,
        after: { courseId: access.course.id, fileName, byteSize, code, ...(errors ? { issues: errors.map((error) => error.code) } : {}) },
      });
      return new ApiProblem(status, code, message, errors);
    };
    if ((title?.length ?? 0) > 200 || !(GRADING_METHODS as readonly string[]).includes(method)) {
      part.file.resume();
      throw new ApiProblem(400, 'VALIDATION_ERROR', 'The title can have at most 200 characters, and gradingMethod must be best, last or none.');
    }
    if (!/\.zip$/i.test(fileName)) {
      part.file.resume();
      throw await refuse(415, 'UNSUPPORTED_FILE_TYPE', 'A SCORM package must be a .zip file.', null);
    }
    const bytes = await readUploadedFile(part, () => refuse(413, 'PAYLOAD_TOO_LARGE', `The package exceeds the ${SCORM_LIMITS.maxPackageBytes / (1024 * 1024)} MB limit.`, null));

    // The same time budget as a document upload (AP-SEC-05A): the answer arrives before the web proxy gives up.
    const budget = new UploadBudget(config.documents.uploadTimeoutMs, config.documents.uploadReserveMs, reply.raw);
    const result = await scanWithin(scanner, bytes, { fileName, format: 'zip' }, { deadline: budget.stageDeadline(config.malwareScanning.timeoutMs), signal: budget.signal });
    const scan = decideScan(result, config.malwareScanning.enforcement);
    if (scan.action === 'reject_infected') throw await refuse(422, 'MALWARE_DETECTED', 'The file was rejected by the malware scanner.', bytes.length);
    if (scan.action === 'refuse_unverified') throw await refuse(503, 'MALWARE_SCAN_UNAVAILABLE', 'The file could not be checked for malware right now, so it was not accepted. Try again later.', bytes.length);

    const { report, plan } = await inspectForPlaybackInWorker(bytes, { fileName, timeoutMs: Math.min(SCORM_LIMITS.timeoutMs, budget.stageTimeout(SCORM_LIMITS.timeoutMs)) });
    // The runtime script is added to HTML files in memory, so an HTML file has a size of its own.
    const hugePage = plan !== null && hasTooLargeHtml(plan);
    if (!plan || hugePage) {
      const codes = hugePage ? [HTML_TOO_LARGE] : report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code);
      throw await refuse(422, 'SCORM_PACKAGE_INVALID', 'The package cannot be used as an activity. Inspect it to see every problem.', bytes.length, [...new Set(codes)].map((code) => ({ field: '/body/file', code })));
    }
    if (budget.state() !== 'ok') throw await refuse(budget.clientGone ? 499 : 503, budget.clientGone ? 'UPLOAD_CANCELLED' : 'UPLOAD_TIMEOUT', 'Processing the file took too long, so it was not uploaded. Try again later.', bytes.length);
    return {
      received: { bytes, fileName, title: title || report.title?.slice(0, 200) || fileName.replace(/\.zip$/i, '').trim().slice(0, 200) || 'SCORM', gradingMethod: method as GradingMethod, report, plan, scan },
      budget,
    };
  }

  /** Stores the zip once, under a journaled key, and commits what refers to it; on failure the file is removed again. */
  async function storePackage<T>(request: FastifyRequest, budget: UploadBudget, bytes: Buffer, commit: (tx: Transaction, storageKey: string) => Promise<T>): Promise<T> {
    budget.commit();
    const journal = openStorageJournal(db, 'document_upload', getAuth(request).user.id);
    const storageKey = await journal.reserve();
    try {
      if ((await storage.put(bytes, storageKey)) !== storageKey) throw new Error('The file was not stored under its journaled key');
      return await db.transaction(async (tx) => {
        await journal.settle(tx, [storageKey]);
        return commit(tx, storageKey);
      });
    } catch (error) {
      // An entry whose file could not be removed stays journaled, for storage recovery.
      await storage
        .remove(storageKey)
        .then(() => journal.release([storageKey]))
        .catch(() => undefined);
      if (error instanceof ApiProblem) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
      request.log.error({ errorCode: code }, 'SCORM upload failed: the package could not be stored');
      if (error instanceof StorageJournalError || /^E[A-Z]+$/.test(code)) throw storageUnavailable();
      throw error;
    }
  }

  async function insertPackage(tx: Transaction, request: FastifyRequest, activityId: string, packageId: string, storageKey: string, received: ReceivedPackage) {
    const { plan, report, scan } = received;
    const [pkg] = await tx
      .insert(scormPackages)
      .values({
        id: packageId,
        activityId,
        storageKey,
        fileName: received.fileName,
        byteSize: received.bytes.length,
        sha256: report.package.sha256,
        standard: report.standard.version!,
        items: plan.items,
        fileCount: plan.files.length,
        unpackedBytes: plan.files.reduce((sum, file) => sum + file.size, 0),
        sequencing: report.features.sequencing,
        malwareScanStatus: scan.status,
        malwareScanner: scan.scanner,
        uploadedByUserId: getAuth(request).user.id,
      })
      .returning();
    for (let start = 0; start < plan.files.length; start += FILE_ROWS) {
      await tx.insert(scormPackageFiles).values(
        plan.files.slice(start, start + FILE_ROWS).map((file) => ({ packageId, pathKey: file.key, dataOffset: file.offset, compressedSize: file.compressedSize, size: file.size, method: file.method })),
      );
    }
    await recordAudit(tx, request, {
      action: 'scorm.package_uploaded',
      entityType: 'activity',
      entityId: activityId,
      before: null,
      after: { packageId, fileName: pkg!.fileName, byteSize: pkg!.byteSize, sha256: pkg!.sha256, standard: pkg!.standard, itemCount: plan.items.length, fileCount: pkg!.fileCount, malwareScan: { status: scan.status, scanner: scan.scanner } },
    });
  }

  const configOf = (packageId: string, received: ReceivedPackage, gradingMethod: GradingMethod): ScormConfig => ({
    packageId,
    fileName: received.fileName,
    standard: received.report.standard.version!,
    itemCount: received.plan.items.length,
    sequencing: received.report.features.sequencing,
    gradingMethod,
  });

  // ---- Adding and replacing a package (content editors) ----

  const uploadLimit = (name: string) => ({ rateLimit: { ...UPLOAD_LIMIT, hook: 'preHandler' as const, keyGenerator: perUser(name) } });

  app.post<{ Params: SectionParams }>(
    '/courses/:id/sections/:sectionId/scorm-packages',
    { ...write, config: uploadLimit('scorm-package'), schema: { params: courseSectionParamsSchema, response: { 201: activitySchema } } },
    async (request, reply) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'content.edit')) throw forbidden();
      const ofSection = and(eq(sections.id, request.params.sectionId), eq(sections.courseId, access.course.id));
      const [section] = await db.select({ id: sections.id }).from(sections).where(ofSection);
      if (!section) throw notFound('Section');
      const { received, budget } = await receivePackage(request, reply, access, { entityType: 'section', entityId: section.id });

      const created = await storePackage(request, budget, received.bytes, async (tx, storageKey) => {
        // Lock the section so concurrent additions get distinct positions.
        const [locked] = await tx.select({ id: sections.id }).from(sections).where(ofSection).for('update');
        if (!locked) throw notFound('Section');
        const [{ last } = { last: null }] = await tx.select({ last: max(activities.position) }).from(activities).where(eq(activities.sectionId, locked.id));
        const packageId = randomUUID();
        const [row] = await tx
          .insert(activities)
          .values({ sectionId: locked.id, type: 'scorm', title: received.title, config: configOf(packageId, received, received.gradingMethod), position: (last ?? -1) + 1, reviewStatus: 'draft' })
          .returning();
        if (!row) throw new Error('Activity was not created');
        await recordAudit(tx, request, { action: 'activity.created', entityType: 'activity', entityId: row.id, before: null, after: { courseId: access.course.id, sectionId: locked.id, folderId: null, type: 'scorm', ...snapshot(row) } });
        await insertPackage(tx, request, row.id, packageId, storageKey, received);
        return row;
      });
      return reply.code(201).send(toResponse(created, access.course.id, true));
    },
  );

  app.put<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/scorm-package',
    { ...write, config: uploadLimit('scorm-package'), schema: { params: courseActivityParamsSchema, response: { 200: activitySchema } } },
    async (request, reply) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'content.edit')) throw forbidden();
      const activity = await findScorm(db, access, request.params.activityId);
      await assertNotUnderReview(db, activity, UNDER_REVIEW);
      const { received, budget } = await receivePackage(request, reply, access, { entityType: 'activity', entityId: activity.id });

      const updated = await storePackage(request, budget, received.bytes, async (tx, storageKey) => {
        const current = await findScorm(tx, access, activity.id, true);
        await assertNotUnderReview(tx, current, UNDER_REVIEW);
        const packageId = randomUUID();
        // The approved version students play is untouched until the new one is approved.
        const [row] = await tx
          .update(activities)
          .set({ config: configOf(packageId, received, readScormConfig(current.config)?.gradingMethod ?? DEFAULT_GRADING_METHOD), reviewStatus: current.reviewStatus === 'returned' ? 'returned' : 'draft' })
          .where(eq(activities.id, current.id))
          .returning();
        if (!row) throw new Error('Activity was not updated');
        await insertPackage(tx, request, row.id, packageId, storageKey, received);
        await recordAudit(tx, request, { action: 'activity.updated', entityType: 'activity', entityId: row.id, before: snapshot(current), after: snapshot(row) });
        return row;
      });
      return toResponse(updated, access.course.id, true);
    },
  );

  // ---- Playing ----

  app.get<{ Params: ActivityParams }>(
    '/courses/:id/activities/:activityId/scorm',
    { ...read, schema: { params: courseActivityParamsSchema, response: { 200: scormOverviewSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      const activity = await findScorm(db, access, request.params.activityId);
      const scorm = configFor(access, activity);
      const pkg = await loadPackage(db, activity.id, scorm.packageId);
      const student = isStudent(access);
      const latest = student ? await latestAttempt(db, activity.id, access.userId) : null;
      // An attempt on an earlier version of the package stays in the records; the new version starts another one.
      const attempt = latest?.packageId === pkg.id ? latest : null;
      const rows = attempt ? await attemptItems(db, attempt.id) : new Map();
      return {
        activityId: activity.id,
        courseId: access.course.id,
        standard: pkg.standard,
        sequencing: pkg.sequencing,
        gradingMethod: scorm.gradingMethod,
        viewer: student ? 'student' : 'staff',
        items: pkg.items.map((item) => ({ id: item.id, title: item.title, status: student ? studentStatus(rows.get(item.id)?.status) : null })),
        attempt: attempt && { number: attempt.attemptNumber, status: attempt.completedAt ? 'completed' : 'in_progress', startedAt: attempt.startedAt, lastOpenedAt: attempt.lastOpenedAt, completedAt: attempt.completedAt },
        canStartNewAttempt: attempt?.completedAt != null,
      };
    },
  );

  app.post<{ Params: ActivityParams; Body: { itemId?: string; newAttempt?: boolean } }>(
    '/courses/:id/activities/:activityId/scorm/launches',
    {
      ...write,
      config: { rateLimit: { ...LAUNCH_LIMIT, hook: 'preHandler', keyGenerator: perUser('scorm-launch') } },
      schema: { params: courseActivityParamsSchema, body: scormLaunchInputSchema, response: { 201: scormLaunchSchema } },
    },
    async (request, reply) => {
      const access = await courseAccess(request, request.params.id);
      const { itemId, newAttempt } = request.body;
      const opened = await db.transaction(async (tx) => {
        const activity = await findScorm(tx, access, request.params.activityId);
        const pkg = await loadPackage(tx, activity.id, configFor(access, activity).packageId);
        const options = { pkg, userId: access.userId, itemId, now: app.now() };
        if (isStudent(access)) return openAttempt(tx, request, { ...options, courseId: access.course.id, newAttempt });
        if (!canInCourse(access, 'content.viewUnapproved')) throw forbidden();
        return openPreview(tx, options);
      });
      const { launch, token, item } = opened;
      return reply.code(201).send({
        launchId: launch.id,
        token,
        contentUrl: `${SCORM_CONTENT_PATH}/${token}/${item.path.split('/').map(encodeURIComponent).join('/')}${item.query}${item.fragment}`,
        mode: launch.mode,
        item: { id: item.id, title: item.title },
        attemptNumber: opened.attemptNumber,
        expiresAt: launch.expiresAt,
        elements: opened.elements,
      });
    },
  );

  app.put<{ Params: ActivityParams & { launchId: string }; Body: { values: ScormValue[]; finish: boolean } }>(
    '/courses/:id/activities/:activityId/scorm/launches/:launchId',
    // A full record of interactions and the suspend data fit with room to spare for JSON escaping.
    { ...write, bodyLimit: 2 * 1024 * 1024, schema: { params: scormLaunchParamsSchema, body: scormSaveInputSchema, response: { 200: scormSaveResultSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if (!isStudent(access)) throw forbidden('Only enrolled students have progress in a SCORM activity.');
      const { activityId, launchId } = request.params;
      const saved = await db.transaction(async (tx) => {
        await findScorm(tx, access, activityId);
        return saveValues(tx, request, { activityId, courseId: access.course.id, userId: access.userId, launchId, values: request.body.values, finish: request.body.finish, now: app.now() });
      });
      return { rejected: saved.rejected, itemStatus: studentStatus(saved.status), attemptStatus: saved.attemptCompleted ? 'completed' : 'in_progress' };
    },
  );

  // ---- Staff report ----

  app.get<{ Params: ActivityParams; Querystring: PaginationQuery }>(
    '/courses/:id/activities/:activityId/scorm/report',
    { ...read, schema: { params: courseActivityParamsSchema, querystring: paginationQuerySchema, response: { 200: scormReportSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      if (!canInCourse(access, 'quiz.viewResults')) throw forbidden();
      const activity = await findScorm(db, access, request.params.activityId);
      const scorm = readScormConfig(activity.approvedConfig ?? activity.config);
      if (!scorm) throw notFound('Activity');
      const { limit } = request.query;
      const after = decodeCursor(request.query.cursor, 'string');
      const sortKey = sql<string>`lower(${users.email})`;
      const rows = await db
        .select({ student: { id: users.id, email: users.email, givenName: users.givenName, familyName: users.familyName }, sortKey })
        .from(enrollments)
        .innerJoin(users, eq(users.id, enrollments.userId))
        .where(
          and(
            eq(enrollments.courseId, access.course.id),
            eq(enrollments.role, 'student'),
            eq(enrollments.status, 'active'),
            after ? sql`(${sortKey}, ${users.id}) > (${after.key}, ${after.id}::uuid)` : undefined,
          ),
        )
        .orderBy(asc(sortKey), asc(users.id))
        .limit(limit + 1);
      const page = toPage(rows, limit, (row) => [row.sortKey, row.student.id]);
      const attempts = await attemptsOf(db, activity.id, page.items.map((row) => row.student.id));
      return {
        gradingMethod: scorm.gradingMethod,
        items: page.items.map(({ student }) => {
          // Newest first.
          const own = attempts.filter((attempt) => attempt.userId === student.id);
          const counted = countedAttempt(own, scorm.gradingMethod);
          const percent = counted ? pointsOf(counted.score!) : null;
          return {
            student,
            status: own[0]?.status ?? 'not_started',
            scorePercent: percent,
            grade20: percent === null ? null : toScale20(percent, 100),
            totalSeconds: Math.round(own.reduce((sum, attempt) => sum + attempt.centiseconds, 0) / 100),
            attempts: own.length,
            lastOpenedAt: own.reduce<Date | null>((latest, attempt) => (latest && latest > attempt.lastOpenedAt ? latest : attempt.lastOpenedAt), null),
          };
        }),
        nextCursor: page.nextCursor,
      };
    },
  );

  app.post<{ Params: ActivityParams & { userId: string } }>(
    '/courses/:id/activities/:activityId/scorm/report/:userId/reset',
    { ...write, schema: { params: scormReportParamsSchema, response: { 200: scormResetResultSchema } } },
    async (request) => {
      const access = await courseAccess(request, request.params.id);
      // Like releasing grades: a reset can take a grade back, so it needs an instructor of this course.
      if (!canAsCourseRole(access, 'grades.release')) throw forbidden('Only instructors assigned to this course can reset attempts.');
      const now = app.now();
      return db.transaction(async (tx) => {
        const activity = await findScorm(tx, access, request.params.activityId);
        const { userId } = request.params;
        const attempt = await resetAttempt(tx, request, { activityId: activity.id, courseId: access.course.id, userId, byUserId: access.userId, now });
        await recordAudit(tx, request, {
          action: 'scorm.attempt_reset',
          entityType: 'scorm_attempt',
          entityId: attempt.id,
          before: { status: attempt.status, score: attempt.score, completedAt: attempt.completedAt },
          after: { activityId: activity.id, userId, attemptNumber: attempt.attemptNumber, resetAt: now },
        });
        return { userId, attemptNumber: attempt.attemptNumber, resetAt: now };
      });
    },
  );
};
