/**
 * AP-STUDY-04 in the browser (run through e2e/run.sh against the production build): the white floating top bar on every
 * page; the student home's "What's next" (next live class, next deadline, flashcards due, module to continue) with one
 * action per course card and no Community panel; the course home's study pack modules with their states and
 * Start/Continue under a light banner without My grades or Tutor; the staff banner's three buttons and its "More" menu
 * (keyboard); the course team's insights per module; the mock exam's time limit and pass mark set on the reviewed draft;
 * "My mistakes" fed by a wrong practice answer; a quick check marking its section read; a key term asking the study
 * assistant; Spanish on a 390 px phone. Synthetic handbook only.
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
type Summary = { items: Array<{ activityId: string; started: boolean; masteredCount: number; moduleCount: number; cardCount: number; dueCards: number; continue: { moduleId: string; sectionId: string } | null; modules: Array<{ id: string; title: string; state: string }> }> };
type StaffPack = { modules: Array<{ id: string; sections: Array<{ id: string }>; questions: Array<{ id: string; correct: number; termId: string; prompt: string }>; flashcards: Array<{ id: string; termId: string; excluded: boolean }>; practiceTests: Array<{ id: string; questionIds: string[] }> }> };
let pack: StaffPack;

const coursePath = () => `/courses/${course.courseId}`;
/** Where the course home shows each section with its study pack (a tab in a certification course; AP-PROG-02). */
const sectionsPath = () => `${coursePath()}?tab=chapters`;
const documentPath = () => `${coursePath()}/activities/${activityId}`;
const me = () => `${documentPath()}/study-pack/student/me`;
const question = (id: string) => pack.modules.flatMap((module) => module.questions).find((entry) => entry.id === id)!;

async function open(role: Role, path: string, options: { locale?: Locale; width?: number } = {}): Promise<{ page: Page; external: string[] }> {
  const ctx = await context(browser, options.locale ?? 'en', role, { width: options.width ?? 1440 });
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const external: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(BASE) && !request.url().startsWith('data:')) external.push(request.url());
  });
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return { page, external };
}

async function interfaceLeaks(page: Page, locale: Locale): Promise<string[]> {
  return (await leaks(page, locale)).filter((phrase) => !documentText.includes(phrase));
}

async function noHorizontalScroll(page: Page) {
  const overflowing = await page.evaluate(() => {
    const over = Array.from(document.querySelectorAll('body *')).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1);
    return over.filter((el) => !over.some((other) => other !== el && el.contains(other))).map((el) => (el.textContent ?? '').trim().slice(0, 60));
  });
  assert.deepEqual(overflowing, [], 'no horizontal scrolling');
}

/** Takes a practice test through the API: every answer right, except the listed question ids. */
async function takePractice(testId: string, wrong: string[] = []) {
  const attempt = await apiWrite<{ id: string; questions: Array<{ id: string }> }>('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId });
  for (const entry of attempt.questions) {
    const correct = question(entry.id).correct;
    await apiWrite('student', 'PUT', `${me()}/attempts/${attempt.id}/answers/${entry.id}`, { choice: wrong.includes(entry.id) ? (correct + 1) % 4 : correct });
  }
  await apiWrite('student', 'POST', `${me()}/attempts/${attempt.id}/finish`);
}

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse('STUDY-04-E2E', 'Lighthouse home', [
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
  await apiWrite('instructor', 'POST', `${documentPath()}/submit`);
  await apiWrite('reviewer', 'POST', `${documentPath()}/review`, { decision: 'approve' });
  // The answer key as the course team sees it on the draft, so the test can answer on purpose.
  pack = (await apiGet<{ working: { pack: StaffPack } }>('instructor', `${documentPath()}/study-pack`)).working.pack;
  await apiWrite('instructor', 'POST', `${documentPath()}/study-pack/submit`);
  await apiWrite('reviewer', 'POST', `${documentPath()}/study-pack/review`, { decision: 'approve' });
  const detail = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `${documentPath()}/document`);
  documentText = detail.document.segments.map((segment) => segment.text).join('\n');
});
after(async () => {
  await course?.cleanup();
  await browser?.close();
});

