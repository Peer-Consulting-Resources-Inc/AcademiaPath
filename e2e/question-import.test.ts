/**
 * AP-QUIZ-02: importing quiz questions from Aiken text and CSV through the real interface (run through e2e/run.sh
 * against the production build and the demo seed).
 * - EN: the instructor pastes 5 Aiken questions; the preview reports an error with its line number and refuses to
 *   import; after the fix it shows every question with its correct answer, and they are imported.
 * - ES: the instructor chooses a semicolon CSV saved as Windows-1252; the preview notes the encoding and keeps the
 *   accents; the 3 questions are imported.
 * - The quiz is submitted, a Design Team member approves it, and the student takes it: all 8 questions, no answer keys.
 * Fixtures: a dedicated course (isolatedCourse) whose enrollments are made inactive afterwards.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = randomBytes(3).toString('hex');
let browser: Browser;
let courseId: string;
let sectionId: string;
let quizId: string;
let cleanup: () => Promise<void> = async () => undefined;

const AIKEN = (withAnswerForLast: boolean) =>
  [
    `Fixture ${TAG} Q1: which colour is alpha?`,
    'A. red',
    'B. blue',
    'C. green',
    'ANSWER: B',
    '',
    `Fixture ${TAG} Q2: which planet is beta?`,
    'Think of the second planet.',
    'A) Venus',
    'B) Mars',
    'answer: a',
    '',
    `Fixture ${TAG} Q3: gamma is a letter.`,
    'A. True',
    'B. False',
    'ANSWER: A',
    '',
    `Fixture ${TAG} Q4: pick delta`,
    'A. delta',
    'B. epsilon',
    'C. zeta',
    'D. eta',
    'ANSWER: A',
    '',
    `Fixture ${TAG} Q5: pick theta`, // line 25
    'A. iota',
    'B. theta',
    ...(withAnswerForLast ? ['ANSWER: B'] : []),
  ].join('\n');

const CSV_ES = [
  'type;question;option_a;option_b;option_c;correct;points',
  `single_choice;Pregunta ${TAG} Q6: ¿cuál es el ñandú?;ñandú;cóndor;;A;2`,
  `multiple_choice;Pregunta ${TAG} Q7: elige pingüino y vicuña;pingüino;vicuña;alpaca;A,B;1`,
  `true_false;Pregunta ${TAG} Q8: la llama es un camélido.;;;;verdadero;1`,
].join('\r\n');

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const importSection = (page: Page) => page.locator('section[aria-labelledby="text-import-heading"]');
const reviewCard = (page: Page) => page.locator('section[aria-labelledby="review-heading"]');
const question = (page: Page, fragment: string): Locator => page.locator('fieldset').filter({ hasText: fragment });

withContentReview();
before(async () => {
  browser = await launch();
  ({ courseId, sectionId, cleanup } = await isolatedCourse(`ZZ-QUIZ02-${TAG}`, `Question import fixture course ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]));
  quizId = (await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${courseId}/sections/${sectionId}/activities`, { type: 'quiz', title: `QUIZ02 import fixture ${TAG}`, attemptLimit: 1 })).id;
});
after(async () => {
  await browser?.close();
  await cleanup();
});

describe('importing quiz questions from Aiken text and CSV (AP-QUIZ-02)', () => {
  const quizPath = () => `/courses/${courseId}/activities/${quizId}`;

  it('EN: pasted Aiken text → preview (errors with lines, then answers) → import', async () => {
    const m = MESSAGES.en.questionImport;
    const page = await open('instructor', 'en', quizPath());
    const section = importSection(page);
    await section.getByRole('heading', { name: m.heading }).waitFor();
    // The format help shows an example.
    await section.getByText(m.help).click();
    await section.locator('pre').filter({ hasText: 'ANSWER: B' }).first().waitFor();

    // A question without its ANSWER line: the error and its line are shown, and nothing can be imported.
    await section.locator('#text-import-text').fill(AIKEN(false));
    await section.getByRole('button', { name: m.preview, exact: true }).click();
    await section.getByText(m.summary(5, 4, 1)).waitFor();
    await section.getByText(m.errorAt(27, m.codes.MISSING_ANSWER)).waitFor();
    await section.getByText(m.fixErrors).waitFor();
    assert.ok(await section.getByRole('button', { name: m.apply(4) }).isDisabled(), 'a file with errors cannot be imported');

    // Fixed: every question with its correct answer marked.
    await section.locator('#text-import-text').fill(AIKEN(true));
    await section.getByText(m.stale).waitFor();
    await section.getByRole('button', { name: m.preview, exact: true }).click();
    await section.getByText(m.summary(5, 5, 0)).waitFor();
    const correctOf = async (line: number) => (await section.locator(`[data-import-line="${line}"] li.text-emerald-800`).allTextContents()).map((text) => text.replace(/\s+/g, ' ').trim());
    assert.deepEqual(await correctOf(1), [`✓ B. blue ${m.correctSr}`]);
    assert.deepEqual(await correctOf(7), [`✓ A. Venus ${m.correctSr}`]);
    assert.deepEqual(await correctOf(13), [`✓ A. ${MESSAGES.en.quiz.form.trueLabel} ${m.correctSr}`]);
    assert.match(await section.locator('[data-import-line="13"]').innerText(), new RegExp(MESSAGES.en.quiz.questionTypes.true_false));
    await section.getByRole('button', { name: m.apply(5) }).click();
    await page.getByText(m.applied(5)).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
    const bank = await apiGet<{ items: Array<{ prompt: string; type: string }> }>('instructor', `${quizPath()}/questions`);
    assert.deepEqual(bank.items.map((q) => q.type), ['single_choice', 'single_choice', 'true_false', 'single_choice', 'single_choice']);
    assert.equal(bank.items[1]!.prompt, `Fixture ${TAG} Q2: which planet is beta?\nThink of the second planet.`);
  });

  it('ES: a semicolon CSV saved as Windows-1252 → preview with the encoding notice → import', async () => {
    const m = MESSAGES.es.questionImport;
    const page = await open('instructor', 'es', quizPath());
    const section = importSection(page);
    await section.locator('#text-import-file').setInputFiles({ name: 'preguntas.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV_ES, 'latin1') });
    await page.waitForFunction(() => (document.querySelector('#text-import-format') as HTMLSelectElement | null)?.value === 'csv');
    await section.getByRole('button', { name: m.preview, exact: true }).click();
    await section.getByText(m.summary(3, 3, 0)).waitFor();
    await section.locator('[data-encoding-notice]').getByText(m.readAsWindows1252).waitFor();
    await section.locator('[data-question-import-report]').getByText(`Pregunta ${TAG} Q6: ¿cuál es el ñandú?`, { exact: true }).waitFor();
    const correct = (await section.locator('[data-question-import-report] li.text-emerald-800').allTextContents()).map((text) => text.replace(/\s+/g, ' ').replace(` ${m.correctSr}`, '').trim());
    assert.deepEqual(correct, ['✓ A. ñandú', '✓ A. pingüino', '✓ B. vicuña', `✓ A. ${MESSAGES.es.quiz.form.trueLabel}`]);
    await section.getByRole('button', { name: m.apply(3) }).click();
    await page.getByText(m.applied(3)).waitFor();

    // Submitted for review from the same page.
    await reviewCard(page).getByRole('button', { name: MESSAGES.es.content.review.submit }).click();
    await reviewCard(page).getByText(MESSAGES.es.content.review.submitted).waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  it('approved by the Design Team, the student takes the quiz with all 8 questions and no answer key', async () => {
    const reviewer = await open('reviewer', 'en', quizPath());
    await reviewCard(reviewer).getByRole('button', { name: MESSAGES.en.content.review.approve, exact: true }).click();
    await reviewCard(reviewer).getByText(MESSAGES.en.content.review.approved).waitFor();
    await reviewer.context().close();

    const q = MESSAGES.en.quiz;
    const student = await open('student', 'en', quizPath());
    await student.getByRole('button', { name: q.student.start }).click();
    await student.waitForURL(/\/attempts\//);
    await student.locator('fieldset').nth(7).waitFor();
    assert.equal(await student.locator('fieldset').count(), 8);
    const pick = async (fragment: string, ...labels: string[]) => {
      for (const label of labels) await question(student, fragment).getByLabel(label, { exact: true }).check();
    };
    await pick('Q1:', 'blue');
    await pick('Q2:', 'Venus');
    await pick('Q3:', 'True');
    await pick('Q4:', 'delta');
    await pick('Q5:', 'theta');
    await pick('Q6:', 'ñandú');
    await pick('Q7:', 'pingüino', 'vicuña');
    await pick('Q8:', 'True');
    await student.getByRole('button', { name: q.attempt.submit, exact: true }).click();
    await student.getByRole('button', { name: q.attempt.confirmSubmit }).click();
    await student.getByRole('heading', { name: q.attempt.recordedHeading }).waitFor();
    const attemptId = student.url().split('/attempts/')[1]!.split(/[?#]/)[0]!;
    await student.context().close();

    const stored = await apiGet<Record<string, unknown> & { status: string; questions: Array<{ prompt: string }> }>('student', `/courses/${courseId}/attempts/${attemptId}`);
    assert.equal(stored.status, 'submitted');
    assert.equal(stored.questions.length, 8);
    assert.ok(stored.questions.some((item) => item.prompt === `Pregunta ${TAG} Q6: ¿cuál es el ñandú?`));
    assert.ok(!/isCorrect|correctAnswer|correctOptionIds/.test(JSON.stringify(stored)), 'no answer key reaches the student');
  });
});
