/**
 * AP-STUDY-02 study pack reader in the browser (run through e2e/run.sh against the production build): a synthetic
 * handbook with an approved study pack. Students open the reader from the document page (no raw text or old summary
 * any more), start from the module's overview with its key takeaway (AP-REBUILD-01 C1: one document is one module, its
 * chapters are groups of sections), read with key-term popovers, quick checks checked by the server and Mark read; private
 * notes save automatically and the reader resumes at the last section; links to a page of the document open its
 * section; English and Spanish, a 390 px phone with reduced motion, the keyboard, the contents dialog and the study
 * assistant panel; staff keep the raw text and preview the working revision. No request leaves the app (the reader's
 * font is self-hosted).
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

const documentPath = () => `/courses/${course.courseId}/activities/${activityId}`;
const readerPath = (query = '') => `${documentPath()}/study${query}`;

async function open(role: Role, path: string, options: { locale?: Locale; width?: number; height?: number; reducedMotion?: boolean } = {}): Promise<{ page: Page; external: string[] }> {
  const ctx = await context(browser, options.locale ?? 'en', role, { width: options.width ?? 1440 });
  const page = await ctx.newPage();
  if (options.height) await page.setViewportSize({ width: options.width ?? 1440, height: options.height });
  if (options.reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  const external: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(BASE) && !request.url().startsWith('data:')) external.push(request.url());
  });
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return { page, external };
}

/** Interface leaks, ignoring the document's own words (document text is never translated). */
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

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse('STUDY-02-E2E', 'Lighthouse reading', [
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
  // The document and its study pack are approved by the design team.
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/submit`);
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${activityId}/review`, { decision: 'approve' });
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/submit`);
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/review`, { decision: 'approve' });
  const detail = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `/courses/${course.courseId}/activities/${activityId}/document`);
  documentText = detail.document.segments.map((segment) => segment.text).join('\n');
});
after(async () => {
  await course?.cleanup();
  await browser?.close();
});

