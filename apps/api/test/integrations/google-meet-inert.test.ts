/**
 * AP-MEET-02: Google Meet is completely inert until GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
 * MEET_TOKEN_KEY are all set. Without them every new endpoint answers "not configured" (after the usual authorization),
 * Google is never called (a fake Google is listening and counts requests), and teaching sessions, manual classroom
 * links and class recordings work exactly as before. With only some of them set, the API says at startup which are
 * missing (names only) and stays inert. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectProblem, expectStatus, WEB_ORIGIN, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { startFakeGoogle, type FakeGoogle } from '../helpers/fake-google.js';
import { callbackResult, CLIENT_ID, newClientSecret, newTokenKey, REDIRECT_URI, visit } from '../helpers/google-meet.js';

const HOUR = 3_600_000;
const NOT_CONFIGURED = { status: 'not_configured', accountEmail: null, connectedAt: null, autoRecording: false, recordAutomatically: true, accessType: null, redirectUris: [REDIRECT_URI] };

describe('Google Meet without configuration (AP-MEET-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let fake: FakeGoogle;
  let w: World;
  let partial: World;
  const partialLogs: string[] = [];

  before(async () => {
    fake = await startFakeGoogle({ clientId: CLIENT_ID, clientSecret: newClientSecret(), redirectUris: [REDIRECT_URI] });
    // The fake Google address is set (as in the browser suite), the three settings are not.
    w = await createWorld({ env: { GOOGLE_FAKE_BASE_URL: fake.baseUrl } });
    // Two of the three: still not configured.
    partial = await createWorld({
      env: { GOOGLE_FAKE_BASE_URL: fake.baseUrl, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, MEET_TOKEN_KEY: newTokenKey() },
      logger: { level: 'info', stream: { write: (line: string) => void partialLogs.push(line) } },
    });
  });
  after(async () => {
    await w?.close();
    await partial?.close();
    await fake?.close();
  });

  for (const which of ['none of the settings', 'two of the three settings'] as const) {
    it(`with ${which}: every Google Meet endpoint says "not configured" and nothing else changes`, async () => {
      const world = which === 'none of the settings' ? w : partial;
      assert.deepEqual(expectStatus(await world.call('admin', 'GET', '/integrations/google-meet'), 200), NOT_CONFIGURED);
      for (const who of ['admin', 'designer', 'instructor', 'assistant', 'student'] as const) {
        assert.deepEqual(expectStatus(await world.call(who, 'GET', '/integrations/google-meet/availability'), 200), { status: 'not_configured' }, who);
      }
      expectProblem(await world.call('admin', 'POST', '/integrations/google-meet/connect'), 409, 'MEET_NOT_CONFIGURED');
      expectProblem(await world.call('admin', 'DELETE', '/integrations/google-meet'), 409, 'MEET_NOT_CONFIGURED');
      assert.equal(callbackResult(await visit(world, 'admin', `${REDIRECT_URI}?state=abc&code=def`)), 'not_configured');
      // Authorization still comes first.
      expectProblem(await world.call('student', 'POST', '/integrations/google-meet/connect'), 403, 'FORBIDDEN');

      // A live session with a manual link, exactly as before.
      const start = new Date(world.app.now().getTime() - 3 * HOUR);
      const event = await world.ok<{ id: string; session: Record<string, unknown> }>('instructor', 'POST', `/courses/${world.courses.A.id}/calendar/events`, 201, {
        payload: {
          title: 'Clase en vivo',
          allDay: false,
          startsAt: start.toISOString(),
          endsAt: new Date(start.getTime() + HOUR).toISOString(),
          status: 'published',
          session: { number: 7, deliveryMode: 'live_online', joinUrl: 'https://meet.google.com/abc-defg-hij' },
        },
      });
      assert.equal(event.session.joinUrl, 'https://meet.google.com/abc-defg-hij');
      assert.equal(event.session.googleMeet, false);
      expectProblem(await world.call('instructor', 'POST', `/calendar/events/${event.id}/meet`), 409, 'MEET_NOT_CONFIGURED');
      expectProblem(await world.call('instructor', 'POST', `/calendar/events/${event.id}/recordings/check`), 409, 'MEET_NOT_CONFIGURED');
      const recording = await world.ok('instructor', 'POST', `/calendar/events/${event.id}/recordings`, 201, { payload: { title: 'Grabación', url: 'https://drive.google.com/file/d/abc/view' } });
      for (const who of ['instructor', 'student'] as const) {
        const detail = await world.ok<{ session: { joinUrl: string; recordings: unknown[]; googleMeet: boolean } }>(who, 'GET', `/calendar/events/${event.id}`, 200);
        assert.equal(detail.session.joinUrl, 'https://meet.google.com/abc-defg-hij');
        assert.equal(detail.session.googleMeet, false);
        assert.deepEqual(detail.session.recordings, [recording]);
        assert.deepEqual((await world.ok<{ items: unknown[] }>(who, 'GET', `/calendar/events/${event.id}/recordings`, 200)).items, [recording]);
        assert.equal((await world.ok<{ items: unknown[] }>(who, 'GET', `/courses/${world.courses.A.id}/recordings`, 200)).items.length, 1);
      }
      assert.equal(fake.calls.length, 0, 'Google was never called');
      const tables = await world.database.pool.query('SELECT (SELECT count(*) FROM google_meet_connection) + (SELECT count(*) FROM google_oauth_states) + (SELECT count(*) FROM calendar_event_meet_spaces) AS n');
      assert.equal(Number(tables.rows[0].n), 0);
    });
  }

  it('says at startup which settings are missing (names only, never a value)', () => {
    const line = partialLogs.find((text) => text.includes('Google Meet is not configured'));
    assert.ok(line, 'a startup line about Google Meet');
    assert.ok(line.includes('GOOGLE_OAUTH_CLIENT_SECRET'));
    assert.ok(!line.includes('GOOGLE_OAUTH_CLIENT_ID') && !line.includes('MEET_TOKEN_KEY'), 'only the missing one is named');
    assert.ok(!partialLogs.join('\n').includes(CLIENT_ID), 'the client id value is not logged');
  });

  it('an account connected earlier stays unused while the settings are missing', async () => {
    await w.database.pool.query(
      `INSERT INTO google_meet_connection (id, account_email, account_subject, scopes, refresh_token_enc, status, connected_by_user_id, connected_at)
       VALUES (1, 'it.training@academiapath.example', '1', ARRAY['openid'], 'v1.x.y.z', 'connected', $1, now())`,
      [w.userId('admin')],
    );
    assert.deepEqual(expectStatus(await w.call('admin', 'GET', '/integrations/google-meet'), 200), NOT_CONFIGURED);
    assert.deepEqual(expectStatus(await w.call('instructor', 'GET', '/integrations/google-meet/availability'), 200), { status: 'not_configured' });
    assert.equal(fake.calls.length, 0);
    assert.equal(WEB_ORIGIN, new URL(REDIRECT_URI).origin);
  });
});
