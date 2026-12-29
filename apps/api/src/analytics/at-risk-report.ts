/**
 * AP-ANALYTICS-01: loads what the at-risk rules need for every active student of a course with a fixed number of
 * aggregate queries (never one per student), then applies the rules (analytics/at-risk.ts) in memory.
 *
 * Course activity of a student (the latest one counts): assignment submissions; quiz attempts started, and submitted
 * by the student (not the server's closing of a time-limited attempt); SCORM packages opened; completion marks; forum topics and replies
 * written or edited; messages sent in the course's conversations and conversations read; course announcements read;
 * guided-tutor requests. Timestamps after "now" never count.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { readAssignment } from '../assignments/model.js';
import type { Database } from '../db/client.js';
import { activities, assignmentSubmissions, courseRiskThresholds, courses, enrollments, grades, sections, terms, users } from '../db/schema/index.js';
import { loadGradebookColumns, releasedCourseGradeExact, type ReleasedState } from '../grading/gradebook.js';
import { loadGradingPolicy, weightingCategories } from '../grading/policy.js';
import { dateIn } from '../calendar/time.js';
import { completedAtSql, eligibleActivity, summarize } from '../progress/model.js';
import {
  behindScheduleSignal,
  courseTiming,
  DEFAULT_RISK_THRESHOLDS,
  expectedPace,
  floorTenths,
  inactivitySignal,
  lowPerformanceSignal,
  missingWorkSignal,
  riskLevel,
  wholeDaysSince,
  type MissingAssignment,
  type NotRunningReason,
  type RiskLevel,
  type RiskSignal,
  type RiskThresholds,
} from './at-risk.js';

type Reader = Pick<Database, 'select' | 'execute'>;
type CourseRecord = typeof courses.$inferSelect;

export type StoredThresholds = RiskThresholds & { isDefault: boolean; updatedAt: Date | null };

/** The course's thresholds, or the defaults when none were saved. */
export async function loadRiskThresholds(executor: Pick<Database, 'select'>, courseId: string, options: { lock?: boolean } = {}): Promise<StoredThresholds> {
  const query = executor.select().from(courseRiskThresholds).where(eq(courseRiskThresholds.courseId, courseId));
  const [row] = options.lock ? await query.for('update') : await query;
  if (!row) return { ...DEFAULT_RISK_THRESHOLDS, isDefault: true, updatedAt: null };
  return {
    lowGradePercent: row.lowGradePercent,
    minReleasedGrades: row.minReleasedGrades,
    inactivityDays: row.inactivityDays,
    paceGapPoints: row.paceGapPoints,
    missingWorkHigh: row.missingWorkHigh,
    isDefault: false,
    updatedAt: row.updatedAt,
  };
}

export const thresholdValues = (t: RiskThresholds): RiskThresholds => ({
  lowGradePercent: t.lowGradePercent,
  minReleasedGrades: t.minReleasedGrades,
  inactivityDays: t.inactivityDays,
  paceGapPoints: t.paceGapPoints,
  missingWorkHigh: t.missingWorkHigh,
});

export type AtRiskStudent = {
  student: { id: string; email: string; givenName: string; familyName: string };
  enrollmentId: string;
  level: RiskLevel;
  signals: RiskSignal[];
  missingAssignments: MissingAssignment[];
  missingCount: number;
  /** The released-grade average (gradebook weighting), rounded down to one decimal; null with no released grade. */
  releasedAverage: number | null;
  releasedGrades: number;
  completionPercent: number | null;
  lastActivityAt: Date | null;
  /** Whole days since the last activity (or the course start or enrollment, whichever is later). */
  daysInactive: number;
};

export type AtRiskReport = {
  generatedAt: Date;
  course: { running: boolean; notRunningReason: NotRunningReason | null; startsOn: string | null; endsOn: string | null; expectedPercent: number | null };
  students: AtRiskStudent[];
};

