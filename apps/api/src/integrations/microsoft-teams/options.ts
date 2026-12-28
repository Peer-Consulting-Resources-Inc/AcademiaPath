/**
 * AP-MEET-06: who skips the lobby and who can present in Teams meetings (an administrator's setting, kept in
 * `live_class_settings`; no row: everyone skips it, only the organizer presents). New meetings get them when they are
 * created, on the institution's account and on people's own ones. Meetings that exist keep theirs until an administrator
 * applies the settings to the upcoming classes: those that have not started and are not cancelled. A few at a time, so
 * each request answers well before the web proxy's 30 seconds; the page asks for the next ones until none are left.
 */
import { and, asc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { calendarEvents, calendarEventTeamsMeetings, courses, liveClassSettings } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { accountKey, hostsOf, SHARED, type AccountRef, type HostedClass } from '../live-class/accounts.js';
import type { LiveContext } from '../live-class/provider.js';
import { requireTeamsConfig, withTeamsToken } from './connection.js';
import { MicrosoftRequestError, updateMeetingOptions, type MeetingOptions } from './graph.js';

const DEFAULTS: MeetingOptions = { lobbyBypass: 'everyone', presenters: 'organizer' };

export async function meetingOptions(reader: Pick<Database, 'select'>): Promise<MeetingOptions> {
  const [row] = await reader.select({ lobbyBypass: liveClassSettings.teamsLobbyBypass, presenters: liveClassSettings.teamsPresenters }).from(liveClassSettings).where(eq(liveClassSettings.id, 1));
  return (row as MeetingOptions | undefined) ?? DEFAULTS;
}

export async function saveMeetingOptions(writer: Pick<Database, 'insert'>, options: MeetingOptions, userId: string, at: Date): Promise<void> {
  const values = { teamsLobbyBypass: options.lobbyBypass, teamsPresenters: options.presenters, updatedByUserId: userId, updatedAt: at };
  await writer
    .insert(liveClassSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: liveClassSettings.id, set: values });
}

/**
 * Why a meeting was not updated. `account_disconnected`: the account that hosts it is no longer connected here;
 * `reconnect_needed`: that account must be connected again; `not_found`: Microsoft has no such meeting for that account
 * (deleted there, or created by an account connected before); `unavailable`: Microsoft refused or did not answer.
 */
export const APPLY_FAILURES = ['account_disconnected', 'reconnect_needed', 'not_found', 'unavailable'] as const;
export type ApplyFailure = (typeof APPLY_FAILURES)[number];
export type ApplyReport = { updated: number; failed: Array<HostedClass & { reason: ApplyFailure }>; next: string | null };

/** Meetings per request, and how many at the same time (each Graph call may take up to 6 seconds). */
const PER_REQUEST = 12;
const AT_ONCE = 4;

const failureOf = (error: unknown): ApplyFailure => {
  if (!(error instanceof ApiProblem)) throw error;
  if (error.code === 'TEAMS_RECONNECT_NEEDED' || error.code === 'MEETING_ACCOUNT_RECONNECT_NEEDED') return 'reconnect_needed';
  return error.code === 'TEAMS_NOT_CONNECTED' || error.code === 'MEETING_LINK_ONLY' ? 'account_disconnected' : 'unavailable';
};

/** Gives the next upcoming classes' meetings (after the class `after`, by id) the settings as they are now. */
export async function applyMeetingOptions(ctx: LiveContext, options: MeetingOptions, after: string | null): Promise<ApplyReport> {
  const teams = requireTeamsConfig(ctx);
  const rows = await ctx.db
    .select({
      meetingId: calendarEventTeamsMeetings.meetingId,
      eventId: calendarEvents.id,
      title: calendarEvents.title,
      startsAt: calendarEvents.startsAt,
      timeZone: calendarEvents.timeZone,
      course: { id: courses.id, code: courses.code, title: courses.title },
    })
    .from(calendarEventTeamsMeetings)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventTeamsMeetings.eventId))
    .innerJoin(courses, eq(courses.id, calendarEventTeamsMeetings.courseId))
    .where(and(isNull(calendarEventTeamsMeetings.cancelledAt), ne(calendarEvents.status, 'cancelled'), gt(calendarEvents.startsAt, ctx.now()), after ? gt(calendarEvents.id, after) : undefined))
    .orderBy(asc(calendarEvents.id))
    .limit(PER_REQUEST + 1);
  const due = rows.slice(0, PER_REQUEST);
  const hosts = await hostsOf(ctx.db, due.map((row) => row.eventId));
  // One token per account first (refreshed once, not by every call at the same time): an account that has none fails here.
  const accounts = new Map<string, Promise<ApplyFailure | null>>();
  const ready = (ref: AccountRef) => {
    const key = accountKey(ref);
    if (!accounts.has(key)) accounts.set(key, withTeamsToken(ctx, 'applying the meeting options', async () => null, ref).catch(failureOf));
    return accounts.get(key)!;
  };
  const update = async (row: (typeof due)[number]): Promise<ApplyFailure | null> => {
    const host = hosts.get(row.eventId) ?? SHARED;
    if (host.kind === 'link_only') return 'account_disconnected';
    const problem = await ready(host);
    if (problem) return problem;
    return withTeamsToken(
      ctx,
      'applying the meeting options',
      async (token) => {
        try {
          await updateMeetingOptions(teams, token, row.meetingId, options);
          return null;
        } catch (error) {
          if (error instanceof MicrosoftRequestError && error.kind === 'not_found') return 'not_found' as const;
          throw error;
        }
      },
      host,
    ).catch(failureOf);
  };
  const report: ApplyReport = { updated: 0, failed: [], next: rows.length > PER_REQUEST ? due.at(-1)!.eventId : null };
  for (let start = 0; start < due.length; start += AT_ONCE) {
    const together = due.slice(start, start + AT_ONCE);
    const reasons = await Promise.all(together.map(update));
    together.forEach(({ meetingId: _meetingId, ...shown }, index) => {
      const reason = reasons[index];
      if (reason) report.failed.push({ ...shown, reason });
      else report.updated += 1;
    });
  }
  return report;
}
