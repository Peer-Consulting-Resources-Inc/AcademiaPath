/**
 * AP-AUDIT-01: the SQL behind the audit log viewer (list, one entry, CSV export). The routes and the index test
 * (test/audit/audit-log-performance.test.ts) use these builders, so what is measured is what runs.
 *
 * - Dates are calendar days in the institution time zone: [from 00:00, the day after `to` 00:00).
 * - Newest first, ordered by (created_at, id); the cursor holds the last row's exact time (microseconds, UTC) and id.
 * - A row's course: the entity itself when it is a course, else the course id the row recorded (after, else before),
 *   else the course its entity belongs to now (an activity's section, a submission, a grade, ...). Only half of the
 *   writers record a course id, so the course filter also matches rows through their entity. Indexes: created_at,
 *   (action, created_at, id), actor, (entity_type, entity_id) and the recorded course id (migration 0045).
 */
import { sql, type SQL } from 'drizzle-orm';

export type AuditFilters = {
  from: string;
  to: string;
  actorId?: string | null;
  actions?: readonly string[] | null;
  entityType?: string | null;
  entityId?: string | null;
  courseId?: string | null;
};
/** The last row of a page: created_at as `YYYY-MM-DDTHH:MM:SS.ffffffZ` (UTC, microseconds) and its id. */
export type AuditCursor = { at: string; id: string };

/** Where each kind of entity says which course it belongs to (entity type → table, id column, course column). */
const COURSE_OF_ENTITY: Record<string, { from: SQL; id: SQL; course: SQL }> = {
  activity: { from: sql`activities t JOIN sections t2 ON t2.id = t.section_id`, id: sql`t.id`, course: sql`t2.course_id` },
  section: { from: sql`sections t`, id: sql`t.id`, course: sql`t.course_id` },
  resource_folder: { from: sql`resource_folders t`, id: sql`t.id`, course: sql`t.course_id` },
  enrollment: { from: sql`enrollments t`, id: sql`t.id`, course: sql`t.course_id` },
  student_group: { from: sql`student_groups t`, id: sql`t.id`, course: sql`t.course_id` },
  calendar_event: { from: sql`calendar_events t`, id: sql`t.id`, course: sql`t.course_id` },
  session_recording: { from: sql`session_recordings t`, id: sql`t.id`, course: sql`t.course_id` },
  announcement: { from: sql`announcements t`, id: sql`t.id`, course: sql`t.course_id` },
  assignment_submission: { from: sql`assignment_submissions t`, id: sql`t.id`, course: sql`t.course_id` },
  grade: { from: sql`grades t`, id: sql`t.id`, course: sql`t.course_id` },
  scorm_attempt: { from: sql`scorm_attempts t`, id: sql`t.id`, course: sql`t.course_id` },
  quiz_attempt: { from: sql`quiz_attempts t`, id: sql`t.id`, course: sql`t.course_id` },
  rubric_template: { from: sql`rubric_templates t`, id: sql`t.id`, course: sql`t.course_id` },
  certificate: { from: sql`course_certificates t`, id: sql`t.id`, course: sql`t.course_id` },
  forum_topic: { from: sql`forum_topics t`, id: sql`t.id`, course: sql`t.course_id` },
  forum_post: { from: sql`forum_posts t`, id: sql`t.id`, course: sql`t.course_id` },
  conversation: { from: sql`conversations t`, id: sql`t.id`, course: sql`t.course_id` },
  message: { from: sql`messages t JOIN conversations t2 ON t2.id = t.conversation_id`, id: sql`t.id`, course: sql`t2.course_id` },
  document: { from: sql`course_documents t JOIN activities t2 ON t2.id = t.activity_id JOIN sections t3 ON t3.id = t2.section_id`, id: sql`t.id`, course: sql`t3.course_id` },
};

/** The course id the row recorded (text). Must match the expression of audit_log_course_idx exactly. */
const recordedCourse = (alias: SQL) => sql`COALESCE(${alias}.metadata -> 'after' ->> 'courseId', ${alias}.metadata -> 'before' ->> 'courseId')`;
const UUID_TEXT = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

/** The course of the row `alias` (uuid or null), for display. */
function courseOfRow(alias: SQL): SQL {
  const recorded = recordedCourse(alias);
  const byEntity = Object.entries(COURSE_OF_ENTITY).map(
    ([type, entity]) => sql`WHEN ${type} THEN (SELECT ${entity.course} FROM ${entity.from} WHERE ${entity.id} = ${alias}.entity_id)`,
  );
  return sql`COALESCE(
    CASE WHEN ${alias}.entity_type = 'course' THEN ${alias}.entity_id END,
    CASE WHEN ${recorded} ~ ${UUID_TEXT} THEN (${recorded})::uuid END,
    CASE ${alias}.entity_type ${sql.join(byEntity, sql` `)} END
  )`;
}

