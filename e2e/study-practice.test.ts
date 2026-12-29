/**
 * AP-STUDY-03 flashcards, practice tests and the mock exam in the browser (run through e2e/run.sh against the production
 * build), on a synthetic handbook with an approved study pack. Flashcards flip in 3D with a click or Space (instantly with
 * reduced motion), ← → move between cards, and the Leitner boxes, Due today and My mistakes follow the server. Practice
 * (AP-REBUILD-01 C1) asks ten questions of the module, one at a time, and the server returns why each option is right or
 * wrong after each answer; a score of 80 % with every section read masters the module. The mock exam has an exam mode
 * (timed, flag, palette, answers changeable, results at the end, finished by the page when the time runs out) and a
 * practice mode (feedback per answer). The course team sets the number of mock exam questions on the draft, which is
 * reviewed. English and Spanish, a 390 px phone, no request leaving the app, and no answer key in the browser before an
 * answer is given.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale, type Role } from './support.ts';

const EN = MESSAGES.en.studyPacks;
const ES = MESSAGES.es.studyPacks;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let activityId: string;
let documentText = '';
type Outline = { modules: Array<{ id: string; title: string; flashcardCount: number; practiceQuestionCount: number; sections: Array<{ id: string }> }>; mockExam: { questionCount: number; timeLimitMinutes: number; passPercent: number; modules: string[] } };
let outline: Outline;
const key = new Map<string, number>();

const documentPath = () => `/courses/${course.courseId}/activities/${activityId}`;
const studyPath = (tab = '', query = '') => `${documentPath()}/study${tab ? `/${tab}` : ''}${query}`;

async function open(role: Role, path: string, options: { locale?: Locale; width?: number; reducedMotion?: boolean } = {}): Promise<{ page: Page; external: string[]; bodies: string[] }> {
  const ctx = await context(browser, options.locale ?? 'en', role, { width: options.width ?? 1440 });
  const page = await ctx.newPage();
  if (options.reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  const external: string[] = [];
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(BASE) && !request.url().startsWith('data:')) external.push(request.url());
  });
  // Every attempt response the browser receives, to check what it is told before an answer is given.
  page.on('response', (response) => {
    if (/\/study-pack\/student\/me\/attempts/.test(response.url()) && response.request().method() !== 'GET') void response.text().then((text) => bodies.push(`${response.request().method()} ${response.url()} ${text}`), () => undefined);
  });
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return { page, external, bodies };
}

async function interfaceLeaks(page: Page, locale: Locale): Promise<string[]> {
  return (await leaks(page, locale)).filter((phrase) => !documentText.includes(phrase));
}

async function noHorizontalScroll(page: Page) {
  for (const spacing of ['normal', '1px']) {
    const overflowing = await page.evaluate((value) => {
      document.body.style.letterSpacing = value;
      const over = Array.from(document.querySelectorAll('body *')).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1);
      return over.filter((el) => !over.some((other) => other !== el && el.contains(other))).map((el) => (el.textContent ?? '').trim().slice(0, 60));
    }, spacing);
    assert.deepEqual(overflowing, [], `letter spacing ${spacing}: no horizontal scrolling`);
  }
  await page.evaluate(() => (document.body.style.letterSpacing = ''));
}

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

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse('STUDY-03-E2E', 'Lighthouse practice', [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  const { cookies, csrfToken } = await session('instructor');
  const form = new FormData();
  form.append('title', 'Lighthouse handbook');
  form.append('file', new Blob([new Uint8Array(syntheticHandbook({ pageCount: 30 }).pdf)]), 'lighthouse-handbook.pdf');
  const res = await fetch(`${API}/courses/${course.courseId}/sections/${course.sectionId}/documents`, {
    method: 'POST',
    headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken },
    body: form,
  });
  assert.equal(res.status, 201, await res.clone().text());
  activityId = ((await res.json()) as { activityId: string }).activityId;
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/submit`);
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${activityId}/review`, { decision: 'approve' });
  // The answer key, as the course team sees it on the draft, so the test can answer on purpose (the browser never has it).
  const staff = await apiGet<{ working: { pack: { modules: Array<{ questions: Array<{ id: string; correct: number }> }> } } }>(
    'instructor',
    `/courses/${course.courseId}/activities/${activityId}/study-pack`,
  );
  for (const module of staff.working.pack.modules) {
    for (const question of module.questions) key.set(question.id, question.correct);
  }
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/submit`);
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/review`, { decision: 'approve' });
  const detail = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `/courses/${course.courseId}/activities/${activityId}/document`);
  documentText = detail.document.segments.map((segment) => segment.text).join('\n');
  outline = await apiGet<Outline>('student', `/courses/${course.courseId}/activities/${activityId}/study-pack/student`);
});
after(async () => {
  await course?.cleanup();
  await browser?.close();
});

describe('study pack flashcards, practice tests and mock exam (AP-STUDY-03)', () => {
  it('flashcards: 3D flip with a click or Space, arrow keys, Leitner boxes, Due today, My mistakes and shuffle', async () => {
    const cards = outline.modules[0]!.flashcardCount;
    assert.ok(cards >= 3, 'the synthetic module has flashcards');
    const { page, external } = await open('student', studyPath('flashcards'));
    const deck = page.getByTestId('flashcards');
    await deck.getByRole('heading', { name: EN.flashcards.heading }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: EN.tabs.label }).getByRole('link', { name: EN.tabs.flashcards }).getAttribute('aria-current'), 'page');
    await deck.getByRole('button', { name: EN.flashcards.all(cards) }).waitFor();
    await deck.getByRole('button', { name: EN.flashcards.due(cards) }).waitFor();
    await deck.getByRole('button', { name: EN.flashcards.mistakes(0) }).waitFor();
    await deck.getByText(EN.flashcards.cardOf(1, cards)).waitFor();
    await deck.getByText(EN.flashcards.newCard).waitFor();

    // A click flips the card in 3D; Space anywhere on the page flips it back.
    const card = page.getByTestId('flashcard');
    const face = card.locator('> span').first();
    assert.equal(await card.getAttribute('data-flipped'), 'false');
    assert.equal(await face.evaluate((el) => getComputedStyle(el).transitionDuration), '0.5s');
    await card.click();
    assert.equal(await card.getAttribute('data-flipped'), 'true');
    // Turned over in 3D once the half-second flip is done.
    await page.waitForFunction((el) => getComputedStyle(el!).transform.startsWith('matrix3d'), await face.elementHandle());
    await deck.getByRole('heading', { name: EN.flashcards.heading }).click();
    await page.keyboard.press('Space');
    assert.equal(await card.getAttribute('data-flipped'), 'false');
    // → and ← move between cards.
    await page.keyboard.press('ArrowRight');
    await deck.getByText(EN.flashcards.cardOf(2, cards)).waitFor();
    await page.keyboard.press('ArrowLeft');
    await deck.getByText(EN.flashcards.cardOf(1, cards)).waitFor();

    // "I knew it" moves card 1 to box 2 (due later) and shows card 2; "Not yet" keeps card 2 in box 1 and in My mistakes.
    await card.focus();
    await page.keyboard.press('Space');
    await deck.getByRole('button', { name: EN.flashcards.knew }).click();
    await deck.getByText(EN.flashcards.cardOf(2, cards)).waitFor();
    await card.click();
    await deck.getByRole('button', { name: EN.flashcards.notYet }).click();
    await deck.getByRole('button', { name: EN.flashcards.mistakes(1) }).waitFor();
    await deck.getByRole('button', { name: EN.flashcards.due(cards - 1) }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await deck.getByText(EN.flashcards.cardOf(1, cards)).waitFor();
    await deck.getByText(EN.flashcards.box(2)).waitFor();

    // My mistakes holds the missed card; knowing it now empties the list.
    await deck.getByRole('button', { name: EN.flashcards.mistakes(1) }).click();
    await deck.getByText(EN.flashcards.cardOf(1, 1)).waitFor();
    await deck.getByText(EN.flashcards.box(1)).waitFor();
    await card.click();
    await deck.getByRole('button', { name: EN.flashcards.knew }).click();
    await deck.getByText(EN.flashcards.noMistakes).waitFor();
    await deck.getByRole('button', { name: EN.flashcards.due(cards - 2) }).click();
    await deck.getByText(EN.flashcards.cardOf(1, cards - 2)).waitFor();
    const shuffle = deck.getByRole('button', { name: EN.flashcards.shuffle });
    await shuffle.click();
    assert.equal(await shuffle.getAttribute('aria-pressed'), 'true');
    await deck.getByText(EN.flashcards.cardOf(1, cards - 2)).waitFor();

    const saved = await apiGet<{ items: Array<{ cardId: string; box: number; wrongCount: number; lastResult: string }> }>('student', `/courses/${course.courseId}/activities/${activityId}/study-pack/student/me/flashcards?moduleId=m1`);
    assert.deepEqual(
      saved.items.map((item) => [item.box, item.wrongCount, item.lastResult]).sort(),
      [
        [2, 0, 'known'],
        [2, 1, 'known'],
      ],
    );
    assert.deepEqual(external, [], 'no request leaves the app');
    await page.context().close();
  });

  it('practice: ten questions, one at a time, checked by the server; 80 % with every section read masters the module', async () => {
    for (const section of outline.modules[0]!.sections) await apiWrite('student', 'PUT', `/courses/${course.courseId}/activities/${activityId}/study-pack/student/me/sections/${section.id}`, { read: true });
    const total = outline.modules[0]!.practiceQuestionCount;
    assert.equal(total, 10);
    // The course's practice page lists its modules; choosing one opens its first question.
    const { page, external, bodies } = await open('student', `/courses/${course.courseId}/practice`);
    const row = page.locator(`[data-practice-module="${activityId}"]`);
    await row.getByText(EN.states.reading, { exact: true }).waitFor();
    await row.getByText(EN.practice.questions(total)).waitFor();
    await row.getByRole('link', { name: new RegExp(`^${EN.practice.start}`) }).click();
    const practice = page.getByTestId('practice');
    await practice.getByRole('heading', { name: outline.modules[0]!.title, level: 1 }).waitFor();

    const runner = page.getByTestId('attempt-runner');
    await runner.getByRole('heading', { name: new RegExp(`^${EN.practice.questionOf(1, total)}`) }).waitFor();
    assert.equal(await page.getByTestId('exam-palette').count(), 0);
    await runner.getByRole('button', { name: EN.practice.check }).click();
    await runner.getByText(EN.practice.chooseAnswer).waitFor();
    // Before an answer the browser has no answer key and no explanation.
    assert.ok(bodies.length > 0 && bodies.every((body) => !body.includes('correctIndex') && !body.includes('explanations')));
    const ids = (JSON.parse(bodies[0]!.slice(bodies[0]!.indexOf('{'))) as { questions: Array<{ id: string }> }).questions.map((question) => question.id);
    assert.equal(new Set(ids).size, total);

    const miss = (total - 1) / total >= 0.8 ? 1 : -1;
    for (const [index, questionId] of ids.entries()) {
      await runner.getByRole('heading', { name: new RegExp(`^${EN.practice.questionOf(index + 1, total)}`) }).waitFor();
      const correct = key.get(questionId)!;
      await runner.getByRole('radio').nth(index === miss ? (correct + 1) % 4 : correct).check();
      await runner.getByRole('button', { name: EN.practice.check }).click();
      const feedback = runner.getByTestId('attempt-feedback');
      await feedback.getByText(index === miss ? EN.reader.incorrect : EN.reader.correct, { exact: true }).waitFor();
      assert.equal(await feedback.locator('li').count(), 4);
      assert.equal(await feedback.locator('[data-option="correct"]').count(), 1);
      assert.equal(await feedback.locator('[data-option="wrong"]').count(), index === miss ? 1 : 0);
      // Colour, icon and words: the right option in green, a wrong choice in red.
      const marked = async (option: 'correct' | 'wrong') => {
        const item = feedback.locator(`[data-option="${option}"]`);
        const [red, green] = (await item.evaluate((node) => getComputedStyle(node).borderTopColor)).match(/[\d.]+/g)!.map(Number);
        return { text: await item.innerText(), tone: await item.locator('[aria-hidden]').first().innerText(), border: [red, green] };
      };
      const right = await marked('correct');
      assert.ok(right.tone === '✓' && right.text.includes(EN.reader.correctAnswer), right.text);
      if (index === miss) {
        const wrong = await marked('wrong');
        assert.ok(wrong.tone === '✗' && wrong.text.includes(EN.reader.yourWrongAnswer), wrong.text);
        assert.notDeepEqual(wrong.border, right.border);
      }
      assert.match(await feedback.innerText(), /Source: Page \d+/);
      // The answer is final once the explanation is shown.
      assert.equal(await runner.getByRole('radio').count(), 0);
      await runner.getByRole('button', { name: index === total - 1 ? EN.practice.seeScore : EN.practice.next }).click();
    }
    const percent = Math.round(((miss === -1 ? total : total - 1) / total) * 100);
    const result = page.getByTestId('attempt-result');
    await result.getByRole('heading', { name: EN.practice.scoreHeading }).waitFor();
    assert.equal(await result.getByTestId('attempt-percent').innerText(), EN.percent(percent));
    await result.getByText(EN.practice.score(miss === -1 ? total : total - 1, total, percent)).waitFor();
    await result.getByText(EN.practice.review).click();
    assert.equal(await result.getByTestId('attempt-review').locator('> ol > li').count(), total);

    await practice.getByRole('link', { name: EN.practice.back }).click();
    await page.waitForURL(new RegExp(`/courses/${course.courseId}/practice$`));
    await row.getByText(EN.states.mastered, { exact: true }).waitFor();
    await row.getByText(EN.practice.best(percent)).waitFor();
    assert.deepEqual(external, []);
    await page.context().close();
  });

  it('mock exam in exam mode: timer, flag, palette, answers kept on resume, confirm before finishing, results by module', async () => {
    const count = outline.mockExam.questionCount;
    assert.equal(count, 40, 'default: min(40, bank)');
    const { page, external, bodies } = await open('student', studyPath('exam'));
    const exam = page.getByTestId('mock-exam');
    await exam.getByText(EN.exam.intro(count, 60, 65, outline.mockExam.modules)).waitFor();
    assert.equal(await exam.getByRole('radio', { name: new RegExp(EN.exam.examMode) }).isChecked(), true);
    await exam.getByRole('button', { name: EN.exam.start }).click();

    const runner = page.getByTestId('attempt-runner');
    assert.equal(await runner.getAttribute('data-mode'), 'exam');
    assert.match(await page.getByTestId('exam-timer').innerText(), /^Time left: (59|60):\d\d$/);
    const palette = page.getByRole('navigation', { name: EN.exam.palette });
    assert.equal(await palette.getByRole('button').count(), count);
    await runner.getByRole('radio').first().check();
    await palette.getByRole('button', { name: EN.exam.paletteItem(1, `${EN.exam.answered}, ${EN.exam.current}`) }).waitFor();
    // An answer can be changed in exam mode, and nothing about it is revealed.
    await runner.getByRole('radio').nth(1).check();
    assert.equal(await runner.getByTestId('attempt-feedback').count(), 0);
    await runner.getByRole('button', { name: new RegExp(EN.exam.next) }).click();
    await runner.getByRole('heading', { name: new RegExp(`^${EN.practice.questionOf(2, count)}`) }).waitFor();
    const flag = runner.getByRole('button', { name: new RegExp(EN.exam.flag) });
    await flag.click();
    await runner.getByRole('button', { name: new RegExp(EN.exam.flagged) }).waitFor();
    await palette.getByRole('button', { name: EN.exam.paletteItem(2, `${EN.exam.notAnswered}, ${EN.exam.flaggedState}, ${EN.exam.current}`) }).waitFor();
    await palette.getByRole('button', { name: new RegExp(`^${EN.exam.paletteItem(5, '')}`) }).click();
    await runner.getByRole('heading', { name: new RegExp(`^${EN.practice.questionOf(5, count)}`) }).waitFor();
    await runner.getByRole('button', { name: new RegExp(EN.exam.previous) }).click();
    await runner.getByRole('heading', { name: new RegExp(`^${EN.practice.questionOf(4, count)}`) }).waitFor();
    await page.waitForTimeout(300);
    assert.ok(bodies.every((body) => !body.includes('correctIndex') && !body.includes('explanations')), 'no answer key during the exam');

    // Leaving and coming back resumes the same attempt with its answer and flag.
    await page.reload();
    await settle(page);
    await exam.getByRole('button', { name: `${EN.exam.resume} (1 / ${count})` }).click();
    await palette.getByRole('button', { name: new RegExp(`^${EN.exam.paletteItem(1, EN.exam.answered)}`) }).waitFor();
    await palette.getByRole('button', { name: new RegExp(`^${EN.exam.paletteItem(2, `${EN.exam.notAnswered}, ${EN.exam.flaggedState}`)}`) }).waitFor();

    await page.getByTestId('exam-timer').locator('..').getByRole('button', { name: EN.exam.finish }).click();
    const confirm = page.getByRole('alertdialog', { name: EN.exam.confirmHeading });
    await confirm.getByText(EN.exam.confirmText(count - 1, 1)).waitFor();
    assert.equal(await confirm.getByRole('button', { name: EN.exam.confirm }).evaluate((el) => el === document.activeElement), true);
    await confirm.getByRole('button', { name: EN.exam.keepGoing }).click();
    await confirm.waitFor({ state: 'detached' });
    await page.getByTestId('exam-timer').locator('..').getByRole('button', { name: EN.exam.finish }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: EN.exam.confirm }).click();

    const result = page.getByTestId('attempt-result');
    await result.getByRole('heading', { name: EN.exam.resultHeading }).waitFor();
    await result.getByText(EN.exam.notPassed(65)).waitFor();
    assert.equal(await result.getByText(EN.exam.byModule).count(), 1);
    assert.equal(await result.locator('ul > li').count(), outline.modules.length);
    await result.getByText(EN.practice.review).click();
    assert.equal(await result.getByTestId('attempt-review').locator('> ol > li').count(), count);
    assert.equal(await result.getByTestId('attempt-review').getByText(EN.practice.unanswered, { exact: true }).count(), count - 1);
    assert.deepEqual(external, []);
    await page.context().close();
  });

  it('mock exam: when the time runs out the page finishes the exam', async () => {
    const { page } = await open('student', studyPath('exam'));
    const exam = page.getByTestId('mock-exam');
    await exam.getByRole('button', { name: EN.exam.start }).click();
    await page.getByTestId('exam-timer').waitFor();
    // Four seconds left on the server's clock.
    await sql(`UPDATE study_pack_attempts SET deadline_at = now() + interval '4 seconds' WHERE activity_id = $1 AND mode = 'exam' AND finished_at IS NULL`, [activityId]);
    await page.reload();
    await settle(page);
    await exam.getByRole('button', { name: new RegExp(`^${EN.exam.resume}`) }).click();
    assert.match(await page.getByTestId('exam-timer').innerText(), /^Time left: 0:0\d$/);
    const result = page.getByTestId('attempt-result');
    await result.waitFor({ timeout: 15_000 });
    await result.getByText(EN.exam.timeUp).waitFor();
    await page.context().close();
  });

  it('in Spanish on a 390 px phone with reduced motion: practice mode feedback, instant flip, no horizontal scrolling and no English', async () => {
    const { page, external } = await open('student', studyPath('exam'), { locale: 'es', width: 390, reducedMotion: true });
    const exam = page.getByTestId('mock-exam');
    await exam.getByText(ES.exam.intro(outline.mockExam.questionCount, 60, 65, outline.mockExam.modules)).waitFor();
    await noHorizontalScroll(page);
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);
    await exam.getByRole('radio', { name: new RegExp(ES.exam.practiceMode) }).check();
    await exam.getByRole('button', { name: ES.exam.start }).click();
    const runner = page.getByTestId('attempt-runner');
    assert.equal(await runner.getAttribute('data-mode'), 'practice');
    assert.equal(await page.getByTestId('exam-timer').count(), 0, 'practice mode is untimed');
    await runner.getByRole('radio').first().check();
    await runner.getByRole('button', { name: ES.practice.check }).click();
    await runner.getByTestId('attempt-feedback').getByText(new RegExp(`^(${ES.reader.correct}|${ES.reader.incorrect})$`)).waitFor();
    await page
      .getByRole('navigation', { name: ES.exam.palette })
      .getByRole('button', { name: new RegExp(`^${ES.exam.paletteItem(1, `(${ES.exam.correctState}|${ES.exam.wrongState})`)}`) })
      .waitFor();
    await noHorizontalScroll(page);
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);

    await page.goto(`${BASE}${studyPath('flashcards')}`);
    await settle(page);
    const card = page.getByTestId('flashcard');
    await card.click();
    assert.equal(await card.getAttribute('data-flipped'), 'true');
    // Reduced motion: no flip animation (the app's reduced-motion rule leaves at most 0.01 ms).
    assert.ok(parseFloat(await card.locator('> span').first().evaluate((el) => getComputedStyle(el).transitionDuration)) < 0.001);
    await page.getByRole('button', { name: ES.flashcards.knew }).waitFor();
    await noHorizontalScroll(page);
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);

    await page.goto(`${BASE}/courses/${course.courseId}/practice`);
    await settle(page);
    await page.locator(`[data-practice-module="${activityId}"]`).getByText(ES.states.mastered, { exact: true }).waitFor();
    await noHorizontalScroll(page);
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);
    assert.deepEqual(external, []);
    await page.context().close();
  });

  it('the course team sets the number of mock exam questions on the draft; students see it once it is approved', async () => {
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/build`, {});
    const staff = await open('instructor', documentPath());
    const editor = staff.page.getByTestId('mock-exam-editor');
    const input = editor.getByLabel(EN.editor.mockExamCount);
    await input.waitFor();
    assert.equal(await input.inputValue(), '40');
    await input.fill('101');
    assert.equal(await editor.getByRole('button', { name: EN.editor.save }).isDisabled(), true);
    await input.fill('12');
    await editor.getByRole('button', { name: EN.editor.save }).click();
    await editor.getByText(EN.exam.summary(12, 60, 65)).waitFor();
    await staff.page.context().close();
    // Students keep the approved count until the change is reviewed.
    assert.equal((await apiGet<Outline>('student', `/courses/${course.courseId}/activities/${activityId}/study-pack/student`)).mockExam.questionCount, 40);
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/submit`);
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/review`, { decision: 'approve' });
    const { page } = await open('student', studyPath('exam'));
    await page.getByTestId('mock-exam').getByText(EN.exam.intro(12, 60, 65, outline.mockExam.modules)).waitFor();
    await page.getByRole('button', { name: EN.exam.start }).click();
    await page.getByTestId('attempt-runner').waitFor();
    assert.equal(await page.getByRole('navigation', { name: EN.exam.palette }).getByRole('button').count(), 12);
    await page.context().close();
  });
});