describe('study pack reader (AP-STUDY-02)', () => {
  it('students open the reader from the document page, which never shows the raw text or the old summary', async () => {
    const { page, external } = await open('student', documentPath());
    const entry = page.getByTestId('study-pack-entry');
    await entry.getByText(EN.label, { exact: true }).waitFor();
    // AP-STUDY-07A: the document's file, and its study pack (modules, states, Start/Continue); never the extracted text.
    await page.getByTestId('document-file').waitFor();
    assert.equal(await page.getByTestId('study-pack-source').count(), 0);
    assert.equal(await page.locator('[id^="segment-"]').count(), 0);
    assert.ok(await entry.locator('[data-module]').count() > 0, 'the modules with their states');
    // Start opens the module's overview (Continue: where the student left off), named after the course section.
    await entry.getByTestId('study-pack-continue').click();
    await page.waitForURL(/\/study\?module=m1$/);
    await settle(page);
    assert.equal(await page.locator('main h1').innerText(), 'Unit 1');
    await page.getByTestId('reader-top-bar').waitFor();
    // One document is one module: its four chapters are headings over their sections in the contents.
    const contents = page.getByTestId('reader-outline').first();
    for (const chapter of ['Foundations of lighthouse operations', 'Maintaining the optical system']) await contents.getByText(chapter).waitFor();
    assert.equal(await contents.locator('li').count(), 12);
    assert.ok((await page.getByTestId('key-takeaway').innerText()).length > 40);
    // The reader's variable font, bundled in the repository (AP-STUDY-04: next/font/local) and served by the app.
    assert.match(await page.locator('main h1').evaluate((el) => getComputedStyle(el).fontFamily), /readerFont/);
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].some((face) => face.family.replace(/["']/g, '') === 'readerFont' && face.status === 'loaded');
    });
    assert.equal(loaded, true, 'the bundled font loads');
    await page.getByTestId('module-start').click();
    await page.getByTestId('reader-section').waitFor();
    assert.match(page.url(), /section=m1s1/);
    // The browser's Back returns to the overview.
    await page.goBack();
    await page.getByTestId('reader-module').waitFor();
    assert.deepEqual(external, [], 'no request leaves the app');
    await page.context().close();
  });

  it('reading with the keyboard: key-term popover, quick check checked by the server, Mark read and read ticks', async () => {
    const { page } = await open('student', readerPath('?section=m1s1'));
    const section = page.getByTestId('reader-section');
    // A key term in the text opens its definition with Enter and closes with Escape, returning focus.
    const term = section.getByRole('button', { name: /beacon schedule/i }).first();
    await term.focus();
    await page.keyboard.press('Enter');
    const popover = section.getByRole('region', { name: EN.reader.definitionOf('Beacon schedule') });
    await popover.waitFor();
    assert.match(await popover.innerText(), /published plan that states when each light is lit/);
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'detached' });
    assert.equal(await term.evaluate((el) => el === document.activeElement), true);

    // Quick check: the browser never has the answer; the server says which option is right and why, with pages.
    const check = section.getByTestId('quick-check');
    assert.equal(await check.locator('li button').count(), 4);
    await check.locator('li button').first().focus();
    await page.keyboard.press('Enter');
    const verdict = check.getByText(new RegExp(`^(${EN.reader.correct}|${EN.reader.incorrect})$`));
    await verdict.waitFor();
    assert.equal(await verdict.evaluate((el) => el === document.activeElement), true, 'the verdict has the focus');
    assert.equal(await check.locator('[data-option="correct"]').count(), 1);
    assert.equal(await check.locator('li').count(), 4);
    assert.match(await check.innerText(), /Source: Page \d+/);

    // Answering marks the section read (AP-STUDY-04): wait for that instead of pressing the button, which would switch it
    // off again. The tick appears in the contents and the progress moves.
    const mark = (pressed: boolean) => section.locator(`[data-testid="mark-read"][aria-pressed="${pressed}"]`);
    const sectionsRead = (count: number) => page.getByTestId('reader-top-bar').locator(`[role="progressbar"][aria-valuetext^="${count} of "]`);
    const tick = page.getByTestId('reader-outline').first().getByRole('button', { name: new RegExp(`\\(${EN.reader.read}\\)`) });
    await mark(true).waitFor();
    await sectionsRead(1).waitFor();
    await tick.first().waitFor();
    // Mark read with the keyboard: off, then on again, each once the previous change shows.
    await mark(true).focus();
    await page.keyboard.press('Space');
    await mark(false).waitFor();
    await sectionsRead(0).waitFor();
    await mark(false).focus();
    await page.keyboard.press('Space');
    await mark(true).waitFor();
    await sectionsRead(1).waitFor();
    // Next section moves focus to its heading.
    await section.getByTestId('section-continue').click();
    await page.waitForFunction(() => document.activeElement?.id === 'reader-section-heading');
    assert.match(page.url(), /section=m1s2/);
    await page.context().close();
  });

  it('private notes save automatically, and the reader resumes at the last section', async () => {
    const { page } = await open('student', readerPath('?section=m1s3'));
    const notes = page.getByTestId('section-notes');
    await notes.getByRole('textbox').fill('Compare both signals before the night shift.');
    // Exact: the notes hint also contains the word "saved".
    await notes.getByText(EN.reader.saved, { exact: true }).waitFor({ timeout: 10_000 });
    await page.context().close();

    // Coming back without a section resumes where the reader left off, with their note.
    const again = await open('student', readerPath());
    await again.page.getByText(EN.reader.resumed).waitFor();
    assert.match(again.page.url(), /section=m1s3/);
    assert.equal(await again.page.getByTestId('section-notes').getByRole('textbox').inputValue(), 'Compare both signals before the night shift.');
    await again.page.context().close();
  });

  it('a link to a page of the document opens the section that holds it', async () => {
    const outline = await apiGet<{ modules: Array<{ sections: Array<{ id: string; segmentIndex: number }> }> }>('student', `/courses/${course.courseId}/activities/${activityId}/study-pack/student`);
    const target = outline.modules[0]!.sections[6]!;
    const { page } = await open('student', `${documentPath()}#segment-${target.segmentIndex}`);
    await page.waitForURL(new RegExp(`section=${target.id}`));
    await page.getByTestId('reader-section').waitFor();
    await page.context().close();
  });

  it('the full lesson opens on demand; its cards appear as they scroll in, with reduced motion all at once', async () => {
    const openLesson = (page: Page) => page.getByTestId('full-lesson').locator('summary').first().click();
    const moving = await open('student', readerPath('?section=m2s1'), { height: 600 });
    assert.equal(await moving.page.locator('[data-revealed]').first().isVisible(), false, 'the lesson starts closed');
    await openLesson(moving.page);
    const cards = moving.page.locator('[data-revealed]');
    await cards.first().waitFor();
    const last = cards.last();
    assert.equal(await last.getAttribute('data-revealed'), 'false', 'a card below the fold waits');
    await last.scrollIntoViewIfNeeded();
    await moving.page.waitForFunction(() => [...document.querySelectorAll('[data-revealed]')].at(-1)?.getAttribute('data-revealed') === 'true');
    await moving.page.context().close();

    const still = await open('student', readerPath('?section=m2s1'), { height: 600, reducedMotion: true });
    await openLesson(still.page);
    await still.page.locator('[data-revealed]').first().waitFor();
    assert.deepEqual(await still.page.locator('[data-revealed]').evaluateAll((els) => [...new Set(els.map((el) => el.getAttribute('data-revealed')))]), ['true']);
    await still.page.context().close();
  });

  it('in Spanish on a 390 px phone: the contents dialog, the study assistant panel, no horizontal scrolling and no English', async () => {
    const { page, external } = await open('student', readerPath('?section=m1s1'), { locale: 'es', width: 390, reducedMotion: true });
    const bar = page.getByTestId('reader-top-bar');
    await bar.getByRole('button', { name: ES.reader.contents }).click();
    const dialog = page.getByRole('dialog', { name: ES.reader.contents });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: /Comparing methods/ }).first().click();
    await dialog.waitFor({ state: 'detached' });
    assert.match(page.url(), /section=m1s3/);

    await bar.getByRole('button', { name: ES.reader.assistant }).click();
    const panel = page.getByTestId('reader-assistant');
    await panel.getByText(MESSAGES.es.tutor.badge, { exact: true }).waitFor();
    await panel.locator('article').first().waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });

    await noHorizontalScroll(page);
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);
    assert.deepEqual(external, []);
    await page.context().close();
  });

  it('staff check the pack against the source text (closed by default), open the reader and preview a new draft', async () => {
    const { page } = await open('instructor', documentPath());
    const source = page.getByTestId('study-pack-source');
    await source.waitFor();
    assert.equal(await source.getAttribute('open'), null, 'closed by default');
    await source.getByText(EN.sourceText.show).click();
    await source.locator('#segment-0').waitFor();
    await page.getByTestId('study-pack-panel').getByRole('link', { name: EN.reader.previewApproved }).waitFor();
    await page.context().close();
    // A new draft can be previewed in the reader; nothing is saved from the preview.
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activityId}/study-pack/build`, {});
    const preview = await open('instructor', readerPath('?version=working&section=m1s1'));
    await preview.page.getByText(EN.reader.preview).waitFor();
    await preview.page.getByText(EN.reader.notesPreview).waitFor();
    assert.equal(await preview.page.getByTestId('section-notes').count(), 0);
    await preview.page.context().close();
  });
});