/** Ids of every audit row that belongs to the course: recorded course id, the course itself, or one of its entities. */
function rowsOfCourse(courseId: string): SQL {
  const entities = Object.entries(COURSE_OF_ENTITY).map(
    ([type, entity]) => sql`SELECT ${type}::text AS entity_type, ${entity.id} AS id FROM ${entity.from} WHERE ${entity.course} = ${courseId}`,
  );
  return sql`
    SELECT x.id FROM audit_log x WHERE ${recordedCourse(sql`x`)} = ${courseId}
    UNION ALL
    SELECT x.id FROM audit_log x WHERE x.entity_type = 'course' AND x.entity_id = ${courseId}
    UNION ALL
    SELECT x.id FROM audit_log x JOIN (${sql.join(entities, sql` UNION ALL `)}) e ON x.entity_type = e.entity_type AND x.entity_id = e.id`;
}

function conditions(filters: AuditFilters, timeZone: string): SQL {
  const parts: SQL[] = [
    sql`a.created_at >= (${filters.from}::date)::timestamp AT TIME ZONE ${timeZone}`,
    sql`a.created_at < (${filters.to}::date + 1)::timestamp AT TIME ZONE ${timeZone}`,
  ];
  if (filters.actorId) parts.push(sql`a.actor_user_id = ${filters.actorId}`);
  if (filters.actions?.length) parts.push(sql`a.action IN (${sql.join(filters.actions.map((action) => sql`${action}`), sql`, `)})`);
  if (filters.entityType) parts.push(sql`a.entity_type = ${filters.entityType}`);
  if (filters.entityId) parts.push(sql`a.entity_id = ${filters.entityId}`);
  if (filters.courseId) parts.push(sql`a.id IN (${rowsOfCourse(filters.courseId)})`);
  return sql.join(parts, sql` AND `);
}

/** Actor, course and display columns around an inner query `p` of audit_log rows. */
function project(inner: SQL, withMetadata: boolean): SQL {
  return sql`
    SELECT p.id, p.created_at, p.cursor_at, p.action, p.entity_type, p.entity_id, host(p.ip_address) AS ip_address,
      ${withMetadata ? sql`p.metadata` : sql`NULL::jsonb`} AS metadata,
      u.id AS actor_id, u.given_name AS actor_given_name, u.family_name AS actor_family_name, u.email AS actor_email,
      c.id AS course_id, c.code AS course_code, c.title AS course_title
    FROM (${inner}) p
    LEFT JOIN users u ON u.id = p.actor_user_id
    LEFT JOIN courses c ON c.id = ${courseOfRow(sql`p`)}
    ORDER BY p.created_at DESC, p.id DESC`;
}

const CURSOR_AT = sql`to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** A page of entries, newest first: `limit` rows after `cursor` (the routes ask for one more to know if there is a next page). */
export function auditListQuery(filters: AuditFilters, options: { timeZone: string; limit: number; cursor: AuditCursor | null; withMetadata?: boolean }): SQL {
  const where = [conditions(filters, options.timeZone)];
  if (options.cursor) {
    // The first condition lets the created_at indexes start at the cursor; the row comparison breaks ties by id.
    where.push(sql`a.created_at <= ${options.cursor.at}::timestamptz`, sql`(a.created_at, a.id) < (${options.cursor.at}::timestamptz, ${options.cursor.id}::uuid)`);
  }
  return project(
    sql`SELECT a.*, ${CURSOR_AT} AS cursor_at FROM audit_log a WHERE ${sql.join(where, sql` AND `)} ORDER BY a.created_at DESC, a.id DESC LIMIT ${options.limit}`,
    options.withMetadata ?? false,
  );
}

/** How many rows match, counting at most `cap` (the export refuses more than its limit without counting them all). */
export function auditCountQuery(filters: AuditFilters, options: { timeZone: string; cap: number }): SQL {
  return sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM audit_log a WHERE ${conditions(filters, options.timeZone)} LIMIT ${options.cap}) matching`;
}

/** One entry with its before/after data. */
export function auditEntryQuery(id: string): SQL {
  return project(sql`SELECT a.*, ${CURSOR_AT} AS cursor_at FROM audit_log a WHERE a.id = ${id}`, true);
}

export type AuditRow = {
  id: string;
  /** As the database client returns it (a timestamp string or a Date). */
  created_at: string | Date;
  cursor_at: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  ip_address: string | null;
  metadata: Record<string, unknown> | null;
  actor_id: string | null;
  actor_given_name: string | null;
  actor_family_name: string | null;
  actor_email: string | null;
  course_id: string | null;
  course_code: string | null;
  course_title: string | null;
};
