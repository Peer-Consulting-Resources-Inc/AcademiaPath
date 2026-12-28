/**
 * AP-RUBRIC-02 in the browser (run through e2e/run.sh against the production build), with the keyboard:
 * - EN: an instructor saves an assignment's rubric as a course template, applies it to another assignment (replacing
 *   its criteria after a warning), and the applied rubric goes through approval before the student sees it; the
 *   course "Rubrics" page lists the template (editable) and the shared ones (read-only), and editing or deleting the
 *   template there leaves the assignment unchanged.
 * - ES: an administrator creates a shared template on "Rúbricas compartidas", and the instructor of another course
 *   applies it there; that course's "Rúbricas" page never lists the first course's template.
 * Two isolated courses (isolatedCourse) whose enrollments are made inactive at the end; the shared template is deleted.
 * Synthetic content only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const COURSE_TEMPLATE = `Essay rubric ${TAG}`;
const SHARED_TEMPLATE = `Rúbrica de exposición ${TAG}`;
const DUE = new Date(Date.now() + 14 * 86_400_000).toISOString();
const SOURCE_RUBRIC = [
  { title: 'Argument', maxPoints: 6, levels: [{ title: 'Strong', points: 6 }, { title: 'Partial', points: 3 }, { title: 'Missing', points: 0 }] },
  { title: 'Sources', maxPoints: 4 },
];
type Criterion = { id: string; title: string; maxPoints: number; levels: Array<{ id: string; title: string; points: number }> };
type Template = { id: string; scope: 'course' | 'shared'; title: string; criteria: Criterion[] };
type StaffActivity = { content: { rubric: Criterion[] }; review: { status: string }; liveVersion: { content: { rubric: Criterion[] } } | null };
const shape = (criteria: Criterion[]) => criteria.map((c) => [c.title, c.maxPoints, c.levels.map((l) => [l.title, l.points])]);
const idsOf = (criteria: Criterion[]) => criteria.flatMap((c) => [c.id, ...c.levels.map((l) => l.id)]);

let browser: Browser;
let courseA: Awaited<ReturnType<typeof isolatedCourse>>;
let courseB: Awaited<ReturnType<typeof isolatedCourse>>;
const ids = { source: '', target: '', other: '', shared: '' };

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const activityPath = (courseId: string, activityId: string) => `/courses/${courseId}/activities/${activityId}`;
const staffView = (courseId: string, activityId: string) => apiGet<StaffActivity>('instructor', activityPath(courseId, activityId));

/** An approved assignment (instructor writes, design team approves). */
async function approvedAssignment(course: { courseId: string; sectionId: string }, title: string, rubric: unknown[]): Promise<string> {
  const id = (await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${course.sectionId}/activities`, { type: 'assignment', title, instructions: 'Write and support an argument.', dueAt: DUE, rubric })).id;
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${id}/submit`, {});
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${id}/review`, { decision: 'approve' });
  return id;
}

/** Opens the assignment's edit form with the keyboard. */
async function editForm(page: Page, locale: Locale): Promise<void> {
  await page.getByRole('button', { name: MESSAGES[locale].content.review.edit, exact: true }).press('Enter');
  await page.locator('[data-rubric-templates]').waitFor();
}

/** "Apply template" with the keyboard: choose `title`, confirm replacing the existing criteria. */
async function applyWithKeyboard(page: Page, locale: Locale, title: string): Promise<void> {
  const m = MESSAGES[locale].assignments.templates;
  await page.getByRole('button', { name: m.apply }).press('Enter');
  const option = page.locator(`[data-template-option="${title}"] input[type="radio"]`);
  await option.waitFor();
  await option.focus();
  await page.keyboard.press('Space');
  assert.equal(await option.isChecked(), true);
  await page.getByRole('button', { name: m.applyChosen, exact: true }).press('Enter');
  // The assignment already has criteria: a warning first, then "Replace the criteria".
  await page.getByRole('alert').filter({ hasText: m.replaceConfirm }).waitFor();
  await page.getByRole('button', { name: m.replace }).press('Enter');
  await page.locator('[data-template-notice]').filter({ hasText: m.appliedStored(title) }).waitFor();
}

withContentReview();
before(async () => {
  browser = await launch();
  const members: Array<[Role, 'instructor' | 'design_team' | 'student']> = [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ];
  courseA = await isolatedCourse(`ZZ-TPA-${TAG}`, `Ethics seminar ${TAG}`, members);
  courseB = await isolatedCourse(`ZZ-TPB-${TAG}`, `Seminario de ética ${TAG}`, members);
  ids.source = await approvedAssignment(courseA, `Source essay ${TAG}`, SOURCE_RUBRIC);
  ids.target = await approvedAssignment(courseA, `Second essay ${TAG}`, [{ title: 'Placeholder', maxPoints: 5 }]);
  ids.other = await approvedAssignment(courseB, `Exposición ${TAG}`, [{ title: 'Provisional', maxPoints: 5 }]);
});
after(async () => {
  if (ids.shared) await apiWrite('admin', 'DELETE', `/rubric-templates/${ids.shared}`).catch(() => undefined);
  await browser?.close();
  await courseA?.cleanup();
  await courseB?.cleanup();
});

describe('reusable rubric templates (AP-RUBRIC-02)', () => {
  it('EN: the instructor saves an assignment rubric as a course template with the keyboard', async () => {
    const m = MESSAGES.en.assignments.templates;
    const page = await open('instructor', 'en', activityPath(courseA.courseId, ids.source));
    await editForm(page, 'en');
    await page.getByRole('button', { name: m.saveAs }).press('Enter');
    // The panel moves focus to its first field (the title, prefilled with the assignment title).
    const title = page.getByLabel(m.templateTitle);
    await page.waitForFunction(() => document.activeElement?.id?.endsWith('-template-title'));
    assert.equal(await title.inputValue(), `Source essay ${TAG}`);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(COURSE_TEMPLATE);
    await page.keyboard.press('Tab');
    await page.keyboard.type('Argument and sources');
    await page.getByRole('button', { name: m.create, exact: true }).press('Enter');
    await page.getByText(m.savedAs(COURSE_TEMPLATE)).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const list = await apiGet<{ items: Template[] }>('instructor', `/courses/${courseA.courseId}/rubric-templates`);
    const template = list.items.find((t) => t.title === COURSE_TEMPLATE)!;
    assert.equal(template.scope, 'course');
    const source = await staffView(courseA.courseId, ids.source);
    assert.deepEqual(shape(template.criteria), shape(source.content.rubric));
    assert.ok(idsOf(template.criteria).every((id) => !idsOf(source.content.rubric).includes(id)), 'the template has its own ids');
  });

  it('EN: applying it to another assignment replaces the criteria after a warning, with new ids, and needs approval', async () => {
    const page = await open('instructor', 'en', activityPath(courseA.courseId, ids.target));
    await editForm(page, 'en');
    await applyWithKeyboard(page, 'en', COURSE_TEMPLATE);
    // The editor now shows the template's criteria.
    assert.equal(await page.locator('[id$="-criterion-0-title"]').first().inputValue(), 'Argument');
    await page.context().close();

    const template = (await apiGet<{ items: Template[] }>('instructor', `/courses/${courseA.courseId}/rubric-templates`)).items.find((t) => t.title === COURSE_TEMPLATE)!;
    const applied = await staffView(courseA.courseId, ids.target);
    assert.deepEqual(shape(applied.content.rubric), shape(template.criteria));
    assert.ok(idsOf(applied.content.rubric).every((id) => !idsOf(template.criteria).includes(id)), 'copied with new ids');
    assert.equal(applied.review.status, 'draft');
    assert.deepEqual(shape(applied.liveVersion!.content.rubric), [['Placeholder', 5, []]], 'students keep the approved rubric until review');

    // The student still sees the approved rubric; the instructor submits, the design team approves, then it is live.
    const before = await open('student', 'en', activityPath(courseA.courseId, ids.target));
    assert.equal(await before.getByRole('list', { name: MESSAGES.en.assignments.summary.levelsOf('Argument') }).count(), 0);
    await before.context().close();
    const staff = await open('instructor', 'en', activityPath(courseA.courseId, ids.target));
    await staff.getByRole('button', { name: MESSAGES.en.content.review.submit }).press('Enter');
    await staff.getByText(MESSAGES.en.content.reviewStatus.submitted).first().waitFor();
    await staff.context().close();
    await apiWrite('reviewer', 'POST', `/courses/${courseA.courseId}/activities/${ids.target}/review`, { decision: 'approve' });
    const student = await open('student', 'en', activityPath(courseA.courseId, ids.target));
    const scale = student.getByRole('list', { name: MESSAGES.en.assignments.summary.levelsOf('Argument') });
    assert.deepEqual(await scale.locator('[data-level]').evaluateAll((items) => items.map((item) => item.getAttribute('data-level'))), ['Strong', 'Partial', 'Missing']);
    await student.context().close();
  });

  it('ES: an administrator creates a shared template on "Rúbricas compartidas" with the keyboard', async () => {
    const t = MESSAGES.es;
    const m = t.assignments.templates;
    const page = await open('admin', 'es', '/admin/rubrics');
    await page.getByRole('heading', { level: 1, name: m.sharedTitle }).waitFor();
    await page.getByRole('button', { name: m.newTemplate }).press('Enter');
    await page.locator('#template-new-title').focus();
    await page.keyboard.type(SHARED_TEMPLATE);
    await page.locator('#template-new-criterion-0-title').fill('Claridad');
    await page.locator('#template-new-criterion-0-points').fill('4');
    // Keyboard: Tab from the criterion description to "Calificar por niveles de desempeño" and press Enter.
    await page.locator('#template-new-criterion-0-description').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.locator('#template-new-criterion-0-level-0-title').fill('Excelente');
    await page.locator('#template-new-criterion-0-level-1-title').fill('Insuficiente');
    await page.getByRole('button', { name: m.create, exact: true }).press('Enter');
    await page.getByText(m.created).waitFor();
    await page.locator(`[data-template="${SHARED_TEMPLATE}"]`).getByText(m.scope.shared).waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    const shared = (await apiGet<{ items: Template[] }>('admin', '/rubric-templates')).items.find((item) => item.title === SHARED_TEMPLATE)!;
    ids.shared = shared.id;
    assert.deepEqual(shape(shared.criteria), [['Claridad', 4, [['Excelente', 4], ['Insuficiente', 0]]]]);
  });

  it('ES: the instructor of another course applies the shared template; that course never lists the first course template', async () => {
    const m = MESSAGES.es.assignments.templates;
    const library = await open('instructor', 'es', `/courses/${courseB.courseId}/rubrics`);
    await library.getByRole('heading', { level: 1, name: m.title }).waitFor();
    const sharedItem = library.locator(`[data-template="${SHARED_TEMPLATE}"]`);
    await sharedItem.getByText(m.readOnlyShared).waitFor();
    assert.equal(await sharedItem.getByRole('button').count(), 0, 'shared templates are read-only for instructors');
    assert.equal(await library.locator(`[data-template="${COURSE_TEMPLATE}"]`).count(), 0, "another course's template is not listed");
    assert.deepEqual(await leaks(library, 'es'), []);
    await library.context().close();

    const page = await open('instructor', 'es', activityPath(courseB.courseId, ids.other));
    await editForm(page, 'es');
    assert.equal(await page.locator(`[data-template-option="${COURSE_TEMPLATE}"]`).count(), 0);
    await applyWithKeyboard(page, 'es', SHARED_TEMPLATE);
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    const applied = await staffView(courseB.courseId, ids.other);
    assert.deepEqual(shape(applied.content.rubric), [['Claridad', 4, [['Excelente', 4], ['Insuficiente', 0]]]]);
    assert.equal(applied.review.status, 'draft');
    await apiWrite('instructor', 'POST', `/courses/${courseB.courseId}/activities/${ids.other}/submit`, {});
    await apiWrite('reviewer', 'POST', `/courses/${courseB.courseId}/activities/${ids.other}/review`, { decision: 'approve' });
    const student = await open('student', 'es', activityPath(courseB.courseId, ids.other));
    const scale = student.getByRole('list', { name: MESSAGES.es.assignments.summary.levelsOf('Claridad') });
    assert.deepEqual(await scale.locator('[data-level]').evaluateAll((items) => items.map((item) => item.getAttribute('data-level'))), ['Excelente', 'Insuficiente']);
    await student.context().close();
  });

  it('EN: the course "Rubrics" page edits and deletes the template; the assignment keeps its rubric; students cannot open it', async () => {
    const m = MESSAGES.en.assignments.templates;
    const before = shape((await staffView(courseA.courseId, ids.target)).content.rubric);
    const page = await open('instructor', 'en', `/courses/${courseA.courseId}`);
    await page.getByRole('link', { name: MESSAGES.en.nav.rubrics, exact: true }).first().click();
    await page.waitForURL(new RegExp(`/courses/${courseA.courseId}/rubrics$`));
    await settle(page);
    const item = page.locator(`[data-template="${COURSE_TEMPLATE}"]`);
    await item.waitFor();
    await page.locator(`[data-template="${SHARED_TEMPLATE}"]`).getByText(m.readOnlyShared).waitFor();
    await item.getByRole('button', { name: m.editLabel(COURSE_TEMPLATE) }).press('Enter');
    const form = item.locator('[data-template-form]');
    await form.locator('[id$="-criterion-0-title"]').first().fill('Argument (revised)');
    await form.getByRole('button', { name: m.save, exact: true }).press('Enter');
    await page.getByText(m.saved).waitFor();
    await item.getByText('Argument (revised)', { exact: false }).waitFor();
    assert.deepEqual(shape((await staffView(courseA.courseId, ids.target)).content.rubric), before, 'editing the template never changes the assignment');

    await item.getByRole('button', { name: m.deleteLabel(COURSE_TEMPLATE) }).press('Enter');
    await item.getByText(m.deleteConfirm(COURSE_TEMPLATE)).waitFor();
    await item.getByRole('button', { name: m.delete, exact: true }).press('Enter');
    await page.getByText(m.deleted).waitFor();
    // The list reloads just after the message.
    await page.locator(`[data-template="${COURSE_TEMPLATE}"]`).waitFor({ state: 'detached' });
    assert.deepEqual(shape((await staffView(courseA.courseId, ids.target)).content.rubric), before, 'deleting the template never changes the assignment');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const student = await open('student', 'en', `/courses/${courseA.courseId}/rubrics`);
    await student.getByText(MESSAGES.en.assignments.book.notAvailableTitle).waitFor();
    assert.equal(await student.locator('[data-template]').count(), 0);
    await student.context().close();
  });
});
