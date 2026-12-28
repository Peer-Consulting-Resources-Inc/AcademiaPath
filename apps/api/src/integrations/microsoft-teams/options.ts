/**
 * AP-MEET-06: who skips the lobby and who can present in Teams meetings, and (AP-REBUILD-01) whether they record by
 * themselves: an administrator's setting, kept in `live_class_settings` (no row: everyone skips the lobby, only the
 * organizer presents, meetings record). New meetings get them when they are created, on the institution's account and on
 * people's own ones. Meetings that exist keep theirs until an administrator applies the settings to the upcoming classes
 * (live-class/apply.ts).
 */
import { and, asc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { calendarEvents, calendarEventTeamsMeetings, courses, liveClassSettings } from '../../db/schema/index.js';
import { applyToUpcoming, type ApplyReport } from '../live-class/apply.js';
import type { LiveContext } from '../live-class/provider.js';
import { requireTeamsConfig, withTeamsToken } from './connection.js';
import { MicrosoftRequestError, updateMeetingOptions, type MeetingOptions } from './graph.js';

const DEFAULTS: MeetingOptions = { lobbyBypass: 'everyone', presenters: 'organizer', recordAutomatically: true };

export async function meetingOptions(reader: Pick<Database, 'select'>): Promise<MeetingOptions> {
  const [row] = await reader
    .select({ lobbyBypass: liveClassSettings.teamsLobbyBypass, presenters: liveClassSettings.teamsPresenters, recordAutomatically: liveClassSettings.teamsRecordAutomatically })
    .from(liveClassSettings)
    .where(eq(liveClassSettings.id, 1));
  return (row as MeetingOptions | undefined) ?? DEFAULTS;
}

export async function saveMeetingOptions(writer: Pick<Database, 'insert'>, options: MeetingOptions, userId: string, at: Date): Promise<void> {
  const values = {
    teamsLobbyBypass: options.lobbyBypass,
    teamsPresenters: options.presenters,
    teamsRecordAutomatically: options.recordAutomatically,
    updatedByUserId: userId,
    updatedAt: at,
  };
  await writer
    .insert(liveClassSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: liveClassSettings.id, set: values });
}

/** Gives the next upcoming classes' meetings (after the class `after`, by id) the settings as they are now. */
export async function applyMeetingOptions(ctx: LiveContext, options: MeetingOptions, after: string | null): Promise<ApplyReport> {
  const teams = requireTeamsConfig(ctx);
  return applyToUpcoming(ctx, {
    upcoming: (limit) =>
      ctx.db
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
        .limit(limit),
    ready: (account) => withTeamsToken(ctx, 'applying the meeting options', async () => null, account),
    update: (row, account) =>
      withTeamsToken(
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
        account,
      ),
  });
}
