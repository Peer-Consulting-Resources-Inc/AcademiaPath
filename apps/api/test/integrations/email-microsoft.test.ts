/**
 * AP-MAIL-02: notification email through the Microsoft 365 account connected for Teams (Graph sendMail, against the fake
 * Microsoft; nothing leaves the machine), and the administrator's "Send from" choice between Google and Microsoft. Same
 * rules as AP-MAIL-01: one call per event, language and chunk of 90 Bcc with To = the sender (a single recipient To
 * them), retries capped at three, no token, body or Graph message in errors or logs. Mail.Send is optional: Teams works
 * without it. Disconnecting the account email goes out from, or its losing the permission, stops email.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only (addresses rewritten to a non-reserved test domain).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { expectProblem, expectStatus, PEOPLE, WEB_ORIGIN, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { MS_SCOPES } from '../helpers/fake-microsoft.js';
import { connectGoogle, connectTeams, teamsWorld, type TeamsWorld } from '../helpers/microsoft-teams.js';

const DOMAIN = 'mail.academiapath.pe';
const address = (person: Person) => PEOPLE[person].replace('@academiapath.example', `@${DOMAIN}`);
type Integration = { status: 'not_granted' | 'off' | 'on'; senderEmail: string | null; waiting: number; failed: number };
type Sender = { sender: 'google' | 'microsoft' | null; choices: Array<{ sender: 'google' | 'microsoft'; accountEmail: string }> };
type Outbox = { user_id: string; status: string; attempts: number; last_error: string | null };
const WITHOUT_MAIL = ['openid', 'email', 'offline_access', MS_SCOPES.user, MS_SCOPES.meetings, MS_SCOPES.recordings, MS_SCOPES.files];

describe('Email through Microsoft 365 and the "Send from" choice (AP-MAIL-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let serial = 0;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const integration = () => w.ok<Integration>('admin', 'GET', '/integrations/email', 200);
  const sender = () => w.ok<Sender>('admin', 'GET', '/integrations/email/sender', 200);
  const choose = (value: 'google' | 'microsoft') => w.ok<Sender>('admin', 'PUT', '/integrations/email/sender', 200, { payload: { sender: value } });
  const setEmail = (enabled: boolean) => w.ok<Integration>('admin', 'PUT', '/integrations/email', 200, { payload: { enabled } });
  const outbox = (key: string) => raw<Outbox>('SELECT user_id, status, attempts, last_error FROM email_outbox WHERE dedupe_key = $1 ORDER BY user_id', [key]);
  const queued = async (key: string) => (await outbox(key)).filter((row) => row.status === 'queued');
  const announce = async (body = 'Private announcement body text') => {
    serial += 1;
    const title = `Examen parcial ${serial}`;
    const created = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${w.courses.A.id}/announcements`, 201, { payload: { title, body } });
    await w.ok('instructor', 'POST', `/announcements/${created.id}/publish`, 200, { payload: { publishAt: null } });
    return { id: created.id, title, key: `announcement:${created.id}` };
  };
  const msAccount = () => w.ms.consent.email;
  const googleAccount = () => w.google.consent.email;
  /** Everyone the Microsoft messages reached (To unless it is the sender, and Bcc). */
  const reached = () => w.ms.emails.flatMap((email) => [...email.to.filter((to) => to !== msAccount()), ...email.bcc]).sort();
  const audits = (action: string) => raw<{ metadata: Record<string, unknown> }>('SELECT metadata FROM audit_log WHERE action = $1 ORDER BY created_at', [action]);

  before(async () => {
    w = await teamsWorld();
    await raw(`UPDATE users SET email = replace(email, '@academiapath.example', '@${DOMAIN}')`);
    await raw("UPDATE users SET preferred_locale = 'en' WHERE email = $1", [address('student')]);
  });
  after(async () => {
    await w?.stop();
  });
  beforeEach(() => {
    w.ms.reset();
    w.google.reset();
  });

  it('Mail.Send is optional: Teams connects without it and email stays "not granted"; with it Microsoft is the only choice and the default', async () => {
    assert.deepEqual(await sender(), { sender: null, choices: [] });
    w.ms.consent.grantedScopes = WITHOUT_MAIL;
    assert.equal(await connectTeams(w), 'connected');
    assert.equal((await w.ok<{ status: string }>('admin', 'GET', '/integrations/microsoft-teams', 200)).status, 'connected');
    assert.deepEqual(await integration(), { status: 'not_granted', senderEmail: null, waiting: 0, failed: 0 });
    assert.deepEqual(await sender(), { sender: null, choices: [] });
    expectProblem(await w.call('admin', 'PUT', '/integrations/email/sender', { payload: { sender: 'microsoft' } }), 409, 'EMAIL_SENDER_NOT_GRANTED');
    expectProblem(await w.call('admin', 'PUT', '/integrations/email/sender', { payload: { sender: 'google' } }), 409, 'EMAIL_SENDER_NOT_GRANTED');
    expectProblem(await w.call('admin', 'PUT', '/integrations/email', { payload: { enabled: true } }), 409, 'EMAIL_NOT_GRANTED');
    assert.deepEqual(await outbox((await announce()).key), []);
    w.ms.consent.grantedScopes = null;
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await integration(), { status: 'off', senderEmail: msAccount(), waiting: 0, failed: 0 });
    assert.deepEqual(await sender(), { sender: 'microsoft', choices: [{ sender: 'microsoft', accountEmail: msAccount() }] });
    assert.equal(w.ms.count('mail.send'), 0);
  });

  it('only administrators read or change "Send from"; changing it needs the CSRF token and a valid choice', async () => {
    for (const who of ['instructor', 'assistant', 'designer', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', '/integrations/email/sender'), 403);
      expectStatus(await w.call(who, 'PUT', '/integrations/email/sender', { payload: { sender: 'microsoft' } }), 403);
    }
    expectStatus(await w.call(null, 'GET', '/integrations/email/sender'), 401);
    expectStatus(await w.call(null, 'PUT', '/integrations/email/sender', { payload: { sender: 'microsoft' } }), 401);
    expectProblem(await w.call('admin', 'PUT', '/integrations/email/sender', { payload: { sender: 'microsoft' }, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('admin', 'PUT', '/integrations/email/sender', { payload: { sender: 'zoom' } }), 400);
    expectStatus(await w.call('admin', 'PUT', '/integrations/email/sender', { payload: {} }), 400);
    assert.deepEqual(await audits('email.sender_changed'), []);
  });

  it('sends through Microsoft: one sendMail per event and language, To = the sender with Bcc, a single recipient To them, not kept in Sent Items', async () => {
    assert.equal((await setEmail(true)).status, 'on');
    assert.deepEqual(await raw('SELECT enabled, sender FROM email_settings'), [{ enabled: true, sender: 'microsoft' }], 'the sender is kept when email is turned on');
    const sent = await announce('The secret body that must never be emailed');
    assert.deepEqual((await outbox(sent.key)).map((row) => row.status), ['sent', 'sent', 'sent', 'sent']);
    assert.deepEqual(reached(), [address('assistant'), address('classmate'), address('designer'), address('student')].sort());
    assert.equal(w.ms.count('mail.send'), 2, 'one message per language');
    assert.equal(w.google.count('gmail.send'), 0);
    const english = w.ms.emails.find((email) => email.content.includes('lang="en"'))!;
    const spanish = w.ms.emails.find((email) => email.content.includes('lang="es"'))!;
    assert.deepEqual([english.to, english.bcc], [[address('student')], []], 'a single recipient gets it To them');
    assert.deepEqual(spanish.to, [msAccount()], 'several recipients: To the sender, everyone in Bcc');
    assert.deepEqual(spanish.bcc.sort(), [address('assistant'), address('classmate'), address('designer')].sort());
    assert.equal(english.subject, `New announcement: ${sent.title}`);
    assert.equal(spanish.subject, `Nuevo anuncio: ${sent.title}`);
    for (const email of w.ms.emails) {
      assert.equal(email.from, msAccount());
      assert.equal(email.saveToSentItems, false);
      assert.equal(email.contentType, 'HTML');
      assert.deepEqual(email.cc, []);
      assert.ok(email.content.includes(`${WEB_ORIGIN}/announcements/${sent.id}`) && email.content.includes(`${WEB_ORIGIN}/notifications/preferences`));
      assert.ok(!email.content.includes('The secret body'));
    }
  });

  it('chunks a large course into messages of at most 90 Bcc, one per language and chunk', async () => {
    await raw(`
      WITH created AS (
        INSERT INTO users (email, given_name, family_name, preferred_locale)
        SELECT 'bulk.' || n || '@${DOMAIN}', 'Bulk', 'Student ' || n, 'es' FROM generate_series(1, 120) AS n RETURNING id)
      INSERT INTO enrollments (course_id, user_id, role) SELECT $1, id, 'student' FROM created`, [w.courses.A.id]);
    w.ms.reset();
    const sent = await announce();
    const spanish = w.ms.emails.filter((email) => email.content.includes('lang="es"'));
    assert.equal(w.ms.emails.filter((email) => email.content.includes('lang="en"')).length, 1);
    assert.deepEqual(spanish.map((email) => email.bcc.length).sort((a, b) => b - a), [90, 33], '123 Spanish recipients in two messages');
    assert.ok(spanish.every((email) => email.to.length === 1 && email.to[0] === msAccount()));
    assert.equal(new Set(reached()).size, reached().length, 'nobody gets it twice');
    assert.equal((await outbox(sent.key)).filter((row) => row.status === 'sent').length, 124);
    await raw("UPDATE users SET is_active = false WHERE email LIKE 'bulk.%'");
  });

  it('a Graph refusal (403 ErrorAccessDenied) stays queued with a sanitized error and is retried; an expired token is refreshed once; the test email goes through Microsoft', async () => {
    for (let i = 0; i < 2; i += 1) {
      w.ms.failNext('mail.send', { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Sensitive detail eyJ0eXAi.secret' } } });
    }
    const first = await announce();
    const rows = await outbox(first.key);
    assert.ok(rows.every((row) => row.status === 'queued' && row.attempts === 1 && row.last_error === 'rejected 403 ErrorAccessDenied'), JSON.stringify(rows));
    assert.deepEqual(await w.ok('admin', 'POST', '/integrations/email/send-waiting', 200), { sent: rows.length, failed: 0, waiting: 0 });
    assert.ok((await outbox(first.key)).every((row) => row.status === 'sent' && row.attempts === 2));
    w.ms.expireAccessTokens();
    const second = await announce();
    assert.ok((await outbox(second.key)).every((row) => row.status === 'sent'));
    assert.equal(w.ms.count('refresh'), 1);
    w.ms.reset();
    assert.deepEqual(await w.ok('admin', 'POST', '/integrations/email/test', 200), { sentTo: address('admin') });
    assert.equal(w.ms.emails.length, 1);
    assert.deepEqual([w.ms.emails[0]!.to, w.ms.emails[0]!.bcc], [[address('admin')], []]);
    assert.equal(w.ms.emails[0]!.subject, 'Correo de prueba de AcademiaPath');
    w.ms.failNext('mail.send', { status: 500 });
    expectProblem(await w.call('admin', 'POST', '/integrations/email/test', {}), 502, 'EMAIL_SEND_FAILED');
    assert.equal(w.google.count('gmail.send'), 0);
    const errors = await raw<{ last_error: string }>('SELECT DISTINCT last_error FROM email_outbox WHERE last_error IS NOT NULL');
    for (const { last_error: error } of errors) assert.match(error, /^[a-z_]+( \d{3})?( [A-Za-z_.]+)?$/);
    const logs = w.logs.join('\n');
    for (const secret of w.ms.secrets) assert.ok(!logs.includes(secret), `the API log contains a Microsoft secret (${secret.slice(0, 6)}…)`);
    assert.ok(!logs.includes('Sensitive detail') && !logs.includes('Private announcement body') && !logs.includes(`@${DOMAIN}`));
  });

  it('with Google also connected, the sender kept when email was turned on stays until an administrator switches it; switching is audited and takes effect at once', async () => {
    assert.equal(await connectGoogle(w), 'connected');
    assert.deepEqual(await sender(), {
      sender: 'microsoft',
      choices: [
        { sender: 'google', accountEmail: googleAccount() },
        { sender: 'microsoft', accountEmail: msAccount() },
      ],
    });
    await announce();
    assert.equal(w.ms.count('mail.send'), 2);
    assert.equal(w.google.count('gmail.send'), 0);
    w.ms.reset();
    assert.equal((await choose('google')).sender, 'google');
    assert.deepEqual(await integration(), { status: 'on', senderEmail: googleAccount(), waiting: 0, failed: 0 });
    const [audit] = await audits('email.sender_changed');
    assert.deepEqual([audit!.metadata.before, audit!.metadata.after], [{ sender: 'microsoft' }, { sender: 'google' }]);
    assert.ok(!JSON.stringify(audit!.metadata).includes('@'));
    await announce();
    assert.equal(w.google.count('gmail.send'), 2, 'Google sends from now on');
    assert.equal(w.ms.count('mail.send'), 0);
    await choose('google');
    assert.equal((await audits('email.sender_changed')).length, 1, 'choosing the current sender changes nothing');
  });

  it('disconnecting, or losing the permission on, the other account leaves email alone; on the chosen sender it stops email and drops what waits', async () => {
    // Google sends; Microsoft disconnected and reconnected without Mail.Send: nothing changes.
    await w.ok('admin', 'DELETE', '/integrations/microsoft-teams', 200);
    assert.equal((await integration()).status, 'on');
    w.ms.consent.grantedScopes = WITHOUT_MAIL;
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await integration(), { status: 'on', senderEmail: googleAccount(), waiting: 0, failed: 0 });
    w.ms.consent.grantedScopes = null;
    assert.equal(await connectTeams(w), 'connected');
    // Microsoft chosen; an email waits; Teams reconnected without Mail.Send: email stops, the waiting email is dropped.
    await choose('microsoft');
    for (let i = 0; i < 2; i += 1) w.ms.failNext('mail.send', { status: 500 });
    const waiting = await announce();
    assert.ok((await queued(waiting.key)).length > 0);
    w.ms.consent.grantedScopes = WITHOUT_MAIL;
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await queued(waiting.key), []);
    // Email is off; Google is offered by default (the choice went with the account) and nothing is queued.
    assert.deepEqual(await integration(), { status: 'off', senderEmail: googleAccount(), waiting: 0, failed: 0 });
    assert.deepEqual(await sender(), { sender: 'google', choices: [{ sender: 'google', accountEmail: googleAccount() }] });
    assert.deepEqual(await outbox((await announce()).key), []);
    // Both can send again and nothing is chosen: Google.
    w.ms.consent.grantedScopes = null;
    assert.equal(await connectTeams(w), 'connected');
    assert.equal((await sender()).sender, 'google');
    // Microsoft chosen and on; disconnecting Teams stops email and nothing more goes out through Microsoft.
    await choose('microsoft');
    assert.equal((await setEmail(true)).status, 'on');
    for (let i = 0; i < 2; i += 1) w.ms.failNext('mail.send', { status: 500 });
    const pending = await announce();
    assert.ok((await queued(pending.key)).length > 0);
    w.ms.reset();
    await w.ok('admin', 'DELETE', '/integrations/microsoft-teams', 200);
    assert.deepEqual(await queued(pending.key), []);
    assert.deepEqual(await integration(), { status: 'off', senderEmail: googleAccount(), waiting: 0, failed: 0 });
    assert.deepEqual(await outbox((await announce()).key), []);
    assert.equal(w.ms.count('mail.send') + w.google.count('gmail.send'), 0);
    // Google on; disconnecting Google stops email (AP-MAIL-01) and Microsoft, once connected, is offered by default.
    assert.equal((await setEmail(true)).status, 'on');
    await w.ok('admin', 'DELETE', '/integrations/google-meet', 200);
    assert.deepEqual(await integration(), { status: 'not_granted', senderEmail: null, waiting: 0, failed: 0 });
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await integration(), { status: 'off', senderEmail: msAccount(), waiting: 0, failed: 0 });
    assert.equal((await sender()).sender, 'microsoft');
  });
});
