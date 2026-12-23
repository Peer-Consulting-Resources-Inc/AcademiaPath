/**
 * AP-SCORM-02 the database side of playing a SCORM activity: attempts, one tracked record per item (SCO), and the
 * launches whose random token opens the package's files. The rules for the values themselves are in data-model.ts and
 * tracking.ts.
 *
 * Every change to a student's attempts first locks that student's enrollment row, so two tabs, a save and a reset, or
 * two starts never work on the same attempt at once.
 */
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/client.js';
import { enrollments, scormAttemptItems, scormAttempts, scormLaunches, scormPackages, type ScormPackageItem } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { syncScormGrade } from './grades.js';
import { addTime, applyValues, initialElements, isFinished, scoreOf, statusOf, takeSession, type ItemStatus, type ScormRejection, type ScormValue } from './tracking.js';

type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;
export type PackageRecord = typeof scormPackages.$inferSelect;
export type AttemptRecord = typeof scormAttempts.$inferSelect;
type ItemRecord = typeof scormAttemptItems.$inferSelect;
type LaunchRecord = typeof scormLaunches.$inferSelect;

/** How long an opened package keeps working. */
export const LAUNCH_LIFETIME_MS = 4 * 60 * 60_000;
/** Expired launches are deleted a day later, when their student opens a package again. */
const LAUNCH_KEPT_MS = 24 * 60 * 60_000;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const isLaunchToken = (value: string) => TOKEN.test(value);
/** Only the hash is stored: the token itself exists in the student's browser alone. */
export const hashLaunchToken = (token: string) => createHash('sha256').update(token).digest('hex');

const notFound = (what: string) => new ApiProblem(404, 'NOT_FOUND', `${what} not found.`);
const replaced = () => new ApiProblem(409, 'SCORM_SESSION_REPLACED', 'This activity was opened again somewhere else, so this window no longer saves. Open the activity again to continue.');
const expired = () => new ApiProblem(409, 'SCORM_SESSION_EXPIRED', 'This session has ended. Open the activity again to continue where you left off.');

export async function loadPackage(executor: Pick<Database, 'select'>, activityId: string, packageId: string): Promise<PackageRecord> {
  const [row] = await executor.select().from(scormPackages).where(and(eq(scormPackages.id, packageId), eq(scormPackages.activityId, activityId)));
  if (!row) throw notFound('Package');
  return row;
}

/** Serializes everything that changes one student's attempts in a course. */
async function lockEnrollment(tx: Executor, courseId: string, userId: string, options: { activeOnly: boolean }) {
  const [enrollment] = await tx
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(and(eq(enrollments.courseId, courseId), eq(enrollments.userId, userId), eq(enrollments.role, 'student'), options.activeOnly ? eq(enrollments.status, 'active') : undefined))
    .for('update');
  return enrollment ?? null;
}

/** The latest attempt that was not reset. */
export async function latestAttempt(executor: Pick<Database, 'select'>, activityId: string, userId: string): Promise<AttemptRecord | null> {
  const [row] = await executor
    .select()
    .from(scormAttempts)
    .where(and(eq(scormAttempts.activityId, activityId), eq(scormAttempts.userId, userId), isNull(scormAttempts.resetAt)))
    .orderBy(desc(scormAttempts.attemptNumber))
    .limit(1);
  return row ?? null;
}

export async function attemptItems(executor: Pick<Database, 'select'>, attemptId: string): Promise<Map<string, ItemRecord>> {
  const rows = await executor.select().from(scormAttemptItems).where(eq(scormAttemptItems.attemptId, attemptId));
  return new Map(rows.map((row) => [row.itemId, row]));
}

/** The item asked for, or the first one that is not finished (else the first). */
function chooseItem(items: readonly ScormPackageItem[], rows: Map<string, ItemRecord>, itemId: string | undefined): ScormPackageItem {
  const chosen = itemId === undefined ? (items.find((item) => !isFinished(rows.get(item.id)?.status ?? 'in_progress')) ?? items[0]) : items.find((item) => item.id === itemId);
  if (!chosen) throw notFound('Item');
  return chosen;
}

export type OpenedLaunch = {
  launch: LaunchRecord;
  token: string;
  item: ScormPackageItem;
  attemptNumber: number | null;
  /** What the package can read when it starts. */
  elements: Record<string, string>;
};

async function insertLaunch(tx: Executor, values: Omit<typeof scormLaunches.$inferInsert, 'tokenHash' | 'createdAt' | 'expiresAt'>, now: Date) {
  const token = randomBytes(32).toString('base64url');
  await tx.delete(scormLaunches).where(and(eq(scormLaunches.userId, values.userId), lt(scormLaunches.expiresAt, new Date(now.getTime() - LAUNCH_KEPT_MS))));
  const [launch] = await tx
    .insert(scormLaunches)
    .values({ ...values, tokenHash: hashLaunchToken(token), createdAt: now, expiresAt: new Date(now.getTime() + LAUNCH_LIFETIME_MS) })
    .returning();
  if (!launch) throw new Error('Launch was not created');
  return { launch, token };
}

