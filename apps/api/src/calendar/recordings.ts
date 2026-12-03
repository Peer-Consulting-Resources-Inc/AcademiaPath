/**
 * AP-MEET-01 class recordings: links to videos hosted elsewhere (nothing is uploaded), attached to a course teaching
 * session in display order, at most 10 per session. Who sees them follows the session: course staff who see every
 * event (`calendar.viewAll`) always; everyone else with course access (students, the design team) only while the
 * session is published (not hidden, not cancelled).
 */
import { asc, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { calendarEventStatusEnum, sessionRecordings } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { checkHttpsLink } from './sessions.js';

export const MAX_RECORDINGS_PER_SESSION = 10;
type EventStatus = (typeof calendarEventStatusEnum.enumValues)[number];
type RecordingRecord = typeof sessionRecordings.$inferSelect;
export type RecordingView = { id: string; eventId: string; title: string; url: string; host: string; position: number; createdAt: Date; updatedAt: Date };

const urlInvalid = (detail: string) => new ApiProblem(422, 'RECORDING_URL_INVALID', detail);

/** A recording link follows the classroom link rules (https, a host name, no credentials or spaces, ≤ 2,000). */
export function checkRecordingUrl(value: string): string {
  const url = checkHttpsLink(value, 'recording link', urlInvalid);
  if (!url) throw urlInvalid('The recording link must be a full https:// address.');
  return url;
}

/** Whether a viewer sees a session's recordings: staff who see every event always, others only while it is published. */
export function recordingsVisible(seesAllEvents: boolean, status: EventStatus): boolean {
  return seesAllEvents || status === 'published';
}

export function recordingView(row: RecordingRecord): RecordingView {
  return {
    id: row.id,
    eventId: row.eventId,
    title: row.title,
    url: row.url,
    host: new URL(row.url).hostname,
    position: row.position,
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
