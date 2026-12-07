/**
 * AP-MEET-02: importing Google Meet recordings without a scheduler, against the fake Google. After a session with a
 * Meet created by AcademiaPath ends, opening the session (event detail or its recordings) or the course's Class
 * recordings page checks Google, at most once every 10 minutes per session and for up to 14 days after the end.
 * Recordings whose file is generated (FILE_GENERATED) become session recordings ("Recording – <date>", the Drive link
 * from the API), once per recording (by its resource name), within the 10-recording limit, and the students of a
 * published session get the usual recording_available notification. Students never cause a check of a session they
 * cannot see. Google failing never breaks a page. Staff can check at once ("Check for recordings now").
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { expectProblem, expectStatus, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { connect, liveSession, meetWorld, type MeetWorld } from '../helpers/google-meet.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
type Recording = { id: string; title: string; url: string; position: number };
type EventView = { id: string; status: string; session: { recordings: Recording[]; googleMeet: boolean } };

describe('Google Meet recording import (AP-MEET-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: MeetWorld;
  let number = 100;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const at = (offsetMs: number) => new Date(w.clock.now().getTime() + offsetMs);
  /** A session that ended `endedMs` ago (lasting an hour), with a Google Meet created by AcademiaPath. */
  async function meetSession(endedMs: number, status: 'published' | 'hidden' = 'published') {
    number += 1;
    const session = await liveSession(w, { number, startsInMinutes: -(endedMs / MINUTE) - 60, minutes: 60, status });
    expectStatus(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`), 200);
    const [space] = await raw<{ space_name: string }>('SELECT space_name FROM calendar_event_meet_spaces WHERE event_id = $1', [session.id]);
    return { id: session.id, space: space!.space_name, start: at(-endedMs - 60 * MINUTE), end: at(-endedMs) };
  }
  /** A conference in the session's space with recordings in the given states. */
  function happened(session: { space: string; start: Date; end: Date }, states: Array<'STARTED' | 'ENDED' | 'FILE_GENERATED'>) {
    const conference = w.fake.addConference(session.space, { startTime: session.start, endTime: session.end });
    return states.map((state, i) => w.fake.addRecording(conference, { state, startTime: new Date(session.start.getTime() + (i + 1) * 5 * MINUTE), endTime: session.end }));
  }
  const detail = (who: Person, eventId: string) => w.ok<EventView>(who, 'GET', `/calendar/events/${eventId}`, 200);
  const checks = (session: { space: string }) => w.fake.checksOf(session.space);
  const notifications = (eventId: string) =>
    raw<{ email: string; n: number }>(
      `SELECT u.email, count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.user_id JOIN session_recordings r ON r.id = n.entity_id
       WHERE n.type = 'recording_available' AND n.withdrawn_at IS NULL AND r.event_id = $1 GROUP BY u.email ORDER BY u.email`,
      [eventId],
    );

  before(async () => {
    w = await meetWorld();
    assert.equal(await connect(w), 'connected');
  });
  after(async () => {
    await w?.stop();
  });
  beforeEach(() => {
    w.fake.reset();
  });

  it('after the end, opening the session imports each generated recording once and tells its students once', async () => {
    const session = await meetSession(30 * MINUTE);
    const [generated, pending] = happened(session, ['FILE_GENERATED', 'ENDED']);
    const seen = await detail('student', session.id);
    assert.equal(seen.session.recordings.length, 1);
    const [first] = seen.session.recordings;
    const lima = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(session.start.getTime() + 5 * MINUTE)).replace(',', '');
    assert.equal(first!.title, `Recording – ${lima}`);
    assert.match(first!.url, /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9]+\/view$/);
    assert.deepEqual(await raw('SELECT source_name, created_by_user_id FROM session_recordings WHERE event_id = $1', [session.id]), [{ source_name: generated, created_by_user_id: w.userId('instructor') }]);
    const [audit] = await raw<{ actor_user_id: string | null; metadata: { after: Record<string, unknown> } }>("SELECT actor_user_id, metadata FROM audit_log WHERE action = 'recording.imported' AND entity_id = $1", [first!.id]);
    assert.equal(audit!.actor_user_id, null, 'imported by the system, not by the student who opened the page');
    assert.equal(audit!.metadata.after.source, 'google_meet');
    assert.deepEqual(
      (await notifications(session.id)).map((row) => row.n),
      [1, 1],
      'the two students of course A, once each',
    );

    // The second file is generated later: the next check (10 minutes on) imports it, never the first one again.
    w.fake.setRecordingState(pending!, 'FILE_GENERATED');
    w.clock.advance(10 * MINUTE);
    const page = await w.ok<{ items: Array<{ eventId: string; recordings: Recording[] }> }>('instructor', 'GET', `/courses/${w.courses.A.id}/recordings`, 200);
    assert.equal(page.items.find((item) => item.eventId === session.id)!.recordings.length, 2);
    w.clock.advance(10 * MINUTE);
    assert.equal((await detail('instructor', session.id)).session.recordings.length, 2);
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM session_recordings WHERE event_id = $1', [session.id]))[0]!.n, 2);
    assert.deepEqual((await notifications(session.id)).map((row) => row.n), [2, 2], 'one notification per recording and student');
    assert.equal(checks(session), 3);
  });

  it('checks at most once every 10 minutes per session, whoever opens which page', async () => {
    const session = await meetSession(5 * MINUTE);
    await detail('student', session.id);
    assert.equal(checks(session), 1);
    await detail('instructor', session.id);
    await w.ok('student', 'GET', `/calendar/events/${session.id}/recordings`, 200);
    await w.ok('classmate', 'GET', `/courses/${w.courses.A.id}/recordings`, 200);
    w.clock.advance(10 * MINUTE - 1000);
    await detail('student', session.id);
    assert.equal(checks(session), 1, 'still within 10 minutes');
    w.clock.advance(1000);
    await detail('student', session.id);
    assert.equal(checks(session), 2);
    // Two visits at the same moment make one check.
    w.clock.advance(10 * MINUTE);
    await Promise.all([detail('student', session.id), detail('classmate', session.id), w.ok('instructor', 'GET', `/courses/${w.courses.A.id}/recordings`, 200)]);
    assert.equal(checks(session), 3);
  });

  it('only after the end and for up to 14 days after it', async () => {
    number += 1;
    const upcoming = await liveSession(w, { number, startsInMinutes: -30, minutes: 60 });
    expectStatus(await w.call('instructor', 'POST', `/calendar/events/${upcoming.id}/meet`), 200);
    const [{ space_name: upcomingSpace } = { space_name: '' }] = await raw<{ space_name: string }>('SELECT space_name FROM calendar_event_meet_spaces WHERE event_id = $1', [upcoming.id]);
    await detail('student', upcoming.id);
    await w.ok('instructor', 'GET', `/courses/${w.courses.A.id}/recordings`, 200);
    assert.equal(checks({ space: upcomingSpace }), 0, 'not ended yet');
    const old = await meetSession(14 * DAY + MINUTE);
    happened(old, ['FILE_GENERATED']);
    await detail('student', old.id);
    await w.ok('instructor', 'GET', `/courses/${w.courses.A.id}/recordings`, 200);
    assert.equal(checks(old), 0, 'more than 14 days after the end');
    assert.deepEqual(expectStatus(await w.call('instructor', 'POST', `/calendar/events/${old.id}/recordings/check`), 200), { result: 'window_closed', imported: 0, items: [] });
    assert.deepEqual(expectStatus(await w.call('instructor', 'POST', `/calendar/events/${upcoming.id}/recordings/check`), 200), { result: 'not_ended', imported: 0, items: [] });
    assert.equal(checks(old) + checks({ space: upcomingSpace }), 0);
    const recent = await meetSession(14 * DAY - MINUTE);
    happened(recent, ['FILE_GENERATED']);
    assert.equal((await detail('student', recent.id)).session.recordings.length, 1);
    assert.equal(checks(recent), 1);
  });

  it('students only see published sessions: a hidden one is not checked for them, and its students are told when it is published', async () => {
    const hidden = await meetSession(20 * MINUTE, 'hidden');
    happened(hidden, ['FILE_GENERATED']);
    expectProblem(await w.call('student', 'GET', `/calendar/events/${hidden.id}`), 404, 'NOT_FOUND');
    expectProblem(await w.call('student', 'GET', `/calendar/events/${hidden.id}/recordings`), 404, 'NOT_FOUND');
    const studentPage = await w.ok<{ items: Array<{ eventId: string }> }>('student', 'GET', `/courses/${w.courses.A.id}/recordings`, 200);
    assert.ok(!studentPage.items.some((item) => item.eventId === hidden.id));
    assert.equal(checks(hidden), 0, 'no check on behalf of someone who cannot see the session');
    // Staff open it: imported, nobody told yet.
    assert.equal((await detail('instructor', hidden.id)).session.recordings.length, 1);
    assert.deepEqual(await notifications(hidden.id), []);
    // Published: the students are told (AP-FIX-01) and see it.
    const current = await detail('instructor', hidden.id);
    await w.ok('instructor', 'PUT', `/calendar/events/${hidden.id}`, 200, {
      payload: { title: `Clase ${number}`, allDay: false, startsAt: hidden.start.toISOString(), endsAt: hidden.end.toISOString(), status: 'published' },
    });
    assert.equal(current.status, 'hidden');
    assert.deepEqual((await notifications(hidden.id)).map((row) => row.n), [1, 1]);
    assert.equal((await detail('student', hidden.id)).session.recordings.length, 1);
    // Course B people never trigger anything in course A.
    expectProblem(await w.call('studentB', 'GET', `/calendar/events/${hidden.id}`), 404, 'NOT_FOUND');
  });

  it('"Check for recordings now": staff who manage the calendar, without waiting for the 10 minutes; never twice the same recording', async () => {
    const session = await meetSession(15 * MINUTE);
    await detail('student', session.id);
    assert.equal(checks(session), 1);
    happened(session, ['FILE_GENERATED', 'FILE_GENERATED']);
    for (const who of ['designer', 'assistant', 'student'] as const) expectProblem(await w.call(who, 'POST', `/calendar/events/${session.id}/recordings/check`), 403, 'FORBIDDEN');
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${session.id}/recordings/check`, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    const result = expectStatus(await w.call('instructor', 'POST', `/calendar/events/${session.id}/recordings/check`), 200);
    assert.equal(result.result, 'checked');
    assert.equal(result.imported, 2);
    assert.equal(result.items.length, 2);
    assert.equal(checks(session), 2, 'checked at once');
    // Twice at the same time, then again: still two recordings.
    const both = await Promise.all([1, 2].map(() => w.call('instructor', 'POST', `/calendar/events/${session.id}/recordings/check`)));
    assert.deepEqual(both.map((res) => expectStatus(res, 200).imported), [0, 0]);
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM session_recordings WHERE event_id = $1', [session.id]))[0]!.n, 2);
    assert.deepEqual((await notifications(session.id)).map((row) => row.n), [2, 2]);
    // A session without a Meet created by AcademiaPath.
    number += 1;
    const manual = await liveSession(w, { number, startsInMinutes: -120, minutes: 60, joinUrl: 'https://meet.google.com/aaa-bbbb-ccc' });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${manual.id}/recordings/check`), 409, 'MEET_NO_SPACE');
  });

  it('keeps within the limit of 10 recordings per session', async () => {
    const session = await meetSession(10 * MINUTE);
    for (let i = 0; i < 9; i += 1) await w.ok('instructor', 'POST', `/calendar/events/${session.id}/recordings`, 201, { payload: { title: `Parte ${i + 1}`, url: `https://video.example/${i}` } });
    happened(session, ['FILE_GENERATED', 'FILE_GENERATED', 'FILE_GENERATED']);
    const result = expectStatus(await w.call('instructor', 'POST', `/calendar/events/${session.id}/recordings/check`), 200);
    assert.equal(result.imported, 1);
    assert.equal((await detail('student', session.id)).session.recordings.length, 10);
    w.clock.advance(10 * MINUTE);
    assert.equal((await detail('student', session.id)).session.recordings.length, 10);
  });

  it('Google failing, hanging or answering nonsense never breaks a page; the button reports it; a revoked grant asks for reconnection', async () => {
    const session = await meetSession(25 * MINUTE);
    happened(session, ['FILE_GENERATED']);
    const failures = [{ status: 500 }, 'hang', { status: 200, body: { conferenceRecords: 'nonsense' } }, { status: 404 }] as const;
    for (const failure of failures) {
      w.fake.failNext('conferenceRecords.list', failure);
      const page = await detail('student', session.id);
      assert.deepEqual(page.session.recordings, [], JSON.stringify(failure));
      w.clock.advance(10 * MINUTE);
    }
    w.fake.failNext('recordings.list', { status: 503 });
    assert.deepEqual((await detail('student', session.id)).session.recordings, []);
    w.fake.failNext('conferenceRecords.list', { status: 500 });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${session.id}/recordings/check`), 502, 'MEET_UNAVAILABLE');
    // The next check works.
    w.clock.advance(10 * MINUTE);
    assert.equal((await detail('student', session.id)).session.recordings.length, 1);

    const other = await meetSession(5 * MINUTE);
    happened(other, ['FILE_GENERATED']);
    w.fake.revokeAll();
    w.clock.advance(61 * MINUTE);
    assert.deepEqual((await detail('student', other.id)).session.recordings, []);
    assert.equal((await w.ok<{ status: string }>('admin', 'GET', '/integrations/google-meet', 200)).status, 'reconnect_needed');
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${other.id}/recordings/check`), 409, 'MEET_RECONNECT_NEEDED');
    assert.equal((await w.ok<{ items: unknown[] }>('student', 'GET', `/courses/${w.courses.A.id}/recordings`, 200)).items.length >= 1, true);
    assert.equal(await connect(w), 'connected');
  });
});