/** The latest course activity of each person in the course (see the module comment), up to `now`. */
async function lastActivityByUser(executor: Reader, courseId: string, now: Date): Promise<Map<string, Date>> {
  const result = await executor.execute<{ user_id: string; last_at: string | Date }>(sql`
    SELECT user_id, max(at) AS last_at FROM (
      SELECT user_id, submitted_at AS at FROM assignment_submissions WHERE course_id = ${courseId}
      UNION ALL SELECT user_id, started_at FROM quiz_attempts WHERE course_id = ${courseId}
      UNION ALL SELECT user_id, submitted_at FROM quiz_attempts WHERE course_id = ${courseId} AND submitted_at IS NOT NULL AND NOT closed_by_time_limit
      UNION ALL SELECT user_id, last_opened_at FROM scorm_attempts WHERE course_id = ${courseId}
      UNION ALL SELECT user_id, completed_at FROM activity_completions WHERE course_id = ${courseId}
      UNION ALL SELECT author_user_id, created_at FROM forum_topics WHERE course_id = ${courseId}
      UNION ALL SELECT author_user_id, edited_at FROM forum_topics WHERE course_id = ${courseId} AND edited_at IS NOT NULL
      UNION ALL SELECT author_user_id, created_at FROM forum_posts WHERE course_id = ${courseId}
      UNION ALL SELECT author_user_id, edited_at FROM forum_posts WHERE course_id = ${courseId} AND edited_at IS NOT NULL
      UNION ALL SELECT m.sender_user_id, m.created_at FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.course_id = ${courseId}
      UNION ALL SELECT r.user_id, r.updated_at FROM conversation_reads r JOIN conversations c ON c.id = r.conversation_id WHERE c.course_id = ${courseId}
      UNION ALL SELECT r.user_id, r.read_at FROM announcement_reads r JOIN announcements a ON a.id = r.announcement_id WHERE a.course_id = ${courseId}
      UNION ALL SELECT user_id, created_at FROM tutor_usage WHERE course_id = ${courseId}
    ) activity
    WHERE user_id IS NOT NULL AND at <= ${now.toISOString()}::timestamptz
    GROUP BY user_id`);
  return new Map(result.rows.map((row) => [row.user_id, new Date(row.last_at)]));
}

