/**
 * AP-MEET-03: the live-class platform setting and Microsoft Teams through Microsoft Graph, against a fake Microsoft
 * (and the fake Google for Meet). Covers: settings (inert until configured), the connection (PKCE, state, scopes, tenant),
 * permissions, the platform setting, Teams meetings following their class (create, update, cancel, delete), recordings
 * (import for staff, opening through a pre-authenticated link or not at all, share links), token refresh, disconnecting,
 * and that switching platforms keeps existing classes working. Skipped unless TEST_DATABASE_URL is set; synthetic data.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { webBase } from '../../src/messaging/email/send.js';
import { readIdToken } from '../../src/integrations/microsoft-teams/graph.js';
import { matchRecordingFile } from '../../src/integrations/microsoft-teams/recordings.js';
import { COOKIE, createWorld, expectProblem, expectStatus, WEB_ORIGIN, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { MEDIA_ORIGIN, MS_SCOPES } from '../helpers/fake-microsoft.js';
import { connectGoogle, connectTeams, liveClass, teamsResult, teamsWorld, visitAs, type TeamsWorld } from '../helpers/microsoft-teams.js';

const MINUTE = 60_000;
type EventView = { id: string; title: string; status: string; startsAt: string; endsAt: string; session: { joinUrl: string | null; googleMeet: boolean; teamsMeeting: boolean; platform: string | null; recordings: Array<{ id: string; url: string; host: string; title: string }> } };

describe('Live-class platform settings (AP-MEET-03, no database)', () => {
  const BASE = { NODE_ENV: 'test', APP_ORIGINS: 'http://localhost:3000' };
  const KEY = 'ab'.repeat(32);
  const ALL = { ...BASE, MICROSOFT_OAUTH_CLIENT_ID: randomUUID(), MICROSOFT_OAUTH_CLIENT_SECRET: 'Abc8Q~0123456789abcdef.ghij', MICROSOFT_TENANT_ID: randomUUID(), MEET_TOKEN_KEY: KEY };

  it('Teams is set up only with all its settings and MEET_TOKEN_KEY, and then uses the tenant\'s endpoints', () => {
    assert.equal(loadConfig(BASE).microsoftTeams, null);
    assert.deepEqual(loadConfig(BASE).microsoftTeamsMissing, []);
    for (const missing of ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET', 'MICROSOFT_TENANT_ID', 'MEET_TOKEN_KEY'] as const) {
      const config = loadConfig({ ...ALL, [missing]: '' });
      assert.equal(config.microsoftTeams, null, missing);
      assert.deepEqual(config.microsoftTeamsMissing, [missing]);
    }
    const teams = loadConfig(ALL).microsoftTeams!;
    assert.equal(teams.endpoints.authorize, `https://login.microsoftonline.com/${ALL.MICROSOFT_TENANT_ID}/oauth2/v2.0/authorize`);
    assert.equal(teams.endpoints.graph, 'https://graph.microsoft.com/v1.0');
    assert.throws(() => loadConfig({ ...ALL, MICROSOFT_TENANT_ID: 'contoso.onmicrosoft.com' }), /MICROSOFT_TENANT_ID must be/);
    assert.throws(() => loadConfig({ ...ALL, MICROSOFT_OAUTH_CLIENT_ID: 'not-a-guid' }), /MICROSOFT_OAUTH_CLIENT_ID must be/);
    assert.throws(() => loadConfig({ ...ALL, MICROSOFT_OAUTH_CLIENT_SECRET: 'short' }), /MICROSOFT_OAUTH_CLIENT_SECRET must be/);
    assert.throws(() => loadConfig({ ...ALL, MICROSOFT_FAKE_BASE_URL: 'https://evil.example' }), /loopback/);
    try {
      loadConfig({ ...ALL, MICROSOFT_OAUTH_CLIENT_SECRET: 'bad secret value!' });
    } catch (error) {
      assert.ok(!(error as Error).message.includes('bad secret value'), 'never echoes a value');
    }
  });

  it('a recording\'s OneDrive file is found only when exactly one video file matches the title and the time', () => {
    const end = new Date('2026-12-01T15:00:00Z');
    const recording = { id: 'r', createdAt: new Date('2026-12-01T13:30:00Z'), endAt: end };
    const file = (name: string, minutesAfterEnd: number, video = true) => ({ id: name, name, createdAt: new Date(end.getTime() + minutesAfterEnd * MINUTE), video });
    assert.equal(matchRecordingFile([file('Clase 3 – Álgebra-20261201_083000-Grabación de la reunión.mp4', 4)], recording, 'Clase 3 – Álgebra')?.id, 'Clase 3 – Álgebra-20261201_083000-Grabación de la reunión.mp4');
    assert.equal(matchRecordingFile([file('Clase 3-x.mp4', 90)], recording, 'Clase 3'), null, 'too late');
    assert.equal(matchRecordingFile([file('Clase 4-x.mp4', 5)], recording, 'Clase 3'), null, 'another title');
    assert.equal(matchRecordingFile([file('Clase 3-a.mp4', 5), file('Clase 3-b.mp4', 6)], recording, 'Clase 3'), null, 'ambiguous');
    assert.equal(matchRecordingFile([file('Clase 3-notes.docx', 5, false)], recording, 'Clase 3'), null, 'not a video');
  });
});

describe('The ID token of a Microsoft account (AP-MEET-05, no database)', () => {
  const config = { clientId: randomUUID(), tenantId: randomUUID() };
  const now = new Date('2026-12-01T12:00:00Z');
  const oid = randomUUID();
  // What Microsoft sends without the `profile` scope.
  const minimal = { aud: config.clientId, iss: `https://login.microsoftonline.com/${config.tenantId}/v2.0`, tid: config.tenantId, exp: now.getTime() / 1000 + 3600, sub: 'pairwise', ver: '2.0' };
  const read = (claims: Record<string, unknown>) => readIdToken(`e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`, config, now);

  it('is accepted without oid, email, preferred_username or tid; the details it has are read', () => {
    assert.deepEqual(read(minimal), { tenantId: config.tenantId, objectId: null, email: null });
    assert.deepEqual(read({ ...minimal, tid: undefined }), { tenantId: config.tenantId, objectId: null, email: null });
    assert.deepEqual(read({ ...minimal, email: 'IT@academiapath.example' }), { tenantId: config.tenantId, objectId: null, email: 'it@academiapath.example' });
    assert.deepEqual(read({ ...minimal, oid, preferred_username: 'it@academiapath.example' }), { tenantId: config.tenantId, objectId: oid, email: 'it@academiapath.example' });
  });

  it('is still refused for another tenant, issuer or audience, when expired, and when it cannot be read', () => {
    const other = randomUUID();
    assert.equal(read({ ...minimal, tid: other, iss: `https://login.microsoftonline.com/${other}/v2.0` }), 'wrong_tenant');
    assert.equal(read({ ...minimal, tid: undefined, iss: `https://login.microsoftonline.com/${other}/v2.0` }), 'wrong_tenant');
    assert.equal(read({ ...minimal, tid: other }), 'issuer', 'tid and iss disagree');
    assert.equal(read({ ...minimal, tid: null }), 'issuer');
    for (const iss of [undefined, `https://evil.example/${config.tenantId}/v2.0`, `https://login.microsoftonline.com/${config.tenantId}/v2.0/x`]) assert.equal(read({ ...minimal, iss }), 'issuer');
    assert.equal(read({ ...minimal, aud: other }), 'audience');
    for (const exp of [undefined, now.getTime() / 1000]) assert.equal(read({ ...minimal, exp }), 'expired');
    assert.equal(readIdToken(null, config, now), 'missing');
    assert.equal(readIdToken('a.b.c', config, now), 'malformed');
  });
});

describe('Microsoft Teams and the live-class platform (AP-MEET-03)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let number = 100;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const setPlatform = (platform: string) => w.ok<{ platform: string }>('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform } });
  const teamsMeeting = (eventId: string) => w.ok<EventView>('instructor', 'POST', `/calendar/events/${eventId}/teams`, 200);
  const event = (who: Parameters<TeamsWorld['ok']>[0], id: string) => w.ok<EventView>(who, 'GET', `/calendar/events/${id}`, 200);
  const fakeMeeting = (joinUrl: string) => [...w.ms.meetings.values()].find((meeting) => meeting.joinWebUrl === joinUrl)!;

  before(async () => {
    w = await teamsWorld();
  });
  after(async () => {
    await w?.stop();
  });

  it('is inert without the Microsoft settings ("Not set up")', async () => {
    const plain: World = await createWorld();
    try {
      assert.equal((await plain.ok<{ status: string }>('admin', 'GET', '/integrations/microsoft-teams', 200)).status, 'not_configured');
      expectProblem(await plain.call('admin', 'POST', '/integrations/microsoft-teams/connect'), 409, 'TEAMS_NOT_CONFIGURED');
      const setting = await plain.ok<{ platform: string; choices: Array<{ platform: string; available: boolean }> }>('student', 'GET', '/integrations/live-class-platform', 200);
      assert.equal(setting.platform, 'google_meet', 'the default is today\'s behaviour');
      assert.deepEqual(setting.choices, [
        { platform: 'google_meet', available: false },
        { platform: 'microsoft_teams', available: false },
        { platform: 'zoom', available: true },
        { platform: 'other', available: true },
      ]);
      expectProblem(await plain.call('admin', 'PUT', '/integrations/live-class-platform', { payload: { platform: 'microsoft_teams' } }), 409, 'PLATFORM_NOT_CONNECTED');
    } finally {
      await plain.close();
    }
  });

  it('only administrators manage Teams and the platform (with CSRF); anyone signed in reads availability and the platform', async () => {
    for (const who of ['instructor', 'assistant', 'designer', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', '/integrations/microsoft-teams'), 403);
      expectStatus(await w.call(who, 'POST', '/integrations/microsoft-teams/connect'), 403);
      expectStatus(await w.call(who, 'DELETE', '/integrations/microsoft-teams'), 403);
      expectStatus(await w.call(who, 'PUT', '/integrations/live-class-platform', { payload: { platform: 'zoom' } }), 403);
      assert.equal((await w.ok<{ status: string }>(who, 'GET', '/integrations/microsoft-teams/availability', 200)).status, 'disconnected');
      assert.equal((await w.ok<{ platform: string }>(who, 'GET', '/integrations/live-class-platform', 200)).platform, 'google_meet');
    }
    expectStatus(await w.call(null, 'GET', '/integrations/live-class-platform'), 401);
    expectProblem(await w.call('admin', 'POST', '/integrations/microsoft-teams/connect', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await w.call('admin', 'PUT', '/integrations/live-class-platform', { payload: { platform: 'zoom' }, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('admin', 'PUT', '/integrations/live-class-platform', { payload: { platform: 'webex' } }), 400);
  });

  it('AP-OPS-09: on a custom domain, Teams and Google come back to that domain, and email links use it', async () => {
    const custom = 'https://lms.example.edu';
    const APP_ORIGINS = `${custom},${WEB_ORIGIN}`;
    const both = await teamsWorld({ env: { APP_ORIGINS } });
    try {
      const { token, csrfToken } = both.sessionOf('admin');
      for (const platform of ['microsoft-teams', 'google-meet'] as const) {
        const callback = `/api/v1/integrations/${platform}/callback`;
        const shown = await both.ok<{ redirectUris: string[] }>('admin', 'GET', `/integrations/${platform}`, 200);
        assert.deepEqual(shown.redirectUris, [`${custom}${callback}`, `${WEB_ORIGIN}${callback}`], 'the page lists both to register');
        const connect = (origin: string) =>
          both.app.inject({ method: 'POST', url: `/api/v1/integrations/${platform}/connect`, headers: { origin, 'x-csrf-token': csrfToken }, cookies: { [COOKIE]: token } });
        for (const origin of [custom, WEB_ORIGIN]) {
          const { authorizationUrl } = expectStatus(await connect(origin), 200) as { authorizationUrl: string };
          assert.equal(new URL(authorizationUrl).searchParams.get('redirect_uri'), `${origin}${callback}`);
        }
        expectProblem(await connect('https://other.example.edu'), 403, 'ORIGIN_NOT_ALLOWED');
      }
      assert.equal(webBase({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS }) }), custom);
    } finally {
      await both.stop();
    }
  });

  it('connecting asks for the code with PKCE (S256), the exact scopes and redirect URI on the configured tenant', async () => {
    const { authorizationUrl } = await w.ok<{ authorizationUrl: string }>('admin', 'POST', '/integrations/microsoft-teams/connect', 200);
    const url = new URL(authorizationUrl);
    assert.equal(url.pathname, `/${w.tenantId}/oauth2/v2.0/authorize`);
    assert.equal(url.searchParams.get('client_id'), w.clientId);
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('redirect_uri'), `${WEB_ORIGIN}/api/v1/integrations/microsoft-teams/callback`);
    assert.deepEqual(url.searchParams.get('scope')!.split(' '), ['openid', 'email', 'offline_access', 'User.Read', 'OnlineMeetings.ReadWrite', 'OnlineMeetingRecording.Read.All', 'Files.Read', 'Mail.Send']);
    const [state] = await raw<{ state_hash: string; code_verifier_enc: string }>('SELECT state_hash, code_verifier_enc FROM microsoft_oauth_states');
    assert.ok(state && !state.code_verifier_enc.includes(url.searchParams.get('state')!), 'only a hash of the state and a sealed verifier are stored');
  });

  it('refuses a missing meetings permission, another tenant, a denial, a reused or foreign state and a wrong PKCE verifier', async () => {
    w.ms.consent.grantedScopes = ['openid', 'email', 'offline_access', MS_SCOPES.user];
    assert.equal(await connectTeams(w), 'scopes_missing');
    w.ms.reset();
    w.ms.consent.tenantId = randomUUID();
    assert.equal(await connectTeams(w), 'wrong_tenant');
    w.ms.reset();
    const start = async () => (await w.ok<{ authorizationUrl: string }>('admin', 'POST', '/integrations/microsoft-teams/connect', 200)).authorizationUrl;
    assert.equal(teamsResult(await visitAs(w, 'admin', await w.ms.decide(await start(), 'deny'))), 'denied');
    const allowed = await w.ms.decide(await start(), 'allow');
    assert.equal(teamsResult(await visitAs(w, 'instructor', allowed)), 'invalid_state', 'another sign-in session');
    assert.equal(teamsResult(await visitAs(w, null, allowed)), 'signed_out');
    // A wrong verifier: the pending request's sealed verifier is swapped for another one's (the fake checks PKCE).
    const first = await start();
    const second = await start();
    const states = await raw<{ state_hash: string; code_verifier_enc: string }>('SELECT state_hash, code_verifier_enc FROM microsoft_oauth_states ORDER BY created_at');
    await raw('UPDATE microsoft_oauth_states SET code_verifier_enc = $1 WHERE state_hash = $2', [states.at(-1)!.code_verifier_enc, states.at(-2)!.state_hash]);
    assert.equal(teamsResult(await visitAs(w, 'admin', await w.ms.decide(first, 'allow'))), 'failed');
    void second;
    const reused = await w.ms.decide(await start(), 'allow');
    assert.equal(teamsResult(await visitAs(w, 'admin', reused)), 'connected');
    assert.equal(teamsResult(await visitAs(w, 'admin', reused)), 'invalid_state', 'single use');
    assert.equal((await raw('SELECT 1 FROM microsoft_teams_connection')).length, 1);
  });

  it('AP-MEET-05: who the account is comes from the ID token, or else from Graph /me; a failure names its step, never a token', async () => {
    const saved = async () => (await raw<{ account_email: string; account_object_id: string }>('SELECT account_email, account_object_id FROM microsoft_teams_connection'))[0]!;
    const steps = () => w.logs.map((line) => (JSON.parse(line) as { microsoftTeams?: { step: string; reason?: string; kind?: string } }).microsoftTeams).filter((entry) => entry !== undefined);
    const { email, oid } = w.ms.consent;
    // The token AcademiaPath gets has no object id: Graph gives it.
    let asked = w.ms.count('me');
    assert.equal(await connectTeams(w), 'connected');
    assert.equal(w.ms.count('me'), asked + 1);
    assert.deepEqual(await saved(), { account_email: email, account_object_id: oid });
    // No mailbox, so no address in the token either: the sign-in name.
    w.ms.consent.mailbox = false;
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await saved(), { account_email: email, account_object_id: oid });
    w.ms.reset();
    // A token with everything: Graph is not asked.
    w.ms.consent.grantedScopes = ['openid', 'profile', 'email', 'offline_access', ...Object.values(MS_SCOPES)];
    asked = w.ms.count('me');
    assert.equal(await connectTeams(w), 'connected');
    assert.equal(w.ms.count('me'), asked);
    assert.deepEqual(await saved(), { account_email: email, account_object_id: oid });

    // Each step that can fail, and that a failure changes nothing.
    w.ms.reset();
    w.logs.length = 0;
    w.ms.failNext('token', { status: 500 });
    assert.equal(await connectTeams(w), 'failed');
    w.ms.failNext('token', { status: 200, body: { token_type: 'Bearer', access_token: 'fake-access-token', refresh_token: 'fake-refresh-token', expires_in: 3600, scope: MS_SCOPES.meetings } });
    assert.equal(await connectTeams(w), 'failed');
    w.ms.consent.grantedScopes = ['openid', 'email', ...Object.values(MS_SCOPES)];
    assert.equal(await connectTeams(w), 'failed');
    w.ms.reset();
    for (const failure of [{ status: 503 }, { status: 200, body: { id: oid } }, 'hang'] as const) {
      w.ms.failNext('me', failure);
      assert.equal(await connectTeams(w), 'failed');
    }
    assert.deepEqual(steps().map(({ step, reason, kind }) => [step, reason ?? kind]), [
      ['exchange', 'rejected'],
      ['id_token', 'missing'],
      ['refresh_token', 'missing'],
      ['identity', 'rejected'],
      ['identity', 'malformed'],
      ['identity', 'timeout'],
    ]);
    const logs = w.logs.join('\n');
    for (const secret of [...w.ms.secrets, 'fake-access-token', 'fake-refresh-token', email]) assert.ok(!logs.includes(secret), 'no token or address is logged');
    assert.deepEqual(await saved(), { account_email: email, account_object_id: oid });
  });

  it('connected: shows the account (never a token), seals the refresh token and audits; the platform can then be Teams', async () => {
    const integration = await w.ok<{ status: string; accountEmail: string; recordings: boolean; tenantId: string }>('admin', 'GET', '/integrations/microsoft-teams', 200);
    assert.deepEqual([integration.status, integration.accountEmail, integration.recordings, integration.tenantId], ['connected', w.ms.consent.email, true, w.tenantId]);
    const [row] = await raw<Record<string, unknown>>('SELECT * FROM microsoft_teams_connection');
    for (const secret of w.ms.secrets) assert.ok(!JSON.stringify(row).includes(secret), 'no token in clear');
    const audits = await raw<{ metadata: unknown }>("SELECT metadata FROM audit_log WHERE action = 'microsoft_teams.connected'");
    assert.ok(audits.length >= 1 && !JSON.stringify(audits).includes('refresh'));
    const setting = await setPlatform('microsoft_teams');
    assert.equal(setting.platform, 'microsoft_teams');
    const changed = await raw<{ metadata: { before: unknown; after: unknown } }>("SELECT metadata FROM audit_log WHERE action = 'live_class.platform_changed'");
    assert.deepEqual([changed.at(-1)!.metadata.before, changed.at(-1)!.metadata.after], [{ platform: 'google_meet' }, { platform: 'microsoft_teams' }]);
  });

  it('a Teams class gets a Graph meeting with its title and times; changes follow, Graph failures change nothing, cancelling deletes it', async () => {
    number += 1;
    const created = await liveClass(w, { number, title: `Seminario ${number}` });
    assert.equal(created.session.platform, 'microsoft_teams');
    const withMeeting = await teamsMeeting(created.id);
    assert.equal(withMeeting.session.teamsMeeting, true);
    const meeting = fakeMeeting(withMeeting.session.joinUrl!);
    assert.deepEqual([meeting.subject, meeting.startDateTime, meeting.endDateTime], [`Seminario ${number}`, created.startsAt, created.endsAt]);
    assert.equal((await teamsMeeting(created.id)).session.joinUrl, meeting.joinWebUrl, 'asking again creates nothing');
    assert.equal(w.ms.count('meetings.create'), 1);
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${created.id}/meet`), 409, 'PLATFORM_MISMATCH');
    expectStatus(await w.call('student', 'POST', `/calendar/events/${created.id}/teams`), 403);
    expectStatus(await w.call('outsider', 'POST', `/calendar/events/${created.id}/teams`), 404);
    // Times and title follow.
    const later = (iso: string) => new Date(new Date(iso).getTime() + 30 * MINUTE).toISOString();
    const body = { title: `Seminario ${number} (moved)`, allDay: false, startsAt: later(created.startsAt), endsAt: later(created.endsAt), status: 'published' };
    await w.ok('instructor', 'PUT', `/calendar/events/${created.id}`, 200, { payload: body });
    assert.deepEqual([meeting.subject, meeting.startDateTime], [body.title, body.startsAt]);
    // Microsoft fails: nothing changes here.
    w.ms.failNext('meetings.update', { status: 503 });
    expectProblem(await w.call('instructor', 'PUT', `/calendar/events/${created.id}`, { payload: { ...body, title: 'Not saved' } }), 502, 'TEAMS_UNAVAILABLE');
    assert.equal((await event('instructor', created.id)).title, body.title);
    // Cancelled: deleted at Microsoft.
    await w.ok('instructor', 'POST', `/calendar/events/${created.id}/cancel`, 200);
    assert.equal(meeting.deleted, true);
    assert.equal(w.ms.count('meetings.delete'), 1);
  });

  it('refuses a manual link, other delivery modes and cancelled classes; deleting a hidden class deletes its meeting', async () => {
    number += 1;
    const manual = await liveClass(w, { number, joinUrl: 'https://teams.microsoft.com/l/meetup-join/manual' });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${manual.id}/teams`), 409, 'TEAMS_JOIN_LINK_EXISTS');
    number += 1;
    const presentation = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${w.courses.A.id}/calendar/events`, 201, {
      payload: { title: 'Presentación', allDay: false, startsAt: new Date(w.clock.now().getTime() + 60 * MINUTE).toISOString(), endsAt: new Date(w.clock.now().getTime() + 120 * MINUTE).toISOString(), status: 'published', session: { number, deliveryMode: 'presentation' } },
    });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${presentation.id}/teams`), 422, 'TEAMS_SESSION_REQUIRED');
    number += 1;
    const hidden = await liveClass(w, { number, status: 'hidden' });
    const meeting = fakeMeeting((await teamsMeeting(hidden.id)).session.joinUrl!);
    await w.ok('instructor', 'DELETE', `/calendar/events/${hidden.id}`, 204);
    assert.equal(meeting.deleted, true);
  });

  it('recordings: looked for whoever opens the class, opened through a short-lived link, never streamed; unresolved ones go back with a notice', async () => {
    number += 1;
    const created = await liveClass(w, { number, title: `Taller ${number}`, startsInMinutes: 10, minutes: 60 });
    const meeting = fakeMeeting((await teamsMeeting(created.id)).session.joinUrl!);
    const end = new Date(created.endsAt);
    const redirecting = w.ms.addRecording(meeting.id, { createdAt: new Date(end.getTime() - 50 * MINUTE), endAt: end, content: 'redirect' });
    const viaFile = w.ms.addRecording(meeting.id, { createdAt: new Date(end.getTime() - 20 * MINUTE), endAt: end, content: 'bytes', file: { name: `Taller ${number}-20261201_1500-Meeting Recording.mp4`, createdAt: new Date(end.getTime() + 5 * MINUTE) } });
    const unresolved = w.ms.addRecording(meeting.id, { createdAt: new Date(end.getTime() - 10 * MINUTE), endAt: new Date(end.getTime() + 3 * 60 * MINUTE), content: 'bytes' });
    w.clock.set(new Date(end.getTime() + 10 * MINUTE));
    // AP-REBUILD-01: a student opening the class after it ended is enough; Graph is asked once per 10 minutes, whoever opens it.
    const before = w.ms.count('recordings.list');
    assert.equal((await event('student', created.id)).session.recordings.length, 3);
    assert.equal((await event('classmate', created.id)).session.recordings.length, 3);
    const staff = await event('instructor', created.id);
    assert.equal(w.ms.count('recordings.list'), before + 1);
    assert.equal(staff.session.recordings.length, 3);
    assert.ok(staff.session.recordings.every((recording) => recording.host === 'teams.microsoft.com' && recording.url === `/api/v1/calendar/events/${created.id}/recordings/${recording.id}/open`));
    const notified = await raw("SELECT 1 FROM notifications WHERE type = 'recording_available' AND user_id = $1", [w.userId('student')]);
    assert.ok(notified.length >= 3, 'students are told as for any new recording');
    const ids = await raw<{ id: string; teams_recording_id: string }>('SELECT id, teams_recording_id FROM session_recordings WHERE event_id = $1 ORDER BY position', [created.id]);
    const rowOf = (graphId: string) => ids.find((row) => row.teams_recording_id === graphId)!.id;
    const open = (who: Parameters<TeamsWorld['call']>[0], graphId: string) => visitAs(w, who, `/api/v1/calendar/events/${created.id}/recordings/${rowOf(graphId)}/open`);
    // Redirecting content, then a OneDrive file: both resolve to a pre-authenticated address, with no body.
    const direct = await open('student', redirecting);
    assert.equal(direct.statusCode, 302);
    assert.match(String(direct.headers.location), new RegExp(`^${MEDIA_ORIGIN}/recordings/`));
    assert.equal(direct.headers['cache-control'], 'no-store');
    assert.equal(direct.body, '');
    const drive = await open('student', viaFile);
    assert.equal(drive.statusCode, 302);
    assert.match(String(drive.headers.location), new RegExp(`^${MEDIA_ORIGIN}/drive/`));
    assert.ok(drive.rawPayload.length < 200, 'no video passed through the API');
    // Not resolvable: back to the course's recordings with a notice.
    const failed = await open('student', unresolved);
    assert.equal(failed.headers.location, `/courses/${w.courses.A.id}/recordings?recording=unavailable`);
    // Course members only.
    for (const who of ['outsider', 'studentB'] as const) expectStatus(await open(who, redirecting), 404);
    // Staff paste a share link instead; leaving the link as shown keeps it opening through AcademiaPath.
    const shown = `/api/v1/calendar/events/${created.id}/recordings/${rowOf(redirecting)}/open`;
    await w.ok('instructor', 'PUT', `/calendar/events/${created.id}/recordings/${rowOf(redirecting)}`, 200, { payload: { title: 'Renamed', url: shown } });
    assert.equal((await open('student', redirecting)).statusCode, 302);
    const share = 'https://contoso-my.sharepoint.example/:v:/g/personal/share-link';
    const replaced = await w.ok<{ url: string; host: string }>('instructor', 'PUT', `/calendar/events/${created.id}/recordings/${rowOf(unresolved)}`, 200, { payload: { title: 'Grabación', url: share } });
    assert.deepEqual([replaced.url, replaced.host], [share, 'contoso-my.sharepoint.example']);
    assert.equal((await open('student', unresolved)).headers.location, share);
    // "Check for recordings now" adds new ones without waiting.
    w.ms.addRecording(meeting.id, { createdAt: new Date(end.getTime() - 5 * MINUTE), endAt: end, content: 'redirect' });
    const check = await w.ok<{ result: string; imported: number }>('instructor', 'POST', `/calendar/events/${created.id}/recordings/check`, 200);
    assert.deepEqual([check.result, check.imported], ['checked', 1]);
    expectStatus(await w.call('student', 'POST', `/calendar/events/${created.id}/recordings/check`), 403);
  });

  it('refreshes an expired access token once, keeps the rotated refresh token, and marks a revoked grant "reconnect needed"', async () => {
    const [before] = await raw<{ refresh_token_enc: string }>('SELECT refresh_token_enc FROM microsoft_teams_connection');
    w.ms.expireAccessTokens();
    number += 1;
    const created = await liveClass(w, { number });
    const refreshes = w.ms.count('refresh');
    await teamsMeeting(created.id);
    assert.equal(w.ms.count('refresh'), refreshes + 1);
    const [afterRefresh] = await raw<{ refresh_token_enc: string }>('SELECT refresh_token_enc FROM microsoft_teams_connection');
    assert.notEqual(afterRefresh!.refresh_token_enc, before!.refresh_token_enc, 'the rotated refresh token is kept');
    w.ms.revokeAll();
    number += 1;
    const next = await liveClass(w, { number });
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${next.id}/teams`), 409, 'TEAMS_RECONNECT_NEEDED');
    assert.equal((await w.ok<{ status: string }>('admin', 'GET', '/integrations/microsoft-teams', 200)).status, 'reconnect_needed');
    assert.equal(await connectTeams(w), 'connected');
  });

  it('switching platforms keeps existing classes working; disconnecting keeps classes changeable here', async () => {
    assert.equal(await connectGoogle(w), 'connected');
    await setPlatform('google_meet');
    number += 1;
    const meetClass = await liveClass(w, { number });
    const withMeet = await w.ok<EventView>('instructor', 'POST', `/calendar/events/${meetClass.id}/meet`, 200);
    assert.deepEqual([withMeet.session.platform, withMeet.session.googleMeet], ['google_meet', true]);
    await setPlatform('microsoft_teams');
    number += 1;
    const teamsClass = await liveClass(w, { number });
    const withTeams = await teamsMeeting(teamsClass.id);
    await setPlatform('zoom');
    number += 1;
    expectProblem(await w.call('instructor', 'POST', `/courses/${w.courses.A.id}/calendar/events`, {
      payload: { title: 'Zoom', allDay: false, startsAt: new Date(w.clock.now().getTime() + 60 * MINUTE).toISOString(), endsAt: new Date(w.clock.now().getTime() + 120 * MINUTE).toISOString(), status: 'published', session: { number, deliveryMode: 'live_online', joinUrl: 'http://zoom.example/j/1' } },
    }), 422, 'SESSION_JOIN_URL_INVALID');
    const zoomClass = await liveClass(w, { number, joinUrl: 'https://zoom.example/j/123' });
    assert.deepEqual([zoomClass.session.platform, zoomClass.session.joinUrl], ['zoom', 'https://zoom.example/j/123']);
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${zoomClass.id}/teams`), 409, 'PLATFORM_MISMATCH');
    // The older classes still work: their links, the Meet (asked again, no mismatch), the Teams meeting following.
    assert.equal((await event('student', meetClass.id)).session.joinUrl, withMeet.session.joinUrl);
    assert.equal((await w.ok<EventView>('instructor', 'POST', `/calendar/events/${meetClass.id}/meet`, 200)).session.joinUrl, withMeet.session.joinUrl);
    const meeting = fakeMeeting(withTeams.session.joinUrl!);
    await w.ok('instructor', 'PUT', `/calendar/events/${teamsClass.id}`, 200, { payload: { title: 'Still Teams', allDay: false, startsAt: teamsClass.startsAt, endsAt: teamsClass.endsAt, status: 'published' } });
    assert.equal(meeting.subject, 'Still Teams');
    // Disconnected: the class still changes and cancels here; Microsoft is not called and the meeting stays.
    const { disconnected } = await w.ok<{ disconnected: boolean }>('admin', 'DELETE', '/integrations/microsoft-teams', 200);
    assert.equal(disconnected, true);
    assert.equal((await raw("SELECT 1 FROM audit_log WHERE action = 'microsoft_teams.disconnected'")).length, 1);
    const calls = w.ms.calls.length;
    await w.ok('instructor', 'POST', `/calendar/events/${teamsClass.id}/cancel`, 200);
    assert.equal(w.ms.calls.length, calls);
    assert.equal(meeting.deleted, false);
    expectProblem(await w.call('admin', 'PUT', '/integrations/live-class-platform', { payload: { platform: 'microsoft_teams' } }), 409, 'PLATFORM_NOT_CONNECTED');
    await setPlatform('google_meet');
  });

  it('never logs a token, code, client secret, verifier or Microsoft error text; the callback\'s code and state are redacted', async () => {
    const logs = w.logs.join('\n');
    for (const secret of w.ms.secrets) assert.ok(!logs.includes(secret), `a Microsoft secret was logged (${secret.slice(0, 8)}…)`);
    assert.ok(!logs.includes('secret detail') && !logs.includes('AADSTS'), 'no Microsoft error text');
    for (const line of w.logs.filter((entry) => entry.includes('microsoft-teams/callback'))) assert.doesNotMatch(line, /[?&](code|state)=(?!\[REDACTED\])/);
  });
});
