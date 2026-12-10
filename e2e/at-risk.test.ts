/**
 * AP-ANALYTICS-01 at-risk students in the browser (run through e2e/run.sh against the production build). An isolated
 * course has one approved assignment whose due date passed two days ago and the student (enrolled ten days ago) never
 * submitted it. With pace and
 * inactivity effectively off (100 points, 180 days: they depend on today's date), the student has one signal: medium.
 * The instructor sees the flag with a readable reason, lowers "overdue assignments that alone mean high risk" to 1 with
 * the keyboard, and the flag becomes high; the same in Spanish; the CSV downloads; a non-editing instructor reads it
 * without the form; the student is refused, in English and in Spanish. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, sessionCookies, settle, API, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Overdue essay ${TAG}`;
const THRESHOLDS = { lowGradePercent: 60, minReleasedGrades: 2, inactivityDays: 180, paceGapPoints: 100, missingWorkHigh: 2 };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;

async function open(role: Role, locale: Locale): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}/courses/${course.courseId}/at-risk`);
  await settle(page);
  return page;
}
const studentRow = (page: Page) => page.locator(`[data-risk-student="${EMAIL.student}"]`);

/** Runs SQL on the run's disposable database. */
async function sql(query: string, params: unknown[]) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(query, params);
  } finally {
    await client.end();
  }
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-RISK-${TAG}`, `Seminar ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['ta', 'non_editing_instructor'],
    ['student', 'student'],
  ]);
  const dueAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const { id } = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${course.sectionId}/activities`, {
    type: 'assignment',
    title: TITLE,
    instructions: 'Write a short essay.',
    dueAt,
    rubric: [{ title: 'Content', maxPoints: 10 }],
  });
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${id}/submit`, {});
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${id}/review`, { decision: 'approve' });
  // The enrollments started before the assignment closed (a deadline that passed before a student enrolled never counts).
  await sql("UPDATE enrollments SET created_at = now() - interval '10 days', activated_at = now() - interval '10 days' WHERE course_id = $1", [course.courseId]);
  await apiWrite('instructor', 'PUT', `/courses/${course.courseId}/at-risk/thresholds`, THRESHOLDS);
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('at-risk students report (AP-ANALYTICS-01)', () => {
  it('EN: the instructor sees the flag and its reason, raises it with a threshold changed by keyboard, and exports the CSV', async () => {
    const m = MESSAGES.en.atRisk;
    const page = await open('instructor', 'en');
    await page.getByRole('heading', { level: 1, name: m.title }).waitFor();
    assert.ok(await page.getByText(m.notice).isVisible(), 'the "not a judgement" notice');
    assert.ok(await page.getByRole('navigation').getByRole('link', { name: MESSAGES.en.nav.atRisk }).first().isVisible(), 'in the course navigation');
    const row = studentRow(page);
    await row.waitFor();
    assert.equal(await row.getAttribute('data-risk-level'), 'medium');
    assert.equal(await row.locator('[data-risk-signal="missing_work"]').innerText(), m.reasons.missingWork(1));
    assert.ok((await row.innerText()).includes(TITLE), 'the overdue assignment is named');
    assert.equal(await page.locator('[data-risk-count="medium"]').innerText(), '1');
    // The student's name links to their gradebook row.
    assert.match((await row.getByRole('link').getAttribute('href')) ?? '', new RegExp(`/courses/${course.courseId}/grades/students/[0-9a-f-]{36}$`));

    // Keyboard only: focus the threshold, replace its value, Enter submits the form.
    const field = page.getByLabel(m.settings.fields.missingWorkHigh);
    await field.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1');
    await page.keyboard.press('Enter');
    await page.getByText(m.settings.saved).waitFor();
    await page.waitForFunction((email) => document.querySelector(`[data-risk-student="${email}"]`)?.getAttribute('data-risk-level') === 'high', EMAIL.student);
    assert.equal(await page.locator('[data-risk-count="high"]').innerText(), '1');
    assert.equal(await page.locator('[data-risk-count="medium"]').innerText(), '0');
    // An invalid value is explained next to the field and nothing is sent.
    await field.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('0');
    await page.keyboard.press('Enter');
    await page.getByText(m.settings.invalid(1, 50)).waitFor();
    assert.equal(await field.getAttribute('aria-invalid'), 'true');

    // The level filter, by keyboard.
    await page.getByLabel(m.filter, { exact: true }).selectOption('none');
    await page.getByText(m.noMatches).waitFor();
    await page.getByLabel(m.filter, { exact: true }).selectOption('high');
    await studentRow(page).waitFor();

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: m.exportCsv }).click()]);
    assert.equal(download.suggestedFilename(), `at-risk-ZZ-RISK-${TAG}.csv`);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('ES: the same report in Spanish, with the reason in Spanish; a non-editing instructor reads it without the form', async () => {
    const m = MESSAGES.es.atRisk;
    const page = await open('instructor', 'es');
    await page.getByRole('heading', { level: 1, name: m.title }).waitFor();
    const row = studentRow(page);
    await row.waitFor();
    assert.equal(await row.getAttribute('data-risk-level'), 'high');
    assert.equal(await row.locator('[data-risk-signal="missing_work"]').innerText(), m.reasons.missingWork(1));
    assert.ok((await row.innerText()).includes(m.levels.high));
    assert.ok(await page.getByText(m.notice).isVisible());
    assert.deepEqual(await leaks(page, 'es'), []);
    // AP-FIX-02: the CSV gives the reasons in Spanish too; the column headers stay the same machine names.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: m.exportCsv }).click()]);
    const csv = await readFile((await download.path())!, 'utf8');
    assert.ok(csv.includes('"reasons"') && csv.includes('"student_email"'), 'stable headers');
    assert.ok(csv.includes('1 tarea vencida sin entrega'), 'the reason in Spanish');
    assert.ok(!csv.includes('overdue assignment'), 'not in English');
    await page.context().close();

    const ta = await open('ta', 'es');
    await studentRow(ta).waitFor();
    assert.equal(await ta.locator('form input[type="number"]').count(), 0, 'no thresholds form');
    assert.ok(await ta.getByText(m.settings.readOnly).isVisible());
    await ta.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: the student is refused (no report, no link, 403 from the API)`, async () => {
      const page = await open('student', locale);
      await page.getByRole('heading', { level: 1, name: MESSAGES[locale].courses.notAvailableTitle }).waitFor();
      assert.equal(await page.locator('[data-risk-table], [data-risk-summary], [data-risk-thresholds]').count(), 0);
      assert.equal(await page.getByRole('link', { name: MESSAGES[locale].nav.atRisk }).count(), 0, 'not in the navigation');
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
      const cookie = (await sessionCookies('student')).map((c) => `${c.name}=${c.value}`).join('; ');
      assert.equal((await fetch(`${API}/courses/${course.courseId}/at-risk`, { headers: { cookie } })).status, 403);
    });
  }
});
