/**
 * AP-MEET-06: who skips the lobby and who can present in Teams meetings, "Apply to upcoming classes" and "Check
 * connection", against a fake Microsoft. Covers: permissions, CSRF and audit; the settings reach every new meeting (on the
 * institution's account and on a teacher's own one) and only the ones created after a change; applying updates the options
 * of the classes that have not started (never past, running or cancelled ones, nor their titles and times), a few per
 * request, and says which failed and why; the check (working, refused, not answering) creates no meeting. Skipped unless
 * TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectProblem, expectStatus, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { connectTeams, liveClass, teamsWorld, visitAs, type TeamsWorld } from '../helpers/microsoft-teams.js';

const DAY = 24 * 60;
const SETTINGS = '/integrations/microsoft-teams/meeting-options';
type Options = { lobbyBypass: string; presenters: string; recordAutomatically: boolean };
const DEFAULTS: Options = { lobbyBypass: 'everyone', presenters: 'organizer', recordAutomatically: true };
type Applied = { updated: number; failed: Array<{ eventId: string; title: string; startsAt: string; timeZone: string; course: { id: string; code: string; title: string }; reason: string }>; next: string | null };
type EventView = { id: string; title: string; startsAt: string; endsAt: string; session: { joinUrl: string } };

describe('Teams lobby, presenters and connection check (AP-MEET-06)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: TeamsWorld;
  let number = 0;
  const shared = { email: 'teams.shared@academiapath.example', oid: randomUUID() };
  const teacher = { email: 'teacher.teams@academiapath.example', oid: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const audits = (action: string) => raw<{ actor_user_id: string; metadata: { before: unknown; after: unknown } }>('SELECT actor_user_id, metadata FROM audit_log WHERE action = $1 ORDER BY created_at', [action]);
  const status = async () => (await w.ok<{ status: string }>('admin', 'GET', '/integrations/microsoft-teams', 200)).status;
  const current = async () => (await w.ok<{ meetingOptions: Options }>('admin', 'GET', '/integrations/microsoft-teams', 200)).meetingOptions;
  const save = (options: Partial<Options>) => w.ok<Options>('admin', 'PUT', SETTINGS, 200, { payload: { ...DEFAULTS, ...options } });
  const check = () => w.ok<{ result: string }>('admin', 'POST', '/integrations/microsoft-teams/check', 200);
  const fakeOf = (view: EventView) => [...w.ms.meetings.values()].find((meeting) => meeting.joinWebUrl === view.session.joinUrl)!;
  const optionsOf = (view: EventView) => [fakeOf(view).lobbyScope, fakeOf(view).allowedPresenters, ...(fakeOf(view).recordAutomatically ? [] : ['no recording'])];
  /** A live class with its Teams meeting, created by `who`. */
  const teamsClass = async (startsInMinutes: number, who: Person = 'admin', title?: string) => {
    number += 1;
    const created = await liveClass(w, { number, startsInMinutes, minutes: 60, ...(title ? { title } : {}) });
    return w.ok<EventView>(who, 'POST', `/calendar/events/${created.id}/teams`, 200);
  };
  /** The whole "Apply to upcoming classes", as the page does it: request after request until none are left. */
  const apply = async () => {
    const all: Applied & { requests: number } = { updated: 0, failed: [], next: null, requests: 0 };
    do {
      const part: Applied = await w.ok<Applied>('admin', 'POST', `${SETTINGS}/apply`, 200, { payload: all.next ? { after: all.next } : {} });
      all.updated += part.updated;
      all.failed.push(...part.failed);
      all.next = part.next;
      all.requests += 1;
    } while (all.next);
    return all;
  };
  /** Leaves the earlier tests' meetings out, as when their classes were cancelled. */
  const setAside = () => raw('UPDATE calendar_event_teams_meetings SET cancelled_at = now() WHERE cancelled_at IS NULL');

  before(async () => {
    w = await teamsWorld();
    Object.assign(w.ms.consent, shared);
    assert.equal(await connectTeams(w), 'connected');
    await w.ok('admin', 'PUT', '/integrations/live-class-platform', 200, { payload: { platform: 'microsoft_teams' } });
  });
  after(async () => {
    await w?.stop();
  });

  it('administrators only, with CSRF; other values are refused; without the Microsoft settings nothing can be set or called', async () => {
    const requests = [
      ['PUT', SETTINGS, { lobbyBypass: 'organizer', presenters: 'everyone', recordAutomatically: false }],
      ['POST', `${SETTINGS}/apply`, {}],
      ['POST', '/integrations/microsoft-teams/check', undefined],
    ] as const;
    const calls = w.ms.calls.length;
    for (const [method, path, payload] of requests) {
      for (const who of ['instructor', 'assistant', 'designer', 'student'] as const) expectStatus(await w.call(who, method, path, { payload }), 403);
      expectStatus(await w.call(null, method, path, { payload }), 401);
      expectProblem(await w.call('admin', method, path, { payload, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    }
    for (const payload of [{ ...DEFAULTS, lobbyBypass: 'invited' }, { ...DEFAULTS, presenters: 'organization' }, { ...DEFAULTS, recordAutomatically: 'yes' }, { lobbyBypass: 'everyone', presenters: 'organizer' }]) {
      expectStatus(await w.call('admin', 'PUT', SETTINGS, { payload }), 400);
    }
    expectStatus(await w.call('admin', 'POST', `${SETTINGS}/apply`, { payload: { after: 'x' } }), 400);
    assert.equal(w.ms.calls.length, calls, 'Microsoft was not called');
    assert.deepEqual(await current(), DEFAULTS);
    const plain: World = await createWorld();
    try {
      for (const [method, path, payload] of requests) expectProblem(await plain.call('admin', method, path, { payload }), 409, 'TEAMS_NOT_CONFIGURED');
    } finally {
      await plain.close();
    }
  });

  it('new meetings get the settings of that moment, on the shared account and on a teacher\'s own; saving alone changes no meeting', async () => {
    const first = await teamsClass(DAY);
    assert.deepEqual(optionsOf(first), ['everyone', 'organizer'], 'by default everyone skips the lobby, only the organizer presents and it records by itself');

    const wide: Options = { lobbyBypass: 'organization', presenters: 'everyone', recordAutomatically: true };
    assert.deepEqual(await save(wide), wide);
    assert.deepEqual(await current(), wide);
    await save({ lobbyBypass: 'organization', presenters: 'everyone' });
    const changed = await audits('microsoft_teams.meeting_options_changed');
    assert.deepEqual(changed.map((row) => [row.actor_user_id, row.metadata.before, row.metadata.after]), [
      [w.userId('admin'), DEFAULTS, wide],
    ], 'audited once: saving the same again changes nothing');
    assert.equal((await w.ok<{ platform: string }>('admin', 'GET', '/integrations/live-class-platform', 200)).platform, 'microsoft_teams', 'the platform stays');

    Object.assign(w.ms.consent, teacher);
    const { authorizationUrl } = await w.ok<{ authorizationUrl: string }>('instructor', 'POST', '/me/meeting-account/connect', 200);
    expectStatus(await visitAs(w, 'instructor', await w.ms.decide(authorizationUrl)), 302);
    const own = await teamsClass(DAY, 'instructor');
    const onShared = await teamsClass(DAY);
    assert.deepEqual([fakeOf(own).owner, ...optionsOf(own)], [teacher.oid, 'organization', 'everyone']);
    assert.deepEqual([fakeOf(onShared).owner, ...optionsOf(onShared)], [shared.oid, 'organization', 'everyone']);
    assert.deepEqual(optionsOf(first), ['everyone', 'organizer'], 'the class that existed keeps its options');

    // A class that changes sends its title and times only: its options stay (also when changed by hand in Teams).
    await w.ok('admin', 'PUT', `/calendar/events/${first.id}`, 200, { payload: { title: 'Otro título', allDay: false, startsAt: first.startsAt, endsAt: first.endsAt, status: 'published' } });
    assert.equal(fakeOf(first).subject, 'Otro título');
    assert.deepEqual(w.ms.updates.at(-1), { id: fakeOf(first).id, fields: ['endDateTime', 'startDateTime', 'subject'] });
    assert.deepEqual(optionsOf(first), ['everyone', 'organizer']);
  });

  it('apply updates the options of the classes that have not started, on the account that hosts each; past, running and cancelled ones are never touched', async () => {
    await setAside();
    await save({ lobbyBypass: 'organization', presenters: 'everyone' });
    const past = await teamsClass(-3 * 60);
    const running = await teamsClass(-10);
    const cancelled = await teamsClass(DAY);
    await w.ok('admin', 'POST', `/calendar/events/${cancelled.id}/cancel`, 200);
    const upcoming = [await teamsClass(1), await teamsClass(DAY), await teamsClass(DAY, 'instructor')];
    number += 1;
    await liveClass(w, { number, startsInMinutes: DAY, joinUrl: 'https://teams.microsoft.com/l/meetup-join/pasted-by-hand' });
    await save({ lobbyBypass: 'everyone', presenters: 'organizer' });
    const before = [past, running, ...upcoming].map((view) => ({ ...fakeOf(view) }));
    w.ms.updates.length = 0;

    assert.deepEqual(await apply(), { updated: 3, failed: [], next: null, requests: 1 });
    assert.deepEqual(w.ms.updates.map((update) => update.id).sort(), upcoming.map((view) => fakeOf(view).id).sort());
    for (const update of w.ms.updates) assert.deepEqual(update.fields, ['allowedPresenters', 'lobbyBypassSettings', 'recordAutomatically'], 'only the options are sent');
    for (const [index, view] of [past, running].entries()) assert.deepEqual(fakeOf(view), before[index]);
    for (const [index, view] of upcoming.entries()) assert.deepEqual(fakeOf(view), { ...before[index + 2]!, lobbyScope: 'everyone', allowedPresenters: 'organizer' });
    const [audit] = await audits('microsoft_teams.meeting_options_applied');
    assert.deepEqual([audit!.actor_user_id, audit!.metadata.after], [w.userId('admin'), { ...DEFAULTS, updated: 3, failed: 0 }]);
  });

  it('AP-REBUILD-01 recording automatically: off for new meetings and, once applied, for the upcoming ones; on again the same way', async () => {
    await setAside();
    const before = await teamsClass(DAY);
    assert.equal(fakeOf(before).recordAutomatically, true);
    await save({ recordAutomatically: false });
    const [shownOnShared, own] = [await teamsClass(DAY), await teamsClass(DAY, 'instructor')];
    assert.deepEqual([shownOnShared, own, before].map((view) => fakeOf(view).recordAutomatically), [false, false, true]);
    assert.equal((await apply()).updated, 3);
    assert.equal(fakeOf(before).recordAutomatically, false);
    await save({});
    assert.equal((await apply()).updated, 3);
    assert.deepEqual([shownOnShared, own, before].map((view) => fakeOf(view).recordAutomatically), [true, true, true]);
    assert.deepEqual((await audits('microsoft_teams.meeting_options_changed')).slice(-2).map((row) => row.metadata.after), [{ ...DEFAULTS, recordAutomatically: false }, DEFAULTS]);
  });

  it('reports each class that could not be updated, and why, and still updates the others', async () => {
    await setAside();
    const gone = await teamsClass(DAY, 'admin', 'Clase borrada en Teams');
    const good = await teamsClass(DAY, 'admin', 'Clase que sí');
    const own = await teamsClass(DAY, 'instructor', 'Clase en cuenta propia');
    fakeOf(gone).deleted = true;
    await save({ lobbyBypass: 'organizer', presenters: 'everyone' });
    const expected = (view: EventView, reason: string) => ({ eventId: view.id, title: view.title, startsAt: new Date(view.startsAt).toISOString(), timeZone: 'America/Lima', course: { id: w.courses.A.id, code: 'AUTHZ-A', title: 'Authorization' }, reason });
    const byTitle = (report: Applied) => [...report.failed].sort((a, b) => a.title.localeCompare(b.title));
    const first = await apply();
    assert.equal(first.updated, 2);
    assert.deepEqual(first.failed, [expected(gone, 'not_found')]);
    assert.deepEqual([optionsOf(good), optionsOf(own)], [['organizer', 'everyone'], ['organizer', 'everyone']]);

    // Microsoft failing for one meeting, then not answering for one.
    fakeOf(gone).deleted = false;
    for (const how of [{ status: 503 }, 'hang'] as const) {
      w.ms.failNext('meetings.update', how);
      const report = await apply();
      assert.deepEqual([report.updated, report.failed.map((item) => item.reason)], [2, ['unavailable']]);
    }

    // The teacher's own account: refused, then disconnected (its class is link-only). The shared one keeps working.
    await raw("UPDATE personal_meeting_accounts SET status = 'reconnect_needed', access_token_enc = NULL, access_token_expires_at = NULL");
    assert.deepEqual(byTitle(await apply()), [expected(own, 'reconnect_needed')]);
    await w.ok('instructor', 'DELETE', '/me/meeting-account/microsoft_teams', 200);
    assert.deepEqual(byTitle(await apply()), [expected(own, 'account_disconnected')]);

    // The shared account's grant revoked and its last access token expired: its classes fail, with one question to Microsoft and no update.
    w.clock.advance(61 * 60_000);
    w.ms.revokeAll();
    const [refreshes, updates] = [w.ms.count('refresh'), w.ms.count('meetings.update')];
    const none = await apply();
    assert.deepEqual([none.updated, byTitle(none).map((item) => [item.title, item.reason])], [0, [['Clase borrada en Teams', 'reconnect_needed'], ['Clase en cuenta propia', 'account_disconnected'], ['Clase que sí', 'reconnect_needed']]]);
    assert.deepEqual([w.ms.count('refresh'), w.ms.count('meetings.update')], [refreshes + 1, updates]);
    assert.equal(await status(), 'reconnect_needed');
    Object.assign(w.ms.consent, shared);
    assert.equal(await connectTeams(w), 'connected');
    assert.equal((await apply()).updated, 2, 'connected again: the same meetings can be updated');
    assert.deepEqual(await current(), { lobbyBypass: 'organizer', presenters: 'everyone', recordAutomatically: true }, 'connecting again keeps the settings');
  });

  it('many classes are applied over several requests, each class once', async () => {
    await setAside();
    const views: EventView[] = [];
    for (let index = 0; index < 25; index += 1) views.push(await teamsClass(DAY + index * 60));
    await save({ lobbyBypass: 'everyone', presenters: 'organizer' });
    w.ms.updates.length = 0;
    const report = await apply();
    assert.deepEqual([report.updated, report.failed, report.requests], [25, [], 3]);
    assert.deepEqual(w.ms.updates.map((update) => update.id).sort(), views.map((view) => fakeOf(view).id).sort());
    assert.ok(views.every((view) => optionsOf(view).join() === 'everyone,organizer'));
  });

  it('check connection: working, without creating a meeting; no answer changes nothing; a refused token means "reconnect needed"', async () => {
    const [created, me] = [w.ms.count('meetings.create'), w.ms.count('me')];
    assert.deepEqual(await check(), { result: 'working' });
    assert.deepEqual([w.ms.count('meetings.create'), w.ms.count('me')], [created, me + 1]);
    assert.equal(await status(), 'connected');

    for (const how of [{ status: 503 }, 'hang'] as const) {
      w.ms.failNext('me', how);
      expectProblem(await w.call('admin', 'POST', '/integrations/microsoft-teams/check'), 502, 'TEAMS_UNAVAILABLE');
      w.ms.failNext('refresh', how);
      expectProblem(await w.call('admin', 'POST', '/integrations/microsoft-teams/check'), 502, 'TEAMS_UNAVAILABLE');
    }
    assert.equal(await status(), 'connected', 'Microsoft not answering says nothing about the connection');

    // Graph refuses the token.
    w.ms.failNext('me', { status: 401 });
    assert.deepEqual(await check(), { result: 'reconnect_needed' });
    assert.equal(await status(), 'reconnect_needed');
    const calls = w.ms.calls.length;
    assert.deepEqual(await check(), { result: 'reconnect_needed' });
    assert.equal(w.ms.calls.length, calls, 'nothing is asked again until an administrator connects');
    assert.equal(await connectTeams(w), 'connected');
    assert.deepEqual(await check(), { result: 'working' });

    // The grant was revoked: noticed although the stored access token has not expired.
    w.ms.revokeAll();
    assert.equal(await status(), 'connected');
    assert.deepEqual(await check(), { result: 'reconnect_needed' });
    assert.equal(await status(), 'reconnect_needed');
    await w.ok('admin', 'DELETE', '/integrations/microsoft-teams', 200);
    expectProblem(await w.call('admin', 'POST', '/integrations/microsoft-teams/check'), 409, 'TEAMS_NOT_CONNECTED');
  });

  it('logs no token and no Microsoft error text', () => {
    const logs = w.logs.join('\n');
    for (const secret of w.ms.secrets) assert.ok(!logs.includes(secret), 'a Microsoft secret was logged');
    assert.ok(!logs.includes('secret detail') && !logs.includes('AADSTS'));
  });
});
