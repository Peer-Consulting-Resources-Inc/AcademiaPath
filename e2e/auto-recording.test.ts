/**
 * AP-REBUILD-01 Phase A, recordings in the browser, through e2e/run.sh against the production build, a FAKE Microsoft and
 * a FAKE Google (no real endpoint is called): "Record automatically" is on for new Teams meetings and can be changed and
 * applied to the upcoming class; a finished class's recording appears for its students by itself when somebody opens the
 * class; with "after staff publish" the student sees it only once the instructor publishes it; the course team sees who
 * hosts a Teams class, students do not; and the same recording switch for Google Meet (ES). Synthetic data only: an
 * isolated ZZ- course; the settings, the platform and the connections are put back at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const HOST = 'teams.organizer@academiapath.example';
const TAG = Date.now().toString(36).toUpperCase();
const MINUTE = 60_000;
type FakeMeeting = { id: string; subject: string; recordAutomatically: boolean };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let classes = 0;

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
async function sql(query: string, params: unknown[] = []) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(query, params)).rows;
  } finally {
    await client.end();
  }
}
const fake = async <T>(path: string, body?: object) =>
  (await (await fetch(`${FAKE_MS}/__fake/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json()) as T;
const meetingOf = async (title: string) => (await fake<{ meetings: FakeMeeting[] }>('meetings')).meetings.find((meeting) => meeting.subject === title)!;
const calendar = () => `/courses/${course.courseId}/calendar`;
const entry = (page: Page, title: string) => page.locator(`[data-agenda] [data-event="${title}"]`);

/** A published Teams class on the institution's account, starting in `minutes`. */
async function teamsClass(title: string, minutes: number): Promise<string> {
  classes += 1;
  const start = new Date(Date.now() + minutes * MINUTE);
  const event = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/calendar/events`, {
    title,
    allDay: false,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 60 * MINUTE).toISOString(),
    status: 'published',
    session: { number: classes, deliveryMode: 'live_online', joinUrl: null },
  });
  await apiWrite('instructor', 'POST', `/calendar/events/${event.id}/teams`);
  return event.id;
}
/** The class is over and Microsoft has one recording of it. */
async function recorded(eventId: string, title: string) {
  await sql("UPDATE calendar_events SET starts_at = now() - interval '65 minutes', ends_at = now() - interval '5 minutes' WHERE id = $1", [eventId]);
  await fake('recording', { meetingId: (await meetingOf(title)).id, createdAt: new Date(Date.now() - 60 * MINUTE).toISOString(), endAt: new Date(Date.now() - 6 * MINUTE).toISOString(), content: 'redirect' });
}
async function restore() {
  for (const provider of ['microsoft-teams', 'google-meet']) {
    const state = await apiGet<{ status: string }>('admin', `/integrations/${provider}`).catch(() => null);
    if (state && state.status !== 'disconnected' && state.status !== 'not_configured') await apiWrite('admin', 'DELETE', `/integrations/${provider}`).catch(() => undefined);
  }
  await sql('DELETE FROM live_class_settings');
}

before(async () => {
  browser = await launch();
  await restore();
  // Upcoming classes of earlier test files, if any, would be counted by "Apply to upcoming classes".
  await sql('UPDATE calendar_event_teams_meetings SET cancelled_at = now() WHERE cancelled_at IS NULL');
  course = await isolatedCourse(`ZZ-REC-${TAG}`, `Recorded seminar ${TAG}`, [
    ['instructor', 'instructor'],
    ['ta', 'non_editing_instructor'],
    ['student', 'student'],
  ]);
});
after(async () => {
  await browser?.close();
  await restore();
  await course?.cleanup();
});

describe('automatic recording and recordings for students (AP-REBUILD-01 A)', () => {
  it('EN: "Record automatically" is on for a new Teams meeting; turned off, it applies to new and upcoming classes', async () => {
    const g = MESSAGES.en.integrations.teams;
    const page = await open('admin', 'en', '/admin/integrations');
    const card = page.locator('[data-integration="microsoft-teams"]');
    await card.getByRole('button', { name: g.connect }).click();
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
    await settle(page);
    await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'microsoft_teams' });
    const record = card.getByLabel(g.options.record);
    assert.equal(await record.isChecked(), true, 'on by default');
    const upcoming = `Upcoming ${TAG}`;
    await teamsClass(upcoming, 24 * 60);
    assert.equal((await meetingOf(upcoming)).recordAutomatically, true);

    await record.focus();
    await page.keyboard.press('Space');
    await card.getByRole('button', { name: g.options.save }).click();
    await card.locator('[data-teams-record="off"]').waitFor();
    assert.equal((await meetingOf(upcoming)).recordAutomatically, true, 'an existing meeting keeps its setting');
    await card.getByRole('button', { name: g.options.apply }).click();
    await card.locator('[data-teams-applied="1"]').waitFor();
    assert.equal((await meetingOf(upcoming)).recordAutomatically, false);
    await record.check();
    await card.getByRole('button', { name: g.options.save }).click();
    await card.locator('[data-teams-record="on"]').waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: the course team sees who hosts the Teams class, the student does not; its recording then reaches the student by itself', async () => {
    const s = MESSAGES.en.communications.calendar.session;
    const title = `Automatic ${TAG}`;
    const id = await teamsClass(title, 5);
    for (const role of ['instructor', 'ta'] as const) {
      const page = await open(role, 'en', calendar());
      assert.equal(
        (await entry(page, title).locator('[data-teams-host]').innerText()).trim(),
        `Hosted by ${HOST}. To start the meeting as host, sign in to Teams with this account (Sign in on Teams’ join page).`,
      );
      await page.context().close();
    }
    const before = await open('student', 'en', calendar());
    await entry(before, title).getByRole('link', { name: s.joinTeams }).waitFor();
    assert.equal(await before.locator('[data-teams-host]').count(), 0);
    assert.ok(!(await before.content()).includes(HOST), 'the address is not sent to students');
    await before.context().close();

    await recorded(id, title);
    // Nobody presses anything: opening the class looks for its recordings.
    const student = await open('student', 'en', calendar());
    await entry(student, title).waitFor();
    await student.waitForFunction(async (url) => ((await (await fetch(url)).json()) as { session: { recordings: unknown[] } }).session.recordings.length === 1, `/api/v1/calendar/events/${id}`, { polling: 500, timeout: 20_000 });
    await student.goto(`${BASE}/courses/${course.courseId}/recordings`);
    await settle(student);
    const link = student.locator('[data-recording]').first().getByRole('link');
    assert.match((await link.getAttribute('href')) ?? '', new RegExp(`^/api/v1/calendar/events/${id}/recordings/[0-9a-f-]{36}/open$`), 'opened through the short-lived link');
    await student.context().close();
  });

  it('ES: "after staff publish": the student sees the recording once the instructor publishes it, and no longer once it is hidden', async () => {
    const r = MESSAGES.es.integrations.recordings;
    const s = MESSAGES.es.communications.calendar.session;
    const admin = await open('admin', 'es', '/admin/integrations');
    const card = admin.locator('[data-integration="class-recordings"]');
    await card.locator('[data-recordings-visibility="automatic"]').waitFor();
    await card.getByRole('radio', { name: r.options.after_publish }).check();
    await card.getByRole('button', { name: r.save }).click();
    await card.locator('[data-recordings-visibility="after_publish"]').waitFor();
    await card.getByText(r.saved).waitFor();
    assert.deepEqual(await leaks(admin, 'es'), []);
    await admin.context().close();

    const title = `Publicada ${TAG}`;
    const id = await teamsClass(title, 5);
    await recorded(id, title);
    const page = await open('instructor', 'es', calendar());
    const live = entry(page, title);
    await live.locator(`button[aria-controls="recordings-${id}"]`).click();
    await live.locator('[data-teams-recordings]').getByRole('button', { name: s.checkRecordings }).click();
    const recording = live.locator('[data-manage-recording]').first();
    await recording.getByText(s.recordingHidden).waitFor();
    const seen = async () => (await apiGet<{ session: { recordings: unknown[] } }>('student', `/calendar/events/${id}`)).session.recordings.length;
    assert.equal(await seen(), 0);
    const name = (await recording.getAttribute('data-manage-recording'))!;
    await recording.getByRole('button', { name: s.publishRecording(name) }).click();
    await live.getByText(s.recordingPublishedDone).waitFor();
    assert.equal(await seen(), 1);
    await recording.getByRole('button', { name: s.hideRecording(name) }).click();
    await live.getByText(s.recordingHiddenDone).waitFor();
    assert.equal(await seen(), 0);
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  it('ES: Google Meet has the same switch, on by default', async () => {
    const o = MESSAGES.es.integrations.meet.options;
    const page = await open('admin', 'es', '/admin/integrations');
    const card = page.locator('[data-integration="google-meet"]');
    await card.getByRole('button', { name: MESSAGES.es.integrations.meet.connect }).click();
    await page.getByRole('link', { name: 'Allow' }).click();
    await page.waitForURL(/\/admin\/integrations\?googleMeet=connected/);
    await settle(page);
    const record = card.getByLabel(o.record);
    assert.equal(await record.isChecked(), true);
    await record.uncheck();
    await card.getByRole('button', { name: o.save }).click();
    await card.locator('[data-meet-record="off"]').waitFor();
    await card.getByRole('button', { name: o.apply }).click();
    await card.locator('[data-meet-applied]').waitFor();
    await record.check();
    await card.getByRole('button', { name: o.save }).click();
    await card.locator('[data-meet-record="on"]').waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });
});
