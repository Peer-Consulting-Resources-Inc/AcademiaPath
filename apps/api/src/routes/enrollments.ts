import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit } from '../audit.js';
import { notifyCourseAdded } from '../messaging/notify.js';
import { getAuth } from '../auth/hooks.js';
import type { Database } from '../db/client.js';
import { getPgError } from '../db/errors.js';
import {
  assignmentSubmissions,
  courses,
  enrollments,
  grades,
  quizAttempts,
  scormAttempts,
  tutorUsage,
  courseCertificates,
  users,
  type CourseRole,
  type EnrollmentStatus,
  studentGroupMembers,
} from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { activationPath, isSyntheticAddress, issueInvitation } from '../users/accounts.js';
import { activationLinksCsv, ImportFileError, MAX_IMPORT_ROWS, parseEnrollmentCsv, type ActivationLink, type ImportField, type ParsedFile, type ParsedRow } from '../users/bulk-onboarding.js';
import { courseIdParamsSchema, enrollmentSchema } from './course-schemas.js';
import { auditInvitation } from './users.js';
import {
  enrollmentImportBodySchema,
  enrollmentImportResultSchema,
  enrollmentParamsSchema,
  enrollmentUpdateSchema,
  type ImportErrorCode,
} from './user-schemas.js';

type EnrollmentParams = { id: string; enrollmentId: string };
type Outcome = 'enroll' | 'create_account' | 'unchanged' | 'error';
type PlannedRow = ParsedRow & { outcome: Outcome; userId?: string };
type ImportBody = { csv: string; apply: boolean; identityConfirmed: boolean };

const enrollmentNotFound = () => new ApiProblem(404, 'NOT_FOUND', 'Enrollment not found.');
/** New accounts without a preferred_language get the institution's language (the users table default). */
const DEFAULT_LOCALE = 'es' as const;

const summarize = (rows: PlannedRow[]) => ({
  total: rows.length,
  enroll: rows.filter((r) => r.outcome === 'enroll').length,
  createAccount: rows.filter((r) => r.outcome === 'create_account').length,
  unchanged: rows.filter((r) => r.outcome === 'unchanged').length,
  errors: rows.filter((r) => r.outcome === 'error').length,
});

/**
 * Decides each valid row against the database: an existing account is enrolled (or is already enrolled, or cannot be),
 * a missing one is created when the file has names for it. Columns other than the email are ignored for existing
 * accounts (an import never changes an account).
 */
async function planRows(executor: Pick<Database, 'select'>, courseId: string, parsed: ParsedFile): Promise<PlannedRow[]> {
  const valid = parsed.rows.filter((r) => !r.errorCode);
  const emails = valid.map((r) => r.email);
  const known = emails.length
    ? await executor
        .select({ email: sql<string>`lower(${users.email})`, id: users.id, isActive: users.isActive, role: enrollments.role, status: enrollments.status })
        .from(users)
        .leftJoin(enrollments, and(eq(enrollments.userId, users.id), eq(enrollments.courseId, courseId)))
        .where(sql`lower(${users.email}) IN (${sql.join(emails.map((e) => sql`${e}`), sql`, `)})`)
    : [];
  const byEmail = new Map(known.map((k) => [k.email, k]));
  const ids = valid.map((r) => r.institutionalId).filter((id): id is string => Boolean(id));
  const taken = new Set(
    ids.length ? (await executor.select({ id: users.institutionalId }).from(users).where(inArray(users.institutionalId, ids))).map((row) => row.id) : [],
  );
  const idsInFile = new Set<string>();
  return parsed.rows.map((row): PlannedRow => {
    if (row.errorCode) return { ...row, outcome: 'error' };
    const fail = (errorCode: ImportErrorCode, errorField: ImportField): PlannedRow => ({ ...row, outcome: 'error', errorCode, errorField });
    const match = byEmail.get(row.email);
    if (match) {
      if (!match.isActive) return fail('USER_INACTIVE', 'email');
      if (match.role !== null && match.role !== 'student') return fail('ROLE_CONFLICT', 'email');
      if (match.role === 'student' && match.status !== 'active') return fail('ENROLLMENT_INACTIVE', 'email');
      if (match.role === 'student') return { ...row, outcome: 'unchanged' };
      return { ...row, outcome: 'enroll', userId: match.id };
    }
    // A file without name columns (the original email[,role] format) only enrolls existing accounts.
    if (!parsed.hasNameColumns) return fail('USER_NOT_FOUND', 'email');
    if (!row.givenName) return fail('NAME_REQUIRED', 'given_name');
    if (!row.familyName) return fail('NAME_REQUIRED', 'family_name');
    if (row.institutionalId) {
      if (taken.has(row.institutionalId) || idsInFile.has(row.institutionalId)) return fail('INSTITUTIONAL_ID_TAKEN', 'institutional_id');
      idsInFile.add(row.institutionalId);
    }
    return { ...row, outcome: 'create_account' };
  });
}

