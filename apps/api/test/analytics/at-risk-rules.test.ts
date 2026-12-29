/**
 * AP-ANALYTICS-01: the at-risk rules as pure functions, each at its boundary (just below and just above the
 * threshold), the risk level, and the course timing (running, expected pace; no dates means no pace signal).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
  type RiskSignal,
} from '../../src/analytics/at-risk.js';

const T = DEFAULT_RISK_THRESHOLDS;
const DAY = 86_400_000;
const NOW = new Date('2026-10-15T15:00:00.000Z'); // 10:00 in Lima
const LIMA = 'America/Lima';
const missing = (n: number) => Array.from({ length: n }, (_, i) => ({ activityId: `00000000-0000-4000-8000-00000000000${i}`, title: `Tarea ${i + 1}`, deadline: new Date(NOW.getTime() - (i + 1) * DAY) }));
const fraction = (numerator: number, denominator: number) => ({ numerator: BigInt(numerator), denominator: BigInt(denominator) });

describe('at-risk rules (AP-ANALYTICS-01)', () => {
  it('defaults: low grade 60 %, 2 released grades, 7 days, 25 points, 2 missing for high', () => {
    assert.deepEqual(T, { lowGradePercent: 60, minReleasedGrades: 2, inactivityDays: 7, paceGapPoints: 25, missingWorkHigh: 2 });
  });

  it('missing work: none is no signal; one or more is a signal that lists them', () => {
    assert.equal(missingWorkSignal([], T), null);
    const signal = missingWorkSignal(missing(1), T);
    assert.deepEqual(signal && { type: signal.type, missingCount: (signal as { missingCount: number }).missingCount, reason: signal.reason }, {
      type: 'missing_work',
      missingCount: 1,
      reason: '1 overdue assignment with no submission',
    });
    assert.equal(missingWorkSignal(missing(3), T)!.reason, '3 overdue assignments with no submission');
  });

  it('low performance: only below the threshold (exact, no rounding), and only with enough released grades', () => {
    // Just above / at the threshold: 60 % exactly is not below 60 %.
    assert.equal(lowPerformanceSignal({ exact: fraction(120, 200), gradedItems: 2 }, T), null);
    // Just below: 59.99 % is below 60 % (shown rounded down: 59.9).
    const below = lowPerformanceSignal({ exact: fraction(5999, 10000), gradedItems: 2 }, T);
    assert.ok(below);
    assert.deepEqual([below.type, (below as { averagePercent: number }).averagePercent, (below as { releasedGrades: number }).releasedGrades], ['low_performance', 59.9, 2]);
    assert.equal(below.reason, 'Released-grade average 59.9% is below 60% (2 released grades)');
    // Too few released grades: no signal however low the average.
    assert.equal(lowPerformanceSignal({ exact: fraction(1, 10), gradedItems: 1 }, T), null);
    assert.ok(lowPerformanceSignal({ exact: fraction(1, 10), gradedItems: 1 }, { ...T, minReleasedGrades: 1 }));
    // No released grade at all.
    assert.equal(lowPerformanceSignal({ exact: null, gradedItems: 0 }, T), null);
    assert.equal(floorTenths(fraction(2, 3)), 66.6);
    assert.equal(floorTenths(fraction(1, 1)), 100);
  });

  it('inactivity: from the threshold in whole days, only while the course is running', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms);
    // Just below: 6 days 23 h 59 min.
    assert.equal(inactivitySignal({ now: NOW, running: true, lastActivityAt: at(7 * DAY - 60_000), since: at(7 * DAY - 60_000) }, T), null);
    // At the threshold: 7 whole days.
    const flagged = inactivitySignal({ now: NOW, running: true, lastActivityAt: at(7 * DAY), since: at(7 * DAY) }, T);
    assert.ok(flagged);
    assert.deepEqual([flagged.type, (flagged as { daysInactive: number }).daysInactive, flagged.reason], ['inactivity', 7, 'No course activity for 7 days']);
    // Never active: counted from the course start or the enrollment, whichever is later.
    const never = inactivitySignal({ now: NOW, running: true, lastActivityAt: null, since: at(12 * DAY) }, T);
    assert.equal(never!.reason, 'No course activity recorded in 12 days');
    // Not running (not started, ended or not published): never flagged.
    assert.equal(inactivitySignal({ now: NOW, running: false, lastActivityAt: at(90 * DAY), since: at(90 * DAY) }, T), null);
  });

  it('behind schedule: only when the gap is MORE than the allowed points; skipped without dates or tracked activities', () => {
    assert.equal(behindScheduleSignal(25, 50, T), null, 'a gap of exactly 25 points is allowed');
    const behind = behindScheduleSignal(24, 50, T);
    assert.ok(behind);
    assert.deepEqual([behind.type, (behind as { gapPoints: number }).gapPoints], ['behind_schedule', 26]);
    assert.equal(behind.reason, 'Completed 24% of the course; about 50% expected by now (a gap of 26 points; more than 25 allowed)');
    assert.equal(behindScheduleSignal(10, null, T), null, 'no course dates: no pace signal');
    assert.equal(behindScheduleSignal(null, 80, T), null, 'no tracked activities: no pace signal');
    assert.equal(behindScheduleSignal(100, 100, T), null);
  });

  it('risk level: high with two signals or missing work at the high threshold; medium with one signal; otherwise none', () => {
    const one = [missingWorkSignal(missing(1), T)!];
    assert.equal(riskLevel([], 0, T), 'none');
    assert.equal(riskLevel(one, 1, T), 'medium', 'one missing assignment (below the high threshold of 2)');
    assert.equal(riskLevel([missingWorkSignal(missing(2), T)!], 2, T), 'high', 'missing work at the high threshold');
    assert.equal(riskLevel([missingWorkSignal(missing(2), T)!], 2, { ...T, missingWorkHigh: 3 }), 'medium');
    const two: RiskSignal[] = [behindScheduleSignal(0, 50, T)!, inactivitySignal({ now: NOW, running: true, lastActivityAt: null, since: new Date(NOW.getTime() - 30 * DAY) }, T)!];
    assert.equal(riskLevel(two, 0, T), 'high');
    assert.equal(riskLevel([two[0]!], 0, T), 'medium');
  });

  it('course timing: running between the term dates (institution time zone) and the expected pace as whole elapsed days', () => {
    const term = { startsOn: '2026-08-17', endsOn: '2026-12-11' }; // 117 days
    const mid = courseTiming(term, true, NOW, LIMA);
    assert.deepEqual([mid.running, mid.expectedPercent], [true, 50], '59 of 117 days elapsed: 50 %');
    assert.equal(mid.startsAt!.toISOString(), '2026-08-17T05:00:00.000Z', 'midnight in Lima');
    assert.deepEqual(courseTiming(term, true, new Date('2026-08-17T05:00:00.000Z'), LIMA), { running: true, notRunningReason: null, expectedPercent: 0, startsAt: mid.startsAt });
    // 23:30 on the day before the start in Lima is 04:30 UTC on the start day: not running yet.
    assert.equal(courseTiming(term, true, new Date('2026-08-17T04:30:00.000Z'), LIMA).notRunningReason, 'not_started');
    const ended = courseTiming(term, true, new Date('2026-12-12T05:00:00.000Z'), LIMA);
    assert.deepEqual([ended.running, ended.notRunningReason, ended.expectedPercent], [false, 'ended', 100]);
    assert.equal(courseTiming(term, true, new Date('2026-12-12T04:59:00.000Z'), LIMA).running, true, 'the last day counts');
    assert.equal(courseTiming(term, false, NOW, LIMA).notRunningReason, 'not_published', 'an unpublished course is not running');
    // Without dates: no expected pace (the pace signal is skipped); running only means published.
    assert.deepEqual(courseTiming(null, true, NOW, LIMA), { running: true, notRunningReason: null, expectedPercent: null, startsAt: null });
  });

  it('expected pace of a late enrollee: from the later of the term start and their enrollment day (AP-ANALYTICS-01 follow-up)', () => {
    const term = { startsOn: '2026-08-17', endsOn: '2026-12-11' };
    assert.equal(expectedPace(term, null, NOW, LIMA), 50, 'no enrollment day: the course pace');
    assert.equal(expectedPace(term, '2026-08-01', NOW, LIMA), 50, 'enrolled before the term: the course pace');
    // Enrolled on 11 October: 4 of the 62 days from 11 October to 11 December have passed.
    assert.equal(expectedPace(term, '2026-10-11', NOW, LIMA), 6);
    assert.equal(expectedPace(term, '2026-10-15', NOW, LIMA), 0, 'enrolled today');
    assert.equal(expectedPace(term, '2026-12-12', NOW, LIMA), null, 'enrolled after the term ended: no pace signal');
    assert.equal(expectedPace(null, '2026-10-11', NOW, LIMA), null, 'no course dates');
    // The boundary for that late enrollee: 0 % done is 6 points behind.
    assert.equal(behindScheduleSignal(0, expectedPace(term, '2026-10-11', NOW, LIMA), { ...T, paceGapPoints: 6 }), null);
    assert.equal(behindScheduleSignal(0, expectedPace(term, '2026-10-11', NOW, LIMA), { ...T, paceGapPoints: 5 })?.type, 'behind_schedule');
  });
});
