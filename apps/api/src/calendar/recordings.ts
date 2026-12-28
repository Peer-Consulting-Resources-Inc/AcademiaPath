/**
 * AP-MEET-01 class recordings: links to videos hosted elsewhere (nothing is uploaded), attached to a course teaching
 * session in display order, at most 10 per session. Who sees them follows the session: course staff who see every
 * event (`calendar.viewAll`) always; everyone else with course access (students, the design team) only while the
 * session is published (not hidden, not cancelled), and an imported recording that waits for staff to publish it
 * (AP-REBUILD-01, live-class/provider.ts) only once they did.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { calendarEvents, calendarEventStatusEnum, sessionRecordings } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { courseMemberIds, notifyUsers } from '../messaging/notify.js';
import { checkHttpsLink } from './sessions.js';

export const MAX_RECORDINGS_PER_SESSION = 10;
type EventStatus = (typeof calendarEventStatusEnum.enumValues)[number];
type RecordingRecord = typeof sessionRecordings.$inferSelect;
export type RecordingView = { id: string; eventId: string; title: string; url: string; host: string; position: number; visibleToStudents: boolean; createdAt: Date; updatedAt: Date };

const urlInvalid = (detail: string) => new ApiProblem(422, 'RECORDING_URL_INVALID', detail);

/** A recording link follows the classroom link rules (https, a host name, no credentials or spaces, ≤ 2,000). */
export function checkRecordingUrl(value: string): string {
  const url = checkHttpsLink(value, 'recording link', urlInvalid);
  if (!url) throw urlInvalid('The recording link must be a full https:// address.');
  return url;
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type EventRecord = typeof calendarEvents.$inferSelect;

/** One `recording_available` notification per recording and student. */
export const recordingDedupeKey = (recordingId: string) => `recording_available:${recordingId}`;

/**
 * Tells the course's students with an active enrollment about recordings of a session they can see (a published session
 * of a published course), once per recording, unless they muted the type. With `keepExisting` (AP-FIX-01: a session
 * becomes published), students already told about a recording keep that notification as it is and get no new one.
 */
export async function notifyRecordingStudents(
  tx: Transaction,
  course: { id: string; code: string; status: string },
  event: EventRecord,
  recordings: RecordingRecord[],
  at: Date,
  options: { keepExisting?: boolean } = {},
): Promise<void> {
  const shown = recordings.filter((recording) => recording.visibleToStudents);
  if (course.status !== 'published' || !recordingsVisible(false, event.status) || !shown.length) return;
  const students = await courseMemberIds(tx, course.id, { roles: ['student'] });
  for (const recording of shown) {
    await notifyUsers(
      tx,
      students,
      {
        type: 'recording_available',
        courseId: course.id,
        entityId: recording.id,
        dedupeKey: recordingDedupeKey(recording.id),
        data: { courseCode: course.code, sessionNumber: String(event.sessionNumber), recordingTitle: recording.title },
        at,
      },
      options,
    );
  }
}

/** A session's recordings as stored, in display order. */
export const sessionRecordingRows = (tx: Pick<Database, 'select'>, eventId: string) =>
  tx.select().from(sessionRecordings).where(eq(sessionRecordings.eventId, eventId)).orderBy(asc(sessionRecordings.position));

/** Whether a viewer sees a session's recordings: staff who see every event always, others only while it is published. */
export function recordingsVisible(seesAllEvents: boolean, status: EventStatus): boolean {
  return seesAllEvents || status === 'published';
}

/**
 * AP-MEET-03: a Teams recording that opens through AcademiaPath is shown with the address the web app opens (the API
 * sends the browser on to Microsoft's short-lived pre-authenticated link); every other recording with its own link.
 */
const TEAMS_RECORDING_URL = 'https://graph.microsoft.com/v1.0/me/onlineMeetings';
export function recordingView(row: RecordingRecord): RecordingView {
  const throughTeams = Boolean(row.teamsRecordingId) && row.url === TEAMS_RECORDING_URL;
  return {
    id: row.id,
    eventId: row.eventId,
    title: row.title,
    url: throughTeams ? `/api/v1/calendar/events/${row.eventId}/recordings/${row.id}/open` : row.url,
    host: throughTeams ? 'teams.microsoft.com' : new URL(row.url).hostname,
    position: row.position,
    visibleToStudents: row.visibleToStudents,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The recordings of the given events, in display order. */
export async function recordingsOf(reader: Pick<Database, 'select'>, eventIds: readonly string[]): Promise<Map<string, RecordingView[]>> {
  const result = new Map<string, RecordingView[]>(eventIds.map((id) => [id, []]));
  if (!eventIds.length) return result;
  const rows = await reader
    .select()
    .from(sessionRecordings)
    .where(inArray(sessionRecordings.eventId, [...eventIds]))
    .orderBy(asc(sessionRecordings.position), asc(sessionRecordings.createdAt), asc(sessionRecordings.id));
  for (const row of rows) result.get(row.eventId)?.push(recordingView(row));
  return result;
}