/** The activation links file name: course code and local date and time, e.g. activation-links-ITIL-2026-2-20261208-1530.csv. */
function linksFilename(courseCode: string, at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `activation-links-${courseCode.replace(/[^A-Za-z0-9-]/g, '')}-${part('year')}${part('month')}${part('day')}-${part('hour')}${part('minute')}.csv`;
}

/**
 * Administrator enrollment management beyond `POST /courses/:id/enrollments` (in courses.ts): changing a
 * course role or status, and a validated, previewable CSV import of student enrollments.
 */
export const enrollmentRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const adminWrite = { preValidation: [app.requireAuth, app.requireCsrf, app.requireAdministrator] };

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  app.put<{ Params: EnrollmentParams; Body: { role?: CourseRole; status?: EnrollmentStatus } }>(
    '/courses/:id/enrollments/:enrollmentId',
    { ...adminWrite, schema: { params: enrollmentParamsSchema, body: enrollmentUpdateSchema, response: { 200: enrollmentSchema } } },
    async (request) => {
      return db.transaction(async (tx) => {
        // Scoped to the course in the path: an enrollment of another course is "not found".
        const [row] = await tx
          .select({ enrollment: enrollments, user: { id: users.id, email: users.email, givenName: users.givenName, familyName: users.familyName, isActive: users.isActive } })
          .from(enrollments)
          .innerJoin(users, eq(users.id, enrollments.userId))
          .where(and(eq(enrollments.id, request.params.enrollmentId), eq(enrollments.courseId, request.params.id)))
          .for('update', { of: enrollments });
        if (!row) throw enrollmentNotFound();
        const { enrollment, user } = row;
        const role = request.body.role ?? enrollment.role;
        const status = request.body.status ?? enrollment.status;
        const { isActive: _isActive, ...publicUser } = user;
        const present = (e: typeof enrollment) => ({ id: e.id, courseId: e.courseId, role: e.role, status: e.status, createdAt: e.createdAt, user: publicUser });
        if (role === enrollment.role && status === enrollment.status) return present(enrollment);

        if (enrollment.role === 'student' && role !== 'student') {
          const hasWork = async () => {
            for (const table of [quizAttempts, scormAttempts, assignmentSubmissions, grades]) {
              const [found] = await tx.select({ one: sql`1` }).from(table).where(eq(table.enrollmentId, enrollment.id)).limit(1);
              if (found) return true;
            }
            return false;
          };
          if (await hasWork()) {
            throw new ApiProblem(409, 'ENROLLMENT_HAS_STUDENT_WORK', 'This student has quiz attempts, submissions or grades in the course. Set the enrollment inactive instead.');
          }
        }
        if (status === 'active' && enrollment.status !== 'active' && !user.isActive) {
          throw new ApiProblem(422, 'USER_INACTIVE', 'The user account is not active.');
        }

        // AP-FIX-02: a reactivation restarts the enrollment's active period (the at-risk report measures from it).
        const reactivated = status === 'active' && enrollment.status !== 'active';
        const [updated] = await tx
          .update(enrollments)
          .set({ role, status, ...(reactivated ? { activatedAt: app.now() } : {}) })
          .where(eq(enrollments.id, enrollment.id))
          .returning();
        if (!updated) throw enrollmentNotFound();
        await recordAudit(tx, request, {
          action: 'enrollment.updated',
          entityType: 'enrollment',
          entityId: enrollment.id,
          before: { courseId: enrollment.courseId, userId: enrollment.userId, role: enrollment.role, status: enrollment.status },
          after: { courseId: updated.courseId, userId: updated.userId, role: updated.role, status: updated.status },
        });
        if (reactivated) await notifyCourseAdded(tx, updated.courseId, [updated.userId], app.now());
        return present(updated);
      });
    },
  );

  app.delete<{ Params: EnrollmentParams }>(
    '/courses/:id/enrollments/:enrollmentId',
    { ...adminWrite, schema: { params: enrollmentParamsSchema } },
    async (request, reply) => {
      await db.transaction(async (tx) => {
        // Scoped to the course in the path: an enrollment of another course is "not found".
        const [enrollment] = await tx
          .select()
          .from(enrollments)
          .where(and(eq(enrollments.id, request.params.enrollmentId), eq(enrollments.courseId, request.params.id)))
          .for('update');
        if (!enrollment) throw enrollmentNotFound();
        // Only a mistaken enrollment without any history can be removed; history is never deleted.
        // AP-028: group memberships (current or past) are history too.
        const [membership] = await tx
          .select({ one: sql`1` })
          .from(studentGroupMembers)
          .where(and(eq(studentGroupMembers.courseId, enrollment.courseId), eq(studentGroupMembers.userId, enrollment.userId)))
          .limit(1);
        for (const table of [quizAttempts, scormAttempts, assignmentSubmissions, grades, tutorUsage, courseCertificates]) {
          const [found] = membership ? [membership] : await tx.select({ one: sql`1` }).from(table).where(eq(table.enrollmentId, enrollment.id)).limit(1);
          if (found) {
            throw new ApiProblem(
              409,
              'ENROLLMENT_HAS_HISTORY',
              'This enrollment has quiz attempts, submissions, grades, tutor activity or certificates. Set it inactive instead; its history is kept.',
            );
          }
        }
        await tx.delete(enrollments).where(eq(enrollments.id, enrollment.id));
        await recordAudit(tx, request, {
          action: 'enrollment.deleted',
          entityType: 'enrollment',
          entityId: enrollment.id,
          before: { courseId: enrollment.courseId, userId: enrollment.userId, role: enrollment.role, status: enrollment.status },
          after: null,
        });
      });
      return reply.code(204).send();
    },
  );

  /**
   * AP-ENROLL-02 bulk student onboarding (administrators only, like every enrollment change). Preview plans each row
   * and changes nothing. Apply re-plans inside one transaction and either does everything or nothing: it creates the
   * missing accounts (students, `user` system role), enrolls every row, issues the new accounts' activation links
   * through ACCOUNT_INVITATION_DELIVERY, and records one summary audit (counts and the file's SHA-256, never emails)
   * next to the usual per-account, per-enrollment and per-link records (never a token). Issued links come back once,
   * in `activationLinks` (a CSV file for the administrator); only their hashes are stored. Re-applying the same file
   * changes nothing and records nothing.
   */
  app.post<{ Params: { id: string }; Body: ImportBody }>(
    '/courses/:id/enrollments/import',
    { ...adminWrite, schema: { params: courseIdParamsSchema, body: enrollmentImportBodySchema, response: { 200: enrollmentImportResultSchema } } },
    async (request, reply) => {
      // The apply response can carry activation links: no browser or proxy may keep a copy (like the user routes).
      reply.header('cache-control', 'no-store');
      const [course] = await db.select({ id: courses.id, code: courses.code }).from(courses).where(eq(courses.id, request.params.id));
      if (!course) throw new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
      let parsed: ParsedFile;
      try {
        parsed = parseEnrollmentCsv(request.body.csv);
      } catch (error) {
        if (error instanceof ImportFileError) throw new ApiProblem(422, error.code, error.message);
        throw error;
      }
      if (parsed.rows.length > MAX_IMPORT_ROWS) {
        throw new ApiProblem(422, 'IMPORT_TOO_LARGE', `Import at most ${MAX_IMPORT_ROWS} rows at a time.`);
      }
      const delivery = config.accounts.invitationDelivery;
      type Invitations = { status: 'issued' | 'disabled' | 'synthetic_only'; issued: number; notIssued: number } | null;
      type Links = { filename: string; count: number; expiresAt: Date; csv: string } | null;
      const report = (rows: PlannedRow[], applied: boolean, invitations: Invitations = null, activationLinks: Links = null) => ({
        applied,
        delivery,
        rows: rows.map((row) => ({
          line: row.line,
          email: row.email,
          givenName: row.givenName,
          familyName: row.familyName,
          role: row.outcome === 'error' ? null : 'student',
          outcome: row.outcome,
          errorCode: row.errorCode,
          errorField: row.errorField,
        })),
        summary: summarize(rows),
        invitations,
        activationLinks,
      });

      if (!request.body.apply) return report(await planRows(db, course.id, parsed), false);

      try {
        return await db.transaction(async (tx) => {
          const rows = await planRows(tx, course.id, parsed);
          const errors = rows.filter((r) => r.outcome === 'error').length;
          if (errors > 0) {
            throw new ApiProblem(422, 'IMPORT_HAS_ERRORS', `${errors} row(s) have errors, so nothing was applied. Preview the file to see them.`);
          }
          const creating = rows.filter((r) => r.outcome === 'create_account');
          if (creating.length && delivery === 'administrator_handoff' && request.body.identityConfirmed !== true) {
            throw new ApiProblem(
              422,
              'INVITATION_CONFIRMATION_REQUIRED',
              "Confirm that you verified these people's identities and will give each of them their activation link privately.",
            );
          }
          const changing = rows.filter((r) => r.outcome === 'create_account' || r.outcome === 'enroll');
          if (!changing.length) return report(rows, true);

          const auth = getAuth(request);
          const issued: ActivationLink[] = [];
          let notIssued = 0;
          const origin = typeof request.headers.origin === 'string' && config.allowedOrigins.includes(request.headers.origin) ? request.headers.origin : config.allowedOrigins[0]!;
          for (const row of creating) {
            const values = {
              email: row.email,
              givenName: row.givenName!,
              familyName: row.familyName!,
              institutionalId: row.institutionalId,
              systemRole: 'user' as const,
              preferredLocale: row.preferredLocale ?? DEFAULT_LOCALE,
              isActive: true,
            };
            const [created] = await tx.insert(users).values(values).returning({ id: users.id });
            if (!created) throw new Error('User was not created');
            row.userId = created.id;
            const { institutionalId, ...audited } = values;
            await recordAudit(tx, request, {
              action: 'user.created',
              entityType: 'user',
              entityId: created.id,
              before: null,
              after: { ...audited, ...(institutionalId ? { institutionalId } : {}), source: 'csv_import' },
            });
          }
          for (const row of changing) {
            const [enrollment] = await tx.insert(enrollments).values({ courseId: course.id, userId: row.userId!, role: 'student' }).returning();
            if (!enrollment) throw new Error('Enrollment was not created');
            await recordAudit(tx, request, {
              action: 'enrollment.created',
              entityType: 'enrollment',
              entityId: enrollment.id,
              before: null,
              after: { courseId: course.id, userId: enrollment.userId, role: enrollment.role, status: enrollment.status, source: 'csv_import' },
            });
          }
          await notifyCourseAdded(tx, course.id, changing.map((row) => row.userId!), app.now());
          for (const row of creating) {
            // The same rules as one account: never with delivery disabled; local links only for synthetic addresses.
            if (delivery === 'disabled' || (delivery === 'local_link' && !isSyntheticAddress(row.email))) {
              notIssued += 1;
              continue;
            }
            const invitation = await issueInvitation(tx, { userId: row.userId!, createdByUserId: auth.user.id, ttlHours: config.accounts.invitationTtlHours });
            await auditInvitation(tx, request, row.userId!, invitation, delivery);
            issued.push({ email: row.email, givenName: row.givenName!, familyName: row.familyName!, link: `${origin}${activationPath(invitation.token)}`, expiresAt: invitation.expiresAt });
          }
          const summary = summarize(rows);
          await recordAudit(tx, request, {
            action: 'enrollments.imported',
            entityType: 'course',
            entityId: course.id,
            before: null,
            after: {
              enrolled: changing.length,
              accountsCreated: creating.length,
              unchanged: summary.unchanged,
              total: summary.total,
              invitationsIssued: issued.length,
              delivery,
              fileSha256: createHash('sha256').update(request.body.csv, 'utf8').digest('hex'),
            },
          });
          const invitations: Invitations = creating.length
            ? { status: delivery === 'disabled' ? 'disabled' : issued.length ? 'issued' : 'synthetic_only', issued: issued.length, notIssued }
            : null;
          const links: Links = issued.length
            ? {
                filename: linksFilename(course.code, app.now(), config.institution.timeZone),
                count: issued.length,
                expiresAt: issued[0]!.expiresAt,
                csv: activationLinksCsv(issued, parsed.delimiter),
              }
            : null;
          return report(rows, true, invitations, links);
        });
      } catch (error) {
        // A concurrent change (an account or enrollment created meanwhile) made a planned row stale: all rolled back.
        if (getPgError(error)?.code === '23505') {
          throw new ApiProblem(409, 'IMPORT_CONFLICT', 'Accounts or enrollments changed while importing; nothing was applied. Preview again.');
        }
        throw error;
      }
    },
  );
};