describe('study pack home, insights and polish (AP-STUDY-04)', () => {
  it('every page has the white floating top bar', async () => {
    for (const [role, path] of [
      ['student', '/dashboard'],
      ['student', '/courses'],
      ['student', coursePath()],
      ['student', `${documentPath()}/study/practice`],
      ['instructor', coursePath()],
    ] as const) {
      const { page } = await open(role, path);
      const bar = page.locator('[data-top-bar]');
      const style = await bar.evaluate((el) => {
        const css = getComputedStyle(el);
        return { background: css.backgroundColor, position: css.position, top: css.top, radius: css.borderTopLeftRadius };
      });
      // White at 95 % opacity (the browser may report it in rgba or oklab).
      assert.match(style.background, /^(rgba\(255, 255, 255, 0\.95\)|oklab\(0\.99\d* [-\d.e]+ [-\d.e]+ \/ 0\.95\))$/, `${role} ${path}`);
      assert.deepEqual([style.position, style.top, style.radius], ['sticky', '12px', '16px'], `${role} ${path}`);
      // It floats: a margin on every side, at 1440 px.
      const box = (await bar.boundingBox())!;
      assert.ok(box.x >= 12 && box.y >= 12 && box.x + box.width <= 1440 - 12, `${role} ${path}: floating`);
      await page.context().close();
    }
  });

  it('course home: a light student banner without My grades or Tutor; study pack modules with their states and Start, then Continue', async () => {
    const { page, external } = await open('student', sectionsPath());
    assert.equal(await page.locator('[data-heritage-banner]').count(), 0, 'no navy banner for students');
    const banner = page.locator('[data-course-banner="light"]');
    await banner.waitFor();
    for (const name of [MESSAGES.en.nav.myGrades, MESSAGES.en.nav.tutor, MESSAGES.en.nav.studyAssistant]) assert.equal(await banner.getByRole('link', { name }).count(), 0, name);
    const card = page.locator(`#section-${course.sectionId} [data-study-pack="${activityId}"]`);
    await card.getByText(EN.label).waitFor();
    assert.equal(await card.locator('[data-module]').first().isVisible(), false, 'the module list is closed until opened');
    await card.locator('summary').click();
    await card.locator('[data-module]').first().waitFor();
    assert.equal(await card.locator('[data-module]').count(), pack.modules.length);
    assert.deepEqual(await card.locator('[data-module]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-state'))), pack.modules.map(() => 'not_started'));
    assert.equal(await card.getByTestId('study-pack-mastered').innerText(), EN.home.mastered(0, pack.modules.length));
    await card.getByRole('link', { name: new RegExp(`^${EN.home.start}`) }).click();
    await page.waitForURL(/\/study\?section=m1s1/);
    await page.getByTestId('reader-section').waitFor();
    assert.deepEqual(external, [], 'no request leaves the app (the reader font is bundled)');

    // Every section of module 1 read and a practice score of 100 %: module 1 is mastered.
    for (const section of pack.modules[0]!.sections) await apiWrite('student', 'PUT', `${me()}/sections/${section.id}`, { read: true });
    await takePractice(pack.modules[0]!.practiceTests[0]!.id);
    await page.goto(`${BASE}${sectionsPath()}`);
    await settle(page);
    const again = page.locator(`[data-study-pack="${activityId}"]`);
    await again.locator('summary').click();
    await again.locator('[data-module="m1"][data-state="mastered"]').waitFor();
    assert.equal(await again.getByTestId('study-pack-mastered').innerText(), EN.home.mastered(1, pack.modules.length));
    await again.getByRole('link', { name: new RegExp(`^${EN.home.continue}`) }).waitFor();
    await page.context().close();
  });

  it('student home: What’s next, one action per course card and no Community panel', async () => {
    const summary = await apiGet<Summary>('student', `${coursePath()}/study-packs/me`);
    const item = summary.items[0]!;
    const { page } = await open('student', '/dashboard');
    const next = page.getByTestId('whats-next');
    await next.getByRole('heading', { name: MESSAGES.en.dashboard.whatsNext.heading }).waitFor();
    for (const tile of ['next-class', 'next-deadline', 'flashcards-due', 'continue-module']) await next.getByTestId(tile).waitFor();
    // Across the student's courses: the demo courses have study content too, which an earlier test file may have started.
    const mine = (await apiGet<{ items: Array<{ id: string; viewerRole: string | null }> }>('student', '/courses?limit=100')).items.filter((entry) => entry.viewerRole === 'student');
    const packs = (await Promise.all(mine.map((entry) => apiGet<Summary>('student', `/courses/${entry.id}/study-packs/me`)))).flatMap((entry) => entry.items);
    assert.ok(packs.some((entry) => entry.dueCards === item.dueCards));
    assert.equal(await next.getByTestId('flashcards-due').locator('[data-due-cards]').getAttribute('data-due-cards'), String(packs.reduce((sum, entry) => sum + entry.dueCards, 0)));
    assert.ok(item.started && item.masteredCount < item.moduleCount, 'this document is one to continue');
    const resume = next.getByTestId('continue-module');
    const href = (await resume.getByRole('link').getAttribute('href'))!;
    const current = packs.find((entry) => href.includes(`/activities/${entry.activityId}/study`))!;
    assert.ok(current.started && current.masteredCount < current.moduleCount, 'one the student started and has not finished');
    const module = current.modules.find((entry) => entry.id === current.continue!.moduleId)!;
    assert.match(await resume.innerText(), new RegExp(module.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(await page.getByRole('heading', { name: 'Community' }).count(), 0, 'no Community panel');
    // One action per course card.
    const card = page.locator(`[aria-labelledby="card-student-${course.courseId}"]`);
    await card.waitFor();
    for (const name of [MESSAGES.en.nav.myGrades, MESSAGES.en.nav.tutor, MESSAGES.en.nav.announcements, MESSAGES.en.nav.calendar]) assert.equal(await card.getByRole('link', { name, exact: true }).count(), 0, name);
    await resume.getByRole('link', { name: new RegExp(`^${EN.home.continue}`) }).click();
    await page.waitForURL(new RegExp(`/activities/${current.activityId}/study\\?section=${current.continue!.sectionId}`));
    await page.context().close();
  });

  it('instructor course home: three banner buttons and the rest under More, by keyboard', async () => {
    const { page } = await open('instructor', coursePath());
    const actions = page.locator('[data-course-actions]');
    for (const name of [MESSAGES.en.nav.gradebook, MESSAGES.en.progress.studentProgress, MESSAGES.en.courseEmail.action]) await actions.getByRole('link', { name, exact: true }).waitFor();
    assert.equal(await actions.getByRole('link', { name: MESSAGES.en.nav.studyAssistant }).count(), 0, 'not before More is opened');
    const more = page.locator('[data-course-more]');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    await more.focus();
    await page.keyboard.press('Enter');
    const panel = page.locator('[data-course-more-panel]');
    await panel.getByRole('link', { name: MESSAGES.en.nav.studyAssistant }).waitFor();
    await panel.getByRole('button', { name: MESSAGES.en.courses.exportContent }).waitFor();
    await panel.getByRole('button', { name: MESSAGES.en.courses.exportArchive }).waitFor();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    assert.equal(await more.evaluate((el) => el === document.activeElement), true, 'focus returns to More');
    await page.context().close();
  });

  it('insights per module for teaching staff; My mistakes holds a card answered wrong in practice', async () => {
    // A second practice test with one wrong answer.
    const test = pack.modules[0]!.practiceTests[1]!;
    const missed = question(test.questionIds[0]!);
    await takePractice(test.id, [missed.id]);

    const staff = await open('instructor', documentPath());
    const insights = staff.page.getByTestId('study-pack-insights');
    await insights.getByRole('heading', { name: EN.insights.heading }).waitFor();
    await insights.getByText(EN.insights.students(1)).waitFor();
    const row = insights.locator('[data-insight-module="m1"]');
    assert.deepEqual(await row.locator('td').allInnerTexts(), ['1', '1', '1', EN.percent(100)]);
    const details = insights.locator('[data-insight-missed="m1"]');
    await details.locator('summary').click();
    await details.getByText(missed.prompt, { exact: true }).waitFor();
    await details.getByText(EN.insights.wrong(1, 1)).waitFor();
    await details.getByText(EN.insights.correctOption).waitFor();
    await staff.page.context().close();
    // The design team and students see no insights.
    for (const role of ['reviewer', 'student'] as const) {
      const other = await open(role, documentPath());
      await other.page.locator('main h1').waitFor();
      await other.page.waitForTimeout(500);
      assert.equal(await other.page.getByTestId('study-pack-insights').count(), 0, role);
      await other.page.context().close();
    }

    const cards = pack.modules[0]!.flashcards.filter((card) => !card.excluded && card.termId === missed.termId);
    assert.ok(cards.length > 0);
    const { page } = await open('student', `${documentPath()}/study/flashcards?module=m1`);
    await page.getByRole('button', { name: EN.flashcards.mistakes(cards.length) }).click();
    await page.getByText(EN.flashcards.cardOf(1, cards.length)).waitFor();
    await page.getByTestId('flashcard').click();
    await page.getByRole('button', { name: EN.flashcards.knew }).click();
    if (cards.length === 1) await page.getByText(EN.flashcards.noMistakes).waitFor();
    else await page.getByRole('button', { name: EN.flashcards.mistakes(cards.length - 1) }).waitFor();
    await page.context().close();
  });

  it('reader: answering a quick check marks the section read; a key term asks the study assistant', async () => {
    const modules = await Promise.all(
      pack.modules.slice(1).map((module) => apiGet<{ module: { sections: Array<{ id: string; quickCheck: unknown }> } }>('student', `${documentPath()}/study-pack/student/modules/${module.id}`)),
    );
    const sectionId = modules.flatMap((entry) => entry.module.sections).find((section) => section.quickCheck)!.id;
    const { page } = await open('student', `${documentPath()}/study?section=${sectionId}`);
    const section = page.getByTestId('reader-section');
    const mark = section.getByTestId('mark-read');
    assert.equal(await mark.getAttribute('aria-pressed'), 'false');
    const check = section.getByTestId('quick-check');
    await check.getByRole('radio').first().check();
    await check.getByRole('button', { name: EN.reader.checkAnswer }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="mark-read"]')?.getAttribute('aria-pressed') === 'true');

    await page.goto(`${BASE}${documentPath()}/study?section=m1s1`);
    await settle(page);
    const term = page.getByTestId('reader-section').getByRole('button', { name: /beacon schedule/i }).first();
    await term.click();
    await page.getByTestId('ask-assistant').click();
    const panel = page.getByTestId('reader-assistant');
    await panel.waitFor();
    await panel.getByText(EN.reader.askAbout('Beacon schedule')).waitFor();
    await panel.locator('article').first().waitFor();
    await page.context().close();
  });

  it('in Spanish on a 390 px phone: home and course home without horizontal scrolling or English', async () => {
    for (const path of ['/dashboard', sectionsPath()]) {
      const { page, external } = await open('student', path, { locale: 'es', width: 390 });
      if (path === '/dashboard') await page.getByTestId('whats-next').getByRole('heading', { name: MESSAGES.es.dashboard.whatsNext.heading }).waitFor();
      else await page.locator(`[data-study-pack="${activityId}"]`).getByRole('link', { name: new RegExp(`^${ES.home.continue}`) }).waitFor();
      await noHorizontalScroll(page);
      assert.deepEqual(await interfaceLeaks(page, 'es'), [], path);
      assert.deepEqual(external, []);
      await page.context().close();
    }
  });

  it('the course team sets the mock exam time limit and pass mark on the draft; students see them once approved', async () => {
    await apiWrite('instructor', 'POST', `${documentPath()}/study-pack/build`, {});
    const staff = await open('instructor', documentPath());
    const editor = staff.page.getByTestId('mock-exam-editor');
    await editor.getByLabel(EN.editor.mockExamMinutes).fill('45');
    await editor.getByLabel(EN.editor.mockExamPass).fill('101');
    assert.equal(await editor.getByRole('button', { name: EN.editor.save }).isDisabled(), true);
    await editor.getByLabel(EN.editor.mockExamPass).fill('70');
    await editor.getByRole('button', { name: EN.editor.save }).click();
    await editor.getByTestId('mock-exam-summary').getByText(EN.exam.intro(40, 45, 70)).waitFor();
    await staff.page.context().close();
    await apiWrite('instructor', 'POST', `${documentPath()}/study-pack/submit`);
    await apiWrite('reviewer', 'POST', `${documentPath()}/study-pack/review`, { decision: 'approve' });
    const { page } = await open('student', `${documentPath()}/study/exam`);
    await page.getByTestId('mock-exam').getByText(EN.exam.intro(40, 45, 70)).waitFor();
    await page.context().close();
  });
});
