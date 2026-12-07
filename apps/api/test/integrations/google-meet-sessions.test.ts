/**
 * AP-MEET-02: creating a Google Meet for a live online teaching session, against the fake Google. The API creates a
 * Meet space (spaces.create) with the configured access type and, when the account granted the settings scope,
 * automatic recording; it stores the space and sets the session's classroom link to the meeting URI. It never
 * replaces a manual link, never loses the session when Google fails (a clear 502) and is idempotent. Only those who
 * manage the course calendar may ask for it. Manual links work exactly as before. Skipped unless TEST_DATABASE_URL is
 * set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { expectProblem, expectStatus } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { SCOPE_CREATED } from '../helpers/fake-google.js';
import { connect, liveSession, meetWorld, type MeetWorld } from '../helpers/google-meet.js';

type EventView = { id: string; status: string; session: { number: number; joinUrl: string | null; googleMeet: boolean; deliveryMode: string } };

describe('Google Meet for teaching sessions (AP-MEET-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: MeetWorld;
  let open: MeetWorld;
  let number = 0;
  const raw = async <T = Record<string, unknown>>(world: MeetWorld, sql: string, params: unknown[] = []) => (await world.database.pool.query(sql, params)).rows as T[];
  const meet = (world: MeetWorld, eventId: string, who: Parameters<MeetWorld['call']>[0] = 'instructor') => world.call(who, 'POST', `/calendar/events/${eventId}/meet`);

  before(async () => {
    w = await meetWorld();
    open = await meetWorld({ env: { MEET_ACCESS_TYPE: 'OPEN' } });
    assert.equal(await connect(w), 'connected');
    assert.equal(await connect(open), 'connected');
  });
  after(async () => {
    await w?.stop();
    await open?.stop();
  });
  beforeEach(() => {
    number += 1;
    w.fake.reset();
  });

  it('creates the space (TRUSTED by default, recorded automatically), sets the classroom link and keeps the space name', async () => {
    const session = await liveSession(w, { number });
    assert.equal(session.session.googleMeet, false);
    const event = expectStatus(await meet(w, session.id), 200) as EventView;
    const [space] = [...w.fake.spaces.values()];
    assert.ok(space);
    assert.deepEqual(space.config, { accessType: 'TRUSTED', artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } });
    assert.equal(event.session.joinUrl, space.meetingUri);
    assert.equal(event.session.googleMeet, true);
    const [row] = await raw<Record<string, unknown>>(w, 'SELECT * FROM calendar_event_meet_spaces WHERE event_id = $1', [session.id]);
    assert.equal(row!.space_name, space.name);
    assert.equal(row!.meeting_uri, space.meetingUri);
    assert.equal(row!.access_type, 'TRUSTED');
    assert.equal(row!.auto_recording, true);
    assert.equal(row!.created_by_user_id, w.userId('instructor'));
    // The student sees the Meet link as the session's classroom link (published session).
    const seen = (await w.ok<EventView>('student', 'GET', `/calendar/events/${session.id}`, 200)).session;
    assert.equal(seen.joinUrl, space.meetingUri);
    // Audited without the link itself.
    const audits = await raw<{ metadata: { after: Record<string, unknown> } }>(w, "SELECT metadata FROM audit_log WHERE action = 'google_meet.space_created' AND entity_id = $1", [session.id]);
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0]!.metadata.after, { accessType: 'TRUSTED', autoRecording: true });
  });

  it('is idempotent: asking again returns the same meeting without creating another space', async () => {
    const session = await liveSession(w, { number });
    const first = expectStatus(await meet(w, session.id), 200) as EventView;
    const second = expectStatus(await meet(w, session.id), 200) as EventView;
    assert.equal(second.session.joinUrl, first.session.joinUrl);
    assert.equal(w.fake.count('spaces.create'), 1);
    // The link was cleared by hand: asking again puts the same meeting back.
    await w.ok('instructor', 'PUT', `/calendar/events/${session.id}`, 200, {
      payload: { title: 'Clase', allDay: false, startsAt: new Date(w.clock.now().getTime() + 3_600_000).toISOString(), endsAt: new Date(w.clock.now().getTime() + 7_200_000).toISOString(), status: 'published', session: { number, deliveryMode: 'live_online', joinUrl: null } },
    });
    const third = expectStatus(await meet(w, session.id), 200) as EventView;
    assert.equal(third.session.joinUrl, first.session.joinUrl);
    assert.equal(w.fake.count('spaces.create'), 1);
  });

  it('MEET_ACCESS_TYPE=OPEN is used for the space; without the settings scope the space is created without automatic recording', async () => {
    const session = await liveSession(open, { number });
    expectStatus(await meet(open, session.id), 200);
    assert.deepEqual([...open.fake.spaces.values()].at(-1)!.config, { accessType: 'OPEN', artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } });

    expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200);
    w.fake.consent.grantedScopes = ['openid', 'email', SCOPE_CREATED];
    assert.equal(await connect(w), 'connected');
    try {
      const other = await liveSession(w, { number });
      const event = expectStatus(await meet(w, other.id), 200) as EventView;
      const space = [...w.fake.spaces.values()].at(-1)!;
      assert.deepEqual(space.config, { accessType: 'TRUSTED' });
      assert.equal(event.session.joinUrl, space.meetingUri);
      assert.deepEqual(await raw(w, 'SELECT auto_recording FROM calendar_event_meet_spaces WHERE event_id = $1', [other.id]), [{ auto_recording: false }]);
    } finally {
      expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200);
      w.fake.consent.grantedScopes = null;
      assert.equal(await connect(w), 'connected');
    }
  });

  it('never replaces a manual link, and only live online sessions get a meeting', async () => {
    const manual = await liveSession(w, { number, joinUrl: 'https://zoom.example/j/123' });
    expectProblem(await meet(w, manual.id), 409, 'MEET_JOIN_LINK_EXISTS');
    assert.equal((await w.ok<EventView>('instructor', 'GET', `/calendar/events/${manual.id}`, 200)).session.joinUrl, 'https://zoom.example/j/123');
    for (const mode of ['presentation', 'asynchronous'] as const) {
      number += 1;
      const other = await liveSession(w, { number, mode });
      expectProblem(await meet(w, other.id), 422, 'MEET_SESSION_REQUIRED');
    }
    // A course event that is not a teaching session, and a cancelled session.
    const plain = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${w.courses.A.id}/calendar/events`, 201, {
      payload: { title: 'Aviso', allDay: true, startDate: '2026-12-01', endDate: '2026-12-01', status: 'published' },
    });
    expectProblem(await meet(w, plain.id), 422, 'MEET_SESSION_REQUIRED');
    number += 1;
    const cancelled = await liveSession(w, { number });
    await w.ok('instructor', 'POST', `/calendar/events/${cancelled.id}/cancel`, 200);
    expectProblem(await meet(w, cancelled.id), 409, 'EVENT_CANCELLED');
    assert.equal(w.fake.count('spaces.create'), 0);
  });

  it('only those who manage the course calendar can create one; others learn nothing about other courses', async () => {
    const session = await liveSession(w, { number });
    expectProblem(await meet(w, session.id, 'designer'), 403, 'FORBIDDEN');
    expectProblem(await meet(w, session.id, 'assistant'), 403, 'FORBIDDEN');
    expectProblem(await meet(w, session.id, 'student'), 403, 'FORBIDDEN');
    expectProblem(await meet(w, session.id, 'instructorB'), 404, 'NOT_FOUND');
    expectProblem(await meet(w, session.id, null), 401, 'UNAUTHENTICATED');
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await meet(w, w.newId()), 404, 'NOT_FOUND');
    assert.equal(w.fake.count('spaces.create'), 0);
    // An administrator manages every course.
    expectStatus(await meet(w, session.id, 'admin'), 200);
  });

  it('Google failing or not answering gives a clear 502 and the session is kept unchanged; a later try succeeds', async () => {
    const session = await liveSession(w, { number });
    const before = await w.ok<EventView>('instructor', 'GET', `/calendar/events/${session.id}`, 200);
    for (const failure of [{ status: 500 }, { status: 403, body: { error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } } }, { status: 429 }, 'hang', { status: 200, body: { unexpected: true } }] as const) {
      w.fake.failNext('spaces.create', failure);
      const res = await meet(w, session.id);
      expectProblem(res, 502, 'MEET_UNAVAILABLE');
      assert.deepEqual(await w.ok<EventView>('instructor', 'GET', `/calendar/events/${session.id}`, 200), before, `unchanged after ${JSON.stringify(failure)}`);
    }
    assert.deepEqual(await raw(w, 'SELECT * FROM calendar_event_meet_spaces WHERE event_id = $1', [session.id]), []);
    // The refresh endpoint failing (not a revoked grant) is also "unavailable", not "reconnect".
    w.fake.expireAccessTokens();
    w.fake.failNext('refresh', { status: 500 });
    expectProblem(await meet(w, session.id), 502, 'MEET_UNAVAILABLE');
    assert.equal((await w.ok<{ status: string }>('admin', 'GET', '/integrations/google-meet', 200)).status, 'connected');
    const event = expectStatus(await meet(w, session.id), 200) as EventView;
    assert.equal(event.session.googleMeet, true);
  });

  it('without a connected account: MEET_NOT_CONNECTED, and manual links keep working exactly as before', async () => {
    expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200);
    try {
      const session = await liveSession(w, { number });
      expectProblem(await meet(w, session.id), 409, 'MEET_NOT_CONNECTED');
      number += 1;
      const manual = await liveSession(w, { number, joinUrl: 'https://meet.google.com/xyz-abcd-efg' });
      assert.equal(manual.session.joinUrl, 'https://meet.google.com/xyz-abcd-efg');
      assert.equal(manual.session.googleMeet, false);
      expectProblem(await w.call('instructor', 'POST', `/courses/${w.courses.A.id}/calendar/events`, { payload: { title: 'X', allDay: false, startsAt: '2026-12-01T10:00:00-05:00', endsAt: '2026-12-01T11:00:00-05:00', status: 'published', session: { number: number + 50, deliveryMode: 'live_online', joinUrl: 'http://insecure.example' } } }), 422, 'SESSION_JOIN_URL_INVALID');
      assert.equal(w.fake.count('spaces.create'), 0);
    } finally {
      assert.equal(await connect(w), 'connected');
    }
  });
});
