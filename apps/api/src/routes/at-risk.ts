/**
 * AP-ANALYTICS-01 at-risk students report (rule-based indicators for teaching staff; nothing is stored about students).
 *
 * - GET  /courses/:id/at-risk             the course's students with an active enrollment: level, signals with reasons
 *                                         and numbers, last activity, completion, released-grade average, missing work.
 *                                         Sorted (`sort`, `order`), filtered by `level`, paginated like the progress list.
 * - GET  /courses/:id/at-risk/export.csv  the same rows as CSV (gradebook CSV style: quoted fields, formulas neutralized).
 * - GET  /courses/:id/at-risk/thresholds  the course's thresholds (or the defaults).
 * - PUT  /courses/:id/at-risk/thresholds  change them (CSRF; audited as course_risk_thresholds.updated).
 *
 * Reading: instructors, non-editing instructors and administrators (`risk.view`); changing thresholds: instructors and
 * administrators (`risk.configure`). Without access to the course: 404; the design team and students: 403.
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { reasonIn, type RiskLevel, type RiskSignal, type RiskThresholds } from '../analytics/at-risk.js';
import { buildAtRiskReport, loadRiskThresholds, thresholdValues, type AtRiskStudent, type StoredThresholds } from '../analytics/at-risk-report.js';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, type CourseAccess, type CoursePermission } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { courseRiskThresholds } from '../db/schema/index.js';
import { toCsv } from '../grading/csv.js';
import { ApiProblem } from '../http/errors.js';
import { decodeCursor, encodeCursor, type PaginationQuery } from '../http/pagination.js';
import { closeExpiredAttempts } from '../quizzes/attempts.js';
import { atRiskExportQuerySchema, atRiskQuerySchema, atRiskReportSchema, riskThresholdsInputSchema, riskThresholdsSchema, type RiskSort } from './at-risk-schemas.js';
import { courseIdParamsSchema } from './course-schemas.js';

type CourseParams = { id: string };
type Listing = { level?: RiskLevel; sort: RiskSort; order?: 'asc' | 'desc' };
type ExportListing = Listing & { language: 'en' | 'es' };

/** One consistent snapshot for every figure in a response, even while other requests write. */
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
const LEVEL_SCORE: Record<RiskLevel, number> = { high: 2, medium: 1, none: 0 };
const collator = new Intl.Collator('es', { sensitivity: 'base' });

const byName = (a: AtRiskStudent, b: AtRiskStudent) =>
  collator.compare(a.student.familyName, b.student.familyName) || collator.compare(a.student.givenName, b.student.givenName) || collator.compare(a.student.email, b.student.email);

/** Each sort key compared ascending, and its natural direction (riskiest, longest inactive, lowest first...). */
const SORTS: Record<RiskSort, { compare: (a: AtRiskStudent, b: AtRiskStudent) => number; natural: 'asc' | 'desc' }> = {
  risk: {
    compare: (a, b) => LEVEL_SCORE[a.level] - LEVEL_SCORE[b.level] || a.signals.length - b.signals.length || a.missingCount - b.missingCount,
    natural: 'desc',
  },
  name: { compare: () => 0, natural: 'asc' },
  lastActivity: { compare: (a, b) => (a.lastActivityAt?.getTime() ?? -Infinity) - (b.lastActivityAt?.getTime() ?? -Infinity), natural: 'asc' },
  completion: { compare: (a, b) => (a.completionPercent ?? -1) - (b.completionPercent ?? -1), natural: 'asc' },
  average: { compare: (a, b) => (a.releasedAverage ?? Infinity) - (b.releasedAverage ?? Infinity), natural: 'asc' },
  missing: { compare: (a, b) => a.missingCount - b.missingCount, natural: 'desc' },
};

function ordered(students: AtRiskStudent[], listing: Listing): AtRiskStudent[] {
  const sort = SORTS[listing.sort];
  const direction = (listing.order ?? sort.natural) === 'asc' ? 1 : -1;
  return students
    .filter((student) => !listing.level || student.level === listing.level)
    .sort((a, b) => direction * sort.compare(a, b) || byName(a, b) || a.enrollmentId.localeCompare(b.enrollmentId));
}

const signalView = (signal: RiskSignal) => (signal.type === 'inactivity' ? { ...signal, lastActivityAt: signal.lastActivityAt?.toISOString() ?? null } : signal);
const studentView = (row: AtRiskStudent) => ({
  student: row.student,
  level: row.level,
  signals: row.signals.map(signalView),
  missingAssignments: row.missingAssignments.map((m) => ({ activityId: m.activityId, title: m.title, deadline: m.deadline.toISOString() })),
  missingCount: row.missingCount,
  releasedAverage: row.releasedAverage,
  releasedGrades: row.releasedGrades,
  completionPercent: row.completionPercent,
  lastActivityAt: row.lastActivityAt?.toISOString() ?? null,
  daysInactive: row.daysInactive,
});
const thresholdsView = (t: StoredThresholds) => ({ ...thresholdValues(t), isDefault: t.isDefault, updatedAt: t.updatedAt?.toISOString() ?? null });

