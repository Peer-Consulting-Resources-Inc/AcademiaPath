/**
 * AP-REBUILD-01 C1, the one time zone rule: every time is shown in the institution's time zone (America/Lima here) and
 * names it, whatever zone the device is in. The device is in Istanbul (GMT+3), where a deadline used to read differently
 * on the assignment page than in the chapters. Synthetic data; run through e2e/run.sh.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { fromZonedInput, institutionZone, setInstitutionZone, toZonedInput, zoneOptions } from '../apps/web/src/lib/timeZone.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, MESSAGES, settle, type Locale, type Role } from './support.ts';

const ZONE = 'America/Lima';
const DEVICE = 'Europe/Istanbul';
const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Lighthouse report ${TAG}`;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let assignment: string;
let dueAt: string;

const open = async (role: Role, locale: Locale, pathname: string): Promise<Page> => {
  const page = await (await context(browser, locale, role, { timeZone: DEVICE })).newPage();
  await page.goto(`${BASE}${pathname}`);
  await settle(page);
  return page;
};
/** The text every page must show: the browser's own locale data in the institution's zone. */
const expected = (page: Page, locale: Locale, iso: string) =>
  page.evaluate(([value, tag, zone]) => `${new Date(value).toLocaleString(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' })} (${zone})`, [iso, locale === 'es' ? 'es-PE' : 'en-US', ZONE] as const);

describe('the time zone module', () => {
  it('reads and writes form times in the institution zone, through a change of offset too', () => {
    assert.equal(institutionZone(), ZONE);
    assert.equal(toZonedInput('2027-03-10T20:00:00.000Z'), '2027-03-10T15:00');
    assert.equal(fromZonedInput('2027-03-10T15:00'), '2027-03-10T20:00:00.000Z');
    assert.deepEqual([toZonedInput(null), fromZonedInput(''), fromZonedInput('2027-13-40T99:00')], ['', null, null]);
    setInstitutionZone('Not/AZone');
    assert.equal(institutionZone(), ZONE, 'an unknown zone is ignored');
    setInstitutionZone('Europe/Madrid');
    // Summer time starts on 28 March 2027 in Madrid.
    assert.deepEqual(['2027-03-27T12:00', '2027-03-29T12:00'].map(fromZonedInput), ['2027-03-27T11:00:00.000Z', '2027-03-29T10:00:00.000Z']);
    assert.equal(zoneOptions()[0], 'Europe/Madrid');
    setInstitutionZone(ZONE);
    assert.equal(new Set(zoneOptions('Asia/Tokyo')).size, zoneOptions('Asia/Tokyo').length);
  });

  it('is the only place that turns an instant into text or a typed time into an instant', () => {
    const root = path.join(import.meta.dirname, '..', 'apps/web/src');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && file !== path.join('lib', 'timeZone.ts'));
    assert.ok(files.length > 100);
    const found = files.flatMap((file) => {
      const text = readFileSync(path.join(root, file), 'utf8');
      const lines = text.split('\n').filter((line) => /toLocale(Date|Time)String\(|DateTimeFormat\(|dateStyle|timeStyle/.test(line) && !line.includes('timeZone'));
      return [...lines.map((line) => `${file}: ${line.trim()}`), ...(text.includes('"datetime-local"') && !text.includes('fromZonedInput(') ? [`${file}: a time field without the institution's zone`] : [])];
    });
    assert.deepEqual(found, []);
  });
});

describe('one time zone on every page (AP-REBUILD-01 C1)', () => {
  before(async () => {
    browser = await launch();
    course = await isolatedCourse(`ZZ-ZONE-${TAG}`, `Lighthouse keeping ${TAG}`, [['instructor', 'instructor'], ['student', 'student']]);
    // 3:00 PM in Lima, 11:00 PM in Istanbul.
    dueAt = `${new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)}T20:00:00.000Z`;
    assignment = (await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${course.sectionId}/activities`, { type: 'assignment', title: TITLE, instructions: 'Describe one night of the watch.', dueAt, rubric: [{ title: 'Clarity', maxPoints: 20 }] })).id;
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${assignment}/publish`);
  });
  after(async () => {
    await browser?.close();
    await course?.cleanup();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a deadline reads the same in the course, on its own page, on the calendar and on the dashboard`, async () => {
      for (const pathname of [`/courses/${course.courseId}`, `/courses/${course.courseId}/activities/${assignment}`, `/dashboard`]) {
        const page = await open('student', locale, pathname);
        const text = await expected(page, locale, dueAt);
        assert.match(text, /\s3:00/);
        await page.locator('main').getByText(text).first().waitFor();
        assert.doesNotMatch(await page.locator('main').innerText(), /GMT|11:00/, pathname);
        await page.context().close();
      }
      const calendar = await open('student', locale, `/courses/${course.courseId}/calendar`);
      await calendar.getByText(new RegExp(`0?3:00\\s(PM|p\\.\\sm\\.) \\(${ZONE}\\)`)).first().waitFor();
      await calendar.context().close();
    });
  }

  it('staff type the due date in the institution zone, whatever zone their device is in', async () => {
    const f = MESSAGES.en.content.form;
    const page = await open('instructor', 'en', `/courses/${course.courseId}/activities/${assignment}`);
    await page.getByRole('button', { name: MESSAGES.en.content.review.edit, exact: true }).click();
    const due = page.getByLabel(f.dueAt);
    assert.equal(await due.inputValue(), `${dueAt.slice(0, 10)}T15:00`);
    await page.getByText(f.dueAtHint(ZONE)).waitFor();
    await due.fill(`${dueAt.slice(0, 10)}T18:30`);
    await page.locator('form').filter({ has: due }).locator('button[type="submit"]').first().click();
    await due.waitFor({ state: 'detached' });
    const saved = await apiGet<{ content: { dueAt: string } }>('instructor', `/courses/${course.courseId}/activities/${assignment}`);
    assert.equal(new Date(saved.content.dueAt).toISOString(), new Date(`${dueAt.slice(0, 10)}T18:30:00-05:00`).toISOString());
    await page.context().close();
  });
});
