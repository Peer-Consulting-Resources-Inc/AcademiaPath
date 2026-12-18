/**
 * AP-TERM-01 moving copied dates to the new term: every date moves by the same number of days (the difference between the
 * two terms' start dates), keeping its wall-clock time in its time zone (the institution's for assignments and
 * announcements, each event's own for calendar events). All-day events move their dates, and their instants are
 * recomputed as the midnights of the new dates.
 */
import { nextDay, shiftDate, shiftWallClock, startOfDay } from '../calendar/time.js';
import type { ActivityConfig } from '../db/schema/index.js';

export { shiftDate };

export function shiftInstant(instant: Date, days: number, timeZone: string): Date {
  return shiftWallClock(instant, days, timeZone);
}

/** An ISO instant string moved by `days` (left as it is when it is not a valid date). */
function shiftIso(value: unknown, days: number, timeZone: string): unknown {
  if (typeof value !== 'string') return value;
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : shiftWallClock(new Date(time), days, timeZone).toISOString();
}

/** An assignment's config with its due and late-until dates moved; everything else (rubric ids included) unchanged. */
export function shiftAssignmentDates(config: ActivityConfig, days: number, timeZone: string): ActivityConfig {
  if (!days) return { ...config };
  return {
    ...config,
    ...('dueAt' in config ? { dueAt: shiftIso(config.dueAt, days, timeZone) } : {}),
    ...('lateUntil' in config ? { lateUntil: shiftIso(config.lateUntil, days, timeZone) } : {}),
  };
}

type EventTimes = { allDay: boolean; startsAt: Date; endsAt: Date; startDate: string | null; endDate: string | null; timeZone: string };

/** A calendar event's times moved by `days`, in the event's own time zone. */
export function shiftEvent(event: EventTimes, days: number): Pick<EventTimes, 'startsAt' | 'endsAt' | 'startDate' | 'endDate'> {
  if (event.allDay && event.startDate && event.endDate) {
    const startDate = shiftDate(event.startDate, days);
    const endDate = shiftDate(event.endDate, days);
    return { startDate, endDate, startsAt: startOfDay(startDate, event.timeZone), endsAt: startOfDay(nextDay(endDate), event.timeZone) };
  }
  return { startDate: null, endDate: null, startsAt: shiftWallClock(event.startsAt, days, event.timeZone), endsAt: shiftWallClock(event.endsAt, days, event.timeZone) };
}