export const atRiskRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  async function allowed(request: FastifyRequest, courseId: string, permission: CoursePermission, detail: string): Promise<CourseAccess> {
    const access = await getCourseAccess(db, getAuth(request).user, courseId);
    if (!access) throw new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
    if (!canInCourse(access, permission)) throw new ApiProblem(403, 'FORBIDDEN', detail);
    return access;
  }
  const reader = (request: FastifyRequest, courseId: string) => allowed(request, courseId, 'risk.view', 'Only the course’s teaching staff can see the at-risk report.');

  /** The whole report: expired quiz attempts are closed first (as for progress), then one consistent snapshot. */
  async function report(request: FastifyRequest, access: CourseAccess) {
    const courseId = access.course.id;
    await db.transaction((tx) => closeExpiredAttempts(tx, request, { courseId }));
    return db.transaction(async (tx) => {
      const thresholds = await loadRiskThresholds(tx, courseId);
      const built = await buildAtRiskReport(tx, access.course, { now: app.now(), timeZone: app.config.institution.timeZone, thresholds });
      return { thresholds, ...built };
    }, SNAPSHOT);
  }
  const summaryOf = (students: AtRiskStudent[]) => {
    const summary = { high: 0, medium: 0, none: 0, total: students.length };
    for (const student of students) summary[student.level] += 1;
    return summary;
  };

  app.get<{ Params: CourseParams; Querystring: PaginationQuery & Listing }>(
    '/courses/:id/at-risk',
    { ...authenticated, schema: { params: courseIdParamsSchema, querystring: atRiskQuerySchema, response: { 200: atRiskReportSchema } } },
    async (request, reply) => {
      const access = await reader(request, request.params.id);
      // Information about students: never kept by a browser or a shared cache.
      reply.header('cache-control', 'no-store');
      const { limit } = request.query;
      const after = decodeCursor(request.query.cursor, 'number');
      const result = await report(request, access);
      const rows = ordered(result.students, request.query);
      // The cursor names the last row shown; if it moved since (the figures change as students work), its last position.
      let start = 0;
      if (after) {
        const index = rows.findIndex((row) => row.enrollmentId === after.id);
        start = index >= 0 ? index + 1 : Math.min(Math.max(after.key + 1, 0), rows.length);
      }
      const page = rows.slice(start, start + limit);
      const last = page.at(-1);
      return {
        generatedAt: result.generatedAt.toISOString(),
        course: result.course,
        thresholds: thresholdsView(result.thresholds),
        summary: summaryOf(result.students),
        items: page.map(studentView),
        nextCursor: start + limit < rows.length && last ? encodeCursor(start + page.length - 1, last.enrollmentId) : null,
      };
    },
  );

  app.get<{ Params: CourseParams; Querystring: ExportListing }>(
    '/courses/:id/at-risk/export.csv',
    { ...authenticated, schema: { params: courseIdParamsSchema, querystring: atRiskExportQuerySchema } },
    async (request, reply) => {
      const access = await reader(request, request.params.id);
      const result = await report(request, access);
      const rows = ordered(result.students, request.query);
      const header = ['student_id', 'student_email', 'student_name', 'risk_level', 'signals', 'reasons', 'missing_count', 'missing_assignments', 'released_average_percent', 'released_grades', 'completion_percent', 'last_activity_at', 'days_inactive'];
      const lines: Array<Array<string | number | null>> = [header];
      for (const row of rows) {
        lines.push([
          row.student.id,
          row.student.email,
          `${row.student.givenName} ${row.student.familyName}`,
          row.level,
          row.signals.map((s) => s.type).join('; '),
          // AP-FIX-02: in the requester's interface language (the headers stay the same machine names).
          row.signals.map((s) => reasonIn(s, request.query.language)).join('; '),
          row.missingCount,
          row.missingAssignments.map((m) => m.title).join('; '),
          row.releasedAverage,
          row.releasedGrades,
          row.completionPercent,
          row.lastActivityAt?.toISOString() ?? null,
          row.daysInactive,
        ]);
      }
      const summary = summaryOf(rows);
      await recordAudit(db, request, {
        action: 'course_risk.exported',
        entityType: 'course',
        entityId: access.course.id,
        before: null,
        after: { students: rows.length, high: summary.high, medium: summary.medium },
      });
      const safeCode = access.course.code.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="at-risk-${safeCode}.csv"`)
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(toCsv(lines));
    },
  );

  app.get<{ Params: CourseParams }>(
    '/courses/:id/at-risk/thresholds',
    { ...authenticated, schema: { params: courseIdParamsSchema, response: { 200: riskThresholdsSchema } } },
    async (request) => {
      const access = await reader(request, request.params.id);
      return thresholdsView(await loadRiskThresholds(db, access.course.id));
    },
  );

  app.put<{ Params: CourseParams; Body: RiskThresholds }>(
    '/courses/:id/at-risk/thresholds',
    { ...authenticatedWrite, schema: { params: courseIdParamsSchema, body: riskThresholdsInputSchema, response: { 200: riskThresholdsSchema } } },
    async (request) => {
      const access = await allowed(request, request.params.id, 'risk.configure', 'Only instructors of this course and administrators can change the at-risk thresholds.');
      const values = thresholdValues(request.body);
      const { user } = getAuth(request);
      return db.transaction(async (tx) => {
        const before = await loadRiskThresholds(tx, access.course.id, { lock: true });
        const at = app.now();
        await tx
          .insert(courseRiskThresholds)
          .values({ courseId: access.course.id, ...values, updatedByUserId: user.id, createdAt: at, updatedAt: at })
          .onConflictDoUpdate({ target: courseRiskThresholds.courseId, set: { ...values, updatedByUserId: user.id, updatedAt: at } });
        await recordAudit(tx, request, {
          action: 'course_risk_thresholds.updated',
          entityType: 'course',
          entityId: access.course.id,
          before: thresholdValues(before),
          after: values,
        });
        return thresholdsView({ ...values, isDefault: false, updatedAt: at });
      });
    },
  );
};
