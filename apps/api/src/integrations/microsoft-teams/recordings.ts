/**
 * AP-MEET-03: Microsoft Teams recordings become class recordings, like Meet's (AP-MEET-02), when anyone who may see the
 * class opens it or its course's recordings after it ended (AP-REBUILD-01: students too), or when staff press "Check for
 * recordings now": the class's meeting recordings are listed through Graph (OnlineMeetingRecording.Read.All) within 14 days after the class ended, at most once every 10
 * minutes per class, and each new one is added once as "Recording – <date and time>" (at most 10 per class); the
 * students of a published class are told as for any new recording.
 *
 * AP-MEET-08: a recording plays inside AcademiaPath, and no video passes through it: after the course check the player
 * gets a short-lived pre-authenticated address from Microsoft, the one of the recording's file in the host account's
 * OneDrive (Files.Read). The file is looked for in OneDrive's special recordings folder (whatever its name), then in
 * folders with a known name, then in the whole drive, and recognised by its times (recording-file.ts); its id is kept, so
 * the next opening goes straight to it. When it cannot be found for sure, staff are told which step failed and may paste
 * a share link instead (editing the recording's link).
 *
 * AP-MEET-04: everything is asked as the account that hosts the class; a link-only class has no more recordings here.
 */
import { and, count, eq, inArray, isNull, lte, ne, or } from 'drizzle-orm';
import { recordAuditAs } from '../../audit.js';
import { MAX_RECORDINGS_PER_SESSION, notifyRecordingStudents, recordingsOf } from '../../calendar/recordings.js';
import { calendarEvents, calendarEventTeamsMeetings, courses, sessionRecordings } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { CHECK_INTERVAL_MS, IMPORT_WINDOW_MS, recordingTitle } from '../google-meet/recordings-import.js';
import { accountKey, hostOf, hostsOf, linkOnly, SHARED, type AccountRef } from '../live-class/accounts.js';
import { recordingsVisibility, type EventRecord, type LiveContext, type RecordingCheck } from '../live-class/provider.js';
import { loadTeamsAccount, requireTeamsConfig, teamsFilesGranted, teamsRecordingsGranted, withTeamsToken } from './connection.js';
import { driveItemLink, listDriveFiles, listMeetingRecordings, recordingContentLink, type DriveFile, type FileSource, type TeamsRecording } from './graph.js';
import { matchRecordingFile } from './recording-file.js';

type MeetingRecord = typeof calendarEventTeamsMeetings.$inferSelect;
type RecordingRecord = typeof sessionRecordings.$inferSelect;

/** The stored link of a recording that opens through AcademiaPath (Graph's onlineMeetings resource; never shown). */
export const TEAMS_RECORDING_URL = 'https://graph.microsoft.com/v1.0/me/onlineMeetings';
export const opensThroughTeams = (row: Pick<RecordingRecord, 'teamsRecordingId' | 'url'>) => Boolean(row.teamsRecordingId) && row.url === TEAMS_RECORDING_URL;
/** Where such a recording plays: a page of the web app (AP-MEET-08). */
export const teamsPlayerPath = (row: Pick<RecordingRecord, 'courseId' | 'id'>) => `/courses/${row.courseId}/recordings/${row.id}`;

const MAX_SESSIONS_PER_VISIT = 5;
const VISIT_BUDGET_MS = 8_000;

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

/** Why a Teams recording cannot be played (shown to staff only). */
export type PlaybackFailure =
  /** The host account is not connected any more, or the class has no Teams meeting. */
  | 'account_not_connected'
  /** Microsoft no longer has the recording. */
  | 'recording_gone'
  /** The account did not allow its files to be read (Files.Read), or its organization refuses it. */
  | 'files_not_granted'
  /** The account's OneDrive has no recordings folder and no video that could be it. */
  | 'folder_not_found'
  | 'no_match'
  | 'ambiguous'
  /** The file is known, but Microsoft gave no address to play it from. */
  | 'download_refused'
  /** Microsoft did not answer, or not as documented. */
  | 'microsoft_error';
export type Playback = { url: string; failure: null } | { url: null; failure: PlaybackFailure };

/**
 * The special folder first; then its known names, English as documented and the translations people report (Microsoft
 * publishes no list); then any video of the drive.
 */
const PLACES: ReadonlyArray<{ source: FileSource; anywhere?: true }> = [
  { source: { special: 'recordings' } },
  ...['Recordings', 'Grabaciones', 'Gravações'].map((folder) => ({ source: { folder } })),
  { source: { search: 'mp4' }, anywhere: true },
];
/** Microsoft is busy or failing (or did not answer): not a refusal. */
const temporary = (status: number) => status === 0 || status === 429 || status >= 500;
const RECONNECT = ['TEAMS_RECONNECT_NEEDED', 'MEETING_ACCOUNT_RECONNECT_NEEDED', 'TEAMS_NOT_CONNECTED'];

/**
 * A fresh short-lived address for a Teams recording, or why there is none. Never reads content. Each opening that had to
 * look for the file logs the steps that failed, with counts and HTTP statuses only.
 */
