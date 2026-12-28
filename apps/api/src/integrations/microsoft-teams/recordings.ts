/**
 * AP-MEET-03: Microsoft Teams recordings become class recordings, like Meet's (AP-MEET-02), when anyone who may see the
 * class opens it or its course's recordings after it ended (AP-REBUILD-01: students too), or when staff press "Check for
 * recordings now": the class's meeting recordings are listed through Graph (OnlineMeetingRecording.Read.All) within 14 days after the class ended, at most once every 10
 * minutes per class, and each new one is added once as "Recording – <date and time>" (at most 10 per class); the
 * students of a published class are told as for any new recording.
 *
 * Opening one never streams video through AcademiaPath: after the course check, the browser is sent to a short-lived
 * pre-authenticated address from Microsoft, either the one the recording's content request redirects to or, when it
 * does not redirect, the one of its file in the organizer's OneDrive "Recordings" folder (Files.Read), found only when
 * exactly one video file there starts with the class title and was created within an hour after the recording ended.
 * Otherwise it cannot be resolved and staff paste a share link instead (editing the recording's link).
 *
 * AP-MEET-04: everything is asked as the account that hosts the class; a link-only class has no more recordings here.
 */
import { and, count, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { recordAuditAs } from '../../audit.js';
import { MAX_RECORDINGS_PER_SESSION, notifyRecordingStudents, recordingsOf } from '../../calendar/recordings.js';
import { calendarEvents, calendarEventTeamsMeetings, courses, sessionRecordings } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { CHECK_INTERVAL_MS, IMPORT_WINDOW_MS, recordingTitle } from '../google-meet/recordings-import.js';
import { accountKey, hostOf, hostsOf, linkOnly, SHARED, type AccountRef } from '../live-class/accounts.js';
import { recordingsVisibility, type EventRecord, type LiveContext, type RecordingCheck } from '../live-class/provider.js';
import { loadTeamsAccount, requireTeamsConfig, teamsFilesGranted, teamsRecordingsGranted, withTeamsToken } from './connection.js';
import { driveItemRedirect, getMeetingRecording, listMeetingRecordings, listRecordingFiles, recordingRedirect, type DriveFile, type TeamsRecording } from './graph.js';

type MeetingRecord = typeof calendarEventTeamsMeetings.$inferSelect;
type RecordingRecord = typeof sessionRecordings.$inferSelect;

/** The stored link of a recording that opens through AcademiaPath (Graph's onlineMeetings resource; never shown). */
export const TEAMS_RECORDING_URL = 'https://graph.microsoft.com/v1.0/me/onlineMeetings';
export const opensThroughTeams = (row: Pick<RecordingRecord, 'teamsRecordingId' | 'url'>) => Boolean(row.teamsRecordingId) && row.url === TEAMS_RECORDING_URL;
/** Where the web app opens such a recording (a browser navigation; the API redirects). */
export const teamsOpenPath = (row: Pick<RecordingRecord, 'eventId' | 'id'>) => `/api/v1/calendar/events/${row.eventId}/recordings/${row.id}/open`;

const MAX_SESSIONS_PER_VISIT = 5;
const VISIT_BUDGET_MS = 8_000;
const FILE_AFTER_END_MS = 60 * 60_000;
const FILE_BEFORE_END_MS = 10 * 60_000;

export const teamsNoMeeting = () => new ApiProblem(409, 'TEAMS_NO_MEETING', 'This session has no Microsoft Teams meeting created by AcademiaPath.');
const recordingsNotGranted = () =>
  new ApiProblem(409, 'TEAMS_RECORDINGS_NOT_GRANTED', 'The connected Microsoft account did not allow AcademiaPath to read meeting recordings. Connect it again and allow it.');

function phase(event: EventRecord, now: Date): RecordingCheck['result'] {
  const end = event.endsAt.getTime();
  if (end > now.getTime()) return 'not_ended';
  return now.getTime() - end <= IMPORT_WINDOW_MS ? 'checked' : 'window_closed';
}

async function claim(ctx: LiveContext, eventId: string, now: Date, force: boolean): Promise<boolean> {
  const due = or(isNull(calendarEventTeamsMeetings.recordingsCheckedAt), lte(calendarEventTeamsMeetings.recordingsCheckedAt, new Date(now.getTime() - CHECK_INTERVAL_MS)));
  const rows = await ctx.db
    .update(calendarEventTeamsMeetings)
    .set({ recordingsCheckedAt: now })
    .where(force ? eq(calendarEventTeamsMeetings.eventId, eventId) : and(eq(calendarEventTeamsMeetings.eventId, eventId), due))
    .returning({ eventId: calendarEventTeamsMeetings.eventId });
  return rows.length > 0;
}

async function listed(ctx: LiveContext, meeting: MeetingRecord, host: AccountRef): Promise<TeamsRecording[]> {
  const teams = requireTeamsConfig(ctx);
  const found = await withTeamsToken(ctx, 'listing recordings', (token) => listMeetingRecordings(teams, token, meeting.meetingId), host);
  return found.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

/** Adds the recordings not imported yet (the class locked), audits them as the system and notifies the students. */
async function store(ctx: LiveContext, eventId: string, meeting: MeetingRecord, found: TeamsRecording[]): Promise<number> {
  if (!found.length) return 0;
  return ctx.db.transaction(async (tx) => {
    const [event] = await tx.select().from(calendarEvents).where(eq(calendarEvents.id, eventId)).for('update');
    if (!event?.courseId || event.status === 'cancelled') return 0;
    const known = new Set(
      (await tx.select({ id: sessionRecordings.teamsRecordingId }).from(sessionRecordings).where(and(eq(sessionRecordings.eventId, event.id), inArray(sessionRecordings.teamsRecordingId, found.map((recording) => recording.id))))).map((row) => row.id),
    );
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(sessionRecordings).where(eq(sessionRecordings.eventId, event.id));
    let position = n;
    const at = ctx.now();
    const visibleToStudents = (await recordingsVisibility(tx)) === 'automatic';
    const inserted: RecordingRecord[] = [];
    for (const recording of found) {
      if (known.has(recording.id)) continue;
      if (position >= MAX_RECORDINGS_PER_SESSION) break;
      const [row] = await tx
        .insert(sessionRecordings)
        .values({
          eventId: event.id,
          courseId: event.courseId,
          title: recordingTitle(recording.createdAt, event.timeZone),
          url: TEAMS_RECORDING_URL,
          position,
          createdByUserId: meeting.createdByUserId,
          teamsRecordingId: recording.id,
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
        after: { eventId: row.eventId, title: row.title, host: 'teams.microsoft.com', position: row.position, source: 'microsoft_teams', visibleToStudents },
      });
    }
    if (inserted.length) {
      const [course] = await tx.select({ id: courses.id, code: courses.code, status: courses.status }).from(courses).where(eq(courses.id, event.courseId));
      if (course) await notifyRecordingStudents(tx, course, event, inserted, at);
    }
    return inserted.length;
  });
}

/** Checks the given classes (already filtered to those the viewer may see) on a page load. Never throws. */
export async function importTeamsOnVisit(ctx: LiveContext, events: readonly EventRecord[]): Promise<void> {
  if (!ctx.config.microsoftTeams) return;
  try {
    const now = ctx.now();
    const due = events.filter((event) => event.sessionMode && event.courseId && event.status !== 'cancelled' && phase(event, now) === 'checked');
    if (!due.length) return;
    const meetings = await ctx.db.select().from(calendarEventTeamsMeetings).where(inArray(calendarEventTeamsMeetings.eventId, due.map((event) => event.id)));
    if (!meetings.length) return;
    // Only classes whose account is connected and allowed its recordings to be read.
    const hosts = await hostsOf(ctx.db, meetings.map((meeting) => meeting.eventId));
    const usable = new Map<string, boolean>();
    const byId = new Map<string, { meeting: MeetingRecord; host: AccountRef }>();
    for (const meeting of meetings) {
      const host = hosts.get(meeting.eventId) ?? SHARED;
      if (host.kind === 'link_only') continue;
      const key = accountKey(host);
      if (!usable.has(key)) {
        const account = await loadTeamsAccount(ctx, host);
        usable.set(key, account?.status === 'connected' && teamsRecordingsGranted(account));
      }
      if (usable.get(key)) byId.set(meeting.eventId, { meeting, host });
    }
    const ordered = due.filter((event) => byId.has(event.id)).sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime());
    const started = Date.now();
    for (const event of ordered.slice(0, MAX_SESSIONS_PER_VISIT)) {
      if (Date.now() - started > VISIT_BUDGET_MS) break;
      const { meeting, host } = byId.get(event.id)!;
      if (!usable.get(accountKey(host)) || !(await claim(ctx, event.id, now, false))) continue;
      try {
        await store(ctx, event.id, meeting, await listed(ctx, meeting, host));
      } catch (error) {
        if (!(error instanceof ApiProblem)) ctx.log.warn({ microsoftTeams: { step: 'recording import', eventId: event.id } }, 'Microsoft Teams: recording import failed');
        // Its other classes are not asked for either; another account's are.
        if (error instanceof ApiProblem && ['TEAMS_RECONNECT_NEEDED', 'MEETING_ACCOUNT_RECONNECT_NEEDED'].includes(error.code)) usable.set(accountKey(host), false);
      }
    }
  } catch {
    ctx.log.warn({ microsoftTeams: { step: 'recording import' } }, 'Microsoft Teams: recording import failed');
  }
}

/** "Check for recordings now" (staff): no 10-minute wait, the same 14-day window; Microsoft errors are reported. */
export async function checkTeamsNow(ctx: LiveContext, event: EventRecord): Promise<RecordingCheck> {
  requireTeamsConfig(ctx);
  const [meeting] = await ctx.db.select().from(calendarEventTeamsMeetings).where(eq(calendarEventTeamsMeetings.eventId, event.id));
  if (!meeting) throw teamsNoMeeting();
  const host = await hostOf(ctx.db, event.id);
  if (host.kind === 'link_only') throw linkOnly();
  const items = async () => (await recordingsOf(ctx.db, [event.id])).get(event.id) ?? [];
  const now = ctx.now();
  const result = event.status === 'cancelled' ? 'window_closed' : phase(event, now);
  if (result !== 'checked') return { result, imported: 0, items: await items() };
  const account = await loadTeamsAccount(ctx, host);
  if (account?.status === 'connected' && !teamsRecordingsGranted(account)) throw recordingsNotGranted();
  await claim(ctx, event.id, now, true);
  const imported = await store(ctx, event.id, meeting, await listed(ctx, meeting, host));
  return { result, imported, items: await items() };
}

const normalized = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/**
 * The recording's file among the OneDrive "Recordings" files: a video whose name starts with the class title (letters
 * and digits compared) created from 10 minutes before to an hour after the recording ended. Only an unambiguous match
 * counts: none or several means the recording cannot be resolved this way.
 */
export function matchRecordingFile(files: readonly DriveFile[], recording: TeamsRecording, subject: string): DriveFile | null {
  const prefix = normalized(subject).slice(0, 24);
  if (!prefix) return null;
  const end = (recording.endAt ?? recording.createdAt).getTime();
  const candidates = files.filter((file) => file.video && normalized(file.name).startsWith(prefix) && file.createdAt.getTime() >= end - FILE_BEFORE_END_MS && file.createdAt.getTime() <= end + FILE_AFTER_END_MS);
  return candidates.length === 1 ? candidates[0]! : null;
}

/**
 * A short-lived pre-authenticated address for a Teams recording, or null when it cannot be resolved (the meeting or
 * recording is gone, the account changed or was disconnected, or no unambiguous file was found). Never reads content.
 */
export async function resolveTeamsRecording(ctx: LiveContext, event: EventRecord, row: RecordingRecord): Promise<string | null> {
  const teams = ctx.config.microsoftTeams;
  if (!teams || !row.teamsRecordingId) return null;
  const [meeting] = await ctx.db.select().from(calendarEventTeamsMeetings).where(eq(calendarEventTeamsMeetings.eventId, event.id));
  const host = await hostOf(ctx.db, event.id);
  if (!meeting || host.kind === 'link_only' || (await loadTeamsAccount(ctx, host))?.status !== 'connected') return null;
  const recordingId = row.teamsRecordingId;
  try {
    return await withTeamsToken(ctx, 'opening a recording', async (token, current) => {
      const direct = await recordingRedirect(teams, token, meeting.meetingId, recordingId);
      if (direct) return direct;
      if (!teamsFilesGranted(current)) return null;
      const recording = await getMeetingRecording(teams, token, meeting.meetingId, recordingId);
      if (!recording) return null;
      const file = matchRecordingFile(await listRecordingFiles(teams, token), recording, event.title);
      return file ? await driveItemRedirect(teams, token, file.id) : null;
    }, host);
  } catch {
    // Logged without details by withTeamsToken; the caller shows "cannot be opened".
    return null;
  }
}
