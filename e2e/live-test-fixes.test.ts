/**
 * AP-REBUILD-01 C1 small fixes from the live test (run through e2e/run.sh against the production build): "Answers saved."
 * and "Grade saved" beside their buttons, a gradebook whose Student column keeps its width and its place, and the reason
 * a course is not running, with its date. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import { formatPlainDate } from '../apps/web/src/lib/timeZone.ts';
import { apiGet, apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let quizId = '';
let assignmentId = '';

async function open(role: Role, path: string, options: { locale?: Locale; width?: number } = {}): Promise<Page> {
  const page = await (await context(browser, options.locale ?? 'en', role, { width: options.width })).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const box = async (locator: Locator) => (await locator.boundingBox())!;
/** The message stands in the same row as the button (or right under it on a phone). */
async function assertBeside(message: Locator, button: Locator) {
  const [a, b] = [await box(message), await box(button)];
  const gap = Math.max(0, a.x - (b.x + b.width), a.y - (b.y + b.height), b.y - (a.y + a.height));
  assert.ok(gap <= 24, `the message is ${gap}px away from its button`);
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-LIVE-${TAG}`, `Lamp workshop ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  const base = `/courses/${course.courseId}`;
  const create = async (body: object) => (await apiWrite<{ id: string }>('instructor', 'POST', `${base}/sections/${course.sectionId}/activities`, body)).id;
  const approve = async (id: string) => {
    await apiWrite('instructor', 'POST', `${base}/activities/${id}/submit`, {});
    await apiWrite('reviewer', 'POST', `${base}/activities/${id}/review`, { decision: 'approve' });
  };
  const dueAt = new Date(Date.now() + 5 * 86_400_000).toISOString();
  quizId = await create({ type: 'quiz', title: `Lamp quiz ${TAG}`, attemptLimit: 1 });
  for (let n = 1; n <= 6; n += 1) await apiWrite('instructor', 'POST', `${base}/activities/${quizId}/questions`, { type: 'true_false', prompt: `Lamp statement ${n}`, points: 1, correctAnswer: true });
  await approve(quizId);
  for (const title of ['Lamp report', 'Fuel report', 'Watch report', 'Harbour report', 'Signal report', 'Supply report']) {
    const id = await create({ type: 'assignment', title, instructions: 'Write a short report.', dueAt, rubric: [{ title: 'Content', maxPoints: 10 }] });
    await approve(id);
    assignmentId ||= id;
  }
  await apiWrite('student', 'POST', `${base}/activities/${assignmentId}/submissions`, { body: 'The lamp burns for twelve hours.' });
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('live test fixes (AP-REBUILD-01 C1)', () => {
  it('quiz: "Answers saved." shows beside the button and goes away when an answer changes', async () => {
    for (const locale of ['en', 'es'] as const) {
      const q = MESSAGES[locale].quiz;
      const page = await open('student', `/courses/${course.courseId}/activities/${quizId}`, { locale });
      await page.getByRole('button', { name: q.student.start }).or(page.getByRole('link', { name: q.student.resume })).or(page.getByRole('button', { name: q.student.resume })).first().click();
      await page.waitForURL(/\/attempts\//);
      await page.getByRole('radio').first().check();
      const actions = page.getByTestId('attempt-actions');
      const save = actions.getByRole('button', { name: q.attempt.save });
      await save.click();
      const message = actions.getByRole('status').filter({ hasText: q.attempt.saved });
      await message.waitFor();
      await assertBeside(message, actions.getByRole('button', { name: q.attempt.submit }));
      await page.getByRole('radio').nth(3).check();
      await message.waitFor({ state: 'detached' });
      await page.context().close();
    }
  });

  it('assignment: "Grade saved" shows beside the button and goes away when the grade changes', async () => {
    const g = MESSAGES.en.assignments.grading;
    const page = await open('instructor', `/courses/${course.courseId}/activities/${assignmentId}`);
    await page.getByRole('button', { name: g.submissionOf(EMAIL.student) }).click();
    await page.getByLabel(g.pointsLabel('Content', 10)).fill('9');
    const actions = page.getByTestId('grading-actions');
    await actions.getByRole('button', { name: g.save }).click();
    const message = actions.getByRole('status').filter({ hasText: g.saved(9, 10, '18.0 / 20') });
    await message.waitFor();
    await assertBeside(message, actions.getByRole('button', { name: g.save }));
    await page.getByLabel(g.pointsLabel('Content', 10)).fill('8');
    await message.waitFor({ state: 'detached' });
    await page.context().close();
  });

  it('gradebook: the Student column keeps a readable width, stays in place while the grades scroll, and the email takes one line', async () => {
    for (const width of [1440, 1024, 375]) {
      const page = await open('instructor', `/courses/${course.courseId}/grades`, { width });
      const cell = page.locator(`tr[data-student="${EMAIL.student}"] th`);
      await cell.waitFor();
      const at = await box(cell);
      assert.ok(at.width >= (width < 640 ? 150 : 240), `${width}px: the column is ${at.width}px wide`);
      const lines = await cell.locator('a, [title]').evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))));
      assert.ok(lines[0]! <= 2 && lines[1] === 1, `${width}px: name and email take ${lines.join(' and ')} lines`);
      assert.equal(await cell.locator('[title]').getAttribute('title'), EMAIL.student, 'the whole email on hover');
      const moved = await cell.evaluate((node) => {
        const scroller = node.closest('.overflow-x-auto')!;
        scroller.scrollLeft = 400;
        return { scrolled: scroller.scrollLeft, left: node.getBoundingClientRect().left - scroller.getBoundingClientRect().left, background: getComputedStyle(node).backgroundColor };
      });
      assert.ok(moved.scrolled > 0, `${width}px: the table scrolls sideways`);
      assert.ok(Math.abs(moved.left) <= 1, `${width}px: the column stays`);
      assert.equal(moved.background, 'rgb(255, 255, 255)', 'grades do not show through it');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px: the page does not scroll sideways`);
      await page.context().close();
    }
  });

  it('at-risk: says why the course is not running, with the date', async () => {
    const report = `/courses/${course.courseId}/at-risk`;
    const { course: timing } = await apiGet<{ course: object }>('instructor', report);
    const cases = [
      [{ notRunningReason: 'not_started', startsOn: '2027-01-05', endsOn: '2027-04-30' }, 'not_started', '2027-01-05'],
      [{ notRunningReason: 'ended', startsOn: '2026-01-05', endsOn: '2026-04-30' }, 'ended', '2026-04-30'],
    ] as const;
    for (const locale of ['en', 'es'] as const) {
      const m = MESSAGES[locale].atRisk;
      for (const [change, reason, date] of cases) {
        const page = await (await context(browser, locale, 'instructor')).newPage();
        await page.route(`**/api/v1${report}?*`, async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { ...(await response.json()), course: { ...timing, running: false, ...change } } });
        });
        await page.goto(`${BASE}${report}`);
        await settle(page);
        const text = await page.getByTestId('course-timing').innerText();
        assert.equal(text, m.courseNotRunning[reason](formatPlainDate(date, locale)));
        assert.match(text, /202[67]/, 'the date is named');
        assert.deepEqual(await leaks(page, locale), []);
        await page.context().close();
      }
    }
  });
});
