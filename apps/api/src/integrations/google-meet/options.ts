/**
 * AP-REBUILD-01: whether Google Meet classes record by themselves (an administrator's setting, kept in
 * `live_class_settings`; no row: they do). Google's own switch (`artifactConfig.recordingConfig.autoRecordingGeneration`)
 * needs the meetings.space.settings permission: an account that did not grant it creates meetings without it, as before.
 * Meetings that exist keep theirs until an administrator applies the setting to the upcoming classes.
 */
import { and, asc, eq, gt, ne } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { calendarEventMeetSpaces, calendarEvents, courses, liveClassSettings } from '../../db/schema/index.js';
import { applyToUpcoming, type ApplyReport } from '../live-class/apply.js';
import type { LiveContext } from '../live-class/provider.js';
import { canAutoRecord, requireMeetConfig, withAccessToken } from './connection.js';
import { GoogleRequestError, updateAutoRecording } from './google.js';

export type MeetOptions = { recordAutomatically: boolean };

export async function meetOptions(reader: Pick<Database, 'select'>): Promise<MeetOptions> {
  const [row] = await reader.select({ recordAutomatically: liveClassSettings.googleRecordAutomatically }).from(liveClassSettings).where(eq(liveClassSettings.id, 1));
  return row ?? { recordAutomatically: true };
}

export async function saveMeetOptions(writer: Pick<Database, 'insert'>, options: MeetOptions, userId: string, at: Date): Promise<void> {
  const values = { googleRecordAutomatically: options.recordAutomatically, updatedByUserId: userId, updatedAt: at };
  await writer
    .insert(liveClassSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: liveClassSettings.id, set: values });
}

export async function applyMeetOptions(ctx: LiveContext, options: MeetOptions, after: string | null): Promise<ApplyReport> {
  const meet = requireMeetConfig(ctx);
  return applyToUpcoming(ctx, {
    upcoming: (limit) =>
      ctx.db
        .select({
          spaceName: calendarEventMeetSpaces.spaceName,
          eventId: calendarEvents.id,
          title: calendarEvents.title,
          startsAt: calendarEvents.startsAt,
          timeZone: calendarEvents.timeZone,
          course: { id: courses.id, code: courses.code, title: courses.title },
        })
        .from(calendarEventMeetSpaces)
        .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventMeetSpaces.eventId))
        .innerJoin(courses, eq(courses.id, calendarEventMeetSpaces.courseId))
        .where(and(ne(calendarEvents.status, 'cancelled'), gt(calendarEvents.startsAt, ctx.now()), after ? gt(calendarEvents.id, after) : undefined))
        .orderBy(asc(calendarEvents.id))
        .limit(limit),
    // Without that permission no meeting of the account records by itself: there is nothing to turn off, and it cannot be turned on.
    ready: (account) => withAccessToken(ctx, 'applying the meeting options', async (_token, used) => (canAutoRecord(used) || !options.recordAutomatically ? null : ('not_allowed' as const)), account),
    update: async (row, account) => {
      const outcome = await withAccessToken(
        ctx,
        'applying the meeting options',
        async (token, used) => {
          if (!canAutoRecord(used)) return null;
          try {
            await updateAutoRecording(meet, token, row.spaceName, options.recordAutomatically);
            return null;
          } catch (error) {
            if (error instanceof GoogleRequestError && error.status === 404) return 'not_found' as const;
            throw error;
          }
        },
        account,
      );
      if (outcome === null) await ctx.db.update(calendarEventMeetSpaces).set({ autoRecording: options.recordAutomatically }).where(eq(calendarEventMeetSpaces.eventId, row.eventId));
      return outcome;
    },
  });
}
