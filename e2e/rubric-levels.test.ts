/**
 * AP-RUBRIC-01 in the browser (run through e2e/run.sh against the production build): an instructor authors a rubric
 * with performance levels in the content form (keyboard, inline errors), the design team approves it, the student sees
 * the levels and submits, the instructor grades by level with comments using the keyboard (radio groups, live total)
 * and releases, and the student then sees the chosen levels and comments, in English and in Spanish. The course is
 * isolated (isolatedCourse) and its enrollments are made inactive at the end. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Levels essay ${TAG}`;
const COMMENT = `Strong examples; cite one more source. ${TAG}`;
const ANSWER = `My essay on service value, with two examples. ${TAG}`;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let assignmentId = '';

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const assignmentPath = () => `/courses/${course.courseId}/activities/${assignmentId}`;

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-LVL-${TAG}`, `Rubric levels course ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('rubric performance levels and comments (AP-RUBRIC-01)', () => {
  it('EN: the instructor adds levels with the keyboard; inline errors explain the point rules', async () => {
    const t = MESSAGES.en;
    const r = t.assignments.rubric;
    const page = await open('instructor', 'en', `/courses/${course.courseId}`);
    const unit = page.locator(`#section-${course.sectionId}`);
    await unit.getByRole('button', { name: t.content.section.addContent }).click();
    const prefix = `#new-${course.sectionId}`;
    await page.locator(`${prefix}-type`).selectOption('assignment');
    await page.locator(`${prefix}-title`).fill(TITLE);
    await page.locator(`${prefix}-assignment-instructions`).fill('Explain how the service value system creates value, with examples.');
    const due = new Date(Date.now() + 7 * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    await page.locator(`${prefix}-due`).fill(`${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T18:00`);
    await page.locator(`${prefix}-criterion-0-title`).fill('Content');
    await page.locator(`${prefix}-criterion-0-points`).fill('5');
    // Keyboard: Tab to "Grade by performance levels" and press Enter.
    await page.locator(`${prefix}-criterion-0-description`).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const levels = page.locator('[data-criterion-editor="1"] [data-levels-editor]');
    await levels.waitFor();
    const level = (n: number, field: 'title' | 'points' | 'description') => page.locator(`${prefix}-criterion-0-level-${n}-${field}`);
    assert.equal(await level(0, 'points').inputValue(), '5', 'the top level starts at the criterion maximum');
    assert.equal(await level(1, 'points').inputValue(), '0');
    await level(0, 'title').fill('Excellent');
    await level(0, 'description').fill('Accurate, complete and well supported.');
    await level(1, 'title').fill('Developing');
    await levels.getByRole('button', { name: r.addLevel }).press('Enter');
    await level(2, 'title').fill('Good');
    await level(2, 'points').fill('3');
    // "Good" (3) sits below "Developing" (0): the form explains the rule next to the level and does not save.
    await page.getByRole('button', { name: t.content.section.saveDraft }).click();
    await page.getByText(r.levelDescending).waitFor();
    assert.equal(await level(2, 'points').getAttribute('aria-invalid'), 'true');
    // Move "Good" up with the keyboard.
    await levels.getByRole('button', { name: r.moveLevelUp(3) }).press('Enter');
    assert.deepEqual([await level(1, 'title').inputValue(), await level(2, 'title').inputValue()], ['Good', 'Developing']);
    // A second criterion, graded by points.
    await page.getByRole('button', { name: r.add }).click();
    await page.locator(`${prefix}-criterion-1-title`).fill('Style');
    await page.locator(`${prefix}-criterion-1-points`).fill('2');
    await page.getByRole('button', { name: t.content.section.saveDraft }).click();
    await unit.getByRole('link', { name: TITLE }).waitFor();
    assert.equal(await page.getByText(r.levelDescending).count(), 0);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const units = await apiGet<{ items: Array<{ id: string; title: string; content: { rubric: Array<{ title: string; levels: Array<{ title: string; points: number }> }> } }> }>(
      'instructor',
      `/courses/${course.courseId}/sections/${course.sectionId}/activities?limit=100`,
    );
    const created = units.items.find((a) => a.title === TITLE)!;
    assert.deepEqual(created.content.rubric.map((c) => [c.title, c.levels.map((l) => [l.title, l.points])]), [
      ['Content', [['Excellent', 5], ['Good', 3], ['Developing', 0]]],
      ['Style', []],
    ]);
    assignmentId = created.id;
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${assignmentId}/submit`, {});
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${assignmentId}/review`, { decision: 'approve' });
  });

  it('EN: the student sees the levels before submitting, then submits', async () => {
    const t = MESSAGES.en.assignments;
    const page = await open('student', 'en', assignmentPath());
    const scale = page.getByRole('list', { name: t.summary.levelsOf('Content') });
    assert.deepEqual(await scale.locator('[data-level]').evaluateAll((items) => items.map((item) => item.getAttribute('data-level'))), ['Excellent', 'Good', 'Developing']);
    assert.ok(await scale.getByText('Accurate, complete and well supported.').isVisible());
    await page.locator('#submission-body').fill(ANSWER);
    await page.getByRole('button', { name: t.student.submit, exact: true }).click();
    await page.getByRole('button', { name: t.student.confirmSubmit, exact: true }).click();
    await page.getByText(t.student.recorded).waitFor();
    await page.context().close();
  });

  it('EN: the instructor grades by level with the keyboard, adds comments, sees a live total and releases', async () => {
    const g = MESSAGES.en.assignments.grading;
    const page = await open('instructor', 'en', assignmentPath());
    await page.getByRole('button', { name: g.submissionOf(EMAIL.student) }).click();
    const group = page.getByRole('radiogroup', { name: g.levelGroup('Content', 5) });
    await group.waitFor();
    assert.equal(await group.getByRole('radio').count(), 3);
    // Arrow keys move the choice within the group (native radio-group behaviour).
    await group.getByRole('radio', { name: g.levelOption('Excellent', 5) }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    assert.equal(await group.getByRole('radio', { name: g.levelOption('Good', 3) }).isChecked(), true);
    await page.getByLabel(g.pointsLabel('Style', 2)).fill('2');
    await page.getByText(g.liveTotal(5, 7)).waitFor();
    await page.getByLabel(g.comment('Content')).fill(COMMENT);
    await page.getByRole('button', { name: g.save }).press('Enter');
    await page.getByText(g.saved(5, 7, '14.3 / 20')).waitFor();
    // Nothing is released yet: the student sees no level and no comment.
    const before = await apiGet<{ submission: { grade: unknown } }>('student', `${assignmentPath()}/submissions/mine`);
    assert.equal(before.submission.grade, null);
    await page.getByRole('button', { name: g.release }).click();
    await page.getByText(MESSAGES.en.assignments.release.released(1)).waitFor();
    await page.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: after release the student sees the chosen level highlighted and the comment`, async () => {
      const t = MESSAGES[locale].assignments;
      const page = await open('student', locale, assignmentPath());
      const content = page.locator('[data-released-criterion="Content"]');
      await content.waitFor();
      const chosen = content.locator('[data-chosen="true"]');
      assert.equal(await chosen.getAttribute('data-level'), 'Good');
      assert.equal(await chosen.getAttribute('aria-current'), 'true');
      assert.ok(await chosen.getByText(t.released.chosen).isVisible());
      assert.deepEqual(await content.locator('[data-level]').evaluateAll((items) => items.map((item) => item.getAttribute('data-level'))), ['Excellent', 'Good', 'Developing']);
      assert.equal(await content.locator('[data-criterion-comment]').innerText(), `${t.released.comment}: ${COMMENT}`);
      assert.ok((await page.locator('[data-released-criterion="Style"]').innerText()).includes(t.released.criterionScore(2, 2)));
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }
});
