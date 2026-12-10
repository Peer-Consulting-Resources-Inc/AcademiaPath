/**
 * AP-AUDIT-01: the audit log for administrators. Everyone else gets the existing conventions (401 without a session,
 * 403 FORBIDDEN for any course role or none); there is no course-level viewer.
 *
 *   GET /audit-log               filtered entries, newest first, cursor paging (date range required, at most 366 days)
 *   GET /audit-log/{id}          one entry with its before/after data
 *   GET /audit-log/export.csv    the same filters as a CSV file, at most 10,000 rows (422 EXPORT_TOO_LARGE above),
 *                                formula-escaped, no-store; the export is itself audited (filters and row count only)
 *
 * Recorded data is shown through redact(): older rows' feedback, comments and reasons, and anything secret-like, appear
 * as "[redacted]". Rows are never rewritten (append-only). IP addresses stay visible to administrators.
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit } from '../audit.js';
import { auditCountQuery, auditEntryQuery, auditListQuery, type AuditCursor, type AuditFilters, type AuditRow } from '../audit-log/query.js';
import { redact } from '../audit-log/redact.js';
import { toCsv } from '../grading/csv.js';
import { ApiProblem } from '../http/errors.js';
import { decodeCursor, toPage } from '../http/pagination.js';
import {
  MAX_AUDIT_EXPORT_ROWS,
  MAX_AUDIT_RANGE_DAYS,
  auditEntryDetailSchema,
  auditEntryParamsSchema,
  auditLogExportQuerySchema,
  auditLogPageSchema,
  auditLogQuerySchema,
  type AuditLogExportQuery,
  type AuditLogQuery,
} from './audit-log-schemas.js';

const DAY_MS = 86_400_000;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** A real calendar date (the format check alone accepts 2026-02-30 in some modes), as a UTC midnight timestamp. */
function calendarDay(value: string, field: string): number {
  const at = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) {
    throw new ApiProblem(400, 'VALIDATION_ERROR', `${field} must be a calendar date (YYYY-MM-DD).`);
  }
  return at;
}

function filtersOf(query: AuditLogExportQuery): AuditFilters {
  const from = calendarDay(query.from, 'from');
  const to = calendarDay(query.to, 'to');
  if (to < from) throw new ApiProblem(422, 'RANGE_INVALID', 'The date range must end on or after the day it starts.');
  if ((to - from) / DAY_MS + 1 > MAX_AUDIT_RANGE_DAYS) throw new ApiProblem(422, 'RANGE_INVALID', `A date range can cover at most ${MAX_AUDIT_RANGE_DAYS} days.`);
  return {
    from: query.from,
    to: query.to,
    actorId: query.actorId ?? null,
    actions: query.action?.length ? [...query.action].sort() : null,
    entityType: query.entityType ?? null,
    entityId: query.entityId ?? null,
    courseId: query.courseId ?? null,
  };
}

function cursorOf(value: string | undefined): AuditCursor | null {
  const decoded = decodeCursor(value, 'string');
  if (!decoded) return null;
  if (!CURSOR_TIME.test(decoded.key)) throw new ApiProblem(400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  return { at: decoded.key, id: decoded.id };
}

function entryView(row: AuditRow) {
  return {
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    actor: row.actor_id ? { id: row.actor_id, name: `${row.actor_given_name ?? ''} ${row.actor_family_name ?? ''}`.trim(), email: row.actor_email ?? '' } : null,
    course: row.course_id ? { id: row.course_id, code: row.course_code ?? '', title: row.course_title ?? '' } : null,
    ipAddress: row.ip_address,
  };
}

const asObject = (value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** before, after and any other recorded keys (sign-ins record a session id), redacted. */
function recordedData(row: AuditRow) {
  const { before, after, ...context } = row.metadata ?? {};
  return {
    before: redact(asObject(before)),
    after: redact(asObject(after)),
    context: Object.keys(context).length ? redact(context) : null,
  };
}

/** `2026-12-10T09:26:36.123-05:00`: the time in the institution time zone, with its offset. */
function localTime(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const offset = parts.timeZoneName === 'GMT' ? '+00:00' : String(parts.timeZoneName).replace('GMT', '');
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}${offset}`;
}

const json = (value: unknown) => (value === null ? '' : JSON.stringify(value));

export const auditLogRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const adminRead = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const timeZone = config.institution.timeZone;

  app.get<{ Querystring: AuditLogQuery }>('/audit-log', { ...adminRead, schema: { querystring: auditLogQuerySchema, response: { 200: auditLogPageSchema } } }, async (request) => {
    const filters = filtersOf(request.query);
    const cursor = cursorOf(request.query.cursor);
    const { limit } = request.query;
    const result = await db.execute(auditListQuery(filters, { timeZone, limit: limit + 1, cursor }));
    const page = toPage(result.rows as AuditRow[], limit, (row) => [row.cursor_at, row.id]);
    return { items: page.items.map(entryView), nextCursor: page.nextCursor };
  });

  app.get<{ Querystring: AuditLogExportQuery }>('/audit-log/export.csv', { ...adminRead, schema: { querystring: auditLogExportQuerySchema } }, async (request, reply) => {
    const filters = filtersOf(request.query);
    const counted = await db.execute(auditCountQuery(filters, { timeZone, cap: MAX_AUDIT_EXPORT_ROWS + 1 }));
    if ((counted.rows[0] as { n: number }).n > MAX_AUDIT_EXPORT_ROWS) {
      throw new ApiProblem(
        422,
        'EXPORT_TOO_LARGE',
        `More than ${MAX_AUDIT_EXPORT_ROWS.toLocaleString('en-US')} entries match these filters. Narrow the date range or add filters, then export again.`,
      );
    }
    const result = await db.execute(auditListQuery(filters, { timeZone, limit: MAX_AUDIT_EXPORT_ROWS, cursor: null, withMetadata: true }));
    const rows = result.rows as AuditRow[];
    const lines: Array<Array<string | null>> = [['created_at', 'actor_name', 'actor_email', 'action', 'entity_type', 'entity_id', 'course_code', 'ip_address', 'before', 'after', 'context']];
    for (const row of rows) {
      const entry = entryView(row);
      const data = recordedData(row);
      lines.push([
        localTime(new Date(row.created_at), timeZone),
        entry.actor?.name ?? '',
        entry.actor?.email ?? '',
        entry.action,
        entry.entityType,
        entry.entityId ?? '',
        entry.course?.code ?? '',
        entry.ipAddress ?? '',
        json(data.before),
        json(data.after),
        json(data.context),
      ]);
    }
    // Filters and the row count only: no emails, names or row contents.
    await recordAudit(db, request, {
      action: 'audit_log.exported',
      entityType: 'audit_log',
      entityId: null,
      before: null,
      after: { filters, rowCount: rows.length },
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-log-${filters.from.replaceAll('-', '')}-${filters.to.replaceAll('-', '')}.csv"`)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(toCsv(lines));
  });

  app.get<{ Params: { id: string } }>('/audit-log/:id', { ...adminRead, schema: { params: auditEntryParamsSchema, response: { 200: auditEntryDetailSchema } } }, async (request) => {
    const result = await db.execute(auditEntryQuery(request.params.id));
    const row = result.rows[0] as AuditRow | undefined;
    if (!row) throw new ApiProblem(404, 'NOT_FOUND', 'Audit entry not found.');
    return { ...entryView(row), ...recordedData(row) };
  });
};