/** Staff open a package to look at it: no attempt, nothing is recorded. */
export async function openPreview(tx: Executor, options: { pkg: PackageRecord; userId: string; itemId?: string; now: Date }): Promise<OpenedLaunch> {
  const item = chooseItem(options.pkg.items, new Map(), options.itemId);
  const { launch, token } = await insertLaunch(tx, { userId: options.userId, activityId: options.pkg.activityId, packageId: options.pkg.id, attemptId: null, itemId: item.id, mode: 'browse' }, options.now);
  const elements = initialElements(options.pkg.standard, { learnerId: 'preview', mode: 'browse', resumed: false, totalCentiseconds: 0, launchData: item.launchData, masteryScore: item.masteryScore, data: {}, records: {} });
  return { launch, token, item, attemptNumber: null, elements };
}

/**
 * A student opens an item: their latest attempt goes on where it was, or a new one starts (none yet, all reset, the
 * package was replaced since, or they asked for another after finishing). A finished item that ended for good opens for
 * review: it can be looked at, and nothing is recorded.
 */
export async function openAttempt(
  tx: Executor,
  request: FastifyRequest,
  options: { pkg: PackageRecord; courseId: string; userId: string; itemId?: string; newAttempt?: boolean; now: Date },
): Promise<OpenedLaunch> {
  const { pkg, courseId, userId, now } = options;
  const enrollment = await lockEnrollment(tx, courseId, userId, { activeOnly: true });
  if (!enrollment) throw notFound('Activity');
  const latest = await latestAttempt(tx, pkg.activityId, userId);
  const current = latest && latest.packageId === pkg.id ? latest : null;
  if (options.newAttempt && current && !current.completedAt) {
    throw new ApiProblem(409, 'SCORM_ATTEMPT_OPEN', 'Finish the current attempt before starting a new one.');
  }
  let attempt = options.newAttempt ? null : current;
  const rows = attempt ? await attemptItems(tx, attempt.id) : new Map<string, ItemRecord>();
  const item = chooseItem(pkg.items, rows, options.itemId);
  if (!attempt) {
    const [{ attemptNumber: last } = { attemptNumber: 0 }] = await tx
      .select({ attemptNumber: scormAttempts.attemptNumber })
      .from(scormAttempts)
      .where(and(eq(scormAttempts.activityId, pkg.activityId), eq(scormAttempts.userId, userId)))
      .orderBy(desc(scormAttempts.attemptNumber))
      .limit(1);
    [attempt] = (await tx
      .insert(scormAttempts)
      .values({ activityId: pkg.activityId, courseId, enrollmentId: enrollment.id, userId, packageId: pkg.id, attemptNumber: last + 1, startedAt: now, lastOpenedAt: now })
      .returning()) as [AttemptRecord];
  } else {
    await tx.update(scormAttempts).set({ lastOpenedAt: now }).where(eq(scormAttempts.id, attempt.id));
  }

  const existing = rows.get(item.id) ?? null;
  const mode = existing && existing.ended && isFinished(existing.status) ? 'review' : 'normal';
  const { launch, token } = await insertLaunch(tx, { userId, activityId: pkg.activityId, packageId: pkg.id, attemptId: attempt.id, itemId: item.id, mode }, now);
  // The time and exit of the last session belong to it: the new session starts without them.
  const { data } = takeSession(pkg.standard, existing?.data ?? {});
  const records = existing?.records ?? {};
  const totalTime = addTime(existing?.totalTime ?? 0, existing?.sessionTime ?? 0);
  if (mode === 'normal') {
    // Content that is only shown (an asset) reports nothing: opening it completes it.
    const status: ItemStatus = item.scormType === 'asset' ? 'completed' : (existing?.status ?? 'in_progress');
    const values = { status, data, totalTime, sessionTime: 0, ended: false, launchId: launch.id, updatedAt: now };
    await tx
      .insert(scormAttemptItems)
      .values({ attemptId: attempt.id, itemId: item.id, records, ...values })
      .onConflictDoUpdate({ target: [scormAttemptItems.attemptId, scormAttemptItems.itemId], set: values });
    if (item.scormType === 'asset') await refreshAttempt(tx, request, attempt, pkg, now);
  }
  const elements = initialElements(pkg.standard, {
    learnerId: attempt.id,
    mode,
    resumed: Object.keys(data).length + Object.keys(records).length > 0,
    totalCentiseconds: totalTime,
    launchData: item.launchData,
    masteryScore: item.masteryScore,
    data,
    records,
  });
  return { launch, token, item, attemptNumber: attempt.attemptNumber, elements };
}

/**
 * Stores what a package reported. Refused values come back with their SCORM error code and change nothing; the others
 * are kept. Only the latest launch of an item may write, so an old window never overwrites newer work.
 */
