/**
 * AP-MEET-02: Google Meet recordings become class recordings without a scheduler. When someone who can see a session
 * opens it (event detail, its recordings) or the course's Class recordings page, the sessions with a Meet created by
 * AcademiaPath that ended at most 14 days ago are checked, each at most once every 10 minutes (an atomic claim on
 * `recordings_checked_at`, whoever opens which page). Staff can check one session at once ("Check for recordings
 * now"). Each recording whose file Google generated (FILE_GENERATED) is added once (keyed by its resource name) as
 * "Recording – <date and time>" with the Drive link Google returns (driveDestination.exportUri), within the limit of
 * 10 per session, and the students of a published session are told as for any new recording. Whether students can
 * open the Drive file depends on the organizer account's Drive sharing (AcademiaPath changes no sharing).
 *
 * Opening a page never fails because of Google: errors are logged (without tokens) and the page shows what is stored.
 *
 * AP-MEET-04: everything is asked as the account that hosts the class; a link-only class has no more recordings here.
 */
import { and, count, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { recordAuditAs } from '../../audit.js';
import { MAX_RECORDINGS_PER_SESSION, notifyRecordingStudents, recordingsOf, type RecordingView } from '../../calendar/recordings.js';
import { calendarEventMeetSpaces, calendarEvents, courses, sessionRecordings } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { listConferenceRecords, listRecordings, type MeetRecording } from './google.js';
import { accountKey, hostOf, hostsOf, linkOnly, SHARED, type AccountRef } from '../live-class/accounts.js';
import { recordingsVisibility } from '../live-class/provider.js';
import { loadMeetAccount, requireMeetConfig, withAccessToken, type MeetContext } from './connection.js';

type EventRecord = typeof calendarEvents.$inferSelect;
type SpaceRecord = typeof calendarEventMeetSpaces.$inferSelect;

export const CHECK_INTERVAL_MS = 10 * 60_000;
export const IMPORT_WINDOW_MS = 14 * 86_400_000;
/** Sessions checked on one page load, at most (the most recently ended first), and the time spent on them. */
const MAX_SESSIONS_PER_VISIT = 5;
const VISIT_BUDGET_MS = 8_000;

export type CheckResult = 'checked' | 'not_ended' | 'window_closed';
const noSpace = () => new ApiProblem(409, 'MEET_NO_SPACE', 'This session has no Google Meet created by AcademiaPath.');

/** Where a session stands for the import: not ended yet, within the 14 days after its end, or past them. */
function phase(event: EventRecord, now: Date): CheckResult {
  const end = event.endsAt.getTime();
  if (end > now.getTime()) return 'not_ended';
  return now.getTime() - end <= IMPORT_WINDOW_MS ? 'checked' : 'window_closed';
}

/** "Recording – 2026-11-18 19:05", in the session's time zone. */
export function recordingTitle(startedAt: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(startedAt);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `Recording – ${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

/** Claims the session's check: true at most once per 10 minutes (unless forced), atomically across instances. */
async function claim(ctx: MeetContext, eventId: string, now: Date, force: boolean): Promise<boolean> {
  const due = or(isNull(calendarEventMeetSpaces.recordingsCheckedAt), lte(calendarEventMeetSpaces.recordingsCheckedAt, new Date(now.getTime() - CHECK_INTERVAL_MS)));
  const rows = await ctx.db
    .update(calendarEventMeetSpaces)
    .set({ recordingsCheckedAt: now })
    .where(force ? eq(calendarEventMeetSpaces.eventId, eventId) : and(eq(calendarEventMeetSpaces.eventId, eventId), due))
    .returning({ eventId: calendarEventMeetSpaces.eventId });
  return rows.length > 0;
}

/** The generated recordings of every conference held in the space, oldest first (conferences listed until `deadline`). */
async function generatedRecordings(ctx: MeetContext, space: SpaceRecord, host: AccountRef, deadline = Infinity): Promise<MeetRecording[]> {
  const meet = requireMeetConfig(ctx);
  const records = await withAccessToken(ctx, 'listing conference records', (token) => listConferenceRecords(meet, token, space.spaceName), host);
  const found: MeetRecording[] = [];
  for (const record of records) {
    // On a page load, Google being slow never holds the page much longer: the rest waits for the next check.
    if (Date.now() > deadline) break;
    const recordings = await withAccessToken(ctx, 'listing recordings', (token) => listRecordings(meet, token, record.name), host);
    found.push(...recordings.filter((recording) => recording.state === 'FILE_GENERATED' && recording.exportUri));
  }
  return found.sort((a, b) => a.startTime.getTime() - b.startTime.getTime() || a.name.localeCompare(b.name));
}

/** Adds the recordings not imported yet (the session locked), audits them as the system and notifies the students. */
async function store(ctx: MeetContext, eventId: string, space: SpaceRecord, found: MeetRecording[]): Promise<number> {
  if (!found.length) return 0;
  return ctx.db.transaction(async (tx) => {
    const [event] = await tx.select().from(calendarEvents).where(eq(calendarEvents.id, eventId)).for('update');
    if (!event?.courseId || event.status === 'cancelled') return 0;
    const known = new Set(
      (await tx.select({ source: sessionRecordings.sourceName }).from(sessionRecordings).where(inArray(sessionRecordings.sourceName, found.map((recording) => recording.name)))).map((row) => row.source),
    );
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(sessionRecordings).where(eq(sessionRecordings.eventId, event.id));
    let position = n;
    const at = ctx.now();
    const visibleToStudents = (await recordingsVisibility(tx)) === 'automatic';
    const inserted: Array<typeof sessionRecordings.$inferSelect> = [];
    for (const recording of found) {
      if (known.has(recording.name)) continue;
      if (position >= MAX_RECORDINGS_PER_SESSION) break;
      const [row] = await tx
        .insert(sessionRecordings)
        .values({
          eventId: event.id,
          courseId: event.courseId,
          title: recordingTitle(recording.startTime, event.timeZone),
          url: recording.exportUri!,
          position,
          createdByUserId: space.createdByUserId,
          sourceName: recording.name,
          visibleToStudents,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) continue;
      position += 1;
      inserted.push(row);
      await recordAuditAs(tx, { userId: null, ip: null }, {
        action: 'recording.imported',
        entityType: 'session_recording',
        entityId: row.id,
        before: null,
        after: { eventId: row.eventId, title: row.title, host: new URL(row.url).hostname, position: row.position, source: 'google_meet', visibleToStudents },
      });
    }
    if (inserted.length) {
      const [course] = await tx.select({ id: courses.id, code: courses.code, status: courses.status }).from(courses).where(eq(courses.id, event.courseId));
      if (course) await notifyRecordingStudents(tx, course, event, inserted, at);
    }
    return inserted.length;
  });
}

/**
 * Checks the given sessions (already filtered to those the viewer may see) on a page load. Never throws: a page
 * shows what is stored whatever Google does.
 */
export async function importOnVisit(ctx: MeetContext, events: readonly EventRecord[]): Promise<void> {
  if (!ctx.config.googleMeet) return;
  try {
    const now = ctx.now();
    const due = events.filter((event) => event.sessionMode && event.courseId && event.status !== 'cancelled' && phase(event, now) === 'checked');
    if (!due.length) return;
    const spaces = await ctx.db.select().from(calendarEventMeetSpaces).where(inArray(calendarEventMeetSpaces.eventId, due.map((event) => event.id)));
    if (!spaces.length) return;
    // Only classes whose account is connected.
    const hosts = await hostsOf(ctx.db, spaces.map((space) => space.eventId));
    const usable = new Map<string, boolean>();
    const byId = new Map<string, { space: SpaceRecord; host: AccountRef }>();
    for (const space of spaces) {
      const host = hosts.get(space.eventId) ?? SHARED;
      if (host.kind === 'link_only') continue;
      const key = accountKey(host);
      if (!usable.has(key)) usable.set(key, (await loadMeetAccount(ctx, host))?.status === 'connected');
      if (usable.get(key)) byId.set(space.eventId, { space, host });
    }
    const ordered = due.filter((event) => byId.has(event.id)).sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime());
    const started = Date.now();
    for (const event of ordered.slice(0, MAX_SESSIONS_PER_VISIT)) {
      if (Date.now() - started > VISIT_BUDGET_MS) break;
      const { space, host } = byId.get(event.id)!;
      if (!usable.get(accountKey(host)) || !(await claim(ctx, event.id, now, false))) continue;
      try {
        await store(ctx, event.id, space, await generatedRecordings(ctx, space, host, started + VISIT_BUDGET_MS));
      } catch (error) {
        // Already logged without details when it came from Google; the next check is in 10 minutes.
        if (!(error instanceof ApiProblem)) ctx.log.warn({ err: error, googleMeet: { step: 'recording import', eventId: event.id } }, 'Google Meet: recording import failed');
        // Its other classes are not asked for either; another account's are.
        if (error instanceof ApiProblem && ['MEET_RECONNECT_NEEDED', 'MEETING_ACCOUNT_RECONNECT_NEEDED'].includes(error.code)) usable.set(accountKey(host), false);
      }
    }
  } catch (error) {
    ctx.log.warn({ err: error, googleMeet: { step: 'recording import' } }, 'Google Meet: recording import failed');
  }
}

/** "Check for recordings now" (staff): no 10-minute wait, the same 14-day window; Google errors are reported. */
export async function checkNow(ctx: MeetContext, event: EventRecord): Promise<{ result: CheckResult; imported: number; items: RecordingView[] }> {
  requireMeetConfig(ctx);
  const [space] = await ctx.db.select().from(calendarEventMeetSpaces).where(eq(calendarEventMeetSpaces.eventId, event.id));
  if (!space) throw noSpace();
  const host = await hostOf(ctx.db, event.id);
  if (host.kind === 'link_only') throw linkOnly();
  const now = ctx.now();
  const listed = async () => (await recordingsOf(ctx.db, [event.id])).get(event.id) ?? [];
  const result = event.status === 'cancelled' ? 'window_closed' : phase(event, now);
  if (result !== 'checked') return { result, imported: 0, items: await listed() };
  await claim(ctx, event.id, now, true);
  const imported = await store(ctx, event.id, space, await generatedRecordings(ctx, space, host));
  return { result, imported, items: await listed() };
}

