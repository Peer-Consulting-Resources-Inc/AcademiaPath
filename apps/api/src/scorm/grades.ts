/**
 * AP-SCORM-02 a SCORM activity's gradebook entry: a whole percentage from the student's best or latest complete
 * attempt with a score, as the approved activity says. Releases work as for every other grade (grading/gradebook.ts).
 */
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import type { Database } from '../db/client.js';
import { activities, grades, scormAttempts } from '../db/schema/index.js';
import { readScormConfig, SCORM_MAX_POINTS, type GradingMethod } from './activity.js';
import { FULL_SCORE } from './tracking.js';

type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;
type AttemptRecord = typeof scormAttempts.$inferSelect;

export const pointsOf = (score: number) => Math.round((score * SCORM_MAX_POINTS) / FULL_SCORE);

/** The attempt that counts, among a student's attempts that were not reset (`none` shows the best one, ungraded). */
export function countedAttempt<T extends Pick<AttemptRecord, 'attemptNumber' | 'score' | 'completedAt' | 'resetAt'>>(attempts: readonly T[], method: GradingMethod): T | null {
  const scored = attempts.filter((attempt) => attempt.resetAt === null && attempt.completedAt !== null && attempt.score !== null);
  scored.sort((a, b) => (method === 'last' ? 0 : b.score! - a.score!) || b.attemptNumber - a.attemptNumber);
  return scored[0] ?? null;
}

/**
 * Brings one student's grade in line with their attempts, inside the transaction that changed them. Like quiz grades,
 * the revision goes up whenever the counted attempt or its points change, so a released grade shows as changed. When no
 * attempt counts any more (a reset), the grade is removed.
 */
export async function syncScormGrade(tx: Executor, request: FastifyRequest, student: { activityId: string; courseId: string; userId: string; enrollmentId: string }) {
  const [activity] = await tx.select({ approvedConfig: activities.approvedConfig }).from(activities).where(eq(activities.id, student.activityId));
  const method = readScormConfig(activity?.approvedConfig ?? null)?.gradingMethod;
  // "Not graded" keeps what was recorded: the gradebook has no column for it, and choosing a method again brings it back.
  if (!method || method === 'none') return;
  const attempts = await tx
    .select()
    .from(scormAttempts)
    .where(and(eq(scormAttempts.activityId, student.activityId), eq(scormAttempts.userId, student.userId), isNull(scormAttempts.resetAt), isNotNull(scormAttempts.completedAt)))
    .orderBy(desc(scormAttempts.attemptNumber));
  const counted = countedAttempt(attempts, method);

  const own = and(eq(grades.activityId, student.activityId), eq(grades.userId, student.userId));
  const [current] = await tx.select().from(grades).where(own).for('update');
  const before = current ? { points: current.points, maxPoints: current.maxPoints, scormAttemptId: current.scormAttemptId, revision: current.revision, releasedPoints: current.releasedPoints } : null;
  if (!counted) {
    if (!current) return;
    await tx.delete(grades).where(eq(grades.id, current.id));
    await recordAudit(tx, request, {
      action: 'grade.recorded',
      entityType: 'grade',
      entityId: current.id,
      before,
      after: { source: 'scorm', courseId: student.courseId, activityId: student.activityId, userId: student.userId, points: null, maxPoints: null, scormAttemptId: null, removed: true, gradedBy: 'server' },
    });
    return;
  }
  const points = pointsOf(counted.score!);
  if (current && current.scormAttemptId === counted.id && current.points === points) return;
  const { activityId, courseId, userId, enrollmentId } = student;
  const [row] = await tx
    .insert(grades)
    .values({ activityId, courseId, userId, enrollmentId, source: 'scorm', scormAttemptId: counted.id, points, maxPoints: SCORM_MAX_POINTS, gradedAt: sql`now()` })
    .onConflictDoUpdate({
      target: [grades.activityId, grades.userId],
      set: { scormAttemptId: counted.id, points, maxPoints: SCORM_MAX_POINTS, gradedAt: sql`now()`, revision: sql`${grades.revision} + 1` },
    })
    .returning();
  if (!row) throw new Error('SCORM grade was not recorded');
  await recordAudit(tx, request, {
    action: 'grade.recorded',
    entityType: 'grade',
    entityId: row.id,
    before,
    after: { source: 'scorm', activityId: row.activityId, userId: row.userId, points: row.points, maxPoints: row.maxPoints, scormAttemptId: row.scormAttemptId, revision: row.revision, gradedBy: 'server' },
  });
}

/** Every student's grade of one activity (its approved grading method changed). */
export async function syncScormGrades(tx: Executor & Pick<Database, 'selectDistinctOn'>, request: FastifyRequest, activityId: string) {
  const students = await tx
    .selectDistinctOn([scormAttempts.userId], { activityId: scormAttempts.activityId, courseId: scormAttempts.courseId, userId: scormAttempts.userId, enrollmentId: scormAttempts.enrollmentId })
    .from(scormAttempts)
    .where(eq(scormAttempts.activityId, activityId))
    .orderBy(scormAttempts.userId, desc(scormAttempts.attemptNumber));
  for (const student of students) await syncScormGrade(tx, request, student);
}