export async function buildAtRiskReport(executor: Reader, course: CourseRecord, options: { now: Date; timeZone: string; thresholds: RiskThresholds }): Promise<AtRiskReport> {
  const { now, thresholds } = options;
  const courseId = course.id;
  const [term] = await executor.select({ startsOn: terms.startsOn, endsOn: terms.endsOn }).from(terms).where(eq(terms.id, course.termId));
  const period = term ? { startsOn: term.startsOn, endsOn: term.endsOn } : null;
  const timing = courseTiming(period, course.status === 'published', now, options.timeZone);

  // Active students, each with the progress endpoint's own completion count (same eligibility, same completion rules).
  const completed = executor
    .select({ n: sql`count(*)::int` })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(and(eligibleActivity(courseId), sql`(${completedAtSql(sql`"enrollments"."user_id"`)}) IS NOT NULL`));
  const students = await executor
    .select({
      id: users.id,
      email: users.email,
      givenName: users.givenName,
      familyName: users.familyName,
      enrollmentId: enrollments.id,
      // AP-FIX-02: the latest (re)activation, so a student who rejoins is measured from their return.
      enrolledAt: enrollments.activatedAt,
      completedCount: sql<number>`(${completed})`.mapWith(Number),
    })
    .from(enrollments)
    .innerJoin(users, eq(users.id, enrollments.userId))
    .where(and(eq(enrollments.courseId, courseId), eq(enrollments.role, 'student'), eq(enrollments.status, 'active')));
  const [{ total } = { total: 0 }] = await executor
    .select({ total: sql<number>`count(*)::int`.mapWith(Number) })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(eligibleActivity(courseId));

  // Missing work: eligible (approved, visible) assignments whose deadline (late window, else due date) has passed.
  const assignmentRows = await executor
    .select({ id: activities.id, title: activities.approvedTitle, approvedConfig: activities.approvedConfig })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(and(eligibleActivity(courseId), eq(activities.type, 'assignment')));
  const overdue = assignmentRows
    .map((row) => {
      const settings = readAssignment(row.approvedConfig);
      return { activityId: row.id, title: row.title ?? '', deadline: new Date(settings.lateUntil ?? settings.dueAt) };
    })
    .filter((assignment) => assignment.deadline.getTime() < now.getTime())
    .sort((a, b) => a.deadline.getTime() - b.deadline.getTime() || a.title.localeCompare(b.title));
  const submitted = new Set<string>();
  if (overdue.length) {
    const rows = await executor
      .select({ activityId: assignmentSubmissions.activityId, userId: assignmentSubmissions.userId })
      .from(assignmentSubmissions)
      .where(and(eq(assignmentSubmissions.courseId, courseId), inArray(assignmentSubmissions.activityId, overdue.map((a) => a.activityId))));
    for (const row of rows) submitted.add(`${row.activityId}|${row.userId}`);
  }

  // Released grades only: the release columns, never the current (possibly unreleased) points.
  const categories = weightingCategories(await loadGradingPolicy(executor, courseId));
  const columns = await loadGradebookColumns(executor, courseId, categories);
  const releasedRows = await executor
    .select({
      userId: grades.userId,
      activityId: grades.activityId,
      revision: grades.revision,
      releasedRevision: grades.releasedRevision,
      releasedPoints: grades.releasedPoints,
      releasedMaxPoints: grades.releasedMaxPoints,
    })
    .from(grades)
    .where(eq(grades.courseId, courseId));
  const releasedByUser = new Map<string, Map<string, ReleasedState>>();
  for (const row of releasedRows) {
    const own = releasedByUser.get(row.userId) ?? new Map<string, ReleasedState>();
    own.set(row.activityId, row);
    releasedByUser.set(row.userId, own);
  }

  const lastActivity = await lastActivityByUser(executor, courseId, now);

  // A student's enrollment started at enrollments.created_at: one row per course and student (reactivating an
  // inactive enrollment keeps it). Deadlines that passed before it never count, and their pace starts that day.
  const results = students.map((student): AtRiskStudent => {
    const missing = overdue.filter(
      (assignment) => assignment.deadline.getTime() >= student.enrolledAt.getTime() && !submitted.has(`${assignment.activityId}|${student.id}`),
    );
    const states = releasedByUser.get(student.id);
    const released = releasedCourseGradeExact(columns, categories, (activityId) => states?.get(activityId));
    const completion = summarize(student.completedCount, total).percent;
    const lastActivityAt = lastActivity.get(student.id) ?? null;
    const since = new Date(Math.max(lastActivityAt?.getTime() ?? -Infinity, timing.startsAt?.getTime() ?? -Infinity, student.enrolledAt.getTime()));
    const signals = [
      missingWorkSignal(missing, thresholds),
      lowPerformanceSignal({ exact: released.exact, gradedItems: released.grade.gradedItems }, thresholds),
      inactivitySignal({ now, running: timing.running, lastActivityAt, since }, thresholds),
      behindScheduleSignal(completion, expectedPace(period, dateIn(student.enrolledAt, options.timeZone), now, options.timeZone), thresholds),
    ].filter((signal): signal is RiskSignal => signal !== null);
    return {
      student: { id: student.id, email: student.email, givenName: student.givenName, familyName: student.familyName },
      enrollmentId: student.enrollmentId,
      level: riskLevel(signals, missing.length, thresholds),
      signals,
      missingAssignments: missing,
      missingCount: missing.length,
      releasedAverage: released.exact ? floorTenths(released.exact) : null,
      releasedGrades: released.grade.gradedItems,
      completionPercent: completion,
      lastActivityAt,
      daysInactive: wholeDaysSince(now, since),
    };
  });

  return {
    generatedAt: now,
    course: { running: timing.running, notRunningReason: course.status === 'archived' ? 'archived' : timing.notRunningReason, startsOn: period?.startsOn ?? null, endsOn: period?.endsOn ?? null, expectedPercent: timing.expectedPercent },
    students: results,
  };
}
