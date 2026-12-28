/**
 * "Apply to upcoming classes" (AP-MEET-06 for Teams, AP-REBUILD-01 for Google Meet): gives the meetings of the classes
 * that have not started and are not cancelled the settings as they are now. A few at a time, so each request answers well
 * before the web proxy's 30 seconds; the page asks for the next ones until none are left.
 */
import { ApiProblem } from '../../http/errors.js';
import { accountKey, hostsOf, SHARED, type AccountRef, type HostedClass } from './accounts.js';
import type { LiveContext } from './provider.js';

/**
 * Why a meeting was not updated. `account_disconnected`: the account that hosts it is no longer connected here;
 * `reconnect_needed`: that account must be connected again; `not_allowed`: that account did not allow AcademiaPath to
 * change meeting settings; `not_found`: the provider has no such meeting for that account (deleted there, or created by
 * an account connected before); `unavailable`: the provider refused or did not answer.
 */
export const APPLY_FAILURES = ['account_disconnected', 'reconnect_needed', 'not_allowed', 'not_found', 'unavailable'] as const;
export type ApplyFailure = (typeof APPLY_FAILURES)[number];
export type ApplyReport = { updated: number; failed: Array<HostedClass & { reason: ApplyFailure }>; next: string | null };

/** Meetings per request, and how many at the same time (each provider call may take up to 6 seconds). */
const PER_REQUEST = 12;
const AT_ONCE = 4;

export const applyFailureOf = (error: unknown): ApplyFailure => {
  if (!(error instanceof ApiProblem)) throw error;
  if (/RECONNECT_NEEDED$/.test(error.code)) return 'reconnect_needed';
  return ['TEAMS_NOT_CONNECTED', 'MEET_NOT_CONNECTED', 'MEETING_LINK_ONLY'].includes(error.code) ? 'account_disconnected' : 'unavailable';
};

/**
 * `upcoming`: the next classes with a meeting, by class id, at most `limit`. `ready`: asked once per account before its
 * meetings (its token is refreshed once, not by every call at the same time). `update`: changes one meeting.
 */
export async function applyToUpcoming<Row extends HostedClass>(
  ctx: LiveContext,
  steps: {
    upcoming: (limit: number) => Promise<Row[]>;
    ready: (account: AccountRef) => Promise<ApplyFailure | null>;
    update: (row: Row, account: AccountRef) => Promise<ApplyFailure | null>;
  },
): Promise<ApplyReport> {
  const rows = await steps.upcoming(PER_REQUEST + 1);
  const due = rows.slice(0, PER_REQUEST);
  const hosts = await hostsOf(ctx.db, due.map((row) => row.eventId));
  const accounts = new Map<string, Promise<ApplyFailure | null>>();
  const ready = (ref: AccountRef) => {
    const key = accountKey(ref);
    if (!accounts.has(key)) accounts.set(key, steps.ready(ref).catch(applyFailureOf));
    return accounts.get(key)!;
  };
  const update = async (row: Row): Promise<ApplyFailure | null> => {
    const host = hosts.get(row.eventId) ?? SHARED;
    if (host.kind === 'link_only') return 'account_disconnected';
    return (await ready(host)) ?? steps.update(row, host).catch(applyFailureOf);
  };
  const report: ApplyReport = { updated: 0, failed: [], next: rows.length > PER_REQUEST ? due.at(-1)!.eventId : null };
  for (let start = 0; start < due.length; start += AT_ONCE) {
    const together = due.slice(start, start + AT_ONCE);
    const reasons = await Promise.all(together.map(update));
    together.forEach(({ eventId, title, startsAt, timeZone, course }, index) => {
      const reason = reasons[index];
      if (reason) report.failed.push({ eventId, title, startsAt, timeZone, course, reason });
      else report.updated += 1;
    });
  }
  return report;
}
