/**
 * AP-ANALYTICS-01 at-risk rules. Rule-based indicators that help teaching staff notice students who may need
 * support; they are not judgements and nothing is stored about a student. Every flag is computed when the report is
 * read, from records the course already keeps, and carries its reason and numbers.
 *
 * - Missing work: approved assignments that students can see (activity and unit visible) whose deadline has passed
 *   (the late window if there is one, otherwise the due date) and that the student never submitted. A deadline that
 *   passed before the student's enrollment started does not count (they never had the chance to submit).
 * - Low performance: the student's course average on RELEASED grades only (the gradebook's own calculation, with its
 *   weighting) is below the threshold, once at least the minimum number of grades has been released. Compared exactly
 *   (59.99 % is below 60 %); shown rounded down to one decimal.
 * - Inactivity: no course activity for at least the threshold in whole days, only while the course is running
 *   (published, between its start and end dates). Counted from the last activity, but never from before the course
 *   started or the student enrolled.
 * - Behind schedule: the completion percentage is more than the allowed points below the expected pace: the elapsed
 *   share, in whole days, of the student's own part of the course (from the later of the term start and their
 *   enrollment day to the term end). Skipped for a course without dates or without tracked activities, and for a
 *   student who enrolled after the course ended.
 *
 * Risk level: high with two or more signals or with missing work at the high threshold; medium with one; else none.
 */
import { dateIn, startOfDay } from '../calendar/time.js';
import { meetsPercent, type ExactFraction } from '../grading/policy.js';

export type RiskThresholds = {
  /** Low performance below this released-grade average (percent). */
  lowGradePercent: number;
  /** Low performance only once this many grades are released. */
  minReleasedGrades: number;
  /** Inactivity after this many whole days without course activity. */
  inactivityDays: number;
  /** Behind schedule when completion is more than this many points below the expected pace. */
  paceGapPoints: number;
  /** High risk from this many missing assignments alone. */
  missingWorkHigh: number;
};

export const DEFAULT_RISK_THRESHOLDS: Readonly<RiskThresholds> = Object.freeze({ lowGradePercent: 60, minReleasedGrades: 2, inactivityDays: 7, paceGapPoints: 25, missingWorkHigh: 2 });

/** Allowed values (whole numbers, inclusive), enforced by the request schema and the database. */
export const RISK_THRESHOLD_RANGES: Readonly<Record<keyof RiskThresholds, readonly [number, number]>> = Object.freeze({
  lowGradePercent: [1, 100],
  minReleasedGrades: [1, 50],
  inactivityDays: [1, 180],
  paceGapPoints: [1, 100],
  missingWorkHigh: [1, 50],
});

export type RiskLevel = 'high' | 'medium' | 'none';
export const RISK_LEVELS: readonly RiskLevel[] = ['high', 'medium', 'none'];

export type MissingAssignment = { activityId: string; title: string; deadline: Date };

export type RiskSignal =
  | { type: 'missing_work'; reason: string; missingCount: number; highThreshold: number }
  | { type: 'low_performance'; reason: string; averagePercent: number; thresholdPercent: number; releasedGrades: number; minimumReleasedGrades: number }
  | { type: 'inactivity'; reason: string; daysInactive: number; thresholdDays: number; lastActivityAt: Date | null }
  | { type: 'behind_schedule'; reason: string; completionPercent: number; expectedPercent: number; gapPoints: number; allowedGapPoints: number };

const DAY_MS = 86_400_000;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * AP-FIX-02: a signal's reason in the requester's interface language, for the CSV export (the page words its own).
 * English is the signal's `reason`, unchanged; Spanish says the same with the same numbers.
 */
export function reasonIn(signal: RiskSignal, language: 'en' | 'es'): string {
  if (language === 'en') return signal.reason;
  switch (signal.type) {
    case 'missing_work':
      return `${plural(signal.missingCount, 'tarea vencida', 'tareas vencidas')} sin entrega`;
    case 'low_performance':
      return `Promedio de calificaciones publicadas ${signal.averagePercent} % por debajo de ${signal.thresholdPercent} % (${plural(signal.releasedGrades, 'calificación publicada', 'calificaciones publicadas')})`;
    case 'inactivity':
      return signal.lastActivityAt
        ? `Sin actividad en el curso desde hace ${plural(signal.daysInactive, 'día', 'días')}`
        : `Sin actividad registrada en el curso en ${plural(signal.daysInactive, 'día', 'días')}`;
    case 'behind_schedule':
      return `Completó ${signal.completionPercent} % del curso; se esperaba alrededor de ${signal.expectedPercent} % a la fecha (una brecha de ${signal.gapPoints} puntos; se permiten hasta ${signal.allowedGapPoints})`;
  }
}

/** An exact fraction (0–1) as a percentage rounded DOWN to one decimal, so a flagged 59.99 % never reads as 60 %. */
export function floorTenths(exact: ExactFraction): number {
  return Number((exact.numerator * 1000n) / exact.denominator) / 10;
}

