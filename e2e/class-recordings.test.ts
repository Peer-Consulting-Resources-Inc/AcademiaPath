/**
 * Class recordings and the Google Meet join experience (AP-MEET-01) in the browser, run through e2e/run.sh against
 * the production build. The test creates its own published course (ZZ-REC-E2E) with two published sessions: session 1
 * is live now with a Google Meet link, session 2 is tomorrow with another https link. The instructor adds recordings
 * from the course calendar; the student finds them on the Class recordings page and gets one notification each. Its
 * enrollments are made inactive at the end (which also hides the notifications). No demo course or account is changed.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { isGoogleMeet, joinPhase } from '../apps/web/src/components/communications/joinWindow.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const MEET = 'https://meet.google.com/abc-defg-hij';
const OTHER = 'https://zoom.example.edu/j/123456';
const VIDEO = 'https://drive.example.edu/file/d/networks-1/view';
const MINUTE = 60_000;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
const ids = {} as Record<'live' | 'tomorrow', string>;
type Notification = { type: string; data: Record<string, string>; link: string };

before(async () => {
  browser = await launch();
  course = await isolatedCourse('ZZ-REC-E2E', 'Recorded Networks', [
    ['instructor', 'instructor'],
    ['ta', 'non_editing_instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  const now = Date.now();
  const event = (title: string, startsAt: number, endsAt: number, session: Record<string, unknown>) =>
    apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/calendar/events`, {
      title,
      allDay: false,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      timeZone: 'America/Lima',
      status: 'published',
      session,
    });
  ids.live = (await event('Routing live', now - 5 * MINUTE, now + 90 * MINUTE, { number: 1, deliveryMode: 'live_online', joinUrl: MEET, unitIds: [course.sectionId] })).id;
  ids.tomorrow = (await event('Switching tomorrow', now + 24 * 60 * MINUTE, now + 26 * 60 * MINUTE, { number: 2, deliveryMode: 'live_online', joinUrl: OTHER })).id;
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

async function open(locale: Locale, role: Role, path: string, width = 1440): Promise<Page> {
  const ctx = await context(browser, locale, role, { width });
  const page = await ctx.newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}

describe('class recordings and Google Meet (AP-MEET-01)', () => {
  it('the join window: from 15 minutes before the start until the end; all-day sessions on their dates (Lima)', () => {
    const timed = { allDay: false, startsAt: '2027-04-05T19:00:00-05:00', endsAt: '2027-04-05T21:00:00-05:00', timeZone: 'America/Lima' };
    assert.equal(joinPhase(timed, new Date('2027-04-05T18:44:59-05:00')), 'before');
    assert.equal(joinPhase(timed, new Date('2027-04-05T18:45:00-05:00')), 'open');
    assert.equal(joinPhase(timed, new Date('2027-04-05T20:59:59-05:00')), 'open');
    assert.equal(joinPhase(timed, new Date('2027-04-05T21:00:00-05:00')), 'ended');
    const allDay = { allDay: true, startsAt: '2027-04-05T05:00:00Z', endsAt: '2027-04-06T05:00:00Z', startDate: '2027-04-05', endDate: '2027-04-05', timeZone: 'America/Lima' };
    assert.equal(joinPhase(allDay, new Date('2027-04-05T04:59:00Z')), 'before', '23:59 on the 4th in Lima');
    assert.equal(joinPhase(allDay, new Date('2027-04-05T05:00:00Z')), 'open', 'midnight in Lima');
    assert.equal(joinPhase(allDay, new Date('2027-04-06T04:59:00Z')), 'open');
    assert.equal(joinPhase(allDay, new Date('2027-04-06T05:00:00Z')), 'ended');
    assert.equal(isGoogleMeet(MEET), true);
    for (const url of [OTHER, 'https://meet.google.com.evil.example/x', 'https://notmeet.google.com/x', 'not a url']) assert.equal(isGoogleMeet(url), false, url);
  });

  it('EN: the instructor adds recordings from the session with the keyboard, reorders and checks the link rules', async () => {
    const s = MESSAGES.en.communications.calendar.session;
    const page = await open('en', 'instructor', `/courses/${course.courseId}/calendar`);
    const live = page.locator('[data-agenda] [data-event="Routing live"]');
    const manage = live.getByRole('button', { name: s.manageRecordings(0) });
    await manage.focus();
    await page.keyboard.press('Enter');
    const form = live.locator('form[data-recording-form]');
    await form.getByLabel(s.recordingTitle).fill('Routing, part 1');
    await form.getByLabel(s.recordingUrl).fill('http://drive.example.edu/insecure');
    await form.getByRole('button', { name: s.addRecording }).click();
    await form.getByText(s.recordingUrlInvalid).waitFor();
    await form.getByLabel(s.recordingUrl).fill(VIDEO);
    await form.getByLabel(s.recordingUrl).press('Enter');
    await live.getByText(s.recordingAdded).waitFor();
    await form.getByLabel(s.recordingTitle).fill('Routing, part 2');
    await form.getByLabel(s.recordingUrl).fill(`${VIDEO}?part=2`);
    await form.getByRole('button', { name: s.addRecording }).click();
    await live.locator('[data-manage-recording="Routing, part 2"]').waitFor();
    assert.equal(await live.getByRole('button', { name: s.closeRecordings }).getAttribute('aria-expanded'), 'true');
    // Reorder with the keyboard: part 2 moves up.
    await live.getByRole('button', { name: s.moveUp('Routing, part 2') }).focus();
    await page.keyboard.press('Enter');
    await live.getByText(s.recordingsReordered).waitFor();
    // The list is read again after the message.
    await live.locator('[data-manage-recording]').first().and(live.locator('[data-manage-recording="Routing, part 2"]')).waitFor();
    const order = await live.locator('[data-manage-recording]').evaluateAll((items) => items.map((item) => item.getAttribute('data-manage-recording')));
    assert.deepEqual(order, ['Routing, part 2', 'Routing, part 1']);
    // Staff always see the join links; the Meet one is labelled as such.
    const meet = live.getByRole('link', { name: s.joinMeet });
    assert.deepEqual([await meet.getAttribute('href'), await meet.getAttribute('target'), await meet.getAttribute('rel')], [MEET, '_blank', 'noopener noreferrer']);
    const tomorrow = page.locator('[data-agenda] [data-event="Switching tomorrow"]');
    assert.equal(await tomorrow.getByRole('link', { name: s.join }).getAttribute('href'), OTHER, 'staff see the link outside the window');
    assert.equal(await tomorrow.getByRole('link', { name: s.joinMeet }).count(), 0);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: the student finds the recordings on the Class recordings page, joins Google Meet now and waits for tomorrow`, async () => {
      const t = MESSAGES[locale];
      const s = t.communications.calendar.session;
      const page = await open(locale, 'student', `/courses/${course.courseId}`);
      // AP-UI-02: Live classes in the course navigation, then the Recordings tab.
      await page.locator('aside nav').getByRole('link', { name: t.nav.liveClasses }).click();
      await page.waitForURL(new RegExp(`/courses/${course.courseId}/calendar$`));
      await page.getByRole('navigation', { name: t.nav.liveClasses }).getByRole('link', { name: t.nav.recordings }).click();
      await page.waitForURL(new RegExp(`/courses/${course.courseId}/recordings$`));
      await settle(page);
      assert.equal(await page.locator('main h1').innerText(), t.communications.recordings.title);
      const session = page.locator('[data-recordings-session="1"]');
      assert.ok(await session.getByText('Unit 1', { exact: false }).first().isVisible());
      const links = session.locator('[data-recording]');
      assert.deepEqual(await links.evaluateAll((items) => items.map((item) => item.getAttribute('data-recording'))), ['Routing, part 2', 'Routing, part 1']);
      const first = links.first().getByRole('link');
      assert.deepEqual([await first.getAttribute('href'), await first.getAttribute('target'), await first.getAttribute('rel')], [`${VIDEO}?part=2`, '_blank', 'noopener noreferrer']);
      assert.equal(await links.first().locator('[data-recording-host]').innerText(), '(drive.example.edu)');
      assert.equal(await page.locator('[data-recordings-session="2"]').count(), 0, 'sessions without recordings are not listed');
      assert.deepEqual(await leaks(page, locale), []);

      await page.goto(`${BASE}/courses/${course.courseId}/calendar`);
      await settle(page);
      const live = page.locator('[data-agenda] [data-event="Routing live"]');
      await live.locator('[data-join-state="open"]').waitFor();
      const join = live.getByRole('link', { name: s.joinMeet });
      assert.deepEqual([await join.getAttribute('href'), await join.getAttribute('target'), await join.getAttribute('rel')], [MEET, '_blank', 'noopener noreferrer']);
      assert.ok(await live.getByText(s.joinOpen).isVisible());
      const tomorrow = page.locator('[data-agenda] [data-event="Switching tomorrow"]');
      assert.equal(await tomorrow.locator('[data-join-class]').count(), 0, 'no join link before the window opens');
      assert.ok(await tomorrow.getByText(s.joinLater).isVisible());
      assert.equal(await page.locator('[data-recordings-manager]').count(), 0, 'students cannot manage recordings');
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }

  it('the student has one notification per recording, linked to the Class recordings page, and the type is in the settings', async () => {
    const notifications = (await apiGet<{ items: Notification[] }>('student', '/me/notifications')).items.filter((n) => n.type === 'recording_available' && n.data.courseCode === 'ZZ-REC-E2E');
    assert.deepEqual(notifications.map((n) => n.data.recordingTitle).sort(), ['Routing, part 1', 'Routing, part 2']);
    assert.ok(notifications.every((n) => n.link === `/courses/${course.courseId}/recordings`));
    const en = MESSAGES.en.messaging.notifications;
    const page = await open('en', 'student', '/notifications');
    await page.getByText(en.loading).waitFor({ state: 'hidden' });
    const item = page.locator('[data-notification="recording_available"]').filter({ hasText: 'Routing, part 1' });
    assert.equal(await item.innerText().then((text) => text.includes(en.text.recording_available({ courseCode: 'ZZ-REC-E2E', sessionNumber: '1', recordingTitle: 'Routing, part 1' }))), true);
    assert.equal(await item.getByRole('link', { name: en.open }).getAttribute('href'), `/courses/${course.courseId}/recordings`);
    await page.goto(`${BASE}/notifications/preferences`);
    await settle(page);
    assert.equal(await page.getByRole('checkbox', { name: en.preferences.types.recording_available, exact: true }).isChecked(), true);
    await page.context().close();
    const es = MESSAGES.es.messaging.notifications;
    const spanish = await open('es', 'student', '/notifications/preferences');
    assert.ok(await spanish.getByRole('checkbox', { name: es.preferences.types.recording_available, exact: true }).isVisible());
    assert.deepEqual(await leaks(spanish, 'es'), []);
    await spanish.context().close();
  });

  it('teaching assistants and the design team see the recordings but cannot manage them', async () => {
    for (const role of ['ta', 'reviewer'] as const) {
      const page = await open('en', role, `/courses/${course.courseId}/recordings`);
      assert.equal(await page.locator('[data-recordings-session="1"] [data-recording]').count(), 2, role);
      await page.goto(`${BASE}/courses/${course.courseId}/calendar`);
      await settle(page);
      await page.locator('[data-agenda] [data-event="Routing live"]').waitFor();
      assert.equal(await page.locator('[data-recordings-manager]').count(), 0, `${role}: no manager`);
      await page.context().close();
    }
  });
});
