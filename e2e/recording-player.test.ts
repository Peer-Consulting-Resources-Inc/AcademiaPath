/**
 * AP-MEET-08 in the browser, through e2e/run.sh against the production build and a FAKE Microsoft (no real endpoint is
 * called): a student watches a Teams recording inside the course. The API gives a SharePoint address; the browser loads
 * it itself, under the page's real Content-Security-Policy, and here it is answered by the fake with a made-up video,
 * marked as a download, in byte ranges and only while the link is valid. Covers playing, seeking, speeds, the keyboard,
 * a link that ends during playback, the remembered position, previous / next, who may watch, a recording that cannot be
 * played, phone width, EN and ES. Synthetic data only: an isolated ZZ- course; settings and connection are put back.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const MEDIA = 'https://ap-fake-tenant-my.sharepoint.com';
const TAG = Date.now().toString(36).toUpperCase();
const MINUTE = 60_000;
/** Bytes per answer, so the player has to ask again as it goes (the made-up video is about 64 KB for 60 seconds). */
const CHUNK = 12 * 1024;
type Loaded = { url: string; status: number; range: string | null; referer: string | null };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let first: { eventId: string; title: string };
let second: { eventId: string; title: string };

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

/**
 * Answers the SharePoint address with the fake's video, as Microsoft would; what the browser asked for is kept. With
 * `slow`, the later part of the file only comes once it resolves (a browser would have read this small video at once).
 */
async function serveMedia(ctx: BrowserContext, slow?: Promise<void>): Promise<Loaded[]> {
  const loaded: Loaded[] = [];
  await ctx.route('https://*.sharepoint.com/**', async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    const from = Number(/^bytes=(\d+)-/.exec(headers.range ?? '')?.[1] ?? 0);
    const url = new URL(request.url());
    if (from >= 3 * CHUNK) await slow;
    const answer = await fetch(`${FAKE_MS}/__fake/media${url.search}`, { headers: { range: `bytes=${from}-${from + CHUNK - 1}` } });
    loaded.push({ url: request.url(), status: answer.status, range: headers.range ?? null, referer: headers.referer ?? null });
    await route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: Buffer.from(await answer.arrayBuffer()) });
  });
  return loaded;
}
async function open(role: Role, locale: Locale, path: string, { width, slow }: { width?: number; slow?: Promise<void> } = {}) {
  const ctx = await context(browser, locale, role, width ? { width } : {});
  const loaded = await serveMedia(ctx, slow);
  const page = await ctx.newPage();
  await page.goto(`${BASE}${path}`);
  // A video held back never lets the network rest.
  if (!slow) await settle(page);
  return { page, loaded };
}
const at = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);
const until = (page: Page, seconds: number) => page.waitForFunction((value) => (document.querySelector('video')?.currentTime ?? 0) >= value, seconds, { timeout: 20_000 });
/** The player is shown and knows its video. */
const ready = async (page: Page) => {
  await page.locator('[data-recording-player="ready"]').waitFor();
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
};
const recordingId = async (eventId: string) => (await sql('SELECT id FROM session_recordings WHERE event_id = $1', [eventId]))[0].id as string;
const player = async (eventId: string) => `/courses/${course.courseId}/recordings/${await recordingId(eventId)}`;

