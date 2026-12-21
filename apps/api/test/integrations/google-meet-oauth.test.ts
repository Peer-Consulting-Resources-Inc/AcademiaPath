/**
 * AP-MEET-02: connecting the Google account for Google Meet (OAuth 2.0 authorization-code flow for web server
 * applications with PKCE), against the fake Google. Only an administrator can see, connect or disconnect it (the five
 * roles and anonymous callers are checked); the state is bound to the administrator's session, single use and expires
 * after 10 minutes; a code is only exchanged with the verifier of its own request; the refresh token is stored
 * encrypted (AES-256-GCM, MEET_TOKEN_KEY) and no token or code ever appears in a response, a log line or the audit log;
 * an expired access token is refreshed; a revoked grant means "reconnect needed"; disconnecting revokes the token at
 * Google and deletes it. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createSession } from '../../src/auth/sessions.js';
import { deriveTokenKey, openToken } from '../../src/integrations/google-meet/token-box.js';
import { COOKIE, expectProblem, expectStatus, PEOPLE, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { SCOPE_CREATED, SCOPE_GMAIL_SEND, SCOPE_SETTINGS } from '../helpers/fake-google.js';
import { assertNoSecrets, callbackResult, CLIENT_ID, connect, liveSession, meetWorld, newTokenKey, REDIRECT_URI, startConnect, visit, type MeetWorld } from '../helpers/google-meet.js';

const MINUTE = 60_000;
/** The five roles (one person each) and an anonymous caller. */
const CALLERS: Array<[string, Person | null]> = [
  ['administrator', 'admin'],
  ['design_team', 'designer'],
  ['instructor', 'instructor'],
  ['non_editing_instructor', 'assistant'],
  ['student', 'student'],
  ['anonymous', null],
];