export async function resolveTeamsRecording(ctx: LiveContext, event: EventRecord, row: RecordingRecord): Promise<Playback> {
  const teams = ctx.config.microsoftTeams;
  const steps: string[] = [];
  const counts: Record<string, number> = {};
  const failed = (failure: PlaybackFailure): Playback => {
    ctx.log.warn({ microsoftTeams: { step: 'opening a recording', eventId: event.id, failed: [...steps, failure], ...counts } }, 'Microsoft Teams: a recording could not be opened');
    return { url: null, failure };
  };
  if (!teams || !row.teamsRecordingId) return failed('account_not_connected');
  const recordingId = row.teamsRecordingId;
  const [meeting] = await ctx.db.select().from(calendarEventTeamsMeetings).where(eq(calendarEventTeamsMeetings.eventId, event.id));
  const host = await hostOf(ctx.db, event.id);
  if (!meeting || host.kind === 'link_only' || (await loadTeamsAccount(ctx, host))?.status !== 'connected') return failed('account_not_connected');

  /** The file among those of one place; files that are known to be another recording do not count. */
  const pick = async (found: Map<string, DriveFile>, recording: TeamsRecording, siblings: TeamsRecording[], anywhere: boolean) => {
    const ids = [...found.keys()];
    const taken = ids.length
      ? await ctx.db.select({ id: sessionRecordings.teamsDriveItemId }).from(sessionRecordings).where(and(inArray(sessionRecordings.teamsDriveItemId, ids), ne(sessionRecordings.id, row.id)))
      : [];
    const free = [...found.values()].filter((file) => !taken.some((other) => other.id === file.id));
    return matchRecordingFile(free, recording, event, { siblings, anywhere });
  };

  try {
    return await withTeamsToken(ctx, 'opening a recording', async (token, current): Promise<Playback> => {
      steps.length = 0;
      const granted = teamsFilesGranted(current);
      if (row.teamsDriveItemId && granted) {
        const known = await driveItemLink(teams, token, row.teamsDriveItemId);
        if (known.url) return { url: known.url, failure: null };
        counts.fileStatus = known.status;
        if (known.status !== 404) return failed(temporary(known.status) ? 'microsoft_error' : 'download_refused');
        // Deleted, or the account changed: look for it again.
        steps.push('stored_file_gone');
      }
      const direct = await recordingContentLink(teams, token, meeting.meetingId, recordingId);
      if (direct.url) return { url: direct.url, failure: null };
      steps.push('content_no_redirect');
      counts.contentStatus = direct.status;
      if (!granted) return failed('files_not_granted');
      const recordings = await listMeetingRecordings(teams, token, meeting.meetingId);
      const recording = recordings.find((entry) => entry.id === recordingId);
      if (!recording) return failed('recording_gone');
      const siblings = recordings.filter((entry) => entry !== recording);

      const files = new Map<string, DriveFile>();
      let refused = 0;
      let match: ReturnType<typeof matchRecordingFile> | null = null;
      for (const { source, anywhere = false } of PLACES) {
        const listing = await listDriveFiles(teams, token, source);
        if (!listing.found) {
          if (listing.status === 403) refused += 1;
          continue;
        }
        counts.places = (counts.places ?? 0) + 1;
        // What is searched for anywhere has to say more about itself than what is in the recordings folder.
        const listed = new Map(listing.files.filter((file) => !files.has(file.id)).map((file) => [file.id, file]));
        for (const [id, file] of listed) files.set(id, file);
        counts.videos = [...files.values()].filter((file) => file.video).length;
        match = await pick(anywhere ? listed : files, recording, siblings, anywhere);
        if (match.file || match.reason === 'ambiguous') break;
      }
      if (!match?.file) {
        if (match && match.reason === 'ambiguous') counts.inTime = match.inTime;
        if (refused === PLACES.length) return failed('files_not_granted');
        if (!files.size) return failed('folder_not_found');
        return failed(match?.reason ?? 'no_match');
      }
      const link = await driveItemLink(teams, token, match.file.id);
      await ctx.db.update(sessionRecordings).set({ teamsDriveItemId: match.file.id }).where(eq(sessionRecordings.id, row.id));
      // When Microsoft makes the file is not documented: minutes after the recording's start tell.
      counts.madeAfterMinutes = Math.round((match.file.createdAt.getTime() - recording.createdAt.getTime()) / 60_000);
      ctx.log.info({ microsoftTeams: { step: 'opening a recording', eventId: event.id, failed: steps, ...counts } }, 'Microsoft Teams: the file of a recording was found');
      if (link.url) return { url: link.url, failure: null };
      counts.fileStatus = link.status;
      return failed(temporary(link.status) ? 'microsoft_error' : 'download_refused');
    }, host);
  } catch (error) {
    // The request's status was logged by withTeamsToken.
    return failed(error instanceof ApiProblem && RECONNECT.includes(error.code) ? 'account_not_connected' : 'microsoft_error');
  }
}
