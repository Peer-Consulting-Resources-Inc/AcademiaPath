/**
 * AP-MEET-08: Microsoft Teams recordings play inside AcademiaPath. First the rules that recognise a recording's file
 * (pure), then the playback endpoint against a FAKE Microsoft that behaves as documented: a recording's content request
 * answers 200 with the bytes, so the link comes from the file in the host account's OneDrive, wherever it is and whatever
 * it is called. The database part is skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DriveFile, TeamsRecording } from '../../src/integrations/microsoft-teams/graph.js';
import { matchRecordingFile } from '../../src/integrations/microsoft-teams/recording-file.js';
import { expectProblem, expectStatus, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { MEDIA_ORIGIN, MS_SCOPES, type FakeMsFailure } from '../helpers/fake-microsoft.js';
import { connectTeams, liveClass, teamsWorld, type TeamsWorld } from '../helpers/microsoft-teams.js';

const MINUTE = 60_000;

describe('Which OneDrive file is a Teams recording (AP-MEET-08, no database)', () => {
  // A class in Lima (UTC-5), recorded from 08:30 to 10:00.
  const start = new Date('2026-12-01T13:30:20Z');
  const end = new Date('2026-12-01T15:00:20Z');
  const recording = { id: 'r', createdAt: start, endAt: end };
  const session = { title: 'Clase 3 – Álgebra', timeZone: 'America/Lima' };
  const file = (name: string, minutesAfterEnd = 2, extra: Partial<DriveFile> = {}): DriveFile => ({ id: name, name, createdAt: new Date(end.getTime() + minutesAfterEnd * MINUTE), video: true, durationMs: null, ...extra });
  const pick = (files: DriveFile[], anywhere = false, siblings: TeamsRecording[] = []) => {
    const match = matchRecordingFile(files, recording, session, { anywhere, siblings });
    return match.file ? match.file.id : match.reason;
  };

  it('by the start time in its name, in UTC or in the class\'s time zone, whatever the title or language', () => {
    for (const name of ['Clase 3 – Álgebra-20261201_133018-Grabación de la reunión.mp4', 'Otro título-20261201_083018-Meeting Recording.mp4', 'x-20261201_133100.mp4']) assert.equal(pick([file(name), file('Clase 3 – Álgebra (copia).mp4')]), name);
    // Hours late, when Microsoft took long, but only with its own start.
    assert.equal(pick([file('a-20261201_133018.mp4', 300)]), 'a-20261201_133018.mp4');
    assert.equal(pick([file('Clase 3 – Álgebra.mp4', 300)]), 'no_match');
  });

  it('by its times alone when it was renamed, unless its length or start say it is another recording', () => {
    assert.equal(pick([file('renamed.mp4')]), 'renamed.mp4');
    assert.equal(pick([file('renamed.mp4', 2, { durationMs: 90 * MINUTE - 5000 })]), 'renamed.mp4');
    assert.equal(pick([file('renamed.mp4', 2, { durationMs: 45 * MINUTE })]), 'no_match', 'half as long');
    // The next class of the same account, an hour later.
    assert.equal(pick([file('Clase 4-20261201_160018-Meeting Recording.mp4', 50)]), 'no_match');
    assert.equal(pick([file('Clase 3 – Álgebra-20261201_160018-Meeting Recording.mp4', 50, { durationMs: 90 * MINUTE })]), 'no_match', 'the same title and length');
    assert.equal(pick([file('renamed.mp4', 90)]), 'no_match', 'too late');
    assert.equal(pick([file('renamed.mp4', -130)]), 'no_match', 'from before the class');
    assert.equal(pick([file('notes.docx', 2, { video: false })]), 'no_match');
  });

  it('the file of the meeting\'s next recording is never taken for this one, which may not have its own yet', () => {
    const at = (minutes: number) => new Date(end.getTime() + minutes * MINUTE);
    const next = { id: 'next', createdAt: at(5), endAt: at(35) };
    // Named by Teams: the same class title, another start (whatever its length).
    assert.equal(pick([file('Clase 3 – Álgebra-20261201_150520-Meeting Recording.mp4', 36)], false, [next]), 'no_match');
    assert.equal(pick([file('Clase 3 – Álgebra-20261201_150520-Meeting Recording.mp4', 36, { durationMs: 90 * MINUTE })], false, [next]), 'no_match');
    // Renamed: it was made when the next one ended.
    assert.equal(pick([file('renamed.mp4', 36)], false, [next]), 'no_match');
    assert.equal(pick([file('a.mp4', 3), file('b.mp4', 36)], false, [next]), 'a.mp4');
    // Processed late, but as long as this one and not as the next one.
    assert.equal(pick([file('renamed.mp4', 36, { durationMs: 90 * MINUTE })], false, [next]), 'renamed.mp4');
  });

  it('never guesses between files that fit equally; the title only breaks a tie', () => {
    assert.equal(pick([file('a.mp4', 2), file('b.mp4', 4)]), 'ambiguous');
    assert.equal(pick([file('Clase 3 - Algebra final.mp4', 2), file('b.mp4', 4)]), 'Clase 3 - Algebra final.mp4');
    assert.equal(pick([file('a.mp4', 2, { durationMs: 90 * MINUTE }), file('Clase 3 – Álgebra.mp4', 4)]), 'a.mp4', 'the length comes before the title');
    assert.equal(pick([file('Clase 3 – Álgebra 1.mp4', 2), file('Clase 3 – Álgebra 2.mp4', 4)]), 'ambiguous');
  });

  it('a video found anywhere in the drive has to say more than when it was made', () => {
    assert.equal(pick([file('holiday.mp4')], true), 'no_match');
    assert.equal(pick([file('holiday.mp4', 2, { durationMs: 90 * MINUTE })], true), 'holiday.mp4');
    assert.equal(pick([file('Clase 3 – Álgebra.mp4')], true), 'Clase 3 – Álgebra.mp4');
  });

  it('short recordings are told apart by seconds, not minutes', () => {
    const short = { id: 's', createdAt: start, endAt: new Date(start.getTime() + 2 * MINUTE) };
    const near = (name: string, seconds: number): DriveFile => ({ id: name, name, createdAt: new Date(start.getTime() + 4 * MINUTE), video: true, durationMs: seconds * 1000 });
    const match = matchRecordingFile([near('two-minutes.mp4', 115), near('three-minutes.mp4', 180)], short, session);
    assert.equal(match.file?.id, 'two-minutes.mp4');
  });
});

describe('Playing Teams recordings (AP-MEET-08)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let number = 60;
  type View = { id: string; startsAt: string; endsAt: string; session: { joinUrl: string; recordings: Array<{ id: string; url: string }> } };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const play = (who: Person, eventId: string, recordingId: string) => w.call(who, 'GET', `/calendar/events/${eventId}/recordings/${recordingId}/playback`);
  const played = async (who: Person, eventId: string, recordingId: string) => {
    const res = await play(who, eventId, recordingId);
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as { url: string | null; failure: string | null };
  };
  const storedFile = async (recordingId: string) => (await raw<{ teams_drive_item_id: string | null }>('SELECT teams_drive_item_id FROM session_recordings WHERE id = $1', [recordingId]))[0]!.teams_drive_item_id;
  type Added = Omit<Parameters<TeamsWorld['ms']['addRecording']>[1], 'createdAt' | 'endAt'> & { from?: number; to?: number };
  /** A Teams class of 60 minutes that ended ten minutes ago, with recordings from..to minutes after its start. */
  const recordedClass = async (recordings: Added[] = [{}], title = `Clase ${number + 1}`) => {
    number += 1;
    const created = await liveClass(w, { number, title, startsInMinutes: 10, minutes: 60 });
    const view = await w.ok<View>('admin', 'POST', `/calendar/events/${created.id}/teams`, 200);
    const meeting = [...w.ms.meetings.values()].find((entry) => entry.joinWebUrl === view.session.joinUrl)!;
    const at = (minutes: number) => new Date(new Date(view.startsAt).getTime() + minutes * MINUTE);
    for (const { from = 2, to = 58, ...rest } of recordings) w.ms.addRecording(meeting.id, { createdAt: at(from), endAt: at(to), ...rest });
    w.clock.set(at(70));
    const items = (await w.ok<View>('instructor', 'GET', `/calendar/events/${view.id}`, 200)).session.recordings;
    assert.equal(items.length, recordings.length);
    return { eventId: view.id, ids: items.map((item) => item.id), at };
  };
  const fileOf = (url: string | null) => {
    assert.ok(url?.startsWith(`${MEDIA_ORIGIN}/`), String(url));
    return w.ms.files.find((file) => file.id === new URL(url!).searchParams.get('UniqueId'))!;
  };
  const logged = () => w.logs.filter((line) => line.includes('"opening a recording"')).map((line) => JSON.parse(line) as { microsoftTeams: { failed?: string[]; contentStatus?: number; videos?: number; inTime?: number } });

  before(async () => {
    w = await teamsWorld();
    assert.equal(await connectTeams(w), 'connected');
    await w.ok('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform: 'microsoft_teams' } });
  });
  beforeEach(() => {
    Object.assign(w.ms.drive, { folder: 'Recordings', special: true });
    w.ms.files.length = 0;
    w.logs.length = 0;
  });
  after(async () => {
    await w?.stop();
  });

  it('gives a fresh link each time, keeps the file found the first time, and survives a rename', async () => {
    const { eventId, ids } = await recordedClass();
    const res = await play('student', eventId, ids[0]!);
    assert.equal(res.headers['cache-control'], 'no-store');
    const first = res.json() as { url: string; failure: null };
    assert.equal(first.failure, null);
    const file = fileOf(first.url);
    assert.equal(await storedFile(ids[0]!), file.id);
    const calls = w.ms.calls.length;
    file.name = 'Something else entirely.mp4';
    file.inFolder = false;
    const second = await played('classmate', eventId, ids[0]!);
    assert.equal(fileOf(second.url).id, file.id);
    assert.notEqual(second.url, first.url, 'a new short-lived link');
    assert.deepEqual(w.ms.calls.slice(calls).map((call) => call.endpoint), ['drive.content'], 'straight to the stored file');
    // The file was replaced: it is found again.
    w.ms.files.length = 0;
    const copy = w.ms.addFile({ name: 'Copy.mp4', createdAt: new Date(new Date(file.createdDateTime).getTime() + MINUTE), owner: file.owner, durationMs: file.durationMs });
    assert.equal(fileOf((await played('student', eventId, ids[0]!)).url).id, copy);
    assert.equal(await storedFile(ids[0]!), copy);
  });

  it('finds the folder in Spanish: as OneDrive\'s special folder, by its name, or by searching the drive', async () => {
    const spanish = async (drive: { folder: string; special: boolean }, endpoints: string[]) => {
      Object.assign(w.ms.drive, drive);
      const { eventId, ids } = await recordedClass([{ file: { name: `Reunión ${number}-20200101-Grabación de la reunión.mp4` } }]);
      const from = w.ms.calls.length;
      fileOf((await played('student', eventId, ids[0]!)).url);
      assert.deepEqual(w.ms.calls.slice(from).map((call) => call.endpoint), ['recordings.content', 'recordings.list', ...endpoints, 'drive.content']);
    };
    await spanish({ folder: 'Grabaciones', special: true }, ['drive.special']);
    w.ms.files.length = 0;
    await spanish({ folder: 'Grabaciones', special: false }, ['drive.special', 'drive.list', 'drive.list']);
    w.ms.files.length = 0;
    await spanish({ folder: 'Clases grabadas', special: false }, ['drive.special', 'drive.list', 'drive.list', 'drive.list', 'drive.search']);
    assert.deepEqual(logged().at(-1)!.microsoftTeams.failed, ['content_no_redirect']);
    assert.equal(logged().at(-1)!.microsoftTeams.contentStatus, 200);
  });

  it('two recordings close in time each open their own file; when nothing tells two files apart, none is opened', async () => {
    const { eventId, ids } = await recordedClass([{ from: 2, to: 28 }, { from: 30, to: 57 }]);
    const [one, two] = [fileOf((await played('student', eventId, ids[0]!)).url), fileOf((await played('student', eventId, ids[1]!)).url)];
    assert.notEqual(one.id, two.id);
    assert.ok(one.createdDateTime < two.createdDateTime);

    // Renamed and without a known length: each was made when its recording ended.
    w.ms.files.length = 0;
    const plain = { durationMs: null };
    const renamed = await recordedClass([{ from: 2, to: 28, file: { name: 'a.mp4', ...plain } }, { from: 30, to: 57, file: { name: 'b.mp4', ...plain } }]);
    assert.deepEqual(
      [fileOf((await played('student', renamed.eventId, renamed.ids[1]!)).url).name, fileOf((await played('student', renamed.eventId, renamed.ids[0]!)).url).name],
      ['b.mp4', 'a.mp4'],
    );

    // A copy next to it: nothing tells them apart, until one says when it started.
    w.ms.files.length = 0;
    const unclear = await recordedClass([{ from: 2, to: 28, file: { name: 'a.mp4', ...plain } }]);
    w.ms.addFile({ name: 'c.mp4', createdAt: unclear.at(31), durationMs: null, owner: w.ms.files[0]!.owner });
    assert.deepEqual(await played('instructor', unclear.eventId, unclear.ids[0]!), { url: null, failure: 'ambiguous' });
    assert.equal(logged().at(-1)!.microsoftTeams.inTime, 2);
    assert.equal(await storedFile(unclear.ids[0]!), null);
    w.ms.files.find((file) => file.name === 'c.mp4')!.name = `c-${unclear.at(2).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_')}.mp4`;
    assert.match(fileOf((await played('student', unclear.eventId, unclear.ids[0]!)).url).name, /^c-/);
  });

  it('staff are told which step failed, students only that it is not available; the log has counts, never names or links', async () => {
    const { eventId, ids } = await recordedClass([{ file: { name: 'Secret title.mp4' } }], 'Clase confidencial');
    const id = ids[0]!;
    const both = async (failure: string) => {
      assert.deepEqual(await played('instructor', eventId, id), { url: null, failure });
      assert.deepEqual(await played('student', eventId, id), { url: null, failure: null });
      const last = logged().at(-1)!.microsoftTeams;
      assert.equal(last.failed!.at(-1), failure);
      return last;
    };
    const [file] = w.ms.files.splice(0);
    await both('folder_not_found');
    w.ms.files.push({ ...file!, id: '01OTHER', createdDateTime: new Date(new Date(file!.createdDateTime).getTime() - 5 * 24 * 60 * MINUTE).toISOString() });
    assert.equal((await both('no_match')).videos, 1);
    w.ms.files.splice(0, 1, file!);
    for (const _ of [1, 2]) w.ms.failNext('drive.content', { status: 403 });
    await both('download_refused');
    for (const _ of [1, 2]) w.ms.failNext('drive.content', { status: 503 });
    await both('microsoft_error');
    await raw('UPDATE session_recordings SET teams_drive_item_id = NULL WHERE id = $1', [id]);
    for (const _ of [1, 2]) w.ms.failNext('drive.special', { status: 503 });
    await both('microsoft_error');
    const recordings = w.ms.recordings.splice(0);
    await both('recording_gone');
    w.ms.recordings.push(...recordings);
    fileOf((await played('student', eventId, id)).url);
    const lines = w.logs.join('\n');
    for (const secret of ['Secret title', 'Clase confidencial', 'sharepoint.com', 'tempauth', file!.id, ...w.ms.secrets]) assert.ok(!lines.includes(secret), 'nothing private in the log');
  });

  it('without the files permission staff are told so; connecting again with it is enough', async () => {
    const { eventId, ids } = await recordedClass();
    w.ms.consent.grantedScopes = [MS_SCOPES.user, MS_SCOPES.meetings, MS_SCOPES.recordings, 'openid', 'email', 'offline_access'];
    assert.equal(await connectTeams(w), 'connected');
    const from = w.ms.calls.length;
    assert.deepEqual(await played('instructor', eventId, ids[0]!), { url: null, failure: 'files_not_granted' });
    assert.ok(w.ms.calls.slice(from).every((call) => !call.endpoint.startsWith('drive.')), 'OneDrive is not asked');
    w.ms.consent.grantedScopes = null;
    assert.equal(await connectTeams(w), 'connected');
    fileOf((await played('student', eventId, ids[0]!)).url);
    // Granted here, but refused by the organization everywhere.
    await raw('UPDATE session_recordings SET teams_drive_item_id = NULL WHERE id = $1', [ids[0]]);
    for (const endpoint of ['drive.special', 'drive.list', 'drive.list', 'drive.list', 'drive.search'] as const) w.ms.failNext(endpoint, { status: 403 });
    assert.deepEqual(await played('instructor', eventId, ids[0]!), { url: null, failure: 'files_not_granted' });
  });

  it('only course members play it, and students only once it is published to them', async () => {
    const { eventId, ids } = await recordedClass();
    const id = ids[0]!;
    for (const who of ['student', 'instructor', 'admin'] as const) fileOf((await played(who, eventId, id)).url);
    const from = w.ms.calls.length;
    for (const who of ['outsider', 'studentB', 'instructorB'] as const) expectStatus(await play(who, eventId, id), 404);
    expectStatus(await w.app.inject({ method: 'GET', url: `/api/v1/calendar/events/${eventId}/recordings/${id}/playback` }), 401);
    await w.ok('instructor', 'PUT', `/calendar/events/${eventId}/recordings/${id}/visibility`, 200, { payload: { visibleToStudents: false } });
    expectProblem(await play('student', eventId, id), 404, 'NOT_FOUND');
    assert.equal(w.ms.calls.length, from, 'Microsoft is not asked for a caller who may not see it');
    fileOf((await played('instructor', eventId, id)).url);
    await w.ok('instructor', 'PUT', `/calendar/events/${eventId}/recordings/${id}/visibility`, 200, { payload: { visibleToStudents: true } });
    await raw("UPDATE calendar_events SET status = 'hidden' WHERE id = $1", [eventId]);
    expectStatus(await play('student', eventId, id), 404);
  });

  it('a content request that fails does not matter: the file is found all the same', async () => {
    const failures: FakeMsFailure[] = [{ status: 500 }, { status: 403 }, 'hang'];
    for (const failure of failures) {
      w.ms.files.length = 0;
      const { eventId, ids } = await recordedClass();
      w.ms.failNext('recordings.content', failure);
      fileOf((await played('student', eventId, ids[0]!)).url);
    }
  });

  it('a redirect of the content request is used when Microsoft gives one, but only to SharePoint', async () => {
    const { eventId, ids } = await recordedClass([{ content: 'redirect', file: null }]);
    const { url } = await played('student', eventId, ids[0]!);
    assert.ok(url!.startsWith(`${MEDIA_ORIGIN}/`));
    assert.equal(await storedFile(ids[0]!), null);
    const elsewhere = await recordedClass([{ content: 'elsewhere', file: null }]);
    assert.deepEqual(await played('instructor', elsewhere.eventId, elsewhere.ids[0]!), { url: null, failure: 'folder_not_found' });
    assert.equal(logged().at(-1)!.microsoftTeams.contentStatus, 302);
  });
});
