/**
 * AP-MEET-02 Google Meet automation in the browser, run through e2e/run.sh against the production build and a FAKE
 * Google (apps/api/test/helpers/fake-google-server.ts on 127.0.0.1; no real Google endpoint is called). The
 * administrator connects the organizer account through the fake consent page with the keyboard; an instructor creates
 * a live online session with "Create Google Meet automatically" in an isolated course (ZZ-MEET-…); the instructor and
 * the student get the Meet link as the join button; once the session has ended (moved into the past in the run's
 * disposable database) and the fake reports a generated recording, the student finds it on the Class recordings page
 * (EN, then ES) and is notified; "Check for recordings now" imports a second one. When the server is not configured
 * (simulated by intercepting the API's answer), the page and the form say so. The account is disconnected at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE = process.env.E2E_FAKE_GOOGLE ?? 'http://127.0.0.1:4555';
const ACCOUNT = 'it.training@academiapath.example';
const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Live seminar ${TAG}`;
const MINUTE = 60_000;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let eventId = '';
let meetingUri = '';
let spaceName = '';

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}

/** SQL on the run's disposable database. */
async function sql(query: string, params: unknown[]) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(query, params)).rows;
  } finally {
    await client.end();
  }
}

/** Date and HH:MM of an instant in Lima (the form's default time zone). */
function lima(at: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/** The fake Google reports a finished conference in the session's space with one generated recording. */
async function conferenceWithRecording(startedMinutesAgo: number) {
  const start = new Date(Date.now() - startedMinutesAgo * MINUTE);
  const res = await fetch(`${FAKE}/__fake/conference`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spaceName, startTime: start.toISOString(), endTime: new Date(start.getTime() + 30 * MINUTE).toISOString(), recordings: [{ state: 'FILE_GENERATED', startTime: start.toISOString() }] }),
  });
  assert.equal(res.status, 200, await res.text());
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-MEET-${TAG}`, `Meet seminar ${TAG}`, [
    ['instructor', 'instructor'],
    ['student', 'student'],
  ]);
});
after(async () => {
  // Leave no connection behind for other suites (the run's database is dropped anyway).
  const status = await apiGet<{ status: string }>('admin', '/integrations/google-meet').catch(() => null);
  if (status && status.status !== 'disconnected' && status.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/google-meet').catch(() => undefined);
  await browser?.close();
  await course?.cleanup();
});

describe('Google Meet automation (AP-MEET-02)', () => {
  it('EN: the administrator connects the organizer account through Google\'s consent page, by keyboard', async () => {
    const g = MESSAGES.en.integrations.meet;
    const page = await open('admin', 'en', '/admin');
    await page.locator('aside nav').getByRole('link', { name: MESSAGES.en.nav.integrations }).click();
    await page.waitForURL(/\/admin\/integrations$/);
    await settle(page);
    await page.getByRole('heading', { level: 2, name: g.heading }).waitFor();
    assert.equal(await page.locator('[data-meet-status]').getAttribute('data-meet-status'), 'disconnected');
    assert.ok(await page.getByText(g.drive).isVisible(), 'the Drive sharing note');
    assert.equal(await page.locator('code').first().innerText(), `${BASE}/api/v1/integrations/google-meet/callback`);
    await page.getByRole('button', { name: g.connect }).focus();
    await page.keyboard.press('Enter');
    // The (fake) Google consent page.
    await page.waitForURL((url) => url.href.startsWith(`${FAKE}/o/oauth2/v2/auth`));
    const consent = new URL(page.url()).searchParams;
    assert.equal(consent.get('code_challenge_method'), 'S256');
    assert.equal(consent.get('access_type'), 'offline');
    assert.equal(consent.get('prompt'), 'consent');
    await page.getByRole('link', { name: 'Allow' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(`${BASE}/admin/integrations?googleMeet=connected`);
    await settle(page);
    await page.locator('[data-meet-result="connected"]').getByText(g.results.connected).waitFor();
    await page.locator('[data-meet-status="connected"]').waitFor();
    assert.equal(await page.locator('[data-meet-account]').innerText(), ACCOUNT);
    assert.ok(await page.getByText(g.autoRecordingOn).isVisible());
    assert.ok(await page.getByText(g.accessTypes.TRUSTED).isVisible());
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: the instructor creates a live session with "Create Google Meet automatically"; the join button is the Meet link', async () => {
    const m = MESSAGES.en.communications.calendar;
    const page = await open('instructor', 'en', `/courses/${course.courseId}/calendar`);
    const form = page.locator('form[data-event-form="create"]');
    const start = lima(new Date(Date.now() + 2 * MINUTE));
    await form.getByLabel(m.manage.title).fill(TITLE);
    await form.getByLabel(m.manage.startDate).fill(start.date);
    await form.getByLabel(m.manage.startTime).fill(start.time);
    await form.getByLabel(m.manage.visibility).selectOption('published');
    await form.getByLabel(m.session.form.number).fill('1');
    const auto = form.getByLabel(m.session.form.autoMeet);
    await auto.waitFor();
    assert.equal(await auto.isChecked(), true, 'on by default while the account is connected');
    await auto.focus();
    await page.keyboard.press('Space');
    assert.ok(await form.getByLabel(m.session.form.joinUrl).isVisible(), 'a link by hand instead');
    await page.keyboard.press('Space');
    assert.equal(await auto.isChecked(), true);
    assert.equal(await form.getByLabel(m.session.form.joinUrl).count(), 0, 'no manual link while the Meet is automatic');
    assert.ok(await form.getByText(m.session.form.autoMeetHint).isVisible());
    await form.getByRole('button', { name: m.manage.create }).click();
    await form.getByText(`${m.manage.created} ${m.session.form.meetCreated}`).waitFor();

    const entry = page.locator(`[data-agenda] [data-event="${TITLE}"]`);
    const join = entry.getByRole('link', { name: m.session.joinMeet });
    await join.waitFor();
    meetingUri = (await join.getAttribute('href')) ?? '';
    assert.match(meetingUri, /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
    const spaces = (await (await fetch(`${FAKE}/__fake/spaces`)).json()) as { spaces: Array<{ name: string; meetingUri: string; config: Record<string, unknown> }> };
    const space = spaces.spaces.find((item) => item.meetingUri === meetingUri);
    assert.ok(space, 'the space exists at (fake) Google');
    assert.deepEqual(space.config, { accessType: 'TRUSTED', artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } });
    spaceName = space.name;
    eventId = (await sql('SELECT event_id FROM calendar_event_meet_spaces WHERE space_name = $1', [spaceName]))[0].event_id;
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: the student's join button opens the Google Meet`, async () => {
      const s = MESSAGES[locale].communications.calendar.session;
      const page = await open('student', locale, `/courses/${course.courseId}/calendar`);
      const entry = page.locator(`[data-agenda] [data-event="${TITLE}"]`);
      await entry.locator('[data-join-state="open"]').waitFor();
      const join = entry.getByRole('link', { name: s.joinMeet });
      assert.deepEqual([await join.getAttribute('href'), await join.getAttribute('target')], [meetingUri, '_blank']);
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }

  it('EN: after the session ends, its recording appears for the student on the Class recordings page, with a notification', async () => {
    // The session took place: move it into the past, and the fake Google reports the recording.
    // (Kept within today in Lima, so the calendar's default window still shows it.)
    await sql("UPDATE calendar_events SET starts_at = now() - interval '65 minutes', ends_at = now() - interval '5 minutes' WHERE id = $1", [eventId]);
    await conferenceWithRecording(63);
    const t = MESSAGES.en;
    const page = await open('student', 'en', `/courses/${course.courseId}`);
    // AP-UI-02: Live classes in the course navigation, then the Recordings tab.
    await page.locator('aside nav').getByRole('link', { name: t.nav.liveClasses }).click();
    await page.waitForURL(new RegExp(`/courses/${course.courseId}/calendar$`));
    await page.getByRole('navigation', { name: t.nav.liveClasses }).getByRole('link', { name: t.nav.recordings }).click();
    await page.waitForURL(new RegExp(`/courses/${course.courseId}/recordings$`));
    await settle(page);
    const recordings = page.locator('[data-recordings-session="1"] [data-recording]');
    await recordings.first().waitFor();
    assert.equal(await recordings.count(), 1);
    assert.match((await recordings.first().getAttribute('data-recording')) ?? '', /^Recording – \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.match((await recordings.first().getByRole('link').getAttribute('href')) ?? '', /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9]+\/view$/);
    assert.equal(await recordings.first().locator('[data-recording-host]').innerText(), '(drive.google.com)');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
    const notes = (await apiGet<{ items: Array<{ type: string; data: Record<string, string> }> }>('student', '/me/notifications')).items.filter(
      (n) => n.type === 'recording_available' && n.data.courseCode === `ZZ-MEET-${TAG}`,
    );
    assert.equal(notes.length, 1);
  });

  it('ES: "Buscar grabaciones ahora" adds a second recording at once; the student sees both in Spanish', async () => {
    const s = MESSAGES.es.communications.calendar.session;
    await conferenceWithRecording(40);
    const page = await open('instructor', 'es', `/courses/${course.courseId}/calendar`);
    const entry = page.locator(`[data-agenda] [data-event="${TITLE}"]`);
    await entry.waitFor();
    await entry.getByRole('button', { name: s.manageRecordings(1) }).click();
    assert.ok(await entry.getByText(s.meetRecordingsHelp).isVisible(), 'the Drive sharing note');
    await entry.getByRole('button', { name: s.checkRecordings }).focus();
    await page.keyboard.press('Enter');
    await entry.getByText(s.checkResult.checked(1)).waitFor();
    await entry.locator('[data-manage-recording]').nth(1).waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();

    const student = await open('student', 'es', `/courses/${course.courseId}/recordings`);
    assert.equal(await student.locator('main h1').innerText(), MESSAGES.es.communications.recordings.title);
    assert.equal(await student.locator('[data-recordings-session="1"] [data-recording]').count(), 2);
    assert.deepEqual(await leaks(student, 'es'), []);
    await student.context().close();
  });

  it('not configured: the Integrations page and the session form say so (the API\'s answer is simulated)', async () => {
    const notConfigured = { status: 'not_configured', accountEmail: null, connectedAt: null, autoRecording: false, accessType: null, redirectUris: [`${BASE}/api/v1/integrations/google-meet/callback`] };
    for (const locale of ['en', 'es'] as const) {
      const g = MESSAGES[locale].integrations.meet;
      const ctx = await context(browser, locale, 'admin');
      await ctx.route('**/api/v1/integrations/google-meet', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(notConfigured) }));
      const page = await ctx.newPage();
      await page.goto(`${BASE}/admin/integrations`);
      await settle(page);
      await page.locator('[data-meet-status="not_configured"]').getByText(g.status.not_configured).waitFor();
      assert.ok(await page.getByText(g.notConfigured).isVisible());
      assert.equal(await page.getByRole('button', { name: g.connect }).count(), 0, 'nothing to connect');
      assert.deepEqual(await leaks(page, locale), []);
      await ctx.close();
    }
    const f = MESSAGES.en.communications.calendar.session.form;
    const ctx = await context(browser, 'en', 'instructor');
    await ctx.route('**/api/v1/integrations/google-meet/availability', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"not_configured"}' }));
    const page = await ctx.newPage();
    await page.goto(`${BASE}/courses/${course.courseId}/calendar`);
    await settle(page);
    const form = page.locator('form[data-event-form="create"]');
    const auto = form.getByLabel(f.autoMeet);
    await auto.waitFor();
    assert.equal(await auto.isDisabled(), true);
    assert.ok(await form.getByText(f.autoMeetUnavailable.not_configured).isVisible());
    assert.ok(await form.getByLabel(f.joinUrl).isVisible(), 'the manual link field is there as before');
    await ctx.close();
  });

  it('ES: the administrator disconnects the account (revoked at Google)', async () => {
    const g = MESSAGES.es.integrations.meet;
    const page = await open('admin', 'es', '/admin/integrations');
    await page.locator('[data-meet-status="connected"]').waitFor();
    await page.getByRole('button', { name: g.disconnect }).click();
    assert.ok(await page.getByText(g.disconnectConfirm).isVisible());
    await page.getByRole('button', { name: g.disconnect }).click();
    await page.getByText(g.disconnectedDone).waitFor();
    await page.locator('[data-meet-status="disconnected"]').waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });
});
