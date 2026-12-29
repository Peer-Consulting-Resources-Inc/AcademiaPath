/**
 * AP-REBUILD-01 (phase A) class recordings, against the fake Google and the fake Microsoft: recordings reach the
 * students of a published class by themselves (the default) or once staff publish them; what waits is never shown to
 * students (session, recordings page, course home, link) nor announced; staff publish and hide each one. Automatic
 * recording for Google Meet: on for new meetings where the account allowed it, off and applied to upcoming classes. Who
 * hosts a Teams class is shown to its staff only. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { expectProblem, expectStatus, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { SCOPE_SETTINGS } from '../helpers/fake-google.js';
import { MEDIA_ORIGIN } from '../helpers/fake-microsoft.js';
import { connectGoogle, connectTeams, liveClass, teamsWorld, visitAs, type TeamsWorld } from '../helpers/microsoft-teams.js';

const MINUTE = 60_000;
const DAY = 24 * 60;
const VISIBILITY = '/integrations/live-class-recordings';
const MEET = '/integrations/google-meet/meeting-options';
type Recording = { id: string; title: string; url: string; visibleToStudents: boolean };
type EventView = { id: string; endsAt: string; session: { joinUrl: string; recordings: Recording[]; hostEmail: string | null } };
const playback = (eventId: string, recordingId: string) => `/calendar/events/${eventId}/recordings/${recordingId}/playback`;
type Applied = { updated: number; failed: Array<{ eventId: string; reason: string }>; next: string | null };

describe('Class recordings and automatic recording (AP-REBUILD-01)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let number = 0;
  const shared = { email: 'teams.shared@academiapath.example', oid: randomUUID() };
  const teacher = { email: 'teacher.teams@academiapath.example', oid: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const audits = (action: string) => raw<{ actor_user_id: string | null; metadata: { before: unknown; after: Record<string, unknown> } }>('SELECT actor_user_id, metadata FROM audit_log WHERE action = $1 ORDER BY created_at', [action]);
  const event = (who: Person, id: string) => w.ok<EventView>(who, 'GET', `/calendar/events/${id}`, 200);
  const told = async (recordingId: string) =>
    (await raw<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE type = 'recording_available' AND entity_id = $1 AND withdrawn_at IS NULL", [recordingId]))[0]!.n;
  const setVisibility = (visibility: string) => w.ok('admin', 'PUT', VISIBILITY, 200, { payload: { visibility } });
  const teamsClass = async (startsInMinutes: number, who: Person = 'admin') => {
    number += 1;
    const created = await liveClass(w, { number, startsInMinutes, minutes: 60 });
    return w.ok<EventView>(who, 'POST', `/calendar/events/${created.id}/teams`, 200);
  };
  /** A Teams class that ended ten minutes ago, with one recording at Microsoft. */
  const recordedClass = async () => {
    const view = await teamsClass(10);
    const meeting = [...w.ms.meetings.values()].find((entry) => entry.joinWebUrl === view.session.joinUrl)!;
    const end = new Date(view.endsAt);
    w.ms.addRecording(meeting.id, { createdAt: new Date(end.getTime() - 50 * MINUTE), endAt: end });
    w.clock.set(new Date(end.getTime() + 10 * MINUTE));
    return view.id;
  };

  before(async () => {
    w = await teamsWorld();
    Object.assign(w.ms.consent, shared);
    assert.equal(await connectTeams(w), 'connected');
    await w.ok('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform: 'microsoft_teams' } });
  });
  after(async () => {
    await w?.stop();
  });

  it('the visibility setting: administrators only, CSRF, automatic by default, audited once per change', async () => {
    assert.deepEqual(await w.ok('admin', 'GET', VISIBILITY, 200), { visibility: 'automatic' });
    const payload = { visibility: 'after_publish' };
    for (const who of ['instructor', 'designer', 'assistant', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', VISIBILITY), 403);
      expectStatus(await w.call(who, 'PUT', VISIBILITY, { payload }), 403);
    }
    expectStatus(await w.call(null, 'PUT', VISIBILITY, { payload }), 401);
    expectProblem(await w.call('admin', 'PUT', VISIBILITY, { payload, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('admin', 'PUT', VISIBILITY, { payload: { visibility: 'never' } }), 400);
    await setVisibility('after_publish');
    await setVisibility('after_publish');
    await setVisibility('automatic');
    assert.deepEqual((await audits('live_class.recordings_visibility_changed')).map((row) => [row.actor_user_id, row.metadata.before, row.metadata.after]), [
      [w.userId('admin'), { visibility: 'automatic' }, { visibility: 'after_publish' }],
      [w.userId('admin'), { visibility: 'after_publish' }, { visibility: 'automatic' }],
    ]);
    assert.equal((await w.ok<{ platform: string }>('admin', 'GET', '/integrations/live-class-platform', 200)).platform, 'microsoft_teams', 'the platform stays');
  });

  it('automatically: the first student who opens the class after it ended sees the recording, and everyone is told once', async () => {
    const id = await recordedClass();
    const [recording] = (await event('student', id)).session.recordings;
    assert.equal(recording!.visibleToStudents, true);
    assert.equal(await told(recording!.id), 2, 'the two students of the course');
    assert.equal(recording!.url, `/courses/${w.courses.A.id}/recordings/${recording!.id}`, 'it plays inside AcademiaPath');
    assert.ok((await w.ok<{ url: string }>('student', 'GET', playback(id, recording!.id), 200)).url.startsWith(`${MEDIA_ORIGIN}/`), 'a short-lived link; the video never passes through the API');
    for (const who of ['studentB', 'outsider'] as const) expectStatus(await w.call(who, 'GET', playback(id, recording!.id)), 404);
  });

  it('after staff publish: students neither see, open nor hear of it until then; hiding it again withdraws it', async () => {
    await setVisibility('after_publish');
    const id = await recordedClass();
    await w.ok('instructor', 'PUT', `/calendar/events/${id}`, 200, {
      payload: await (async () => {
        const { title, startsAt, endsAt } = await w.ok<{ title: string; startsAt: string; endsAt: string }>('instructor', 'GET', `/calendar/events/${id}`, 200);
        return { title, startsAt, endsAt, allDay: false, status: 'published' };
      })(),
    });
    assert.deepEqual((await event('student', id)).session.recordings, []);
    const [recording] = (await event('instructor', id)).session.recordings;
    assert.equal(recording!.visibleToStudents, false);
    const listed = async (who: Person) => JSON.stringify(await w.ok(who, 'GET', `/courses/${w.courses.A.id}/recordings`, 200)).includes(recording!.id);
    assert.deepEqual([await listed('student'), await listed('instructor'), await told(recording!.id)], [false, true, 0]);
    expectStatus(await w.call('student', 'GET', playback(id, recording!.id)), 404);
    expectStatus(await visitAs(w, 'student', `/api/v1/calendar/events/${id}/recordings/${recording!.id}/open`), 404);
    expectStatus(await w.call('assistant', 'GET', playback(id, recording!.id)), 200);
    assert.deepEqual((await w.ok<{ items: unknown[] }>('student', 'GET', `/calendar/events/${id}/recordings`, 200)).items, []);

    const path = `/calendar/events/${id}/recordings/${recording!.id}/visibility`;
    const payload = { visibleToStudents: true };
    for (const who of ['assistant', 'designer', 'student'] as const) assert.ok([403, 404].includes((await w.call(who, 'PUT', path, { payload })).statusCode), who);
    expectStatus(await w.call(null, 'PUT', path, { payload }), 401);
    expectProblem(await w.call('instructor', 'PUT', path, { payload, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    for (let i = 0; i < 2; i += 1) assert.equal((await w.ok<Recording>('instructor', 'PUT', path, 200, { payload })).visibleToStudents, true);
    assert.deepEqual([await listed('student'), await told(recording!.id), (await event('student', id)).session.recordings.length], [true, 2, 1]);
    expectStatus(await w.call('student', 'GET', playback(id, recording!.id)), 200);
    await w.ok('instructor', 'PUT', path, 200, { payload: { visibleToStudents: false } });
    assert.deepEqual([await listed('student'), await told(recording!.id)], [false, 0]);
    assert.deepEqual([(await audits('recording.published')).length, (await audits('recording.hidden')).length], [1, 1]);

    // What staff add by hand is theirs to share: visible at once.
    const manual = await w.ok<Recording>('instructor', 'POST', `/calendar/events/${id}/recordings`, 201, { payload: { title: 'Resumen', url: 'https://video.example/resumen' } });
    assert.deepEqual([manual.visibleToStudents, await told(manual.id)], [true, 2]);
    await setVisibility('automatic');
    assert.equal((await event('instructor', id)).session.recordings.find((item) => item.id === recording!.id)!.visibleToStudents, false, 'the setting changes what is found from now on');
  });

  it('who hosts a Teams class: its account, for the course’s staff only', async () => {
    const view = await teamsClass(DAY);
    for (const who of ['instructor', 'assistant', 'admin'] as const) assert.equal((await event(who, view.id)).session.hostEmail, shared.email, who);
    assert.equal((await event('student', view.id)).session.hostEmail, null);
    Object.assign(w.ms.consent, teacher);
    const { authorizationUrl } = await w.ok<{ authorizationUrl: string }>('instructor', 'POST', '/me/meeting-account/connect', 200);
    expectStatus(await visitAs(w, 'instructor', await w.ms.decide(authorizationUrl)), 302);
    const own = await teamsClass(DAY, 'instructor');
    assert.equal((await event('instructor', own.id)).session.hostEmail, teacher.email);
    await w.ok('instructor', 'DELETE', '/me/meeting-account/microsoft_teams', 200);
    assert.equal((await event('instructor', own.id)).session.hostEmail, null, 'an account no longer connected is not named');
    // A class on another platform, or with a pasted link, has no such account.
    number += 1;
    const pasted = await liveClass(w, { number, startsInMinutes: DAY, joinUrl: 'https://zoom.example/j/1' });
    assert.equal((await event('instructor', pasted.id)).session.hostEmail, null);
  });

  it('Google Meet records by itself where the account allowed it; off for new meetings and, applied, for the upcoming ones', async () => {
    assert.equal(await connectGoogle(w), 'connected');
    await w.ok('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform: 'google_meet' } });
    const meetClass = async () => {
      number += 1;
      const created = await liveClass(w, { number, startsInMinutes: DAY });
      return w.ok<EventView>('instructor', 'POST', `/calendar/events/${created.id}/meet`, 200);
    };
    const recorded = async (id: string) => (await raw<{ auto_recording: boolean }>('SELECT auto_recording FROM calendar_event_meet_spaces WHERE event_id = $1', [id]))[0]!.auto_recording;
    const atGoogle = async (id: string) => {
      const [row] = await raw<{ space_name: string }>('SELECT space_name FROM calendar_event_meet_spaces WHERE event_id = $1', [id]);
      const config = w.google.spaces.get(row!.space_name)!.config as { artifactConfig?: { recordingConfig?: { autoRecordingGeneration?: string } } };
      return config.artifactConfig?.recordingConfig?.autoRecordingGeneration ?? null;
    };
    const apply = () => w.ok<Applied>('admin', 'POST', `${MEET}/apply`, 200, { payload: {} });
    const first = await meetClass();
    assert.deepEqual([await recorded(first.id), await atGoogle(first.id)], [true, 'ON']);

    for (const [method, path, payload] of [['PUT', MEET, { recordAutomatically: false }], ['POST', `${MEET}/apply`, {}]] as const) {
      for (const who of ['instructor', 'student'] as const) expectStatus(await w.call(who, method, path, { payload }), 403);
      expectStatus(await w.call(null, method, path, { payload }), 401);
      expectProblem(await w.call('admin', method, path, { payload, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    }
    await w.ok('admin', 'PUT', MEET, 200, { payload: { recordAutomatically: false } });
    assert.equal((await w.ok<{ recordAutomatically: boolean }>('admin', 'GET', '/integrations/google-meet', 200)).recordAutomatically, false);
    const second = await meetClass();
    assert.deepEqual([await atGoogle(first.id), await atGoogle(second.id)], ['ON', null], 'saving alone changes no meeting');
    assert.deepEqual(await apply(), { updated: 2, failed: [], next: null });
    assert.deepEqual([await atGoogle(first.id), await atGoogle(second.id), await recorded(first.id)], ['OFF', 'OFF', false]);

    await w.ok('admin', 'PUT', MEET, 200, { payload: { recordAutomatically: true } });
    w.google.failNext('spaces.patch', { status: 503 });
    const report = await apply();
    assert.deepEqual([report.updated, report.failed.map((item) => item.reason)], [1, ['unavailable']]);
    assert.deepEqual((await audits('google_meet.meeting_options_applied')).at(-1)!.metadata.after, { recordAutomatically: true, updated: 1, failed: 1 });
    assert.equal((await audits('google_meet.meeting_options_changed')).length, 2);

    // An account that did not allow meeting settings: classes work, nothing records by itself, and applying says why.
    await raw("UPDATE google_meet_connection SET scopes = array_remove(scopes, $1)", [SCOPE_SETTINGS]);
    assert.deepEqual((await apply()).failed.map((item) => item.reason), ['not_allowed', 'not_allowed']);
    assert.equal(await recorded((await meetClass()).id), false);
  });
});
