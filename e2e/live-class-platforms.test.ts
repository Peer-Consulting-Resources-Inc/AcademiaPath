/**
 * AP-MEET-03 in the browser, through e2e/run.sh against the production build, a FAKE Google and a FAKE Microsoft (no real
 * endpoint is called). The administrator sees the live-class platform setting (Google Meet by default; Teams only once
 * connected), chooses Zoom and "Other" (the class form asks for a meeting link), connects the Microsoft account through
 * the fake consent page and chooses Teams (the class form offers "Create a Microsoft Teams meeting automatically"). An
 * instructor creates a Teams class in an isolated course; once it has ended and the fake reports a recording, the Teams
 * recording panel's "Check for recordings now" imports it, and the student's link opens through AcademiaPath (a redirect
 * to the fake's pre-authenticated address). EN and ES. The platform is set back to Google Meet and Teams disconnected.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const MEDIA = 'https://media.fake-microsoft.invalid/';
const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Teams seminar ${TAG}`;
const MINUTE = 60_000;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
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
function lima(at: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}
const choose = async (page: Page, locale: Locale, platform: 'google_meet' | 'microsoft_teams' | 'zoom' | 'other') => {
  const p = MESSAGES[locale].integrations.platform;
  await page.locator(`[data-platform-option="${platform}"] input`).check();
  await page.getByRole('button', { name: p.save }).click();
  await page.locator(`[data-live-platform-current="${platform}"]`).waitFor();
};

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-TEAMS-${TAG}`, `Teams seminar ${TAG}`, [
    ['instructor', 'instructor'],
    ['student', 'student'],
  ]);
});
after(async () => {
  await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'google_meet' }).catch(() => undefined);
  const teams = await apiGet<{ status: string }>('admin', '/integrations/microsoft-teams').catch(() => null);
  if (teams && teams.status !== 'disconnected' && teams.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams').catch(() => undefined);
  await browser?.close();
  await course?.cleanup();
});

describe('Live class platform and Microsoft Teams (AP-MEET-03)', () => {
  it('EN: Google Meet by default, Teams only once connected; Zoom and "Other" make the class form ask for a meeting link', async () => {
    const p = MESSAGES.en.integrations.platform;
    const f = MESSAGES.en.communications.calendar.session.form;
    const page = await open('admin', 'en', '/admin/integrations');
    await page.getByRole('heading', { level: 2, name: p.heading }).waitFor();
    await page.locator('[data-live-platform-current="google_meet"]').waitFor();
    assert.equal(await page.locator('[data-platform-option="microsoft_teams"] input').isDisabled(), true, 'Teams needs a connection');
    assert.ok(await page.locator('[data-platform-option="microsoft_teams"]').getByText(p.needsConnection).isVisible());
    assert.equal(await page.locator('[data-teams-status]').getAttribute('data-teams-status'), 'disconnected');
    await choose(page, 'en', 'zoom');
    await page.getByText(p.saved).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const form = async (label: string) => {
      const instructor = await open('instructor', 'en', `/courses/${course.courseId}/calendar`);
      const create = instructor.locator('form[data-event-form="create"]');
      await create.getByLabel(f.toggle).check();
      await create.locator('[data-live-platform]').waitFor();
      assert.ok(await create.getByLabel(label, { exact: true }).isVisible(), label);
      assert.equal(await create.getByLabel(f.autoTeams).count(), 0);
      assert.equal(await create.getByLabel(f.autoMeet).count(), 0);
      await create.getByLabel(label, { exact: true }).fill('http://zoom.example/j/1');
      await instructor.context().close();
    };
    await form(f.joinUrlZoom);
    const admin = await open('admin', 'en', '/admin/integrations');
    await choose(admin, 'en', 'other');
    await admin.context().close();
    await form(f.joinUrlOther);
  });

  it('EN: the administrator connects the Microsoft account through Microsoft\'s page and chooses Teams', async () => {
    const g = MESSAGES.en.integrations.teams;
    const page = await open('admin', 'en', '/admin/integrations');
    await page.getByRole('button', { name: g.connect }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.href.startsWith(FAKE_MS));
    const consent = new URL(page.url()).searchParams;
    assert.equal(consent.get('code_challenge_method'), 'S256');
    assert.ok(consent.get('scope')!.split(' ').includes('OnlineMeetings.ReadWrite'));
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
    await settle(page);
    await page.locator('[data-teams-result="connected"]').getByText(g.results.connected).waitFor();
    await page.locator('[data-teams-status="connected"]').waitFor();
    assert.equal(await page.locator('[data-teams-account]').innerText(), 'teams.organizer@academiapath.example');
    await choose(page, 'en', 'microsoft_teams');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: a Teams class gets its meeting automatically; the student\'s join button opens Teams', async () => {
    const m = MESSAGES.en.communications.calendar;
    const page = await open('instructor', 'en', `/courses/${course.courseId}/calendar`);
    const form = page.locator('form[data-event-form="create"]');
    const start = lima(new Date(Date.now() + 2 * MINUTE));
    const end = lima(new Date(Date.now() + 62 * MINUTE));
    await form.getByLabel(m.manage.title).fill(TITLE);
    await form.getByLabel(m.manage.startDate).fill(start.date);
    await form.getByLabel(m.manage.startTime).fill(start.time);
    await form.getByLabel(m.manage.endDate).fill(end.date);
    await form.getByLabel(m.manage.endTime).fill(end.time);
    await form.getByLabel(m.manage.visibility).selectOption('published');
    await form.getByLabel(m.session.form.toggle).check();
    await form.getByLabel(m.session.form.number).fill('1');
    const auto = form.getByLabel(m.session.form.autoTeams);
    await auto.waitFor();
    assert.equal(await auto.isChecked(), true, 'on by default for the Teams platform');
    assert.equal(await form.getByLabel(m.session.form.joinUrl).count(), 0, 'no manual link while the meeting is automatic');
    await form.getByRole('button', { name: m.manage.create }).click();
    await form.getByText(`${m.manage.created} ${m.session.form.teamsCreated}`).waitFor();
    const meetings = (await (await fetch(`${FAKE_MS}/__fake/meetings`)).json()) as { meetings: Array<{ subject: string; joinWebUrl: string }> };
    assert.ok(meetings.meetings.some((meeting) => meeting.subject === TITLE), 'the meeting exists at (fake) Microsoft with the class title');
    await page.context().close();

    const student = await open('student', 'en', `/courses/${course.courseId}/calendar`);
    const entry = student.locator(`[data-agenda] [data-event="${TITLE}"]`);
    await entry.locator('[data-join-state="open"]').waitFor();
    assert.match((await entry.getByRole('link', { name: m.session.joinTeams }).getAttribute('href')) ?? '', /^https:\/\/teams\.microsoft\.com\/l\/meetup-join\//);
    await student.context().close();
  });

  it('ES: the Teams recording panel imports the recording; the student opens it through AcademiaPath', async () => {
    const s = MESSAGES.es.communications.calendar.session;
    const [event] = await sql('SELECT event_id FROM calendar_event_teams_meetings tm JOIN calendar_events e ON e.id = tm.event_id WHERE e.title = $1', [TITLE]);
    const eventId = event.event_id as string;
    await sql("UPDATE calendar_events SET starts_at = now() - interval '65 minutes', ends_at = now() - interval '5 minutes' WHERE id = $1", [eventId]);
    const meetings = (await (await fetch(`${FAKE_MS}/__fake/meetings`)).json()) as { meetings: Array<{ id: string; subject: string }> };
    const meetingId = meetings.meetings.find((meeting) => meeting.subject === TITLE)!.id;
    const added = await fetch(`${FAKE_MS}/__fake/recording`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId, createdAt: new Date(Date.now() - 60 * MINUTE).toISOString(), endAt: new Date(Date.now() - 6 * MINUTE).toISOString(), content: 'redirect' }),
    });
    assert.equal(added.status, 200);

    const page = await open('instructor', 'es', `/courses/${course.courseId}/calendar`);
    const entry = page.locator(`[data-agenda] [data-event="${TITLE}"]`);
    await entry.waitFor();
    // The class's recordings panel (staff), then "Check for recordings now".
    await entry.locator(`button[aria-controls="recordings-${eventId}"]`).click();
    const panel = entry.locator('[data-teams-recordings]');
    await panel.waitFor();
    assert.ok(await panel.getByText(s.teamsRecordingsHelp).isVisible());
    await panel.getByRole('button', { name: s.checkRecordings }).click();
    await entry.getByText(s.checkResult.checked(1)).waitFor();
    await entry.locator('[data-manage-recording]').first().waitFor();
    assert.match(await entry.locator('[data-manage-recording]').first().innerText(), /teams\.microsoft\.com/);
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();

    const student = await open('student', 'es', `/courses/${course.courseId}/recordings`);
    const link = student.locator('[data-recording]').first().getByRole('link');
    await link.waitFor();
    const href = (await link.getAttribute('href')) ?? '';
    assert.match(href, new RegExp(`^/api/v1/calendar/events/${eventId}/recordings/[0-9a-f-]{36}/open$`));
    assert.equal(await student.locator('[data-recording-host]').first().innerText(), '(teams.microsoft.com)');
    const opened = await student.request.get(`${BASE}${href}`, { maxRedirects: 0 });
    assert.equal(opened.status(), 302);
    assert.ok((opened.headers().location ?? '').startsWith(MEDIA), 'sent to Microsoft\'s pre-authenticated address');
    assert.deepEqual(await leaks(student, 'es'), []);
    await student.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a recording that cannot be opened brings the student back with a notice; the settings and the Teams class form read in ${locale.toUpperCase()}`, async () => {
      const r = MESSAGES[locale].communications.recordings;
      const page = await open('student', locale, `/courses/${course.courseId}/recordings?recording=unavailable`);
      assert.equal((await page.locator('[data-recording-unavailable]').innerText()).trim(), r.unavailable);
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
      const p = MESSAGES[locale].integrations.platform;
      const admin = await open('admin', locale, '/admin/integrations');
      await admin.getByRole('heading', { level: 2, name: p.heading }).waitFor();
      await admin.getByRole('heading', { level: 2, name: MESSAGES[locale].integrations.teams.heading }).waitFor();
      assert.ok(await admin.locator('[data-platform-option="microsoft_teams"]').getByText(p.options.microsoft_teams).isVisible());
      assert.deepEqual(await leaks(admin, locale), []);
      await admin.context().close();
      // The class form for the Teams platform, in this language.
      const f = MESSAGES[locale].communications.calendar.session.form;
      const instructor = await open('instructor', locale, `/courses/${course.courseId}/calendar`);
      const create = instructor.locator('form[data-event-form="create"]');
      await create.getByLabel(f.toggle).check();
      await create.getByLabel(f.autoTeams).waitFor();
      assert.equal((await create.locator('[data-live-platform]').innerText()).trim(), `${f.platformLabel}: ${f.platformNames.microsoft_teams}`);
      assert.ok(await create.getByText(f.autoTeamsHint).isVisible());
      assert.deepEqual(await leaks(instructor, locale), []);
      await instructor.context().close();
    });
  }
});