describe('Google Meet connection (AP-MEET-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: MeetWorld;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const connection = async () => (await raw<Record<string, any>>('SELECT * FROM google_meet_connection'))[0] ?? null;
  const status = async () => expectStatus(await w.call('admin', 'GET', '/integrations/google-meet'), 200);
  const disconnect = async () => {
    if (await connection()) expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200);
  };

  before(async () => {
    w = await meetWorld();
  });
  after(async () => {
    await w?.stop();
  });
  let number = 0;
  /** A live session with a session number not used before in this file. */
  const nextSession = (options: Parameters<typeof liveSession>[1] = {}) => liveSession(w, { ...options, number: (number += 1) });
  beforeEach(async () => {
    await disconnect();
    await raw('DELETE FROM google_oauth_states');
    w.fake.reset();
  });

  it('only an administrator can see, connect or disconnect the account; every signed-in role can ask whether it is available', async () => {
    for (const [role, who] of CALLERS) {
      const read = await w.call(who, 'GET', '/integrations/google-meet');
      const start = await w.call(who, 'POST', '/integrations/google-meet/connect');
      const remove = await w.call(who, 'DELETE', '/integrations/google-meet');
      const available = await w.call(who, 'GET', '/integrations/google-meet/availability');
      if (who === null) {
        for (const res of [read, start, remove, available]) expectProblem(res, 401, 'UNAUTHENTICATED');
      } else if (role === 'administrator') {
        assert.equal(expectStatus(read, 200).status, 'disconnected');
        assert.match(expectStatus(start, 200).authorizationUrl, /^http:\/\/127\.0\.0\.1:\d+\/o\/oauth2\/v2\/auth\?/);
        assert.deepEqual(expectStatus(remove, 200), { revokedAtGoogle: false });
        assert.deepEqual(expectStatus(available, 200), { status: 'disconnected' });
      } else {
        for (const res of [read, start, remove]) expectProblem(res, 403, 'FORBIDDEN');
        assert.deepEqual(expectStatus(available, 200), { status: 'disconnected' }, `${role}: availability only, never the account`);
      }
    }
    // No role but the administrator ever reached Google.
    assert.equal(w.fake.count('token'), 0);
  });

  it('a non-administrator who follows the administrator\'s authorization gets nowhere, and Google is never asked for a token', async () => {
    const decided = await w.fake.decide(await startConnect(w), 'allow');
    for (const [role, who] of CALLERS.filter(([role]) => role !== 'administrator')) {
      const result = callbackResult(await visit(w, who, decided));
      assert.equal(result, who === null ? 'signed_out' : 'invalid_state', role);
    }
    assert.equal(w.fake.count('token'), 0);
    assert.equal(await connection(), null);
  });

  it('asks for the authorization code with PKCE (S256), offline access, forced consent, the exact redirect URI and only the Meet scopes (and gmail.send, AP-MAIL-01)', async () => {
    const first = new URL(await startConnect(w));
    const second = new URL(await startConnect(w));
    const q = first.searchParams;
    assert.equal(first.pathname, '/o/oauth2/v2/auth');
    assert.equal(q.get('response_type'), 'code');
    assert.equal(q.get('client_id'), CLIENT_ID);
    assert.equal(q.get('redirect_uri'), REDIRECT_URI);
    assert.deepEqual(q.get('scope')!.split(' ').sort(), ['email', 'openid', SCOPE_CREATED, SCOPE_SETTINGS, SCOPE_GMAIL_SEND].sort());
    assert.ok(!q.get('scope')!.includes('drive'), 'no Drive scope');
    assert.equal(q.get('access_type'), 'offline');
    assert.equal(q.get('prompt'), 'consent');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.match(q.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
    assert.match(q.get('state')!, /^[A-Za-z0-9_-]{43,}$/);
    assert.notEqual(q.get('state'), second.searchParams.get('state'));
    assert.notEqual(q.get('code_challenge'), second.searchParams.get('code_challenge'));
    // Nothing secret is stored in clear: the state only as a hash, the verifier encrypted.
    const states = await raw<{ state_hash: string; code_verifier_enc: string }>('SELECT state_hash, code_verifier_enc FROM google_oauth_states');
    assert.equal(states.length, 2);
    for (const row of states) {
      assert.ok(row.state_hash !== q.get('state') && row.state_hash !== second.searchParams.get('state'));
      assert.match(row.code_verifier_enc, /^v1\./);
    }
  });

  it('connects: shows the account and the time; the refresh token is stored encrypted and is unreadable without the key', async () => {
    assert.equal(await connect(w), 'connected');
    const shown = await status();
    assert.equal(shown.status, 'connected');
    assert.equal(shown.accountEmail, w.fake.consent.email);
    assert.equal(shown.connectedAt, w.clock.now().toISOString());
    assert.equal(shown.autoRecording, true);
    assert.equal(shown.accessType, 'TRUSTED');
    assert.deepEqual(shown.redirectUris, [REDIRECT_URI]);
    assert.deepEqual(expectStatus(await w.call('student', 'GET', '/integrations/google-meet/availability'), 200), { status: 'connected' });

    const [refreshToken] = w.fake.activeRefreshTokens();
    assert.ok(refreshToken);
    const row = await connection();
    assert.ok(row);
    assert.equal(row.account_email, w.fake.consent.email);
    assert.equal(row.account_subject, w.fake.consent.sub);
    assert.deepEqual([...row.scopes].sort(), ['email', 'openid', SCOPE_CREATED, SCOPE_SETTINGS, SCOPE_GMAIL_SEND].sort());
    assert.ok(!JSON.stringify(row).includes(refreshToken), 'no token in clear in the row');
    assert.equal(openToken(deriveTokenKey(w.tokenKey), 'refresh_token', row.refresh_token_enc), refreshToken);
    assert.throws(() => openToken(deriveTokenKey(newTokenKey()), 'refresh_token', row.refresh_token_enc), 'another key cannot read it');
    assert.throws(() => openToken(deriveTokenKey(w.tokenKey), 'access_token', row.refresh_token_enc), 'bound to its purpose');
    // The authorization request is spent.
    assert.deepEqual(await raw('SELECT * FROM google_oauth_states'), []);

    const [audit] = await raw<{ actor_user_id: string; metadata: { after: Record<string, unknown> } }>("SELECT actor_user_id, metadata FROM audit_log WHERE action = 'google_meet.connected'");
    assert.equal(audit!.actor_user_id, w.userId('admin'));
    assert.equal(audit!.metadata.after.accountEmail, w.fake.consent.email);
  });

  it('refuses an unknown, tampered, foreign-session, expired or reused state without asking Google for a token', async () => {
    const decided = await w.fake.decide(await startConnect(w), 'allow');
    const withState = (state: string | null) => {
      const url = new URL(decided);
      if (state === null) url.searchParams.delete('state');
      else url.searchParams.set('state', state);
      return url;
    };
    const state = decided.searchParams.get('state')!;
    const tampered = `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`;
    assert.equal(callbackResult(await visit(w, 'admin', withState(tampered))), 'invalid_state');
    assert.equal(callbackResult(await visit(w, 'admin', withState(null))), 'invalid_state');
    // The same administrator in another browser session.
    const other = await createSession(w.database.db, w.userId('admin'), 3600);
    const foreign = await w.app.inject({ method: 'GET', url: `${decided.pathname}${decided.search}`, cookies: { [COOKIE]: other.token } });
    assert.equal(callbackResult(foreign), 'invalid_state');
    assert.equal(w.fake.count('token'), 0, 'Google was never asked');

    // Expired: 10 minutes is the limit.
    const late = await w.fake.decide(await startConnect(w), 'allow');
    w.clock.advance(10 * MINUTE + 1000);
    assert.equal(callbackResult(await visit(w, 'admin', late)), 'expired');
    assert.equal(w.fake.count('token'), 0);

    // Reused: the first visit connects, the same URL again is refused (the state is spent).
    const once = await w.fake.decide(await startConnect(w), 'allow');
    assert.equal(callbackResult(await visit(w, 'admin', once)), 'connected');
    assert.equal(callbackResult(await visit(w, 'admin', once)), 'invalid_state');
    assert.equal(w.fake.count('token'), 1);
  });

  it('a replayed authorization code is refused by Google and changes nothing', async () => {
    const first = await w.fake.decide(await startConnect(w), 'allow');
    assert.equal(callbackResult(await visit(w, 'admin', first)), 'connected');
    const connectedAt = (await connection())!.connected_at;
    // A fresh state with the already used code.
    const second = await w.fake.decide(await startConnect(w), 'allow');
    second.searchParams.set('code', first.searchParams.get('code')!);
    w.clock.advance(MINUTE);
    assert.equal(callbackResult(await visit(w, 'admin', second)), 'failed');
    assert.equal(w.fake.count('token'), 2);
    assert.deepEqual((await connection())!.connected_at, connectedAt, 'the existing connection is kept');
  });

  it('PKCE: a code is only exchanged with the verifier of its own authorization request', async () => {
    const a = await w.fake.decide(await startConnect(w), 'allow');
    const b = await w.fake.decide(await startConnect(w), 'allow');
    // Code from request A delivered with the state (and so the verifier) of request B.
    const swapped = new URL(b);
    swapped.searchParams.set('code', a.searchParams.get('code')!);
    assert.equal(callbackResult(await visit(w, 'admin', swapped)), 'failed');
    assert.equal(await connection(), null);
  });

  it('Deny on the consent page, a scope left unticked and an account that is not an administrator any more', async () => {
    const denied = await w.fake.decide(await startConnect(w), 'deny');
    assert.equal(callbackResult(await visit(w, 'admin', denied)), 'denied');
    assert.equal(w.fake.count('token'), 0);

    // Without the scope that creates meetings nothing is kept, and the grant is revoked at Google.
    w.fake.consent.grantedScopes = ['openid', 'email', SCOPE_SETTINGS];
    assert.equal(await connect(w), 'scopes_missing');
    assert.equal(await connection(), null);
    assert.deepEqual(w.fake.activeRefreshTokens(), []);

    // Without the settings scope: connected, but meetings are not recorded automatically.
    w.fake.consent.grantedScopes = ['openid', 'email', SCOPE_CREATED];
    assert.equal(await connect(w), 'connected');
    assert.equal((await status()).autoRecording, false);
    await disconnect();
    w.fake.consent.grantedScopes = null;

    // Demoted between the start and the return.
    const decided = await w.fake.decide(await startConnect(w), 'allow');
    await raw("UPDATE users SET system_role = 'user' WHERE email = $1", [PEOPLE.admin]);
    try {
      assert.equal(callbackResult(await visit(w, 'admin', decided)), 'forbidden');
    } finally {
      await raw("UPDATE users SET system_role = 'administrator' WHERE email = $1", [PEOPLE.admin]);
    }
    assert.equal(await connection(), null);
  });

  it('an expired access token is refreshed before Google is called; one Google rejects is refreshed once and retried', async () => {
    assert.equal(await connect(w), 'connected');
    const meet = async (_label: number) => {
      const session = await nextSession();
      return expectStatus(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`), 200);
    };
    await meet(1);
    assert.equal(w.fake.count('refresh'), 0, 'the access token from the code exchange is still valid');
    w.clock.advance(61 * MINUTE);
    await meet(2);
    assert.equal(w.fake.count('refresh'), 1, 'refreshed because it expired');
    await meet(3);
    assert.equal(w.fake.count('refresh'), 1, 'the refreshed token is kept (encrypted) and reused');
    w.fake.expireAccessTokens();
    await meet(4);
    assert.equal(w.fake.count('refresh'), 2, 'refreshed once after Google answered 401');
    assert.equal(w.fake.count('spaces.create'), 5, '4 meetings + 1 rejected attempt');
    const row = await connection();
    assert.equal(openToken(deriveTokenKey(w.tokenKey), 'refresh_token', row!.refresh_token_enc), w.fake.activeRefreshTokens()[0]);
  });

  it('a revoked or invalid grant shows "reconnect needed" until an administrator connects again', async () => {
    assert.equal(await connect(w), 'connected');
    w.fake.revokeAll();
    w.clock.advance(61 * MINUTE);
    const session = await nextSession();
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`), 409, 'MEET_RECONNECT_NEEDED');
    const shown = await status();
    assert.equal(shown.status, 'reconnect_needed');
    assert.equal(shown.accountEmail, w.fake.consent.email, 'the account is still named');
    assert.deepEqual(expectStatus(await w.call('instructor', 'GET', '/integrations/google-meet/availability'), 200), { status: 'reconnect_needed' });
    // No further refresh attempts while it waits for an administrator.
    const refreshes = w.fake.count('refresh');
    expectProblem(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`), 409, 'MEET_RECONNECT_NEEDED');
    assert.equal(w.fake.count('refresh'), refreshes);
    assert.equal(await connect(w), 'connected');
    expectStatus(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`), 200);
  });

  it('disconnecting revokes the token at Google, deletes it and is audited; Google being down still deletes it', async () => {
    assert.equal(await connect(w), 'connected');
    const [token] = w.fake.activeRefreshTokens();
    assert.deepEqual(expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200), { revokedAtGoogle: true });
    assert.equal(w.fake.refreshTokenRevoked(token!), true);
    assert.equal(await connection(), null);
    assert.equal((await status()).status, 'disconnected');
    const [audit] = await raw<{ metadata: { before: Record<string, unknown>; after: Record<string, unknown> } }>("SELECT metadata FROM audit_log WHERE action = 'google_meet.disconnected' ORDER BY created_at DESC LIMIT 1");
    assert.equal(audit!.metadata.before.accountEmail, w.fake.consent.email);
    assert.equal(audit!.metadata.after.revokedAtGoogle, true);

    assert.equal(await connect(w), 'connected');
    w.fake.failNext('revoke', { status: 503 });
    assert.deepEqual(expectStatus(await w.call('admin', 'DELETE', '/integrations/google-meet'), 200), { revokedAtGoogle: false });
    assert.equal(await connection(), null);
    // Disconnecting needs the CSRF token.
    expectProblem(await w.call('admin', 'DELETE', '/integrations/google-meet', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await w.call('admin', 'POST', '/integrations/google-meet/connect', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
  });

  it('no token, code or verifier appears in any response, log line or audit record; the callback is logged with its query redacted', async () => {
    const bodies: string[] = [];
    const keep = <T extends { body: string; headers: Record<string, unknown> }>(res: T) => {
      bodies.push(res.body, JSON.stringify(res.headers));
      return res;
    };
    const authorizationUrl = keep(await w.call('admin', 'POST', '/integrations/google-meet/connect')).json().authorizationUrl as string;
    const decided = await w.fake.decide(authorizationUrl, 'allow');
    assert.equal(callbackResult(keep(await visit(w, 'admin', decided))), 'connected');
    keep(await w.call('admin', 'GET', '/integrations/google-meet'));
    w.clock.advance(61 * MINUTE); // forces a refresh
    const session = await nextSession({ startsInMinutes: -120, minutes: 60 });
    keep(await w.call('instructor', 'POST', `/calendar/events/${session.id}/meet`));
    const space = [...w.fake.spaces.keys()].at(-1)!;
    const conference = w.fake.addConference(space, { startTime: new Date(w.clock.now().getTime() - 110 * MINUTE), endTime: new Date(w.clock.now().getTime() - 65 * MINUTE) });
    w.fake.addRecording(conference, { state: 'FILE_GENERATED', startTime: new Date(w.clock.now().getTime() - 108 * MINUTE) });
    keep(await w.call('student', 'GET', `/calendar/events/${session.id}`));
    keep(await w.call('admin', 'DELETE', '/integrations/google-meet'));
    assert.ok(w.fake.count('refresh') >= 1 && w.fake.count('recordings.list') >= 1, 'the whole flow ran');

    assertNoSecrets(w.fake, bodies.join('\n'), 'a response');
    assertNoSecrets(w.fake, w.logs.join('\n'), 'the API log');
    assertNoSecrets(w.fake, JSON.stringify(await raw('SELECT * FROM audit_log')), 'the audit log');
    assert.ok(!w.logs.join('\n').includes(decided.searchParams.get('state')!), 'the state is not logged either');
    const callbackLines = w.logs.filter((line) => line.includes('/integrations/google-meet/callback'));
    assert.ok(callbackLines.length > 0);
    for (const line of callbackLines) assert.doesNotMatch(line, /[?&](code|state)=(?!\[REDACTED\])/, 'every code and state value is redacted');
    assert.ok(callbackLines.some((line) => line.includes('code=[REDACTED]') && line.includes('state=[REDACTED]')));
  });
});