export function missingWorkSignal(missing: MissingAssignment[], thresholds: RiskThresholds): RiskSignal | null {
  if (!missing.length) return null;
  return {
    type: 'missing_work',
    reason: `${plural(missing.length, 'overdue assignment', 'overdue assignments')} with no submission`,
    missingCount: missing.length,
    highThreshold: thresholds.missingWorkHigh,
  };
}

export function lowPerformanceSignal(released: { exact: ExactFraction | null; gradedItems: number }, thresholds: RiskThresholds): RiskSignal | null {
  if (!released.exact || released.gradedItems < thresholds.minReleasedGrades) return null;
  if (meetsPercent(released.exact, thresholds.lowGradePercent)) return null;
  const averagePercent = floorTenths(released.exact);
  return {
    type: 'low_performance',
    reason: `Released-grade average ${averagePercent}% is below ${thresholds.lowGradePercent}% (${plural(released.gradedItems, 'released grade', 'released grades')})`,
    averagePercent,
    thresholdPercent: thresholds.lowGradePercent,
    releasedGrades: released.gradedItems,
    minimumReleasedGrades: thresholds.minReleasedGrades,
  };
}

/** Whole days between `since` and `now` (never negative). */
export const wholeDaysSince = (now: Date, since: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));

/**
 * `since`: the last activity, but not before the course started or the student enrolled (the later of the three);
 * `lastActivityAt` is null when the student has no recorded activity in the course.
 */
export function inactivitySignal(input: { now: Date; running: boolean; lastActivityAt: Date | null; since: Date }, thresholds: RiskThresholds): RiskSignal | null {
  if (!input.running) return null;
  const days = wholeDaysSince(input.now, input.since);
  if (days < thresholds.inactivityDays) return null;
  return {
    type: 'inactivity',
    reason: input.lastActivityAt ? `No course activity for ${plural(days, 'day', 'days')}` : `No course activity recorded in ${plural(days, 'day', 'days')}`,
    daysInactive: days,
    thresholdDays: thresholds.inactivityDays,
    lastActivityAt: input.lastActivityAt,
  };
}

export function behindScheduleSignal(completionPercent: number | null, expectedPercent: number | null, thresholds: RiskThresholds): RiskSignal | null {
  if (completionPercent === null || expectedPercent === null) return null;
  const gap = expectedPercent - completionPercent;
  if (gap <= thresholds.paceGapPoints) return null;
  return {
    type: 'behind_schedule',
    reason: `Completed ${completionPercent}% of the course; about ${expectedPercent}% expected by now (a gap of ${gap} points; more than ${thresholds.paceGapPoints} allowed)`,
    completionPercent,
    expectedPercent,
    gapPoints: gap,
    allowedGapPoints: thresholds.paceGapPoints,
  };
}

export function riskLevel(signals: RiskSignal[], missingCount: number, thresholds: RiskThresholds): RiskLevel {
  if (signals.length >= 2 || missingCount >= thresholds.missingWorkHigh) return 'high';
  return signals.length === 1 ? 'medium' : 'none';
}

/** Course dates (the term's), as calendar dates in the institution time zone; null when the course has none. */
export type CoursePeriod = { startsOn: string; endsOn: string } | null;
/** Why a course is not running today: the page says which, with the date. */
export type NotRunningReason = 'not_published' | 'archived' | 'not_started' | 'ended';
export type CourseTiming = {
  /** Published and today between the start and end dates (inclusive). Without dates: published. */
  running: boolean;
  /** Null while it runs. An unpublished course says so, whatever its dates. */
  notRunningReason: NotRunningReason | null;
  /** The elapsed share of the course in whole days (0–100, rounded down); null without dates. */
  expectedPercent: number | null;
  /** Midnight of the first day in the institution time zone; null without dates. */
  startsAt: Date | null;
};

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * The expected completion (0–100, whole days, rounded down) of a student who started on `startedOn` (a calendar date
 * in the institution time zone; null: the term start): the elapsed share of the days from the later of the term start
 * and that date to the term end. Null without course dates, or when the student started after the course ended.
 */
export function expectedPace(period: CoursePeriod, startedOn: string | null, now: Date, timeZone: string): number | null {
  if (!period) return null;
  const from = startedOn && startedOn > period.startsOn ? startedOn : period.startsOn;
  const totalDays = daysBetween(from, period.endsOn) + 1;
  if (totalDays <= 0) return null;
  const elapsed = Math.min(Math.max(daysBetween(from, dateIn(now, timeZone)), 0), totalDays);
  return Math.floor((elapsed * 100) / totalDays);
}

export function courseTiming(period: CoursePeriod, published: boolean, now: Date, timeZone: string): CourseTiming {
  if (!period) return { running: published, notRunningReason: published ? null : 'not_published', expectedPercent: null, startsAt: null };
  const today = dateIn(now, timeZone);
  const notRunningReason = !published ? 'not_published' : today < period.startsOn ? 'not_started' : today > period.endsOn ? 'ended' : null;
  return {
    running: notRunningReason === null,
    notRunningReason,
    expectedPercent: expectedPace(period, null, now, timeZone),
    startsAt: startOfDay(period.startsOn, timeZone),
  };
}
