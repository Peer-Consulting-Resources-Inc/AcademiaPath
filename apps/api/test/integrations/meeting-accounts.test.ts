/**
 * AP-MEET-04: teachers host classes on their own Google or Microsoft account, against the fake Google and Microsoft
 * (which keep accounts apart: a meeting and its recordings are only seen by the account that created it, and Microsoft
 * refuses scopes the consent page did not ask for). Covers: who can connect, the personal connection of each platform
 * (scopes, tenant, state, email never touched), hosting on the own or the shared account, changes, cancellation and
 * recordings on the right account, link-only classes after a disconnect or a revoke, the overlap answer, the
 * administrators' list, and that no secret is stored in clear, returned, audited or logged. Skipped unless
 * TEST_DATABASE_URL is set; synthetic data.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { expectProblem, expectStatus, WEB_ORIGIN, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { SCOPE_CREATED, SCOPE_GMAIL_SEND, SCOPE_SETTINGS } from '../helpers/fake-google.js';
import { MEDIA_ORIGIN, MS_SCOPES } from '../helpers/fake-microsoft.js';
import { connectGoogle, connectTeams, liveClass, teamsWorld, visitAs, type TeamsWorld } from '../helpers/microsoft-teams.js';

const MINUTE = 60_000;
type Platform = 'google_meet' | 'microsoft_teams';
type Hosted = { eventId: string; title: string; course: { id: string; code: string } };
type Account = { platform: Platform; status: string; accountEmail: string; recordings: boolean; upcomingCount: number; upcomingClasses: Hosted[] };
type Mine = { platform: string; canConnect: boolean; accounts: Account[] };
type EventView = { id: string; title: string; startsAt: string; endsAt: string; session: { joinUrl: string | null; linkOnly: boolean; recordings: unknown[] } };
type Overlap = { hostedOn: 'own' | 'shared' | 'other' | null; overlaps: boolean };

describe('Own meeting accounts (AP-MEET-04)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let number = 500;
  const sharedGoogle = { email: 'it.shared@academiapath.example', sub: '100000000000000000001' };
  const sharedTeams = { email: 'teams.shared@academiapath.example', oid: randomUUID() };
  const teacherGoogle = { email: 'teacher.google@academiapath.example', sub: '200000000000000000002' };
  const teacherTeams = { email: 'teacher.teams@academiapath.example', oid: randomUUID() };

  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const audits = (action: string) => raw<{ actor_user_id: string; metadata: { before: Record<string, unknown> | null; after: Record<string, unknown> | null } }>('SELECT actor_user_id, metadata FROM audit_log WHERE action = $1 ORDER BY created_at', [action]);
  const setPlatform = (platform: string) => w.ok('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform } });
  const mine = (who: Person) => w.ok<Mine>(who, 'GET', '/me/meeting-account', 200);
  const event = (who: Person, id: string) => w.ok<EventView>(who, 'GET', `/calendar/events/${id}`, 200);
  const teamsOf = (joinUrl: string | null) => [...w.ms.meetings.values()].find((meeting) => meeting.joinWebUrl === joinUrl)!;
  const spaceOf = (joinUrl: string | null) => [...w.google.spaces.values()].find((space) => space.meetingUri === joinUrl)!;
  const start = async (who: Person) => (await w.ok<{ authorizationUrl: string }>(who, 'POST', '/me/meeting-account/connect', 200)).authorizationUrl;
  const result = (res: { statusCode: number; headers: Record<string, unknown> }, platform: Platform) => {
    assert.equal(res.statusCode, 302);
    const location = new URL(String(res.headers.location), WEB_ORIGIN);
    assert.equal(location.pathname, '/meeting-account');
    return location.searchParams.get(platform === 'google_meet' ? 'googleMeet' : 'microsoftTeams');
  };
  const decide = (url: string, platform: Platform, how: 'allow' | 'deny' = 'allow') => (platform === 'google_meet' ? w.google : w.ms).decide(url, how);
  /** The whole personal connection on the current platform, signed in at the provider as `account`. */
  const connectOwn = async (who: Person, platform: Platform, account: object) => {
    Object.assign(platform === 'google_meet' ? w.google.consent : w.ms.consent, account);
    return result(await visitAs(w, who, await decide(await start(who), platform)), platform);
  };
  /** A class of course A, `startsInMinutes` from now, with its meeting created by `who`. */
  const hosted = async (platform: Platform, options: { startsInMinutes?: number; minutes?: number; title?: string; who?: Person } = {}) => {
    number += 1;
    const created = await liveClass(w, { number, ...options });
    return w.ok<EventView>(options.who ?? 'instructor', 'POST', `/calendar/events/${created.id}/${platform === 'google_meet' ? 'meet' : 'teams'}`, 200);
  };
  const change = (view: EventView, changes: object = {}) =>
    w.ok<EventView>('instructor', 'PUT', `/calendar/events/${view.id}`, 200, { payload: { title: view.title, allDay: false, startsAt: view.startsAt, endsAt: view.endsAt, status: 'published', ...changes } });
  const overlap = (who: Person, startsAt: string | Date, endsAt: string | Date, eventId?: string) =>
    w.ok<Overlap>(who, 'GET', `/me/meeting-account/overlap?startsAt=${new Date(startsAt).toISOString()}&endsAt=${new Date(endsAt).toISOString()}${eventId ? `&eventId=${eventId}` : ''}`, 200);

  before(async () => {
    w = await teamsWorld();
    Object.assign(w.google.consent, sharedGoogle);
    assert.equal(await connectGoogle(w), 'connected');
    Object.assign(w.ms.consent, sharedTeams);
    assert.equal(await connectTeams(w), 'connected');
  });
  after(async () => {
    await w?.stop();
  });
  beforeEach(() => {
    w.google.consent.grantedScopes = null;
    w.ms.consent.grantedScopes = null;
    w.ms.consent.tenantId = w.tenantId;
  });

  it('only people who can schedule classes connect one, with CSRF, and only for a platform that takes accounts', async () => {
    for (const who of ['student', 'designer', 'assistant', 'outsider'] as const) {
      expectStatus(await w.call(who, 'GET', '/me/meeting-account'), 403);
      expectStatus(await w.call(who, 'POST', '/me/meeting-account/connect'), 403);
      expectStatus(await w.call(who, 'DELETE', '/me/meeting-account/google_meet'), 404);
      expectStatus(await w.call(who, 'GET', `/me/meeting-account/overlap?startsAt=${new Date().toISOString()}&endsAt=${new Date(Date.now() + MINUTE).toISOString()}`), 403);
    }
    expectStatus(await w.call(null, 'GET', '/me/meeting-account'), 401);
    expectStatus(await w.call(null, 'POST', '/me/meeting-account/connect'), 401);
    expectProblem(await w.call('instructor', 'POST', '/me/meeting-account/connect', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await w.call('instructor', 'DELETE', '/me/meeting-account/google_meet', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('instructor', 'DELETE', '/me/meeting-account/zoom'), 400);
    for (const who of ['instructor', 'admin'] as const) assert.deepEqual(await mine(who), { platform: 'google_meet', canConnect: true, accounts: [] });
    await setPlatform('zoom');
    assert.equal((await mine('instructor')).canConnect, false);
    expectProblem(await w.call('instructor', 'POST', '/me/meeting-account/connect'), 409, 'MEETING_ACCOUNT_NOT_USED');
    await setPlatform('google_meet');
  });

  it('Google: asks for the meeting scopes only, on the same callback, and refuses a missing scope, a denial and a foreign or reused state', async () => {
    const url = new URL(await start('instructor'));
    assert.equal(url.searchParams.get('redirect_uri'), `${WEB_ORIGIN}/api/v1/integrations/google-meet/callback`);
    assert.deepEqual(url.searchParams.get('scope')!.split(' '), ['openid', 'email', SCOPE_CREATED, SCOPE_SETTINGS]);
    assert.ok(!url.searchParams.get('scope')!.includes(SCOPE_GMAIL_SEND));
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    Object.assign(w.google.consent, teacherGoogle);
    const allowed = await decide(url.toString(), 'google_meet');
    assert.equal(result(await visitAs(w, 'instructorB', allowed), 'google_meet'), 'invalid_state', "another person's session");
    assert.equal(result(await visitAs(w, 'admin', allowed), 'google_meet'), 'invalid_state', "an administrator's session");
    assert.equal(result(await visitAs(w, null, allowed), 'google_meet'), 'signed_out');
    // Taking the mark off the state does not turn it into an institution connection, not even in the same session.
    const unmarked = new URL(allowed);
    unmarked.searchParams.set('state', allowed.searchParams.get('state')!.replace(/^personal\./, ''));
    assert.match(String((await visitAs(w, 'instructor', unmarked)).headers.location), /^\/admin\/integrations\?googleMeet=invalid_state$/);
    w.google.consent.grantedScopes = ['openid', 'email'];
    assert.equal(await connectOwn('instructor', 'google_meet', teacherGoogle), 'scopes_missing');
    w.google.consent.grantedScopes = null;
    assert.equal(result(await visitAs(w, 'instructor', await decide(await start('instructor'), 'google_meet', 'deny')), 'google_meet'), 'denied');
    assert.equal((await raw('SELECT 1 FROM personal_meeting_accounts')).length, 0);
    const again = await decide(await start('instructor'), 'google_meet');
    assert.equal(result(await visitAs(w, 'instructor', again), 'google_meet'), 'connected');
    assert.equal(result(await visitAs(w, 'instructor', again), 'google_meet'), 'invalid_state', 'single use');
  });

  it('Google: a connected account is only its owner\'s; its tokens are sealed; the institution connection and email are untouched', async () => {
    const own = await mine('instructor');
    assert.deepEqual(own.accounts.map((account) => [account.platform, account.status, account.accountEmail, account.recordings, account.upcomingCount]), [['google_meet', 'connected', teacherGoogle.email, true, 0]]);
    assert.deepEqual((await mine('instructorB')).accounts, []);
    assert.deepEqual((await mine('admin')).accounts, [], 'not even an administrator sees it as their own');
    const [row] = await raw<Record<string, unknown>>('SELECT * FROM personal_meeting_accounts');
    assert.equal(row!.user_id, w.userId('instructor'));
    assert.ok(!(row!.scopes as string[]).some((scope) => scope.includes('gmail')));
    for (const secret of w.google.secrets) assert.ok(!JSON.stringify([row, own]).includes(secret), 'no token in clear');
    const [shared] = await raw<{ account_email: string }>('SELECT account_email FROM google_meet_connection');
    assert.equal(shared!.account_email, sharedGoogle.email);
    const [audit] = await audits('meeting_account.connected');
    assert.equal(audit!.actor_user_id, w.userId('instructor'));
    assert.deepEqual([audit!.metadata.after!.platform, audit!.metadata.after!.accountEmail], ['google_meet', teacherGoogle.email]);
    // Another account cannot quietly replace it; the same one renews it.
    assert.equal(await connectOwn('instructor', 'google_meet', { email: 'second@academiapath.example', sub: '300000000000000000003' }), 'other_account');
    assert.equal(await connectOwn('instructor', 'google_meet', teacherGoogle), 'connected');
    const after = await raw<{ id: string; account_email: string }>('SELECT id, account_email FROM personal_meeting_accounts');
    assert.deepEqual(after, [{ id: row!.id, account_email: teacherGoogle.email }]);
  });

  it('Google: a class is created on the teacher\'s own account, else the shared one, and its recordings come from that account', async () => {
    const own = await hosted('google_meet', { startsInMinutes: 60, minutes: 60 });
    const shared = await hosted('google_meet', { startsInMinutes: 60, minutes: 60, who: 'admin' });
    const hosts = await raw<{ event_id: string; host: string; account_subject: string }>('SELECT event_id, host, account_subject FROM calendar_event_meeting_hosts');
    assert.deepEqual(hosts.find((row) => row.event_id === own.id), { event_id: own.id, host: 'personal', account_subject: teacherGoogle.sub });
    assert.deepEqual(hosts.find((row) => row.event_id === shared.id), { event_id: shared.id, host: 'shared', account_subject: sharedGoogle.sub });
    assert.deepEqual((await audits('google_meet.space_created')).map((entry) => entry.metadata.after!.ownAccount), [true, undefined]);
    assert.deepEqual((await mine('instructor')).accounts[0]!.upcomingClasses.map((item) => item.eventId), [own.id]);
    // Each account only sees its own meetings (the fake keeps them apart).
    for (const view of [own, shared]) {
      const end = new Date(view.endsAt);
      const conference = w.google.addConference(spaceOf(view.session.joinUrl).name, { startTime: new Date(view.startsAt), endTime: end });
      w.google.addRecording(conference, { state: 'FILE_GENERATED', startTime: new Date(view.startsAt), endTime: end });
    }
    w.clock.set(new Date(new Date(own.endsAt).getTime() + 5 * MINUTE));
    for (const view of [own, shared]) {
      const check = await w.ok<{ result: string; imported: number }>('instructor', 'POST', `/calendar/events/${view.id}/recordings/check`, 200);
      assert.deepEqual([check.result, check.imported], ['checked', 1]);
    }
    // Opening the course page imports for both accounts too.
    const later = await hosted('google_meet', { startsInMinutes: 10, minutes: 30 });
    const end = new Date(later.endsAt);
    w.google.addRecording(w.google.addConference(spaceOf(later.session.joinUrl).name, { startTime: new Date(later.startsAt), endTime: end }), { state: 'FILE_GENERATED', startTime: new Date(later.startsAt), endTime: end });
    w.clock.set(new Date(end.getTime() + 5 * MINUTE));
    assert.equal((await event('instructor', later.id)).session.recordings.length, 1);
  });

  it('a refused grant: that person must connect again, meanwhile new classes use the shared account and other accounts keep working', async () => {
    w.google.expireAccessTokens();
    w.google.failNext('refresh', { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked: secret detail' } });
    number += 1;
    const created = await liveClass(w, { number });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${created.id}/meet`), 409, 'MEETING_ACCOUNT_RECONNECT_NEEDED');
    assert.equal((await mine('instructor')).accounts[0]!.status, 'reconnect_needed');
    assert.equal((await w.ok<{ status: string }>('admin', 'GET', '/integrations/google-meet', 200)).status, 'connected', 'the institution account is not affected');
    const view = await w.ok<EventView>('instructor', 'POST', `/calendar/events/${created.id}/meet`, 200);
    assert.deepEqual(await raw('SELECT host, account_subject FROM calendar_event_meeting_hosts WHERE event_id = $1', [view.id]), [{ host: 'shared', account_subject: sharedGoogle.sub }]);
    assert.equal(await connectOwn('instructor', 'google_meet', teacherGoogle), 'connected');
    assert.equal((await mine('instructor')).accounts[0]!.status, 'connected');
  });

  it('Google: disconnecting lists and frees its classes: links stay, recordings stop, also after connecting again; the grant is given back', async () => {
    const own = await hosted('google_meet', { title: 'Clase propia', startsInMinutes: 60, minutes: 60 });
    assert.deepEqual((await mine('instructor')).accounts[0]!.upcomingClasses.map((item) => [item.eventId, item.title, item.course.id]), [[own.id, 'Clase propia', w.courses.A.id]]);
    const revokes = w.google.count('revoke');
    assert.deepEqual(await w.ok('instructor', 'DELETE', '/me/meeting-account/google_meet', 200), { linkOnlyClasses: 1 });
    assert.equal(w.google.count('revoke'), revokes + 1);
    expectStatus(await w.call('instructor', 'DELETE', '/me/meeting-account/google_meet'), 404);
    assert.deepEqual((await mine('instructor')).accounts, []);
    const [audit] = await audits('meeting_account.disconnected');
    assert.deepEqual([audit!.metadata.before!.accountEmail, audit!.metadata.before!.ownerUserId, audit!.metadata.after], [teacherGoogle.email, w.userId('instructor'), { linkOnlyClasses: 1 }]);
    const staff = await event('instructor', own.id);
    assert.deepEqual([staff.session.joinUrl, staff.session.linkOnly], [own.session.joinUrl, true]);
    const student = await event('student', own.id);
    assert.deepEqual([student.session.joinUrl, student.session.linkOnly], [own.session.joinUrl, false], 'students keep the link and are told nothing');
    assert.equal(await connectOwn('instructor', 'google_meet', teacherGoogle), 'connected');
    assert.equal((await event('instructor', own.id)).session.linkOnly, true, 'connecting again does not take it back');
    const calls = w.google.count('conferenceRecords.list');
    w.clock.set(new Date(new Date(own.endsAt).getTime() + 5 * MINUTE));
    await event('instructor', own.id);
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${own.id}/recordings/check`), 409, 'MEETING_LINK_ONLY');
    assert.equal(w.google.count('conferenceRecords.list'), calls);
  });

  it('the same Google account as the institution\'s: disconnecting it does not take the institution\'s grant away', async () => {
    assert.equal(await connectOwn('admin', 'google_meet', sharedGoogle), 'connected');
    const revokes = w.google.count('revoke');
    await w.ok('admin', 'DELETE', '/me/meeting-account/google_meet', 200);
    assert.equal(w.google.count('revoke'), revokes);
    await hosted('google_meet', { who: 'admin' });
  });

  it('Teams: asks for the meeting permissions only, in the configured tenant, and refuses another tenant, a missing permission and a foreign state', async () => {
    await setPlatform('microsoft_teams');
    const url = new URL(await start('instructor'));
    assert.equal(url.pathname, `/${w.tenantId}/oauth2/v2.0/authorize`);
    assert.equal(url.searchParams.get('redirect_uri'), `${WEB_ORIGIN}/api/v1/integrations/microsoft-teams/callback`);
    assert.deepEqual(url.searchParams.get('scope')!.split(' '), ['openid', 'email', 'offline_access', 'User.Read', 'OnlineMeetings.ReadWrite', 'OnlineMeetingRecording.Read.All', 'Files.Read']);
    Object.assign(w.ms.consent, teacherTeams);
    const allowed = await decide(url.toString(), 'microsoft_teams');
    assert.equal(result(await visitAs(w, 'admin', allowed), 'microsoft_teams'), 'invalid_state');
    assert.equal(result(await visitAs(w, null, allowed), 'microsoft_teams'), 'signed_out');
    w.ms.consent.tenantId = randomUUID();
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'wrong_tenant');
    w.ms.consent.tenantId = w.tenantId;
    w.ms.consent.grantedScopes = ['openid', 'email', 'offline_access', MS_SCOPES.user];
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'scopes_missing');
    w.ms.consent.grantedScopes = null;
    assert.equal(result(await visitAs(w, 'instructor', await decide(await start('instructor'), 'microsoft_teams', 'deny')), 'microsoft_teams'), 'denied');
    // An expired request, and someone who stopped teaching before coming back.
    const late = await decide(await start('instructor'), 'microsoft_teams');
    w.clock.advance(11 * MINUTE);
    assert.equal(result(await visitAs(w, 'instructor', late), 'microsoft_teams'), 'expired');
    const stopped = await decide(await start('instructor'), 'microsoft_teams');
    const enrollment = [w.userId('instructor'), w.courses.A.id];
    await raw("UPDATE enrollments SET role = 'design_team' WHERE user_id = $1 AND course_id = $2", enrollment);
    assert.equal(result(await visitAs(w, 'instructor', stopped), 'microsoft_teams'), 'forbidden');
    await raw("UPDATE enrollments SET role = 'instructor' WHERE user_id = $1 AND course_id = $2", enrollment);
    assert.equal((await raw("SELECT 1 FROM personal_meeting_accounts WHERE platform = 'microsoft_teams'")).length, 0);
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'connected');
    const [row] = await raw<{ tenant_id: string; scopes: string[] }>("SELECT tenant_id, scopes FROM personal_meeting_accounts WHERE platform = 'microsoft_teams'");
    assert.equal(row!.tenant_id, w.tenantId);
    assert.ok(!row!.scopes.some((scope) => /mail/i.test(scope.replace('email', ''))), 'never Mail.Send');
  });

  it('AP-MEET-05 Teams: the account comes from Graph /me when the ID token does not name it; when /me fails, nothing is connected', async () => {
    const own = () => raw<{ account_email: string; account_subject: string }>("SELECT account_email, account_subject FROM personal_meeting_accounts WHERE user_id = $1 AND platform = 'microsoft_teams'", [w.userId('instructor')]);
    await raw("DELETE FROM personal_meeting_accounts WHERE user_id = $1 AND platform = 'microsoft_teams'", [w.userId('instructor')]);
    w.logs.length = 0;
    w.ms.failNext('me', { status: 403 });
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'failed');
    assert.deepEqual(await own(), []);
    assert.equal(w.logs.filter((line) => line.includes('"step":"identity"')).length, 1);
    for (const secret of w.ms.secrets) assert.ok(!w.logs.join('\n').includes(secret));
    const asked = w.ms.count('me');
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'connected');
    assert.equal(w.ms.count('me'), asked + 1);
    assert.deepEqual(await own(), [{ account_email: teacherTeams.email, account_subject: teacherTeams.oid }]);
  });

  it('Teams: create, change, cancel and recordings all use the account that hosts the class, also after its token expires', async () => {
    const own = await hosted('microsoft_teams', { title: 'Seminario propio', startsInMinutes: 60, minutes: 60 });
    const shared = await hosted('microsoft_teams', { title: 'Seminario compartido', startsInMinutes: 60, minutes: 60, who: 'admin' });
    assert.deepEqual([teamsOf(own.session.joinUrl).owner, teamsOf(shared.session.joinUrl).owner], [teacherTeams.oid, sharedTeams.oid]);
    w.ms.expireAccessTokens();
    // The instructor, who has an own account, also changes the class the shared one hosts (404 at Microsoft otherwise).
    await change(own, { title: 'Seminario propio (2)' });
    await change(shared, { title: 'Seminario compartido (2)' });
    assert.deepEqual([teamsOf(own.session.joinUrl).subject, teamsOf(shared.session.joinUrl).subject], ['Seminario propio (2)', 'Seminario compartido (2)']);
    for (const view of [own, shared]) {
      const end = new Date(view.endsAt);
      w.ms.addRecording(teamsOf(view.session.joinUrl).id, { createdAt: new Date(view.startsAt), endAt: end });
    }
    w.clock.set(new Date(new Date(own.endsAt).getTime() + 5 * MINUTE));
    for (const view of [own, shared]) assert.equal((await event('instructor', view.id)).session.recordings.length, 1, view.title);
    const [recording] = await raw<{ id: string }>('SELECT id FROM session_recordings WHERE event_id = $1', [own.id]);
    const { url } = await w.ok<{ url: string }>('student', 'GET', `/calendar/events/${own.id}/recordings/${recording!.id}/playback`, 200);
    assert.ok(url.startsWith(`${MEDIA_ORIGIN}/`), 'found in the teacher\'s own OneDrive');
    // Cancelling and deleting.
    for (const who of ['instructor', 'admin'] as const) {
      const view = await hosted('microsoft_teams', { who });
      await w.ok('instructor', 'POST', `/calendar/events/${view.id}/cancel`, 200);
      assert.equal(teamsOf(view.session.joinUrl).deleted, true, who);
    }
  });

  it('the overlap answer compares accounts, not people or courses, and says nothing about the other class', async () => {
    const own = await hosted('microsoft_teams', { startsInMinutes: 600, minutes: 60 });
    const startsAt = new Date(own.startsAt);
    const at = (minutes: number) => new Date(startsAt.getTime() + minutes * MINUTE);
    assert.deepEqual(await overlap('instructor', at(30), at(90)), { hostedOn: 'own', overlaps: true });
    assert.deepEqual(await overlap('instructor', at(60), at(120)), { hostedOn: 'own', overlaps: false }, 'back to back');
    assert.deepEqual(await overlap('instructor', at(-60), at(0)), { hostedOn: 'own', overlaps: false });
    assert.deepEqual(await overlap('instructor', at(0), at(60), own.id), { hostedOn: 'own', overlaps: false }, 'the class itself does not count');
    assert.deepEqual(await overlap('admin', at(0), at(60)), { hostedOn: 'shared', overlaps: false }, 'another account');
    assert.deepEqual(await overlap('admin', at(0), at(60), own.id), { hostedOn: 'other', overlaps: false });
    const shared = await hosted('microsoft_teams', { startsInMinutes: 600, minutes: 60, who: 'admin' });
    assert.deepEqual(await overlap('instructorB', at(0), at(60)), { hostedOn: 'shared', overlaps: true }, 'someone of another course on the shared account');
    // Warned, never blocked.
    const second = await hosted('microsoft_teams', { startsInMinutes: 630, minutes: 60 });
    assert.deepEqual(await overlap('instructor', second.startsAt, second.endsAt, second.id), { hostedOn: 'own', overlaps: true });
    await w.ok('instructor', 'POST', `/calendar/events/${own.id}/cancel`, 200);
    assert.deepEqual(await overlap('instructor', second.startsAt, second.endsAt, second.id), { hostedOn: 'own', overlaps: false }, 'cancelled classes do not count');
    // Only for classes the person manages; valid times.
    expectStatus(await w.call('instructorB', 'GET', `/me/meeting-account/overlap?startsAt=${at(0).toISOString()}&endsAt=${at(60).toISOString()}&eventId=${shared.id}`), 404);
    expectStatus(await w.call('student', 'GET', `/me/meeting-account/overlap?startsAt=${at(0).toISOString()}&endsAt=${at(60).toISOString()}&eventId=${shared.id}`), 404);
    expectProblem(await w.call('instructor', 'GET', `/me/meeting-account/overlap?startsAt=${at(60).toISOString()}&endsAt=${at(0).toISOString()}`), 422, 'EVENT_TIME_INVALID');
    await setPlatform('zoom');
    assert.deepEqual(await overlap('instructor', at(0), at(60)), { hostedOn: null, overlaps: false });
    await setPlatform('microsoft_teams');
  });

  it('administrators list every own account and revoke one (CSRF, audited): its Teams classes keep their links and stop following', async () => {
    const own = await hosted('microsoft_teams', { title: 'Clase revocada', startsInMinutes: 300, minutes: 60 });
    type Item = Account & { id: string; person: { id: string; name: string; email: string } };
    const list = () => w.ok<{ items: Item[] }>('admin', 'GET', '/integrations/meeting-accounts', 200);
    const { items } = await list();
    assert.deepEqual(items.map((item) => [item.person.id, item.platform, item.accountEmail]), [
      [w.userId('instructor'), 'google_meet', teacherGoogle.email],
      [w.userId('instructor'), 'microsoft_teams', teacherTeams.email],
    ]);
    const teams = items[1]!;
    assert.ok(teams.upcomingClasses.some((item) => item.title === 'Clase revocada'));
    for (const who of ['instructor', 'designer', 'assistant', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', '/integrations/meeting-accounts'), 403);
      expectStatus(await w.call(who, 'DELETE', `/integrations/meeting-accounts/${teams.id}`), 403);
    }
    expectProblem(await w.call('admin', 'DELETE', `/integrations/meeting-accounts/${teams.id}`, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('admin', 'DELETE', `/integrations/meeting-accounts/${randomUUID()}`), 404);
    const { linkOnlyClasses } = await w.ok<{ linkOnlyClasses: number }>('admin', 'DELETE', `/integrations/meeting-accounts/${teams.id}`, 200);
    assert.equal(linkOnlyClasses, teams.upcomingCount);
    assert.deepEqual((await list()).items.map((item) => item.platform), ['google_meet']);
    const [audit] = await audits('meeting_account.revoked');
    assert.deepEqual([audit!.actor_user_id, audit!.metadata.before!.ownerUserId, audit!.metadata.before!.accountEmail], [w.userId('admin'), w.userId('instructor'), teacherTeams.email]);
    // Changed and cancelled here only: Microsoft is not asked, the join link stays.
    const calls = w.ms.calls.length;
    const moved = await change(own, { title: 'Clase revocada (2)' });
    assert.deepEqual([moved.session.joinUrl, moved.session.linkOnly], [own.session.joinUrl, true]);
    await w.ok('instructor', 'POST', `/calendar/events/${own.id}/cancel`, 200);
    assert.equal(w.ms.calls.length, calls);
    assert.deepEqual([teamsOf(own.session.joinUrl).subject, teamsOf(own.session.joinUrl).deleted], ['Clase revocada', false]);
    // A recording it had imported can no longer be played through that account; staff are told why.
    const [recording] = await raw<{ id: string; event_id: string }>("SELECT r.id, r.event_id FROM session_recordings r JOIN calendar_event_meeting_hosts h ON h.event_id = r.event_id WHERE h.platform = 'microsoft_teams' AND h.host = 'personal'");
    const playback = `/calendar/events/${recording!.event_id}/recordings/${recording!.id}/playback`;
    assert.deepEqual(await w.ok('student', 'GET', playback, 200), { url: null, failure: null });
    assert.deepEqual(await w.ok('instructor', 'GET', playback, 200), { url: null, failure: 'account_not_connected' });
    // New classes are on the shared account again.
    assert.equal(teamsOf((await hosted('microsoft_teams')).session.joinUrl).owner, sharedTeams.oid);
  });

  it('works without an institution account, and someone who stopped teaching can still disconnect their own', async () => {
    assert.equal(await connectOwn('instructor', 'microsoft_teams', teacherTeams), 'connected');
    await w.ok('admin', 'DELETE', '/integrations/microsoft-teams', 200);
    const availability = async (who: Person) => (await w.ok<{ status: string }>(who, 'GET', '/integrations/microsoft-teams/availability', 200)).status;
    assert.deepEqual([await availability('instructor'), await availability('instructorB')], ['connected', 'disconnected']);
    assert.equal(teamsOf((await hosted('microsoft_teams')).session.joinUrl).owner, teacherTeams.oid);
    await raw("UPDATE enrollments SET status = 'inactive' WHERE user_id = $1", [w.userId('instructor')]);
    const own = await mine('instructor');
    assert.deepEqual([own.canConnect, own.accounts.length], [false, 2]);
    expectStatus(await w.call('instructor', 'POST', '/me/meeting-account/connect'), 403);
    for (const platform of ['google_meet', 'microsoft_teams']) await w.ok('instructor', 'DELETE', `/me/meeting-account/${platform}`, 200);
    expectStatus(await w.call('instructor', 'GET', '/me/meeting-account'), 403);
    assert.equal((await raw('SELECT 1 FROM personal_meeting_accounts')).length, 0);
  });

  it('never logs, audits or returns a token, code, verifier or provider error text', async () => {
    const audited = JSON.stringify(await raw("SELECT metadata FROM audit_log"));
    const logs = w.logs.join('\n');
    for (const secret of [...w.google.secrets, ...w.ms.secrets]) assert.ok(!logs.includes(secret) && !audited.includes(secret), `a secret leaked (${secret.slice(0, 6)}…)`);
    assert.ok(!logs.includes('secret detail') && !logs.includes('AADSTS'));
    for (const line of w.logs.filter((entry) => entry.includes('/callback'))) assert.doesNotMatch(line, /[?&](code|state)=(?!\[REDACTED\])/);
  });
});
