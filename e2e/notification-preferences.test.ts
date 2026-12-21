/**
 * AP-NOTIF-01 in the browser: from /notifications the student opens the notification settings, turns announcements
 * off with the keyboard and saves; the setting survives a reload, and a new announcement no longer appears in their
 * notifications. A deadline reminder (an approved assignment due within 24 hours) renders like other notifications.
 * The settings page is checked in Spanish too. Everything runs in an isolated course whose enrollments are closed
 * afterwards, and the student's preferences are restored, so no later suite sees a difference.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle } from './support.ts';

const en = MESSAGES.en.messaging.notifications;
const es = MESSAGES.es.messaging.notifications;
type Preferences = { channels: string[]; preferences: Array<{ type: string; channel: string; enabled: boolean }> };

let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let original: Preferences;
const announcementTitle = 'Muted announcement (AP-NOTIF-01)';
const assignmentTitle = 'Essay due tomorrow (AP-NOTIF-01)';

before(async () => {
  browser = await launch();
  original = await apiGet<Preferences>('student', '/me/notification-preferences');
  course = await isolatedCourse('E2E-NOTIF', 'Notification settings', [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
});

after(async () => {
  await apiWrite('student', 'PUT', '/me/notification-preferences', { preferences: original.preferences });
  await course?.cleanup();
  await browser?.close();
});

describe('notification settings (AP-NOTIF-01)', () => {
  it('a student turns announcements off with the keyboard; the setting persists and the UI reflects it', async () => {
    const ctx = await context(browser, 'en', 'student');
    const page = await ctx.newPage();
    await page.goto(`${BASE}/notifications`);
    await settle(page);
    await page.getByRole('link', { name: en.settings }).click();
    await page.waitForURL(/\/notifications\/preferences$/);
    await settle(page);
    assert.equal(await page.locator('main h1').innerText(), en.preferences.title);

    const announcements = page.getByRole('checkbox', { name: en.preferences.types.announcement, exact: true });
    assert.equal(await announcements.isChecked(), true, 'on by default');
    await announcements.focus();
    await page.keyboard.press('Space');
    assert.equal(await announcements.isChecked(), false);
    await page.getByRole('button', { name: en.preferences.save }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: en.preferences.saved }).waitFor();

    await page.reload();
    await settle(page);
    assert.equal(await page.getByRole('checkbox', { name: en.preferences.types.announcement, exact: true }).isChecked(), false, 'the choice survives a reload');
    assert.equal(await page.getByRole('checkbox', { name: en.preferences.types.deadline_reminder, exact: true }).isChecked(), true, 'other types stay on');
    const stored = await apiGet<Preferences>('student', '/me/notification-preferences');
    assert.equal(stored.preferences.find((p) => p.type === 'announcement' && p.channel === 'in_app')?.enabled, false);

    // A new announcement in the student's course does not reach them.
    const announcement = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/announcements`, { title: announcementTitle, body: 'Body.' });
    await apiWrite('instructor', 'POST', `/announcements/${announcement.id}/publish`, { publishAt: null });
    await page.goto(`${BASE}/notifications`);
    await settle(page);
    await page.getByText(en.loading).waitFor({ state: 'hidden' });
    assert.ok(!(await page.locator('main').innerText()).includes(announcementTitle), 'the muted announcement is not shown');
    await ctx.close();
  });

  it('a deadline reminder renders like other notifications', async () => {
    const dueAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const assignment = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${course.sectionId}/activities`, {
      type: 'assignment',
      title: assignmentTitle,
      instructions: 'Write a short essay.',
      dueAt,
      rubric: [{ title: 'Content', maxPoints: 5 }],
    });
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${assignment.id}/submit`);
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${assignment.id}/review`, { decision: 'approve' });

    const ctx = await context(browser, 'en', 'student');
    const page = await ctx.newPage();
    await page.goto(`${BASE}/notifications`);
    await settle(page);
    const reminder = page.locator('[data-notification="deadline_reminder"]').filter({ hasText: assignmentTitle });
    await reminder.waitFor();
    assert.equal((await reminder.locator('p').innerText()).trim(), en.text.deadline_reminder({ courseCode: 'E2E-NOTIF', activityTitle: assignmentTitle }));
    assert.equal(await reminder.getAttribute('data-read'), 'false');
    assert.equal(await reminder.getByRole('link', { name: en.open }).getAttribute('href'), `/courses/${course.courseId}/activities/${assignment.id}`);
    await ctx.close();
  });

  it('the settings page is fully Spanish in Spanish', async () => {
    const ctx = await context(browser, 'es', 'student');
    const page = await ctx.newPage();
    await page.goto(`${BASE}/notifications/preferences`);
    await settle(page);
    assert.equal(await page.locator('main h1').innerText(), es.preferences.title);
    assert.equal(await page.getByRole('checkbox', { name: es.preferences.types.announcement, exact: true }).isChecked(), false);
    assert.ok(await page.getByRole('button', { name: es.preferences.save }).isVisible());
    assert.deepEqual(await leaks(page, 'es'), []);
    await ctx.close();
  });
});