/** A Teams class that is over; Microsoft has its recording. */
async function recordedClass(number: number, title: string, endedMinutesAgo: number) {
  const start = new Date(Date.now() + 5 * MINUTE);
  const event = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/calendar/events`, {
    title,
    allDay: false,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 60 * MINUTE).toISOString(),
    status: 'published',
    session: { number, deliveryMode: 'live_online', joinUrl: null },
  });
  await apiWrite('instructor', 'POST', `/calendar/events/${event.id}/teams`);
  const ago = (minutes: number) => new Date(Date.now() - (endedMinutesAgo + minutes) * MINUTE);
  await sql('UPDATE calendar_events SET starts_at = $2, ends_at = $3 WHERE id = $1', [event.id, ago(60), ago(0)]);
  const { meetings } = await fake<{ meetings: Array<{ id: string; subject: string }> }>('meetings');
  await fake('recording', { meetingId: meetings.find((meeting) => meeting.subject === title)!.id, createdAt: ago(58).toISOString(), endAt: ago(2).toISOString() });
  return { eventId: event.id, title };
}
async function restore() {
  await fake('drive', { folder: 'Recordings', special: true });
  const state = await apiGet<{ status: string }>('admin', '/integrations/microsoft-teams').catch(() => null);
  if (state && state.status !== 'disconnected' && state.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams').catch(() => undefined);
  await sql('DELETE FROM live_class_settings');
}

before(async () => {
  browser = await launch();
  await restore();
  // A tenant in Spanish, whose recordings folder OneDrive does not mark as special.
  await fake('drive', { folder: 'Grabaciones', special: false });
  course = await isolatedCourse(`ZZ-PLAY-${TAG}`, `Recorded course ${TAG}`, [
    ['instructor', 'instructor'],
    ['student', 'student'],
  ]);
  const admin = await (await context(browser, 'en', 'admin')).newPage();
  await admin.goto(`${BASE}/admin/integrations`);
  await admin.locator('[data-integration="microsoft-teams"]').getByRole('button', { name: MESSAGES.en.integrations.teams.connect }).click();
  await admin.getByRole('link', { name: 'Accept' }).click();
  await admin.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
  await admin.context().close();
  await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'microsoft_teams' });
  first = await recordedClass(1, `Límites ${TAG}`, 200);
  second = await recordedClass(2, `Derivadas ${TAG}`, 5);
  assert.equal((await apiGet<{ items: unknown[] }>('student', `/courses/${course.courseId}/recordings`)).items.length, 2);
});
after(async () => {
  await browser?.close();
  await restore();
  await course?.cleanup();
});

describe('Watching a Teams recording inside AcademiaPath (AP-MEET-08)', () => {
  it('EN, on a phone: from the list to the player in the same tab; it plays, seeks and changes speed, with no download button and no trace to Microsoft', async () => {
    const p = MESSAGES.en.communications.recordings.player;
    const { page, loaded } = await open('student', 'en', `/courses/${course.courseId}/recordings`, { width: 375 });
    const own: string[] = [];
    page.on('response', (response) => {
      if (response.url().startsWith(BASE) && /^(video|audio)\//.test(response.headers()['content-type'] ?? '')) own.push(response.url());
    });
    const link = page.locator(`[data-recordings-session="1"] [data-recording]`).getByRole('link');
    assert.equal(await link.getAttribute('target'), null, 'the same tab');
    await link.click();
    await page.waitForURL(`${BASE}${await player(first.eventId)}`);
    await ready(page);
    assert.equal((await page.getByRole('heading', { level: 1 }).innerText()).trim(), first.title);
    const video = page.locator('video');
    assert.equal(await video.getAttribute('controlslist'), 'nodownload');
    assert.ok(await video.evaluate((element: HTMLVideoElement) => element.controls && element.playsInline && !element.currentSrc.includes(location.host)));

    // The keyboard: the video takes the focus and the space bar plays it.
    await video.focus();
    await page.keyboard.press('Space');
    await until(page, 0.5);
    for (const [name, rate] of [['1.25x', 1.25], ['1.5x', 1.5], ['2x', 2]] as const) {
      await page.getByRole('group', { name: p.speed }).getByRole('button', { name, exact: true }).click();
      assert.equal(await video.evaluate((element: HTMLVideoElement) => element.playbackRate), rate);
    }
    assert.equal(await page.getByRole('button', { name: '2x', exact: true }).getAttribute('aria-pressed'), 'true');

    // Seeking asks Microsoft for that part of the file.
    await video.evaluate((element: HTMLVideoElement) => void (element.currentTime = 45));
    await until(page, 45.5);
    assert.ok(loaded.some((entry) => entry.status === 206 && Number(/^bytes=(\d+)-/.exec(entry.range ?? '')?.[1] ?? 0) > 0), 'a later byte range');
    assert.ok(loaded.every((entry) => entry.url.startsWith(`${MEDIA}/`) && entry.referer === null), 'no referrer');
    assert.deepEqual(own, [], 'no video from AcademiaPath');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'fits a phone');
    assert.equal(page.context().pages().length, 1);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: when the link ends during playback a new one is used and it goes on from the same place; the place is remembered on the device', async () => {
    const p = MESSAGES.en.communications.recordings.player;
    let goOn = () => {};
    const { page, loaded } = await open('student', 'en', await player(first.eventId), { slow: new Promise<void>((resolve) => (goOn = resolve)) });
    await ready(page);
    const before = new Set(loaded.map((entry) => entry.url));
    assert.equal(before.size, 1);
    await page.getByRole('button', { name: '1.5x', exact: true }).click();
    await page.locator('video').evaluate((element: HTMLVideoElement) => element.play());
    await until(page, 0.5);
    assert.ok((await fake<{ expired: number }>('expire-links', {})).expired >= 1);
    await page.locator('video').evaluate((element: HTMLVideoElement) => void (element.currentTime = 48));
    goOn();
    await until(page, 49);
    const position = await at(page);
    assert.ok(position < 56, `went on from 48 s, not from elsewhere (${position})`);
    assert.ok(loaded.some((entry) => entry.status === 401), 'the old link was refused');
    assert.equal(new Set(loaded.map((entry) => entry.url)).size, 2, 'one new link');
    assert.deepEqual(await page.locator('video').evaluate((element: HTMLVideoElement) => [element.paused, element.playbackRate]), [false, 1.5]);

    // Stopping in the middle (the last seconds would count as watched).
    await page.locator('video').evaluate((element: HTMLVideoElement) => {
      element.pause();
      element.currentTime = 31;
    });
    await page.waitForFunction(() => Object.entries(localStorage).some(([key, value]) => key.startsWith('academiapath.recording.') && value === '31'));
    const stopped = 31;
    await page.reload();
    await ready(page);
    const resumed = page.locator('[data-recording-resumed]');
    await resumed.waitFor();
    assert.ok(Math.abs((await at(page)) - stopped) <= 1);
    assert.ok((await resumed.innerText()).includes(`0:${stopped}`));
    const kept = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('academiapath.recording.')));
    assert.deepEqual(kept.map(([, value]) => value), [String(stopped)], 'seconds only, never the link');
    await page.getByRole('button', { name: p.restart }).click();
    await page.waitForFunction(() => document.querySelector('video')!.currentTime < 1);
    await page.context().close();
  });

  it('ES: previous, next and back to the class; the page only lets video load from SharePoint', async () => {
    const p = MESSAGES.es.communications.recordings.player;
    const { page } = await open('student', 'es', await player(first.eventId));
    await ready(page);
    const nav = page.getByRole('navigation', { name: p.others });
    assert.equal(await nav.locator('[data-recording-nav="previous"]').count(), 0, 'the first one');
    assert.ok(await page.getByRole('button', { name: '1,25x', exact: true }).isVisible());
    assert.deepEqual(await leaks(page, 'es'), []);
    await nav.getByRole('link', { name: `${p.next}: ${second.title}` }).click();
    await page.getByRole('heading', { level: 1, name: second.title }).waitFor();
    await ready(page);
    assert.equal(await nav.locator('[data-recording-nav="next"]').count(), 0, 'the last one');
    await nav.getByRole('link', { name: `${p.previous}: ${first.title}` }).click();
    await page.getByRole('heading', { level: 1, name: first.title }).waitFor();
    await ready(page);
    const blocked = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (event) => resolve(event.effectiveDirective));
          const other = document.createElement('video');
          other.src = 'https://video.example/other.mp4';
          document.body.append(other);
        }),
    );
    assert.equal(blocked, 'media-src');
    await nav.getByRole('link', { name: p.back }).click();
    await page.waitForURL(`${BASE}/courses/${course.courseId}/recordings#recordings-session-${first.eventId}`);
    await page.getByRole('heading', { level: 2, name: first.title }).waitFor();
    await page.context().close();
  });

  it('only members of the course watch it, and students only while it is published to them', async () => {
    const path = await player(second.eventId);
    const id = await recordingId(second.eventId);
    const notAvailable = MESSAGES.en.assignments.book.notAvailableTitle;
    const refused = async (role: Role) => {
      const { page, loaded } = await open(role, 'en', path);
      await page.getByRole('heading', { level: 1, name: notAvailable }).waitFor();
      assert.equal(await page.locator('video').count(), 0);
      assert.equal((await page.request.get(`${BASE}/api/v1/calendar/events/${second.eventId}/recordings/${id}/playback`)).status(), 404);
      assert.equal(loaded.length, 0);
      await page.context().close();
    };
    await refused('ta');
    await apiWrite('instructor', 'PUT', `/calendar/events/${second.eventId}/recordings/${id}/visibility`, { visibleToStudents: false });
    await refused('student');
    const { page } = await open('instructor', 'en', path);
    await ready(page);
    assert.ok(await page.getByText(MESSAGES.en.communications.calendar.session.recordingHidden).isVisible());
    await page.context().close();
    await apiWrite('instructor', 'PUT', `/calendar/events/${second.eventId}/recordings/${id}/visibility`, { visibleToStudents: true });
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a recording that cannot be played: students read that it is not available yet, staff the reason; it works once it is solved`, async () => {
      const p = MESSAGES[locale].communications.recordings.player;
      const path = await player(second.eventId);
      const [{ teams_drive_item_id: file }] = await sql('SELECT teams_drive_item_id FROM session_recordings WHERE id = $1', [await recordingId(second.eventId)]);
      // Somebody changed the folder and the files in it: nothing says which one it is.
      await sql("UPDATE session_recordings SET teams_drive_item_id = NULL WHERE id = $1", [await recordingId(second.eventId)]);
      const { hidden } = await fake<{ hidden: number }>('hide-files', { hidden: true });
      assert.ok(hidden >= 2);
      const student = (await open('student', locale, path)).page;
      const notice = student.locator('[data-recording-unavailable]');
      await notice.waitFor();
      assert.equal(await notice.getAttribute('data-recording-unavailable'), '');
      assert.ok((await notice.innerText()).startsWith(p.unavailable));
      assert.equal(await student.getByText(p.staffReason).count(), 0);
      assert.deepEqual(await leaks(student, locale), []);
      const staff = (await open('instructor', locale, path)).page;
      await staff.locator('[data-recording-unavailable="folder_not_found"]').waitFor();
      assert.ok(await staff.getByText(p.failures.folder_not_found).isVisible());
      assert.deepEqual(await leaks(staff, locale), []);
      await staff.context().close();
      await fake('hide-files', { hidden: false });
      await student.getByRole('button', { name: p.tryAgain }).click();
      await ready(student);
      await student.context().close();
      const [again] = await sql('SELECT teams_drive_item_id FROM session_recordings WHERE id = $1', [await recordingId(second.eventId)]);
      assert.equal(again.teams_drive_item_id, file);
    });
  }

  it('without the permission to read files, staff read exactly that and to choose "Connect again"; the Teams card says so too (EN and ES)', async () => {
    const id = await recordingId(second.eventId);
    const [{ scopes, file }] = await sql('SELECT (SELECT scopes FROM microsoft_teams_connection) AS scopes, teams_drive_item_id AS file FROM session_recordings WHERE id = $1', [id]);
    await sql("UPDATE microsoft_teams_connection SET scopes = array_remove(scopes, 'Files.Read')", []);
    await sql('UPDATE session_recordings SET teams_drive_item_id = NULL WHERE id = $1', [id]);
    try {
      for (const locale of ['en', 'es'] as const) {
        const { failures } = MESSAGES[locale].communications.recordings.player;
        const { teams } = MESSAGES[locale].integrations;
        const staff = (await open('instructor', locale, await player(second.eventId))).page;
        await staff.locator('[data-recording-unavailable="files_not_granted"]').waitFor();
        assert.ok(await staff.getByText(failures.files_not_granted).isVisible());
        assert.ok(failures.files_not_granted.includes('Files.Read') && failures.files_not_granted.includes(teams.reconnect));
        await staff.context().close();
        const admin = (await open('admin', locale, '/admin/integrations')).page;
        await admin.getByText(teams.recordingsNoFiles).waitFor();
        assert.ok(await admin.locator('section', { has: admin.locator('[data-teams-recordings-access]') }).getByRole('button', { name: teams.reconnect }).isVisible());
        await admin.context().close();
      }
    } finally {
      await sql('UPDATE microsoft_teams_connection SET scopes = $1', [scopes]);
      await sql('UPDATE session_recordings SET teams_drive_item_id = $2 WHERE id = $1', [id, file]);
    }
  });

  it('EN: a video that will not play ends as not available instead of asking for links for ever', async () => {
    const { page, loaded } = await open('instructor', 'en', `/courses/${course.courseId}/recordings`);
    await page.context().unroute('https://*.sharepoint.com/**');
    await page.context().route('https://*.sharepoint.com/**', (route) => {
      loaded.push({ url: route.request().url(), status: 403, range: null, referer: null });
      return route.fulfill({ status: 403, body: '' });
    });
    await page.goto(`${BASE}${await player(first.eventId)}`);
    await page.locator('[data-recording-unavailable="browser"]').waitFor();
    assert.ok(new Set(loaded.map((entry) => entry.url)).size <= 3);
    await page.context().close();
  });
});
