/**
 * AP-MEET-01: class recordings on teaching sessions (external https:// links, at most 10 per session) and the
 * `recording_available` notification. Against a temporary PostgreSQL database (skipped unless TEST_DATABASE_URL is
 * set); synthetic users. Tests run in order.
 *
 * Course A (published): instructor, non-editing instructor (assistant), design team (reviewer), students s1, s2 (has
 * muted recording notifications) and s3 (enrollment later made inactive). Sessions: "live" (published, Google Meet
 * link), "draft" (hidden), "cancel" (published, then cancelled) and an ordinary event that is not a session.
 * Course B (published) has its own instructor, student and session. "outsider" has no enrollment.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { checkRecordingUrl } from '../../src/calendar/recordings.js';
import { loadConfig } from '../../src/config.js';
import { userCredentials, users } from '../../src/db/schema/index.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';

const PASSWORD = randomBytes(18).toString('base64url');
const ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  s1: DEV_USERS[2]!.email,
  reviewer: DEV_USERS[3]!.email,
  assistant: DEV_USERS[4]!.email,
  s2: 'recordings.student2@academiapath.example',
  s3: 'recordings.student3@academiapath.example',
  instructorB: 'recordings.instructor2@academiapath.example',
  studentB: 'recordings.studentb@academiapath.example',
  outsider: 'recordings.outsider@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
type Session = { token: string; csrf: string; userId: string };
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Recording = { id: string; eventId: string; title: string; url: string; host: string; position: number };
type CourseRecordings = { items: Array<{ eventId: string; number: number; status: string; units: Array<{ id: string; title: string }>; recordings: Recording[] }> };
type Notification = { id: string; type: string; data: Record<string, string>; link: string };

const MEET = 'https://meet.google.com/abc-defg-hij';
const VIDEO = 'https://drive.example.edu/file/d/clase-1/view';
const EVERYONE: Array<Person | null> = ['admin', 'instructor', 'assistant', 'reviewer', 's1', 'outsider', 'studentB', null];

describe('recording links (AP-MEET-01)', () => {
  it('accepts the same links as a classroom link: https, a host name, no credentials or spaces, at most 2,000 characters', () => {
    assert.equal(checkRecordingUrl('https://drive.example.edu/file/d/1/view?usp=sharing'), 'https://drive.example.edu/file/d/1/view?usp=sharing');
    assert.equal(checkRecordingUrl('  HTTPS://Video.Example.EDU/clase  '), 'https://video.example.edu/clase', 'normalized scheme and host');
    for (const bad of ['http://video.example.edu/1', 'javascript:alert(1)', 'https://', 'https://user:secret@video.example.edu/1', 'https://video.example.edu/a b', 'ftp://files.example.edu/1', 'video.example.edu/1', '', '   ', `https://video.example.edu/${'a'.repeat(2000)}`]) {
      assert.throws(() => checkRecordingUrl(bad), (error: { code?: string }) => error.code === 'RECORDING_URL_INVALID', JSON.stringify(bad));
    }
  });
});

describe('class recordings (AP-MEET-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  const as = {} as Record<Person, Session>;
  const ids = {} as Record<'courseA' | 'courseB' | 'unit' | 'live' | 'draft' | 'cancel' | 'plain' | 'sessionB', string>;
  const recordings = {} as Record<'live1' | 'draft1' | 'cancel1', Recording>;

  const request = (who: Person | null, method: Method, url: string, body?: unknown, options: { csrf?: boolean } = {}) => {
    const session = who ? as[who] : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      cookies: session ? { ap_session: session.token } : {},
      headers: { origin: ORIGIN, ...(session && method !== 'GET' && options.csrf !== false ? { 'x-csrf-token': session.csrf } : {}) },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
  };
  const ok = async <T = any>(who: Person, method: Method, url: string, body?: unknown, status = 200): Promise<T> => {
    const res = await request(who, method, url, body);
    assert.equal(res.statusCode, status, `${method} ${url} as ${who}: ${res.body}`);
    return (res.body ? res.json() : null) as T;
  };
  const problem = (res: LightMyRequestResponse, status: number, code: string) => {
    assert.equal(res.statusCode, status, res.body);
    assert.equal(res.json().code, code, res.body);
  };
  const query = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const list = (eventId: string) => `/calendar/events/${eventId}/recordings`;
  const event = (title: string, day: number, session?: unknown, status = 'published') => ({
    title,
    allDay: false,
    startsAt: `2027-04-${String(day).padStart(2, '0')}T19:00:00-05:00`,
    endsAt: `2027-04-${String(day).padStart(2, '0')}T21:00:00-05:00`,
    timeZone: 'America/Lima',
    status,
    ...(session !== undefined ? { session } : {}),
  });
  const recordingNotifications = (who: Person) =>
    query<{ entity_id: string; dedupe_key: string; data: Record<string, string>; withdrawn_at: Date | null }>(
      "SELECT entity_id, dedupe_key, data, withdrawn_at FROM notifications WHERE user_id = $1 AND type = 'recording_available' AND withdrawn_at IS NULL ORDER BY event_at, entity_id",
      [as[who].userId],
    );
  const visibleNotifications = async (who: Person) => (await ok<{ items: Notification[] }>(who, 'GET', '/me/notifications')).items.filter((n) => n.type === 'recording_available');

  before(async () => {
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    const passwordHash = await hashPassword(PASSWORD);
    for (const person of ['s2', 's3', 'instructorB', 'studentB', 'outsider'] as const) {
      const [user] = await database.db.insert(users).values({ email: EMAILS[person], givenName: `Ana ${person}`, familyName: 'Quispe' }).returning();
      await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash });
    }
    app = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000' }), database: database.db });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: ORIGIN } });
      assert.equal(res.statusCode, 200, res.body);
      as[person] = { token: res.cookies.find((c) => c.name === 'ap_session')!.value, csrf: res.json().csrfToken, userId: res.json().user.id };
    }
    const program = await ok('admin', 'POST', '/programs', { code: 'REC', name: 'Programa Grabaciones' }, 201);
    const term = await ok('admin', 'POST', '/terms', { code: '2027-1', name: 'Semestre 2027-1', startsOn: '2027-03-08', endsOn: '2027-07-09' }, 201);
    const templateA = await ok('admin', 'POST', '/course-templates', { code: 'REC-T', programId: program.id, title: 'Redes', sections: [{ title: 'Unidad 1' }, { title: 'Unidad oculta', isVisible: false }] }, 201);
    const templateB = await ok('admin', 'POST', '/course-templates', { code: 'REC-TB', programId: program.id, title: 'Otro curso', sections: [{ title: 'Unidad B' }] }, 201);
    ids.courseA = (await ok('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: templateA.templateId, code: 'REC-A', status: 'published' }, 201)).id;
    ids.courseB = (await ok('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: templateB.templateId, code: 'REC-B', status: 'published' }, 201)).id;
    const enroll = (courseId: string, person: Person, role: string) => ok('admin', 'POST', `/courses/${courseId}/enrollments`, { email: EMAILS[person], role }, 201);
    await enroll(ids.courseA, 'instructor', 'instructor');
    await enroll(ids.courseA, 'assistant', 'non_editing_instructor');
    await enroll(ids.courseA, 'reviewer', 'design_team');
    for (const student of ['s1', 's2', 's3'] as const) await enroll(ids.courseA, student, 'student');
    await enroll(ids.courseB, 'instructorB', 'instructor');
    await enroll(ids.courseB, 'studentB', 'student');
    const units = await ok<{ items: Array<{ id: string; title: string }> }>('instructor', 'GET', `/courses/${ids.courseA}/sections?limit=100`);
    ids.unit = units.items.find((u) => u.title === 'Unidad 1')!.id;
    const A = `/courses/${ids.courseA}/calendar/events`;
    ids.live = (await ok('instructor', 'POST', A, event('Sesión 1: Modelo OSI', 5, { number: 1, deliveryMode: 'live_online', joinUrl: MEET, unitIds: [ids.unit] }), 201)).id;
    ids.draft = (await ok('instructor', 'POST', A, event('Sesión 2: Borrador', 12, { number: 2, deliveryMode: 'presentation' }, 'hidden'), 201)).id;
    ids.cancel = (await ok('instructor', 'POST', A, event('Sesión 3: Cancelada', 19, { number: 3, deliveryMode: 'live_online' }), 201)).id;
    ids.plain = (await ok('instructor', 'POST', A, event('Reunión de coordinación', 20), 201)).id;
    ids.sessionB = (await ok('instructorB', 'POST', `/courses/${ids.courseB}/calendar/events`, event('Sesión 1 B', 6, { number: 1, deliveryMode: 'live_online' }), 201)).id;
    // s2 turned recording notifications off before any recording existed.
    await ok('s2', 'PUT', '/me/notification-preferences', { preferences: [{ type: 'recording_available', channel: 'in_app', enabled: false }] });
  });

  after(async () => {
    await app?.close();
    await database?.drop();
  });

  it('instructors and administrators add recordings; nobody else can (403 where the session is visible, 404 otherwise)', async () => {
    const body = { title: 'Grabación de la sesión 1', url: VIDEO };
    const expected: Record<string, number> = { admin: 201, instructor: 201, assistant: 403, reviewer: 403, s1: 403, outsider: 404, studentB: 404, anonymous: 401 };
    for (const who of EVERYONE) {
      const res = await request(who, 'POST', list(ids.live), { ...body, title: `${body.title} (${who ?? 'anonymous'})` });
      assert.equal(res.statusCode, expected[who ?? 'anonymous'], `${who}: ${res.body}`);
    }
    // Without the CSRF token, even the instructor is refused.
    problem(await request('instructor', 'POST', list(ids.live), body, { csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    // A hidden (draft) session: those who cannot see it get 404, not 403.
    for (const [who, status] of [['reviewer', 404], ['s1', 404], ['assistant', 403], ['outsider', 404]] as const) {
      assert.equal((await request(who, 'POST', list(ids.draft), body)).statusCode, status, who);
    }
    // Clean up: keep one recording on the live session (the instructor's), remove the administrator's.
    const current = await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.live));
    assert.deepEqual(current.items.map((r) => r.title), ['Grabación de la sesión 1 (admin)', 'Grabación de la sesión 1 (instructor)']);
    await ok('instructor', 'DELETE', `${list(ids.live)}/${current.items[0]!.id}`, undefined, 204);
    recordings.live1 = (await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.live))).items[0]!;
    assert.deepEqual([recordings.live1.position, recordings.live1.host, recordings.live1.url], [0, 'drive.example.edu', VIDEO]);
    recordings.draft1 = await ok<Recording>('instructor', 'POST', list(ids.draft), { title: 'Ensayo de la presentación', url: VIDEO }, 201);
    recordings.cancel1 = await ok<Recording>('instructor', 'POST', list(ids.cancel), { title: 'Grabación previa', url: VIDEO }, 201);
  });

  it('edit, remove and reorder follow the same rule', async () => {
    const one = `${list(ids.live)}/${recordings.live1.id}`;
    const expected: Record<string, number> = { admin: 200, instructor: 200, assistant: 403, reviewer: 403, s1: 403, outsider: 404, studentB: 404, anonymous: 401 };
    for (const who of EVERYONE) {
      const res = await request(who, 'PUT', one, { title: 'Grabación de la sesión 1', url: VIDEO });
      assert.equal(res.statusCode, expected[who ?? 'anonymous'], `PUT as ${who}: ${res.body}`);
      const order = await request(who, 'PUT', `${list(ids.live)}/order`, { recordingIds: [recordings.live1.id] });
      assert.equal(order.statusCode, expected[who ?? 'anonymous'], `reorder as ${who}: ${order.body}`);
      if (expected[who ?? 'anonymous'] !== 200) assert.equal((await request(who, 'DELETE', one)).statusCode, expected[who ?? 'anonymous'], `DELETE as ${who}`);
    }
    // A recording id of another session is not found on this one.
    assert.equal((await request('instructor', 'PUT', `${list(ids.live)}/${recordings.draft1.id}`, { title: 'x', url: VIDEO })).statusCode, 404);
    assert.equal((await request('instructorB', 'PUT', one, { title: 'x', url: VIDEO })).statusCode, 404, 'another course instructor');
  });

  it('course staff see every session’s recordings; students and the design team only those of published, not cancelled sessions; others get 404', async () => {
    const view: Record<string, Record<string, number>> = {
      live: { admin: 200, instructor: 200, assistant: 200, reviewer: 200, s1: 200, outsider: 404, studentB: 404, anonymous: 401 },
      draft: { admin: 200, instructor: 200, assistant: 200, reviewer: 404, s1: 404, outsider: 404, studentB: 404, anonymous: 401 },
    };
    for (const [session, expected] of Object.entries(view)) {
      for (const who of EVERYONE) {
        const res = await request(who, 'GET', list(ids[session as 'live' | 'draft']));
        assert.equal(res.statusCode, expected[who ?? 'anonymous'], `${session} as ${who}: ${res.body}`);
      }
    }
    // The course page: students see the published sessions (1 and 3, not yet cancelled), staff also the draft.
    const page = (who: Person) => ok<CourseRecordings>(who, 'GET', `/courses/${ids.courseA}/recordings`);
    assert.deepEqual((await page('s1')).items.map((s) => [s.number, s.recordings.map((r) => r.title)]), [[1, ['Grabación de la sesión 1']], [3, ['Grabación previa']]]);
    assert.deepEqual((await page('reviewer')).items.map((s) => s.number), [1, 3]);
    assert.deepEqual((await page('instructor')).items.map((s) => [s.number, s.status]), [[1, 'published'], [2, 'hidden'], [3, 'published']]);
    assert.deepEqual((await page('s1')).items[0]!.units, [{ id: ids.unit, title: 'Unidad 1' }]);
    for (const who of ['outsider', 'studentB'] as const) assert.equal((await request(who, 'GET', `/courses/${ids.courseA}/recordings`)).statusCode, 404, who);
    assert.equal((await request(null, 'GET', `/courses/${ids.courseA}/recordings`)).statusCode, 401);
    // The calendar's session view carries the same recordings.
    const calendar = async (who: Person) =>
      (await ok<{ events: Array<{ id: string; session: { recordings: Recording[] } | null }> }>(who, 'GET', `/courses/${ids.courseA}/calendar?from=2027-04-01T00:00:00Z&to=2027-05-01T00:00:00Z`)).events;
    const sessionOf = (events: Awaited<ReturnType<typeof calendar>>, id: string) => events.find((e) => e.id === id)?.session;
    const forStudent = await calendar('s1');
    assert.deepEqual(sessionOf(forStudent, ids.live)!.recordings.map((r) => r.id), [recordings.live1.id]);
    assert.equal(sessionOf(forStudent, ids.draft), undefined, 'a hidden session is not in a student’s calendar');
    const forStaff = await calendar('instructor');
    assert.deepEqual(sessionOf(forStaff, ids.draft)!.recordings.map((r) => r.id), [recordings.draft1.id]);
  });

  it('once a session is cancelled, students no longer see its recordings and no recording can be added', async () => {
    await ok('instructor', 'POST', `/calendar/events/${ids.cancel}/cancel`);
    for (const who of ['s1', 'reviewer'] as const) assert.equal((await request(who, 'GET', list(ids.cancel))).statusCode, 404, who);
    assert.deepEqual((await ok<{ items: Recording[] }>('assistant', 'GET', list(ids.cancel))).items.map((r) => r.id), [recordings.cancel1.id]);
    const studentCalendar = await ok<{ events: Array<{ id: string; session: { recordings: Recording[] } | null }> }>('s1', 'GET', `/courses/${ids.courseA}/calendar?from=2027-04-01T00:00:00Z&to=2027-05-01T00:00:00Z`);
    assert.deepEqual(studentCalendar.events.find((e) => e.id === ids.cancel)!.session!.recordings, [], 'the cancelled session is listed, its recordings are not');
    const coursePage = (who: Person) => ok<CourseRecordings>(who, 'GET', `/courses/${ids.courseA}/recordings`);
    assert.deepEqual((await coursePage('s1')).items.map((s) => s.number), [1]);
    assert.deepEqual((await coursePage('assistant')).items.map((s) => [s.number, s.status]), [[1, 'published'], [2, 'hidden'], [3, 'cancelled']]);
    problem(await request('instructor', 'POST', list(ids.cancel), { title: 'Otra', url: VIDEO }), 409, 'EVENT_CANCELLED');
    // Staff can still tidy up a cancelled session's recordings.
    await ok('instructor', 'PUT', `${list(ids.cancel)}/${recordings.cancel1.id}`, { title: 'Grabación previa (corregida)', url: VIDEO });
  });

  it('validation: https only, no credentials, lengths, unknown fields, a session event, at most 10 per session', async () => {
    const add = (body: unknown, eventId = ids.draft) => request('instructor', 'POST', list(eventId), body);
    for (const url of ['http://video.example.edu/1', 'javascript:alert(1)', 'https://user:secret@video.example.edu/1', 'https://video.example.edu/a b', 'ftp://video.example.edu/1']) {
      problem(await add({ title: 'Grabación', url }), 422, 'RECORDING_URL_INVALID');
    }
    for (const body of [
      { title: 'Grabación', url: `https://video.example.edu/${'a'.repeat(2000)}` },
      { title: 'x'.repeat(201), url: VIDEO },
      { title: '   ', url: VIDEO },
      { title: 'Grabación' },
      { url: VIDEO },
      { title: 'Grabación', url: VIDEO, position: 3 },
      { title: 'Grabación', url: VIDEO, createdBy: randomUUID() },
    ]) {
      problem(await add(body), 400, 'VALIDATION_ERROR');
    }
    problem(await add({ title: 'Grabación', url: VIDEO }, ids.plain), 422, 'RECORDING_SESSION_REQUIRED');
    assert.equal((await add({ title: 'Grabación', url: VIDEO }, randomUUID())).statusCode, 404);
    // Up to 10 per session (the draft already has one); the 11th is refused.
    for (let n = 2; n <= 10; n += 1) await ok('instructor', 'POST', list(ids.draft), { title: `Parte ${n}`, url: `${VIDEO}?parte=${n}` }, 201);
    problem(await add({ title: 'Parte 11', url: VIDEO }), 409, 'RECORDING_LIMIT');
    const items = (await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.draft))).items;
    assert.equal(items.length, 10);
    assert.deepEqual(items.map((r) => r.position), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    problem(await request('instructor', 'PUT', `${list(ids.draft)}/${items[0]!.id}`, { title: 'Grabación', url: 'http://video.example.edu/1' }), 422, 'RECORDING_URL_INVALID');
  });

  it('reorders all of a session’s recordings at once; a partial or foreign list is refused', async () => {
    const items = (await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.draft))).items;
    const reversed = [...items].reverse().map((r) => r.id);
    const result = await ok<{ items: Recording[] }>('instructor', 'PUT', `${list(ids.draft)}/order`, { recordingIds: reversed });
    assert.deepEqual(result.items.map((r) => r.id), reversed);
    assert.deepEqual((await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.draft))).items.map((r) => r.id), reversed);
    problem(await request('instructor', 'PUT', `${list(ids.draft)}/order`, { recordingIds: reversed.slice(1) }), 422, 'RECORDING_ORDER_INVALID');
    problem(await request('instructor', 'PUT', `${list(ids.draft)}/order`, { recordingIds: [...reversed.slice(1), recordings.live1.id] }), 422, 'RECORDING_ORDER_INVALID');
    problem(await request('instructor', 'PUT', `${list(ids.draft)}/order`, { recordingIds: [...reversed, reversed[0]] }), 400, 'VALIDATION_ERROR');
    // Removing one closes the gap.
    await ok('instructor', 'DELETE', `${list(ids.draft)}/${reversed[0]}`, undefined, 204);
    assert.deepEqual((await ok<{ items: Recording[] }>('instructor', 'GET', list(ids.draft))).items.map((r) => r.position), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('notifies each student with an active enrollment once per recording of a published session, unless muted', async () => {
    // The live session's recording (added before) notified s1 and s3; s2 had muted the type; nobody else.
    for (const who of ['s1', 's3'] as const) {
      const rows = await recordingNotifications(who);
      assert.deepEqual(rows.map((r) => [r.entity_id, r.dedupe_key]), [[recordings.live1.id, `recording_available:${recordings.live1.id}`], [recordings.cancel1.id, `recording_available:${recordings.cancel1.id}`]], who);
      assert.deepEqual(rows[0]!.data, { courseCode: 'REC-A', sessionNumber: '1', recordingTitle: 'Grabación de la sesión 1 (instructor)' });
    }
    for (const who of ['s2', 'instructor', 'assistant', 'reviewer', 'admin', 'outsider', 'studentB'] as const) assert.deepEqual(await recordingNotifications(who), [], who);
    // Recordings of the draft session notified nobody (11 attempts, 10 recordings).
    assert.equal((await query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE type = 'recording_available' AND entity_id IN (SELECT id FROM session_recordings WHERE event_id = $1)", [ids.draft]))[0]!.n, 0);
    // Editing a recording does not notify again.
    await ok('instructor', 'PUT', `${list(ids.live)}/${recordings.live1.id}`, { title: 'Grabación corregida', url: VIDEO });
    assert.equal((await recordingNotifications('s1')).length, 2);
    // A student whose enrollment is no longer active gets no new one.
    await query("UPDATE enrollments SET status = 'inactive' WHERE user_id = $1 AND course_id = $2", [as.s3.userId, ids.courseA]);
    const second = await ok<Recording>('instructor', 'POST', list(ids.live), { title: 'Segunda parte', url: `${VIDEO}?parte=2` }, 201);
    assert.deepEqual((await recordingNotifications('s1')).map((r) => r.entity_id), [recordings.live1.id, recordings.cancel1.id, second.id]);
    assert.equal((await recordingNotifications('s3')).length, 2, 'no notification for an inactive enrollment');
    assert.deepEqual(await recordingNotifications('s2'), [], 'still muted');
    // s1 sees it, linked to the course's Class recordings page; the cancelled session's one is no longer shown.
    const shown = await visibleNotifications('s1');
    assert.deepEqual(shown.map((n) => [n.data.recordingTitle, n.link]).sort(), [
      ['Grabación de la sesión 1 (instructor)', `/courses/${ids.courseA}/recordings`],
      ['Segunda parte', `/courses/${ids.courseA}/recordings`],
    ]);
    // Removing a recording withdraws its notification.
    await ok('instructor', 'DELETE', `${list(ids.live)}/${second.id}`, undefined, 204);
    assert.deepEqual((await visibleNotifications('s1')).map((n) => n.data.recordingTitle), ['Grabación de la sesión 1 (instructor)']);
  });

  it('audits every change without the link itself (it may carry an access key)', async () => {
    const rows = await query<{ action: string; entity_type: string; entity_id: string; metadata: unknown; actor_user_id: string }>(
      "SELECT action, entity_type, entity_id, metadata, actor_user_id FROM audit_log WHERE action LIKE 'recording.%' ORDER BY created_at, action",
    );
    assert.ok(rows.some((r) => r.action === 'recording.added' && r.entity_id === recordings.live1.id && r.actor_user_id === as.instructor.userId));
    assert.ok(rows.some((r) => r.action === 'recording.updated' && r.entity_id === recordings.live1.id));
    assert.ok(rows.some((r) => r.action === 'recording.removed'));
    for (const row of rows) {
      assert.equal(row.entity_type, 'session_recording');
      assert.ok(!JSON.stringify(row.metadata).includes('drive.example.edu/file'), `${row.action} does not store the link`);
    }
  });

  it('deleting a session that was never published removes its recordings', async () => {
    assert.ok((await query<{ n: number }>('SELECT count(*)::int AS n FROM session_recordings WHERE event_id = $1', [ids.draft]))[0]!.n > 0);
    await ok('instructor', 'DELETE', `/calendar/events/${ids.draft}`, undefined, 204);
    assert.equal((await query<{ n: number }>('SELECT count(*)::int AS n FROM session_recordings WHERE event_id = $1', [ids.draft]))[0]!.n, 0);
  });
});
