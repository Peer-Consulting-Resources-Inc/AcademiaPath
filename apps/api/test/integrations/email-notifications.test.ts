/**
 * AP-MAIL-01: email notifications through the Google connection, against the fake Google (Gmail users.messages.send is
 * mocked; nothing leaves the machine). Dormant until the account granted gmail.send and an administrator turned email
 * on; then each event is queued in the notification's transaction and sent after the request commits: one Gmail call
 * per event, language and chunk of 90 Bcc recipients, never with private content. Failures stay queued, are retried
 * and capped at three attempts; only administrators switch, test or send waiting emails; disconnecting stops email.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only (addresses rewritten to a non-reserved test domain).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { expectProblem, expectStatus, PEOPLE, WEB_ORIGIN, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { SCOPE_CREATED } from '../helpers/fake-google.js';
import { assertNoSecrets, connect, liveSession, meetWorld, type MeetWorld } from '../helpers/google-meet.js';

const DOMAIN = 'mail.academiapath.pe';
const address = (person: Person) => PEOPLE[person].replace('@academiapath.example', `@${DOMAIN}`);
type Integration = { status: 'not_granted' | 'off' | 'on'; senderEmail: string | null; waiting: number; failed: number };
type Outbox = { user_id: string; dedupe_key: string; type: string; status: string; attempts: number; last_error: string | null; data: Record<string, string> };

describe('Email notifications (AP-MAIL-01)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: MeetWorld;
  let serial = 0;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const integration = () => w.ok<Integration>('admin', 'GET', '/integrations/email', 200);
  const setEmail = (enabled: boolean) => w.ok<Integration>('admin', 'PUT', '/integrations/email', 200, { payload: { enabled } });
  const outbox = (key: string) => raw<Outbox>('SELECT user_id, dedupe_key, type, status, attempts, last_error, data FROM email_outbox WHERE dedupe_key = $1 ORDER BY user_id', [key]);
  const announce = async (body = 'Private announcement body text') => {
    serial += 1;
    const title = `Examen parcial ${serial}`;
    const created = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${w.courses.A.id}/announcements`, 201, { payload: { title, body } });
    await w.ok('instructor', 'POST', `/announcements/${created.id}/publish`, 200, { payload: { publishAt: null } });
    return { id: created.id, title, key: `announcement:${created.id}` };
  };
  /** Everyone each message reached (To unless it is the sender, and Bcc). */
  const reached = (emails = w.fake.emails) => emails.flatMap((email) => [...email.to.filter((to) => to !== w.fake.consent.email), ...email.bcc]).sort();
  const setPreference = (who: Person, type: string, channel: 'in_app' | 'email', enabled: boolean) =>
    w.ok(who, 'PUT', '/me/notification-preferences', 200, { payload: { preferences: [{ type, channel, enabled }] } });

  before(async () => {
    w = await meetWorld();
    // Test-domain addresses (academiapath.example) are never emailed: give everyone a non-reserved synthetic one.
    await raw(`UPDATE users SET email = replace(email, '@academiapath.example', '@${DOMAIN}')`);
    await raw("UPDATE users SET preferred_locale = 'en' WHERE email = $1", [address('student')]);
    assert.equal(await connect(w), 'connected');
  });
  after(async () => {
    await w?.stop();
  });
  beforeEach(() => {
    w.fake.reset();
  });

  it('is dormant: nothing is queued while email is off, or while the account has not granted gmail.send', async () => {
    assert.deepEqual(await integration(), { status: 'off', senderEmail: w.fake.consent.email, waiting: 0, failed: 0 });
    const off = await announce();
    assert.deepEqual(await outbox(off.key), []);
    // Reconnected without the optional gmail.send permission: Meet still works, email is "not granted".
    w.fake.consent.grantedScopes = ['openid', 'email', SCOPE_CREATED];
    assert.equal(await connect(w), 'connected');
    assert.equal((await integration()).status, 'not_granted');
    expectProblem(await w.call('admin', 'PUT', '/integrations/email', { payload: { enabled: true } }), 409, 'EMAIL_NOT_GRANTED');
    expectProblem(await w.call('admin', 'POST', '/integrations/email/test'), 409, 'EMAIL_NOT_GRANTED');
    expectProblem(await w.call('admin', 'POST', '/integrations/email/send-waiting'), 409, 'EMAIL_NOT_GRANTED');
    const prefs = await w.ok<{ emailAvailable: boolean }>('student', 'GET', '/me/notification-preferences', 200);
    assert.equal(prefs.emailAvailable, false);
    assert.deepEqual(await outbox((await announce()).key), []);
    w.fake.consent.grantedScopes = null;
    assert.equal(await connect(w), 'connected');
    assert.equal((await integration()).status, 'off');
    expectProblem(await w.call('admin', 'POST', '/integrations/email/send-waiting'), 409, 'EMAIL_OFF');
    assert.equal(w.fake.count('gmail.send'), 0);
  });

  it('only administrators read, switch, test or send waiting emails', async () => {
    for (const who of ['instructor', 'assistant', 'designer', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', '/integrations/email'), 403);
      expectStatus(await w.call(who, 'PUT', '/integrations/email', { payload: { enabled: true } }), 403);
      expectStatus(await w.call(who, 'POST', '/integrations/email/test'), 403);
      expectStatus(await w.call(who, 'POST', '/integrations/email/send-waiting'), 403);
    }
    expectStatus(await w.call(null, 'GET', '/integrations/email'), 401);
    expectStatus(await w.call(null, 'PUT', '/integrations/email', { payload: { enabled: true } }), 401);
    assert.equal((await integration()).status, 'off');
    assert.equal(w.fake.count('gmail.send'), 0);
  });

  it('turned on: an announcement is emailed once per language (Bcc, or To a single recipient), linked, without its body', async () => {
    assert.equal((await setEmail(true)).status, 'on');
    const audits = await raw<{ metadata: unknown }>("SELECT metadata FROM audit_log WHERE action = 'email.enabled'");
    assert.equal(audits.length, 1);
    const sent = await announce('The secret body that must never be emailed');
    const rows = await outbox(sent.key);
    // Course members except the author: designer, assistant, student, classmate.
    assert.deepEqual(rows.map((row) => row.status), ['sent', 'sent', 'sent', 'sent']);
    assert.deepEqual(reached(), [address('assistant'), address('classmate'), address('designer'), address('student')].sort());
    assert.equal(w.fake.count('gmail.send'), 2, 'one message per language');
    const english = w.fake.emails.find((email) => email.headers['content-language'] === 'en')!;
    const spanish = w.fake.emails.find((email) => email.headers['content-language'] === 'es')!;
    assert.deepEqual([english.to, english.bcc], [[address('student')], []], 'a single recipient gets it To them');
    assert.deepEqual(spanish.to, [w.fake.consent.email]);
    assert.equal(spanish.bcc.length, 3);
    assert.equal(english.subject, `New announcement: ${sent.title}`);
    assert.equal(spanish.subject, `Nuevo anuncio: ${sent.title}`);
    for (const email of w.fake.emails) {
      assert.ok(email.text.includes(`${WEB_ORIGIN}/announcements/${sent.id}`) && email.html.includes(`${WEB_ORIGIN}/announcements/${sent.id}`));
      assert.ok(email.text.includes(`${WEB_ORIGIN}/notifications/preferences`));
      assert.ok(!email.raw.includes('secret body') && !Buffer.from(email.raw).toString('base64').includes('secret'));
      assert.ok(!email.text.includes('secret body') && !email.html.includes('secret body'));
    }
    assert.equal((await integration()).waiting, 0);
  });

  it('respects each person’s email preferences (defaults, turned off, turned on); deadline reminders are never emailed', async () => {
    const prefs = await w.ok<{ channels: string[]; emailAvailable: boolean; preferences: Array<{ type: string; channel: string; enabled: boolean }> }>('classmate', 'GET', '/me/notification-preferences', 200);
    assert.deepEqual(prefs.channels, ['in_app', 'email']);
    assert.equal(prefs.emailAvailable, true);
    const email = Object.fromEntries(prefs.preferences.filter((p) => p.channel === 'email').map((p) => [p.type, p.enabled]));
    assert.deepEqual(email, {
      direct_message: false,
      course_message: false,
      announcement: true,
      grade_released: true,
      certificate_issued: false,
      forum_reply: false,
      forum_topic: false,
      recording_available: false,
      live_class: true,
      course_added: true,
    });
    expectProblem(await w.call('classmate', 'PUT', '/me/notification-preferences', { payload: { preferences: [{ type: 'deadline_reminder', channel: 'email', enabled: true }] } }), 400, 'VALIDATION_ERROR');
    await setPreference('classmate', 'announcement', 'email', false);
    // In-app off does not turn email off.
    await setPreference('designer', 'announcement', 'in_app', false);
    w.fake.reset();
    const sent = await announce();
    assert.deepEqual(reached(), [address('assistant'), address('designer'), address('student')].sort());
    const designerNotified = await raw("SELECT 1 FROM notifications WHERE dedupe_key = $1 AND user_id = $2", [sent.key, w.userId('designer')]);
    assert.equal(designerNotified.length, 0, 'the designer turned in-app off but still gets the email');
    // A type that is off by default is emailed only to whoever turned it on.
    await setPreference('student', 'direct_message', 'email', true);
    w.fake.reset();
    for (const who of ['student', 'classmate'] as const) {
      const conversation = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${w.courses.A.id}/conversations`, 201, { payload: { recipientUserId: w.userId(who) } });
      await w.ok('instructor', 'POST', `/conversations/${conversation.id}/messages`, 201, { payload: { body: 'Private message body', clientMessageId: w.newId() } });
    }
    assert.deepEqual(reached(), [address('student')]);
    assert.ok(!w.fake.emails[0]!.raw.includes('Private message body'));
    await setPreference('classmate', 'announcement', 'email', true);
    await setPreference('designer', 'announcement', 'in_app', true);
  });

  it('a released grade says only that a grade was released in the course', async () => {
    const quiz = await w.quiz('A', 'Secret quiz title', { approved: true });
    const attempt = await w.startAttempt('student', 'A', quiz.id);
    await w.submitAttempt('student', 'A', attempt, [{ questionId: quiz.questions[0]!.id, selectedOptionIds: [quiz.questions[0]!.options[0]!.id] }]);
    w.fake.reset();
    await w.ok('instructor', 'POST', `${w.activityUrl('A', quiz.id)}/grades/release`, 200);
    const grade = w.fake.emails.find((email) => email.subject.startsWith('A grade was released'));
    assert.ok(grade, 'the student got the grade email');
    assert.deepEqual(grade.to, [address('student')]);
    assert.match(grade.subject, /^A grade was released in AUTHZ-A /);
    for (const leak of ['Secret quiz title', 'Right answer', 'score', 'feedback']) {
      assert.ok(!grade.text.includes(leak) && !grade.html.includes(leak) && !grade.subject.includes(leak), leak);
    }
    assert.ok(grade.text.includes(`${WEB_ORIGIN}/courses/${w.courses.A.id}/grades`));
    const [row] = await raw<Outbox>("SELECT data FROM email_outbox WHERE type = 'grade_released'");
    assert.deepEqual(row!.data, {}, 'nothing but safe display values is stored for the email');
  });

  it('live classes: scheduled, changed and cancelled each email the course members (not the instructor); being added to a course emails that person', async () => {
    const session = await liveSession(w, { number: 41 });
    const subjects = () => w.fake.emails.map((email) => email.subject);
    assert.ok(subjects().some((subject) => subject === 'Live class scheduled in AUTHZ-A Authorization: Clase 41'));
    assert.ok(subjects().some((subject) => subject.startsWith('Clase en vivo programada en AUTHZ-A')));
    assert.ok(!reached().includes(address('instructor')));
    const english = w.fake.emails.find((email) => email.headers['content-language'] === 'en')!;
    assert.match(english.text, /Starts: .+ \(America\/Lima\)\./, 'the time names its zone');
    assert.ok(english.text.includes(`${WEB_ORIGIN}/courses/${w.courses.A.id}/calendar`));
    const event = await w.ok<{ startsAt: string; endsAt: string; title: string; allDay: boolean; status: string }>('instructor', 'GET', `/calendar/events/${session.id}`, 200);
    w.fake.reset();
    const later = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();
    await w.ok('instructor', 'PUT', `/calendar/events/${session.id}`, 200, { payload: { title: event.title, allDay: false, startsAt: later(event.startsAt), endsAt: later(event.endsAt), status: 'published' } });
    assert.ok(subjects().includes('Live class changed in AUTHZ-A Authorization: Clase 41'));
    w.fake.reset();
    await w.ok('instructor', 'POST', `/calendar/events/${session.id}/cancel`, 200);
    assert.ok(subjects().includes('Live class cancelled in AUTHZ-A Authorization: Clase 41'));
    const inApp = await raw<{ data: Record<string, string> }>("SELECT data FROM notifications WHERE dedupe_key = $1 AND user_id = $2", [`live_class:${session.id}`, w.userId('student')]);
    assert.equal(inApp.length, 1, 'one in-app notification per session, refreshed');
    assert.equal(inApp[0]!.data.change, 'cancelled');
    // A hidden session notifies nobody.
    w.fake.reset();
    await liveSession(w, { number: 42, status: 'hidden' });
    assert.equal(w.fake.count('gmail.send'), 0);
    // Added to a course.
    await w.ok('admin', 'POST', `/courses/${w.courses.A.id}/enrollments`, 201, { payload: { email: address('outsider'), role: 'student' } });
    const added = w.fake.emails.find((email) => email.to.includes(address('outsider')));
    assert.ok(added);
    assert.equal(added.subject, 'Te agregaron a AUTHZ-A Authorization');
    assert.ok(added.text.includes(`${WEB_ORIGIN}/courses/${w.courses.A.id}`));
  });

  it('chunks a large course into Bcc messages of at most 90, one per language and chunk', async () => {
    await raw(`
      WITH created AS (
        INSERT INTO users (email, given_name, family_name, preferred_locale)
        SELECT 'bulk.' || n || '@${DOMAIN}', 'Bulk', 'Student ' || n, 'es' FROM generate_series(1, 120) AS n RETURNING id)
      INSERT INTO enrollments (course_id, user_id, role) SELECT $1, id, 'student' FROM created`, [w.courses.A.id]);
    w.fake.reset();
    const sent = await announce();
    const spanish = w.fake.emails.filter((email) => email.headers['content-language'] === 'es');
    const english = w.fake.emails.filter((email) => email.headers['content-language'] === 'en');
    assert.equal(english.length, 1);
    assert.deepEqual(spanish.map((email) => email.bcc.length).sort((a, b) => b - a), [90, 34], '124 Spanish recipients in two messages');
    assert.ok(spanish.every((email) => email.to.length === 1 && email.to[0] === w.fake.consent.email));
    assert.equal(new Set(reached()).size, reached().length, 'nobody gets it twice');
    assert.equal((await outbox(sent.key)).filter((row) => row.status === 'sent').length, 125);
  });

  it('failures stay queued with a sanitized error, are retried (by "Send waiting emails" or the next request) and stop after three attempts', async () => {
    w.fake.failNext('gmail.send', { status: 500 });
    w.fake.failNext('gmail.send', { status: 500 });
    w.fake.failNext('gmail.send', { status: 500 });
    const first = await announce();
    let rows = await outbox(first.key);
    assert.ok(rows.every((row) => row.status === 'queued' && row.attempts === 1));
    assert.ok(rows.every((row) => row.last_error === 'rejected 500 INTERNAL'), JSON.stringify(rows.map((row) => row.last_error)));
    assert.equal((await integration()).waiting, rows.length);
    // Second try: Google fails again (a 403 answer).
    for (let i = 0; i < 3; i += 1) w.fake.failNext('gmail.send', { status: 403, body: { error: { code: 403, message: 'Sensitive detail ya29.secret', status: 'PERMISSION_DENIED' } } });
    let report = await w.ok<{ sent: number; failed: number; waiting: number }>('admin', 'POST', '/integrations/email/send-waiting', 200);
    assert.deepEqual(report, { sent: 0, failed: 0, waiting: rows.length });
    rows = await outbox(first.key);
    assert.ok(rows.every((row) => row.attempts === 2 && row.last_error === 'rejected 403 PERMISSION_DENIED'));
    // Third try fails: failed for good, never tried again.
    for (let i = 0; i < 3; i += 1) w.fake.failNext('gmail.send', { status: 503 });
    report = await w.ok('admin', 'POST', '/integrations/email/send-waiting', 200);
    assert.deepEqual(report, { sent: 0, failed: rows.length, waiting: 0 });
    rows = await outbox(first.key);
    assert.ok(rows.every((row) => row.status === 'failed' && row.attempts === 3));
    assert.deepEqual(await integration(), { status: 'on', senderEmail: w.fake.consent.email, waiting: 0, failed: rows.length });
    const calls = w.fake.count('gmail.send');
    await w.ok('admin', 'POST', '/integrations/email/send-waiting', 200);
    assert.equal(w.fake.count('gmail.send'), calls, 'failed emails are not retried');
    // A leftover is sent by the next write request.
    w.fake.failNext('gmail.send', { status: 500 });
    const second = await announce();
    const waiting = (await outbox(second.key)).filter((row) => row.status === 'queued');
    assert.ok(waiting.length > 0);
    await w.ok('student', 'POST', '/me/notifications/read-all', 200);
    assert.ok((await outbox(second.key)).every((row) => row.status === 'sent'));
    // Errors and logs never hold a token, a body or Google's message.
    const errors = await raw<{ last_error: string }>('SELECT DISTINCT last_error FROM email_outbox WHERE last_error IS NOT NULL');
    for (const { last_error: error } of errors) assert.match(error, /^[a-z_]+( \d{3})?( [A-Z_]+)?$/);
    const logs = w.logs.join('\n');
    assertNoSecrets(w.fake, logs, 'API log');
    assert.ok(!logs.includes('Sensitive detail') && !logs.includes('Private announcement body') && !logs.includes(`@${DOMAIN}`));
  });

  it('two requests sending at once never send the same email twice', async () => {
    for (let i = 0; i < 3; i += 1) w.fake.failNext('gmail.send', { status: 500 });
    const sent = await announce();
    assert.ok((await outbox(sent.key)).every((row) => row.status === 'queued'));
    w.fake.reset();
    await Promise.all([w.call('admin', 'POST', '/integrations/email/send-waiting'), w.call('admin', 'POST', '/integrations/email/send-waiting')]);
    assert.equal(new Set(reached()).size, reached().length);
    assert.ok((await outbox(sent.key)).every((row) => row.status === 'sent'));
  });

  it('an expired access token is refreshed once; reserved test domains are never emailed; the test email goes to the administrator', async () => {
    w.fake.expireAccessTokens();
    const sent = await announce();
    assert.ok((await outbox(sent.key)).every((row) => row.status === 'sent'));
    assert.equal(w.fake.count('refresh'), 1);
    await raw("UPDATE users SET email = 'classmate@academiapath.example' WHERE id = $1", [w.userId('classmate')]);
    const reserved = await announce();
    assert.ok(!(await outbox(reserved.key)).some((row) => row.user_id === w.userId('classmate')));
    await raw('UPDATE users SET email = $1 WHERE id = $2', [address('classmate'), w.userId('classmate')]);
    w.fake.reset();
    assert.deepEqual(await w.ok('admin', 'POST', '/integrations/email/test', 200), { sentTo: address('admin') });
    assert.equal(w.fake.emails.length, 1);
    assert.deepEqual(w.fake.emails[0]!.to, [address('admin')]);
    assert.equal(w.fake.emails[0]!.subject, 'Correo de prueba de AcademiaPath');
    const [audit] = await raw<{ metadata: unknown }>("SELECT metadata FROM audit_log WHERE action = 'email.test_sent'");
    assert.ok(audit && !JSON.stringify(audit.metadata).includes('@'));
    await raw("UPDATE users SET email = 'admin@academiapath.example' WHERE id = $1", [w.userId('admin')]);
    expectProblem(await w.call('admin', 'POST', '/integrations/email/test'), 409, 'EMAIL_ADDRESS_RESERVED');
    await raw('UPDATE users SET email = $1 WHERE id = $2', [address('admin'), w.userId('admin')]);
    w.fake.failNext('gmail.send', { status: 500 });
    expectProblem(await w.call('admin', 'POST', '/integrations/email/test'), 502, 'EMAIL_SEND_FAILED');
  });

  it('turning email off drops what is waiting and queues nothing; disconnecting Google stops email', async () => {
    const queued = async (key: string) => (await outbox(key)).filter((row) => row.status === 'queued');
    for (let i = 0; i < 3; i += 1) w.fake.failNext('gmail.send', { status: 500 });
    const waiting = await announce();
    assert.ok((await queued(waiting.key)).length > 0);
    assert.equal((await setEmail(false)).status, 'off');
    assert.deepEqual(await queued(waiting.key), [], 'what was waiting is dropped (sent ones stay recorded)');
    assert.equal((await raw("SELECT 1 FROM audit_log WHERE action = 'email.disabled'")).length, 1);
    assert.deepEqual(await outbox((await announce()).key), []);
    // On again, an email waits; disconnecting drops it, switches email off and nothing more is queued or sent.
    assert.equal((await setEmail(true)).status, 'on');
    for (let i = 0; i < 3; i += 1) w.fake.failNext('gmail.send', { status: 500 });
    const pending = await announce();
    assert.ok((await queued(pending.key)).length > 0);
    w.fake.reset();
    await w.ok('admin', 'DELETE', '/integrations/google-meet', 200);
    assert.deepEqual(await queued(pending.key), []);
    assert.equal((await integration()).status, 'not_granted');
    assert.deepEqual(await outbox((await announce()).key), []);
    assert.equal(w.fake.count('gmail.send'), 0);
    // Reconnected: email stays off until an administrator turns it on again.
    assert.equal(await connect(w), 'connected');
    assert.equal((await integration()).status, 'off');
  });
});