export async function saveValues(
  tx: Executor,
  request: FastifyRequest,
  options: { activityId: string; courseId: string; userId: string; launchId: string; values: readonly ScormValue[]; finish: boolean; now: Date },
): Promise<{ rejected: ScormRejection[]; status: ItemStatus; attemptCompleted: boolean }> {
  const { now } = options;
  const [launch] = await tx
    .select()
    .from(scormLaunches)
    .where(and(eq(scormLaunches.id, options.launchId), eq(scormLaunches.userId, options.userId), eq(scormLaunches.activityId, options.activityId)));
  // A preview or a review has nothing to save.
  if (!launch || launch.mode !== 'normal' || !launch.attemptId) throw notFound('Session');
  if (launch.expiresAt <= now) throw expired();
  if (!(await lockEnrollment(tx, options.courseId, options.userId, { activeOnly: true }))) throw notFound('Activity');
  const [attempt] = await tx.select().from(scormAttempts).where(eq(scormAttempts.id, launch.attemptId)).for('update');
  const [row] = await tx
    .select()
    .from(scormAttemptItems)
    .where(and(eq(scormAttemptItems.attemptId, launch.attemptId), eq(scormAttemptItems.itemId, launch.itemId)));
  if (!attempt || attempt.resetAt || !row || row.launchId !== launch.id) throw replaced();
  const pkg = await loadPackage(tx, options.activityId, launch.packageId);
  const item = pkg.items.find((candidate) => candidate.id === launch.itemId)!;

  const { data, records, rejected } = applyValues(pkg.standard, row, options.values);
  const session = takeSession(pkg.standard, data);
  const ended = row.ended || (options.finish && session.exit !== 'suspend');
  const reported = statusOf(pkg.standard, data, { ended, masteryScore: item.masteryScore });
  // A finished item stays finished: looking at it again never takes the student's completion away.
  const status = isFinished(row.status) && !isFinished(reported) ? row.status : reported;
  const score = scoreOf(pkg.standard, data);
  await tx
    .update(scormAttemptItems)
    .set({ data, records, status, score, ended, sessionTime: session.sessionCentiseconds ?? row.sessionTime, updatedAt: now })
    .where(and(eq(scormAttemptItems.attemptId, attempt.id), eq(scormAttemptItems.itemId, item.id)));
  const attemptCompleted = status !== row.status || score !== row.score ? await refreshAttempt(tx, request, attempt, pkg, now) : attempt.completedAt !== null;
  return { rejected, status, attemptCompleted };
}

/** The attempt's status and score from its items, and with them the grade. Returns whether the attempt is complete. */
async function refreshAttempt(tx: Executor, request: FastifyRequest, attempt: AttemptRecord, pkg: PackageRecord, now: Date): Promise<boolean> {
  const rows = await attemptItems(tx, attempt.id);
  const statuses = pkg.items.map((item) => rows.get(item.id)?.status ?? 'in_progress');
  const complete = attempt.completedAt !== null || statuses.every(isFinished);
  const status: ItemStatus = !complete ? 'in_progress' : statuses.includes('failed') ? 'failed' : statuses.includes('passed') ? 'passed' : 'completed';
  // Several items: the average of those that reported a score.
  const scores = pkg.items.flatMap((item) => rows.get(item.id)?.score ?? []);
  const score = scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null;
  const completedAt = attempt.completedAt ?? (complete ? now : null);
  await tx.update(scormAttempts).set({ status, score, completedAt }).where(eq(scormAttempts.id, attempt.id));
  if (complete) await syncScormGrade(tx, request, attempt);
  return complete;
}

/** Staff take back a student's latest attempt: it stays in the records and no longer counts; the next opening starts anew. */
export async function resetAttempt(tx: Executor, request: FastifyRequest, options: { activityId: string; courseId: string; userId: string; byUserId: string; now: Date }) {
  if (!(await lockEnrollment(tx, options.courseId, options.userId, { activeOnly: true }))) throw notFound('Student');
  const attempt = await latestAttempt(tx, options.activityId, options.userId);
  if (!attempt) throw new ApiProblem(409, 'SCORM_NO_ATTEMPT', 'This student has no attempt to reset.');
  await tx.update(scormAttempts).set({ resetAt: options.now, resetByUserId: options.byUserId }).where(eq(scormAttempts.id, attempt.id));
  // Windows still open stop working at once.
  await tx.delete(scormLaunches).where(eq(scormLaunches.attemptId, attempt.id));
  await syncScormGrade(tx, request, attempt);
  return attempt;
}

/** What the staff report needs of some students: their attempts that were not reset, each with its time. */
export async function attemptsOf(executor: Pick<Database, 'select'>, activityId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const rows = await executor
    .select()
    .from(scormAttempts)
    .where(and(eq(scormAttempts.activityId, activityId), inArray(scormAttempts.userId, userIds), isNull(scormAttempts.resetAt)))
    .orderBy(desc(scormAttempts.attemptNumber));
  const items = rows.length
    ? await executor
        .select({ attemptId: scormAttemptItems.attemptId, totalTime: scormAttemptItems.totalTime, sessionTime: scormAttemptItems.sessionTime })
        .from(scormAttemptItems)
        .where(inArray(scormAttemptItems.attemptId, rows.map((row) => row.id)))
    : [];
  return rows.map((row) => ({ ...row, centiseconds: items.filter((item) => item.attemptId === row.id).reduce((sum, item) => sum + item.totalTime + item.sessionTime, 0) }));
}
