/**
 * AP-QA-10: every date of the demo dataset, derived from one clock (default: the real time), so the seed never
 * expires. Term CODES and NAMES stay fixed (2026-1, 2026-2): they are how a re-run recognizes the terms and courses
 * that already exist (including the deployed demo), so only the dates of terms created now move.
 *
 * Aligned like the original calendar (2026-1: Mon 16 Mar – Fri 10 Jul; 2026-2: Mon 17 Aug – Fri 11 Dec):
 * - the current term starts on the Monday eight weeks before this week's Monday and lasts 117 days (16 weeks and a
 *   Monday-to-Friday week), so it always covers today, from about eight weeks before to about eight weeks after;
 * - the previous term has the same length and ends on the Friday 38 days before the current one starts;
 * - assignments are due at 23:59 in Lima, three weeks from today (inside the current term).
 * Dates are calendar dates in the institution's time zone (America/Lima, no daylight saving time).
 */
import { dateIn, startOfDay } from '../../src/calendar/time.js';

export const DEMO_ZONE = 'America/Lima';
const DAY_MS = 86_400_000;
/** Days in a term, from its Monday to its Friday (as 2026-1 and 2026-2). */
const TERM_DAYS = 117;
/** Days between the previous term's last day and the current term's first day (10 Jul → 17 Aug). */
const TERM_GAP_DAYS = 38;
/** The current term starts this many weeks before the current week. */
const WEEKS_BEFORE = 8;
/** Assignments are due this many days after the seed runs. */
export const DUE_IN_DAYS = 21;

export type TermPeriod = { startsOn: string; endsOn: string };
export type DemoDates = {
  now: Date;
  /** Today in Lima (YYYY-MM-DD). */
  today: string;
  terms: { previous: TermPeriod; current: TermPeriod };
  /** 23:59 in Lima, `days` after today, as an ISO instant. */
  dueAt: (days?: number) => string;
};

/** A calendar date `days` later (or earlier). */
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** 0 Monday … 6 Sunday. */
const weekdayFromMonday = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

export function demoDates(now: Date = new Date()): DemoDates {
  const today = dateIn(now, DEMO_ZONE);
  const currentStart = addDays(addDays(today, -weekdayFromMonday(today)), -WEEKS_BEFORE * 7);
  const current = { startsOn: currentStart, endsOn: addDays(currentStart, TERM_DAYS - 1) };
  const previousEnd = addDays(currentStart, -TERM_GAP_DAYS);
  const previous = { startsOn: addDays(previousEnd, -(TERM_DAYS - 1)), endsOn: previousEnd };
  // One minute before the following midnight in Lima.
  const dueAt = (days = DUE_IN_DAYS) => new Date(startOfDay(addDays(today, days + 1), DEMO_ZONE).getTime() - 60_000).toISOString();
  return { now, today, terms: { previous, current }, dueAt };
}

/**
 * Consecutive calendar query windows (the API allows at most 400 days each) from `from` until `until`, so a re-run
 * finds what an earlier run created whenever it happened.
 */
export function queryWindows(from: Date, until: Date, days = 400): Array<{ from: string; to: string }> {
  const windows: Array<{ from: string; to: string }> = [];
  for (let start = from.getTime(); start < until.getTime(); start += days * DAY_MS) {
    windows.push({ from: new Date(start).toISOString(), to: new Date(start + days * DAY_MS).toISOString() });
  }
  return windows;
}

/** "11 de diciembre" (Spanish day and month of a calendar date). */
export const spanishDayMonth = (date: string) => new Intl.DateTimeFormat('es-PE', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
