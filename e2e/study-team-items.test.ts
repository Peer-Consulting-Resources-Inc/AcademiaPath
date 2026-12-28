/**
 * AP-STUDY-07B course-team terms and questions in the browser (run through e2e/run.sh against the production build):
 * the instructor adds a key term and a question to the draft study pack and imports Aiken questions (preview → apply);
 * the design team finds the pack under the course home's "Waiting for review" and approves it on its document page; the
 * student sees the team's items marked "added by the course team"; and the syllabus preview warns on a published course
 * that new modules are visible at once. Synthetic data only: an isolated ZZ- course whose enrollments are made inactive
 * at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { syllabusPdf } from '../apps/api/test/helpers/syllabus-fixtures.ts';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Team handbook ${TAG}`;
const EN = MESSAGES.en.studyPacks;
const AIKEN = `Who signs the station log at the end of a shift?
A. The keeper on duty
B. The harbour master
C. The pilot
D. The inspector
ANSWER: A
`;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let activityId = '';

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const docPath = () => `/courses/${course.courseId}/activities/${activityId}`;

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-TEAM-${TAG}`, `Team items ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  const { cookies, csrfToken } = await session('instructor');
  const form = new FormData();
  form.append('title', TITLE);
  form.append('file', new Blob([new Uint8Array(syntheticHandbook({ pageCount: 24, seed: 11 }).pdf)]), 'team-handbook.pdf');
  const res = await fetch(`${API}/courses/${course.courseId}/sections/${course.sectionId}/documents`, {
    method: 'POST',
    headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken },
    body: form,
  });
  assert.equal(res.status, 201, await res.clone().text());
  activityId = ((await res.json()) as { activityId: string }).activityId;
  await apiWrite('instructor', 'POST', `${docPath()}/submit`);
  await apiWrite('reviewer', 'POST', `${docPath()}/review`, { decision: 'approve' });
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('course-team terms and questions (AP-STUDY-07B)', () => {
  it('the instructor adds a key term and a question, and imports Aiken questions into the draft', async () => {
    const page = await open('instructor', docPath());
    const team = page.getByTestId('study-pack-team');
    await team.waitFor();
    // Add key term (module 1, page 2).
    await team.getByTestId('team-add-term').locator('summary').click();
    const termForm = team.getByTestId('team-add-term');
    await termForm.getByLabel(MESSAGES.en.studyPacks.editor.term, { exact: true }).fill('Night ledger');
    await termForm.getByLabel(MESSAGES.en.studyPacks.editor.definition, { exact: true }).fill('The notebook where the keeper writes every event of the night shift.');
    await termForm.getByLabel(EN.team.page).fill('2');
    await termForm.getByRole('button', { name: EN.team.addTerm }).click();
    await termForm.getByText(EN.team.termAdded('Night ledger')).waitFor();
    // Add question (module 1).
    await team.getByTestId('team-add-question').locator('summary').click();
    const questionForm = team.getByTestId('team-add-question');
    await questionForm.getByLabel(MESSAGES.en.studyPacks.editor.prompt, { exact: true }).fill('Where does the keeper write the events of the night shift?');
    for (const [index, option] of ['In the night ledger', 'On the tide table', 'On the supply list', 'In the visitor book'].entries()) {
      await questionForm.getByLabel(EN.editor.option(['A', 'B', 'C', 'D'][index]!), { exact: true }).fill(option);
    }
    await questionForm.getByLabel(EN.team.explanation('A')).fill('The night ledger is the keeper’s notebook for the night shift.');
    await questionForm.getByRole('button', { name: EN.team.addQuestion }).click();
    await questionForm.getByText(EN.team.questionAdded).waitFor();
    // Import questions (Aiken) into the mock-exam bank: preview, then apply.
    await team.getByTestId('team-import').locator('summary').first().click();
    const importer = team.getByTestId('team-import');
    await importer.locator('#team-import-target').selectOption('exam');
    await importer.locator('#text-import-text').fill(AIKEN);
    await importer.getByRole('button', { name: MESSAGES.en.questionImport.preview }).click();
    await importer.locator('[data-question-import-report]').waitFor();
    await importer.getByRole('button', { name: MESSAGES.en.questionImport.apply(1) }).click();
    await page.getByTestId('study-pack-panel').getByText(EN.team.examBankHeading(1)).waitFor();
    // The editor marks the team's items.
    const module1 = page.getByTestId('study-pack-module-m1');
    await module1.locator('summary').first().click();
    assert.ok((await module1.getByText(EN.team.badge).count()) >= 3, 'term, its two flashcards and the question are marked');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
    const view = await apiGet<{ working: { pack: { modules: Array<{ id: string; keyTerms: Array<{ origin?: string; source: { label: string } | null }>; questions: Array<{ origin?: string; kind: string }> }>; examBank?: Array<{ prompt: string }> } } }>('instructor', `${docPath()}/study-pack`);
    const m1 = view.working.pack.modules[0]!;
    assert.deepEqual(m1.keyTerms.filter((term) => term.origin === 'team').map((term) => term.source?.label), ['Page 2']);
    assert.deepEqual(m1.questions.filter((question) => question.origin === 'team').map((question) => question.kind), ['custom']);
    assert.deepEqual(view.working.pack.examBank!.map((question) => question.prompt), ['Who signs the station log at the end of a shift?']);
  });

  it('the design team finds the pack under "Waiting for review" on the course home and approves it on its document page', async () => {
    await apiWrite('instructor', 'POST', `${docPath()}/study-pack/submit`);
    const page = await open('reviewer', `/courses/${course.courseId}`);
    const entry = page.locator(`[data-study-pack-in-review="${activityId}"]`);
    await entry.getByRole('link', { name: MESSAGES.en.courses.studyPackInReview(TITLE) }).click();
    await page.waitForURL(new RegExp(`/activities/${activityId}$`));
    const panel = page.getByTestId('study-pack-panel');
    await panel.getByRole('button', { name: EN.approve, exact: true }).click();
    await panel.getByText(EN.liveLine(1)).waitFor();
    await page.context().close();
  });

  it('the student sees the team’s items marked "added by the course team" (ES)', async () => {
    const es = MESSAGES.es.studyPacks;
    const module1 = await apiGet<{ module: { keyTerms: Array<{ term: string; team: boolean; source: { label: string } | null }>; questions: Array<{ prompt: string; team: boolean }> } }>('student', `${docPath()}/study-pack/student/modules/m1`);
    assert.deepEqual(module1.module.keyTerms.filter((term) => term.team).map((term) => [term.term, term.source?.label]), [['Night ledger', 'Page 2']]);
    assert.deepEqual(module1.module.questions.filter((question) => question.team).map((question) => question.prompt), ['Where does the keeper write the events of the night shift?']);
    // A practice test of module 1 starts with the team's question (team questions come first), marked for the student.
    const page = await open('student', `${docPath()}/study/practice`, 'es');
    await page.getByTestId('practice-test').first().getByRole('button', { name: new RegExp(`^${es.practice.start}`) }).click();
    const legend = page.locator('legend').filter({ hasText: 'Where does the keeper write the events of the night shift?' });
    await legend.waitFor({ timeout: 15_000 });
    assert.match(await legend.innerText(), new RegExp(es.team.badge));
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  it('the syllabus preview warns on a published course that new modules are visible to students straight away', async () => {
    const s = MESSAGES.en.syllabus;
    const page = await open('instructor', `/courses/${course.courseId}`);
    await page.getByRole('button', { name: s.open }).click();
    await page.getByLabel(s.fileLabel).setInputFiles({ name: 'syllabus-en.pdf', mimeType: 'application/pdf', buffer: syllabusPdf('en') });
    await page.getByRole('button', { name: s.read }).click();
    await page.getByTestId('syllabus-published-warning').getByText(s.publishedWarning).waitFor({ timeout: 30_000 });
    assert.match(s.publishedWarning, /New modules will be visible to students straight away/);
    await page.context().close();
  });
});
