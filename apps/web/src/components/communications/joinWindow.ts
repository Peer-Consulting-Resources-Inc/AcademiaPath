/**
 * AP-MEET-01: when a teaching session's join button is shown to students, and how it is labelled. Presentation only:
 * the API decides who receives the link (students: published sessions); this only decides when it is offered.
 * No imports, so the browser tests can check it directly.
 */
export const JOIN_EARLY_MINUTES = 15;

export type JoinTiming = { allDay: boolean; startsAt: string; endsAt: string; startDate?: string | null; endDate?: string | null; timeZone: string };
/** `before`: not yet open; `open`: from 15 minutes before the start until the end (all-day: on the session's dates); `ended`. */
export type JoinPhase = 'before' | 'open' | 'ended';

/** YYYY-MM-DD of `at` in `zone` (the institution's zone when `zone` is not a valid IANA name). */
function dateIn(at: Date, zone: string): string {
  const format = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  try {
    return format(zone);
  } catch {
    return format('America/Lima');
  }
}

export function joinPhase(event: JoinTiming, now: Date): JoinPhase {
  if (event.allDay && event.startDate && event.endDate) {
    const today = dateIn(now, event.timeZone);
    return today < event.startDate ? 'before' : today > event.endDate ? 'ended' : 'open';
  }
  const at = now.getTime();
  if (at < Date.parse(event.startsAt) - JOIN_EARLY_MINUTES * 60_000) return 'before';
  return at < Date.parse(event.endsAt) ? 'open' : 'ended';
}

/**
 * AP-DEMO-06: inside the join window but before the start (the 15 minutes early), so the badge says "starting soon"
 * rather than "live now". All-day sessions are live for their whole dates.
 */
export function startsSoon(event: JoinTiming, now: Date): boolean {
  if (event.allDay && event.startDate && event.endDate) return false;
  return joinPhase(event, now) === 'open' && now.getTime() < Date.parse(event.startsAt);
}

/** A Google Meet link: its host is exactly meet.google.com. */
export function isGoogleMeet(url: string): boolean {
  try {
    return new URL(url).hostname === 'meet.google.com';
  } catch {
    return false;
  }
}

/** A link's host name, for display ("" when it cannot be read). */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** AP-MEET-03: a Microsoft Teams meeting link. */
export function isTeamsMeeting(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'teams.microsoft.com' || host.endsWith('.teams.microsoft.com');
  } catch {
    return false;
  }
}

/** AP-MEET-03: a Teams recording that opens through AcademiaPath (the API sends the browser on to Microsoft). */
export const opensThroughApp = (url: string) => /^\/api\/v1\/calendar\/events\/[0-9a-f-]{36}\/recordings\/[0-9a-f-]{36}\/open$/.test(url);
