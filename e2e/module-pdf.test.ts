/**
 * AP-REBUILD-01 Phase A in the browser, through e2e/run.sh against the production build: the instructor adds a module's
 * PDF from the visible "Add content" list (EN, keyboard only) or by dropping it on the module's card (ES, at 375 px),
 * sees the upload on the card, and students see the module at once — reading, key terms, flashcards, practice and mock
 * exam, on the course home and in the reader, and the same through "View as student" — without anybody approving it. A
 * PDF nothing can be built from never replaces the module. The administrator turns "Content review before students see
 * it" on and off (audited); what was still in review is then published with one click. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import { makePdf } from '../apps/api/test/helpers/documents.ts';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, setContentReview, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const HANDBOOK = { name: `lighthouse-handbook-${TAG}.pdf`, data: syntheticHandbook({ pageCount: 30 }).pdf };
const OTHER = { name: `harbour-handbook-${TAG}.pdf`, data: syntheticHandbook({ pageCount: 30, seed: 7 }).pdf };
/** A picture-only PDF as far as the API can tell: no text to build from. */
const SCAN = { name: `scan-${TAG}.pdf`, data: makePdf([[], []]) };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
const sections: string[] = [];

async function open(role: Role, locale: Locale, path: string, width?: number): Promise<Page> {
  const page = await (await context(browser, locale, role, { width })).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const home = () => `/courses/${course.courseId}`;
const moduleCard = (page: Page, index: number) => page.locator(`#section-${sections[index]}`);
const modulePdf = (card: Locator, state?: string) => card.locator(state ? `[data-module-document="${state}"]` : '[data-module-document]');
/** Nothing wider than the screen. */
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const mainOf = async (index: number) =>
  (await apiGet<{ items: Array<{ sectionId: string; main: { activityId: string; title: string; state: string; visibleToStudents: boolean } }> }>('instructor', `${home()}/module-documents`)).items.find((item) => item.sectionId === sections[index])?.main;

/** Drops files on an element, as from the desktop. */
async function drop(page: Page, target: Locator, files: Array<{ name: string; data: Buffer }>) {
  const transfer = await page.evaluateHandle((items) => {
    const data = new DataTransfer();
    for (const item of items) data.items.add(new File([Uint8Array.from(atob(item.base64), (c) => c.charCodeAt(0))], item.name));
    return data;
  }, files.map((file) => ({ name: file.name, base64: file.data.toString('base64') })));
  await target.dispatchEvent('dragenter', { dataTransfer: transfer });
  await page.locator('[data-drop-target]').waitFor();
  await target.dispatchEvent('dragover', { dataTransfer: transfer });
  await target.dispatchEvent('drop', { dataTransfer: transfer });
  assert.equal(await page.locator('[data-drop-target]').count(), 0);
}
/** Holds the upload until the card shows it, so the progress is seen however fast the machine is. */
async function holdUpload(page: Page, card: Locator) {
  await page.route('**/documents', async (route) => {
    if (route.request().method() === 'POST') await card.locator('[data-module-upload]').waitFor();
    await route.continue();
  });
}

before(async () => {
  browser = await launch();
  await setContentReview(false);
  course = await isolatedCourse(`ZZ-MODPDF-${TAG}`, `Module PDF ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['ta', 'non_editing_instructor'],
    ['student', 'student'],
  ]);
  sections.push(course.sectionId);
  for (const title of ['Unit 2', 'Unit 3']) sections.push((await apiWrite<{ id: string }>('admin', 'POST', `${home()}/sections`, { title, isVisible: true })).id);
});
after(async () => {
  await setContentReview(false);
  await browser?.close();
  await course?.cleanup();
});

describe('module PDF, published at once (AP-REBUILD-01 A)', () => {
  it('EN: "Add content" lists "Module PDF" first; chosen with the keyboard, the card shows the upload, then "View as student"', async () => {
    const p = MESSAGES.en.publishing;
    const page = await open('instructor', 'en', home());
    // Choosers are intercepted from the start: a key press right after `waitForEvent` could open one too early.
    page.on('filechooser', () => undefined);
    const card = moduleCard(page, 0);
    await modulePdf(card, 'empty').getByText(p.module.dropHere).waitFor();
    await card.getByRole('button', { name: MESSAGES.en.content.section.addContent }).focus();
    await page.keyboard.press('Enter');
    const choices = card.locator('[data-add-choice]');
    assert.equal(await choices.first().getAttribute('data-add-choice'), 'module');
    assert.ok((await choices.first().innerText()).startsWith('Module PDF (builds the study content)'));
    assert.ok((await choices.count()) >= 7, 'every kind of content is in view');
    assert.equal(await card.locator('select').count(), 0, 'a list, not a dropdown');
    // The list takes the keyboard: Close, then the first choice.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-add-choice')), 'module');
    await holdUpload(page, card);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
    await chooser.setFiles({ name: HANDBOOK.name, mimeType: 'application/pdf', buffer: HANDBOOK.data });
    const done = modulePdf(card, 'published');
    await done.getByText(p.module.done).waitFor({ timeout: 30_000 });
    assert.match(await done.locator('[data-module-counts]').innerText(), /^\d+ sections · \d+ key terms · \d+ flashcards · \d+ questions$/);
    assert.ok(await done.getByText(p.module.label).isVisible(), 'labelled: no generative AI');
    assert.equal(await page.locator('#review-queue-heading').count(), 0, 'nobody has to approve it');
    assert.deepEqual(await leaks(page, 'en'), []);

    // "View as student": the module as a student sees it.
    await done.locator('[data-view-as-student]').click();
    await page.waitForURL(/\/study\?.*view=student/);
    await page.getByTestId('reader-module').waitFor();
    await page.locator('[data-student-preview]').waitFor();
    await page.context().close();
  });

  it('EN: the student sees the module on the course home and in the reader: content, key terms, flashcards, practice and mock exam', async () => {
    const s = MESSAGES.en.studyPacks;
    const main = (await mainOf(0))!;
    const document = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `${home()}/activities/${main.activityId}/document`);
    const documentText = document.document.segments.map((segment) => segment.text.replaceAll('\n', ' ')).join(' ');
    const page = await open('student', 'en', home());
    const chapters = page.getByTestId('course-home-tabs').getByRole('link', { name: MESSAGES.en.courseHome.tabs.chapters });
    // A certification course keeps its modules under a tab; an academic one shows them on its home.
    await page.locator('[data-testid="course-home-tabs"], [data-study-pack]').first().waitFor();
    if (await chapters.isVisible()) await chapters.click();
    const entry = page.locator(`[data-study-pack="${main.activityId}"]`).first();
    await entry.locator('[data-module]').first().waitFor();
    await entry.getByRole('link', { name: new RegExp(`^${s.home.start}`) }).click();
    await page.getByTestId('module-start').click();
    // Reading, with its key terms.
    const reading = page.getByTestId('reader-section');
    await reading.waitFor();
    await reading.locator('button[aria-expanded]').first().waitFor();
    await reading.getByTestId('full-lesson').locator('summary').first().click();
    assert.ok((await reading.getByTestId('full-lesson').locator('p').allInnerTexts()).some((text) => documentText.includes(text.trim().slice(0, 60)) && text.trim().length > 40), await reading.innerText());
    const tabs = page.getByRole('navigation', { name: s.tabs.label });
    for (const [tab, view] of [
      [s.tabs.flashcards, 'flashcard'],
      [s.tabs.practice, 'practice'],
      [s.tabs.exam, 'mock-exam'],
    ] as const) {
      await tabs.getByRole('link', { name: tab }).click();
      await page.getByTestId(view).waitFor();
      assert.deepEqual(await leaks(page, 'en'), [], tab);
    }
    const outline = await apiGet<{ modules: Array<{ flashcardCount: number; sections: Array<{ id: string }> }> }>('student', `${home()}/activities/${main.activityId}/study-pack/student`);
    assert.ok(outline.modules.length > 0 && outline.modules.every((module) => module.sections.length > 0 && module.flashcardCount > 0));
    await page.context().close();
  });

  it('ES, 375 px: a dropped PDF becomes the module PDF; two files or another format are refused; replacing asks first', async () => {
    const m = MESSAGES.es.publishing.module;
    const page = await open('instructor', 'es', home(), 375);
    const card = moduleCard(page, 1);
    await modulePdf(card, 'empty').getByText(m.dropHere).waitFor();
    await drop(page, card, [HANDBOOK, OTHER]);
    await card.getByText(m.onlyOne).waitFor();
    await drop(page, card, [{ name: 'notas.txt', data: Buffer.from('notas') }]);
    await card.getByText(m.onlyAccepted).waitFor();
    assert.equal(await mainOf(1), undefined, 'nothing was uploaded');
    await holdUpload(page, card);
    await drop(page, card, [HANDBOOK]);
    await modulePdf(card, 'published').getByText(m.done).waitFor({ timeout: 30_000 });
    const first = (await mainOf(1))!;
    assert.equal(first.visibleToStudents, true);

    // A file nothing can be built from: the module stays as it was, and the card says why.
    await drop(page, card, [SCAN]);
    await card.locator('[data-module-confirm]').getByText(m.confirmReplace(HANDBOOK.name, SCAN.name)).waitFor();
    assert.equal(await card.locator('[data-module-confirm] button').first().evaluate((el) => el === document.activeElement), true, 'the question takes the keyboard');
    assert.ok(await fits(page));
    await page.keyboard.press('Enter');
    await card.getByText(m.refused(SCAN.name, MESSAGES.es.studyPacks.failureReasons.no_text)).first().waitFor({ timeout: 30_000 });
    assert.equal((await mainOf(1))!.activityId, first.activityId, 'students keep the current one');

    // Cancel keeps it too; confirming replaces it.
    await drop(page, card, [OTHER]);
    await card.locator('[data-module-confirm]').getByRole('button', { name: MESSAGES.es.common.cancel }).click();
    assert.equal((await mainOf(1))!.activityId, first.activityId);
    await drop(page, card, [OTHER]);
    await card.locator('[data-module-confirm]').getByRole('button', { name: m.confirmButton, exact: true }).click();
    await modulePdf(card, 'published').getByText(`(${OTHER.name})`).waitFor({ timeout: 30_000 });
    await modulePdf(card, 'published').getByText(m.done).waitFor();
    const second = (await mainOf(1))!;
    assert.notEqual(second.activityId, first.activityId);
    assert.equal(second.visibleToStudents, true);
    assert.ok(await fits(page));
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  it('teaching assistants see the module\'s state but cannot add to it', async () => {
    const page = await open('ta', 'en', home());
    const card = moduleCard(page, 0);
    await modulePdf(card, 'published').locator('[data-view-as-student]').waitFor();
    assert.equal(await page.locator('[data-module-choose], [data-module-file], [data-module-publish]').count(), 0);
    assert.equal(await page.getByRole('button', { name: MESSAGES.en.content.section.addContent }).count(), 0);
    assert.equal(await modulePdf(moduleCard(page, 2)).count(), 0, 'no empty drop area');
    await page.context().close();
  });

  it('EN: one click builds the study content of every module of the course again (AP-REBUILD-01 C1)', async () => {
    const r = MESSAGES.en.studyPacks.rebuildCourse;
    const page = await open('instructor', 'en', home());
    const panel = page.locator('[data-study-rebuild]');
    await panel.getByRole('button', { name: r.action }).focus();
    await page.keyboard.press('Enter');
    await panel.getByText(r.finished(2, 0, 0)).waitFor({ timeout: 30_000 });
    await modulePdf(moduleCard(page, 0), 'published').waitFor();
    assert.equal((await mainOf(0))!.visibleToStudents, true);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
    const student = await open('student', 'en', home());
    assert.equal(await student.locator('[data-study-rebuild]').count(), 0);
    await student.context().close();
  });

  it('EN: with review on, an upload waits for a second person; with review off again, one click publishes what was waiting (audited)', async () => {
    const p = MESSAGES.en.publishing;
    const admin = await open('admin', 'en', '/admin/setup');
    const setting = admin.locator('section[aria-labelledby="content-review-heading"]');
    await setting.locator('[data-content-review="off"]').waitFor();
    await setting.getByRole('button', { name: p.setting.turnOn }).focus();
    await admin.keyboard.press('Enter');
    await setting.locator('[data-content-review="on"]').waitFor();
    await setting.getByText(p.setting.turnedOn).waitFor();
    assert.deepEqual(await leaks(admin, 'en'), []);

    const page = await open('instructor', 'en', home());
    const card = moduleCard(page, 2);
    await card.locator('[data-module-file]').setInputFiles({ name: HANDBOOK.name, mimeType: 'application/pdf', buffer: HANDBOOK.data });
    await modulePdf(card, 'draft').getByText(p.module.doneDraft, { exact: true }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator('[data-module-publish]').count(), 0, 'no direct publishing while review is on');
    const waiting = (await mainOf(2))!;
    assert.equal(waiting.visibleToStudents, false);
    await apiWrite('instructor', 'POST', `${home()}/activities/${waiting.activityId}/submit`);
    await apiWrite('instructor', 'POST', `${home()}/activities/${waiting.activityId}/study-pack/submit`);
    const lesson = await apiWrite<{ id: string }>('instructor', 'POST', `${home()}/sections/${sections[2]}/activities`, { type: 'page', title: `Reading room ${TAG}`, body: 'Opening hours of the reading room.' });
    await apiWrite('instructor', 'POST', `${home()}/activities/${lesson.id}/submit`);

    await setting.getByRole('button', { name: p.setting.turnOff }).click();
    await setting.locator('[data-content-review="off"]').waitFor();
    await admin.goto(`${BASE}/admin/audit-log`);
    await settle(admin);
    assert.ok((await admin.locator('[data-audit-row][data-action="content_review.changed"]').count()) >= 2, 'on and off are in the audit log');
    await admin.context().close();

    await page.reload();
    await settle(page);
    const ready = page.locator('[data-ready-to-publish="2"]');
    await ready.getByRole('heading', { name: p.waiting.heading }).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await ready.getByRole('listitem').filter({ hasText: `Reading room ${TAG}` }).getByRole('button', { name: p.waiting.publish }).click();
    await page.locator('[data-ready-to-publish="1"]').getByText(p.panel.publishedItem(`Reading room ${TAG}`)).waitFor();
    await page.locator('[data-ready-to-publish="1"]').getByRole('button', { name: p.waiting.publish }).click();
    await modulePdf(card, 'published').waitFor();
    assert.deepEqual([(await mainOf(2))!.state, (await mainOf(2))!.visibleToStudents], ['published', true]);
    await page.context().close();

    const student = await open('student', 'en', `${home()}/activities/${waiting.activityId}/study`);
    await student.getByTestId('reader-module').waitFor();
    await student.context().close();
  });

  it('ES: the design team publishes a lesson from its own page; no second-person wording while review is off', async () => {
    const p = MESSAGES.es.publishing.panel;
    const lesson = await apiWrite<{ id: string }>('reviewer', 'POST', `${home()}/sections/${sections[2]}/activities`, { type: 'page', title: `Sala de lectura ${TAG}`, body: 'Horario de la sala de lectura.' });
    const page = await open('reviewer', 'es', `${home()}/activities/${lesson.id}`);
    const panel = page.locator('section[aria-labelledby="review-heading"]');
    await panel.getByRole('heading', { name: p.heading }).waitFor();
    assert.equal(await panel.getByRole('button', { name: MESSAGES.es.content.review.submit }).count(), 0);
    assert.doesNotMatch(await panel.innerText(), /revis|aprob/i);
    await panel.getByRole('button', { name: p.publish, exact: true }).click();
    await page.getByText(p.published).first().waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    assert.equal((await apiGet<{ title: string }>('student', `${home()}/activities/${lesson.id}`)).title, `Sala de lectura ${TAG}`);
  });
});
