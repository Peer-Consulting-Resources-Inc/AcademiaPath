/**
 * AP-FIX-01 item 3: recordings added to a hidden teaching session notify nobody (AP-MEET-01). When that session is
 * published, each eligible student is told about each of its recordings once, through the same dedupe key as a
 * recording added to a published session: students with an active enrollment in the published course who have not muted
 * `recording_available`. Students already notified (the session was published before, hidden and published again)
 * get no duplicate, and a notification they have read stays read. Editing a published session notifies nobody again.
 * Against a temporary PostgreSQL database (skipped unless TEST_DATABASE_URL is set); synthetic users. Tests run in order.
 *
 * Course A: student (notified), classmate (muted recording notifications), outsider (enrolled as a student, enrollment
 * made inactive before publishing), and the staff of the shared test world. Course B is a draft course for one check.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, PEOPLE, type Person, type World } from '../helpers/authz.js';

type Row = { id: string; entity_id: string; dedupe_key: string; data: Record<string, string>; read_at: Date | null; event_at: Date };
const VIDEO = 'https://video.example.edu/clase';

describe('recordings of a session that becomes published (AP-FIX-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids = {} as Record<'session' | 'outsiderEnrollment' | 'r1' | 'r2' | 'r3' | 'sessionB' | 'rB', string>;
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await w.database.pool.query(text, params)).rows as T[];
  const rows = (who: Person) =>
    sql<Row>("SELECT id, entity_id, dedupe_key, data, read_at, event_at FROM notifications WHERE user_id = $1 AND type = 'recording_available' ORDER BY entity_id", [w.userId(who)]);
  const event = (status: 'hidden' | 'published', title = 'Sesión 4: Enrutamiento') => ({
    title,
    allDay: false,
    startsAt: '2026-10-05T19:00:00-05:00',
    endsAt: '2026-10-05T21:00:00-05:00',
    timeZone: 'America/Lima',
    status,
  });
  const setStatus = (eventId: string, status: 'hidden' | 'published', title?: string) => w.ok('instructor', 'PUT', `/calendar/events/${eventId}`, 200, { payload: event(status, title) });
  const addRecording = async (eventId: string, title: string, who: Person = 'instructor') =>
    (await w.ok<{ id: string }>(who, 'POST', `/calendar/events/${eventId}/recordings`, 201, { payload: { title, url: `${VIDEO}?${encodeURIComponent(title)}` } })).id;
  const visible = async (who: Person) => (await w.ok<{ items: Array<{ type: string; data: Record<string, string> }> }>(who, 'GET', '/me/notifications', 200)).items.filter((n) => n.type === 'recording_available');

  before(async () => {
    w = await createWorld();
    ids.outsiderEnrollment = (await w.ok('admin', 'POST', `/courses/${w.courses.A.id}/enrollments`, 201, { payload: { email: PEOPLE.outsider, role: 'student' } })).id;
    await w.ok('classmate', 'PUT', '/me/notification-preferences', 200, { payload: { preferences: [{ type: 'recording_available', channel: 'in_app', enabled: false }] } });
    ids.session = (
      await w.ok('instructor', 'POST', `/courses/${w.courses.A.id}/calendar/events`, 201, { payload: { ...event('hidden'), session: { number: 4, deliveryMode: 'presentation' } } })
    ).id;
  });

  after(async () => {
    await w?.close();
  });

  it('recordings of a hidden session notify nobody', async () => {
    ids.r1 = await addRecording(ids.session, 'Parte 1');
    ids.r2 = await addRecording(ids.session, 'Parte 2', 'admin');
    for (const who of ['student', 'classmate', 'outsider'] as const) assert.deepEqual(await rows(who), [], who);
  });

  it('publishing the session notifies each eligible student once per recording, with the same dedupe key; mutes and inactive enrollments are respected', async () => {
    await w.ok('admin', 'PUT', `/courses/${w.courses.A.id}/enrollments/${ids.outsiderEnrollment}`, 200, { payload: { status: 'inactive' } });
    await setStatus(ids.session, 'published');
    const notified = await rows('student');
    assert.deepEqual(
      notified.map((r) => [r.entity_id, r.dedupe_key]),
      [ids.r1, ids.r2].sort().map((id) => [id, `recording_available:${id}`]),
    );
    const byId = new Map(notified.map((r) => [r.entity_id, r.data]));
    assert.deepEqual(byId.get(ids.r1), { courseCode: 'AUTHZ-A', sessionNumber: '4', recordingTitle: 'Parte 1' });
    assert.deepEqual(byId.get(ids.r2), { courseCode: 'AUTHZ-A', sessionNumber: '4', recordingTitle: 'Parte 2' });
    assert.deepEqual(await rows('classmate'), [], 'muted');
    assert.deepEqual(await rows('outsider'), [], 'inactive enrollment');
    for (const who of ['admin', 'instructor', 'designer', 'assistant', 'studentB', 'instructorB'] as const) assert.deepEqual(await rows(who), [], who);
    assert.deepEqual((await visible('student')).map((n) => n.data.recordingTitle).sort(), ['Parte 1', 'Parte 2'], 'the student sees them');
  });

  it('editing the published session notifies nobody again', async () => {
    await sql("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND type = 'recording_available'", [w.userId('student')]);
    const before = await rows('student');
    await setStatus(ids.session, 'published', 'Sesión 4: Enrutamiento estático');
    assert.deepEqual(await rows('student'), before);
  });

  it('hidden and published again: only the new recording is announced; read notifications stay read, with no duplicates', async () => {
    const before = await rows('student');
    await setStatus(ids.session, 'hidden');
    ids.r3 = await addRecording(ids.session, 'Parte 3');
    assert.equal((await rows('student')).length, 2, 'nothing while hidden');
    await setStatus(ids.session, 'published');
    const now = await rows('student');
    assert.deepEqual(now.map((r) => r.entity_id), [ids.r1, ids.r2, ids.r3].sort(), 'one per recording');
    for (const old of before) assert.deepEqual(now.find((r) => r.id === old.id), old, 'unchanged: still read, same time');
    assert.equal(now.find((r) => r.entity_id === ids.r3)!.read_at, null, 'the new one is unread');
    const perKey = await sql<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE type = 'recording_available' GROUP BY user_id, dedupe_key HAVING count(*) > 1");
    assert.deepEqual(perKey, [], 'no duplicates');
    assert.deepEqual(await rows('classmate'), [], 'still muted');
    assert.deepEqual(await rows('outsider'), [], 'still inactive');
  });

  it('a student whose enrollment is active again is told when the session is next published', async () => {
    await w.ok('admin', 'PUT', `/courses/${w.courses.A.id}/enrollments/${ids.outsiderEnrollment}`, 200, { payload: { status: 'active' } });
    await setStatus(ids.session, 'hidden');
    await setStatus(ids.session, 'published');
    assert.deepEqual((await rows('outsider')).map((r) => r.entity_id), [ids.r1, ids.r2, ids.r3].sort());
    assert.equal((await rows('student')).length, 3, 'no duplicates for the others');
  });

  it('a session published in a course that is not published notifies nobody', async () => {
    await sql("UPDATE courses SET status = 'draft' WHERE id = $1", [w.courses.B.id]);
    ids.sessionB = (
      await w.ok('instructorB', 'POST', `/courses/${w.courses.B.id}/calendar/events`, 201, { payload: { ...event('hidden'), session: { number: 1, deliveryMode: 'presentation' } } })
    ).id;
    ids.rB = await addRecording(ids.sessionB, 'Parte B', 'instructorB');
    await w.ok('instructorB', 'PUT', `/calendar/events/${ids.sessionB}`, 200, { payload: event('published') });
    assert.deepEqual(await rows('studentB'), []);
  });
});
