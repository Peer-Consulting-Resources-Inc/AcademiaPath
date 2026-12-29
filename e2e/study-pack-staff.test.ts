/**
 * AP-STUDY-01 study pack staff panel in the browser (run through e2e/run.sh against the production build): a synthetic
 * handbook uploaded by the instructor gets a draft study pack; the panel shows the label, status, quality stats and
 * removed pages; the instructor renames a module, excludes a term, previews the student view (no answers) and submits;
 * the design-team reviewer approves in Spanish. English and Spanish, a 390 px phone, no other-language leaks.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, BASE, context, isolatedCourse, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale, type Role } from './support.ts';

const EN = MESSAGES.en.studyPacks;
const ES = MESSAGES.es.studyPacks;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let activityId: string;

/** Interface leaks, ignoring the document's own words (document text is never translated). */
async function interfaceLeaks(page: Page, locale: Locale): Promise<string[]> {
  const detail = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `/courses/${course.courseId}/activities/${activityId}/document`);
  const documentText = detail.document.segments.map((segment) => segment.text).join('\n');
  return (await leaks(page, locale)).filter((phrase) => !documentText.includes(phrase));
}

async function open(role: Role, locale: Locale = 'en', width = 1440): Promise<Page> {
  const page = await (await context(browser, locale, role, { width })).newPage();
  await page.goto(`${BASE}/courses/${course.courseId}/activities/${activityId}`);
  await settle(page);
  await page.getByTestId('study-pack-panel').waitFor();
  return page;
}

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse('STUDY-01-E2E', 'Lighthouse basics', [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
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
});
after(async () => {
  await course?.cleanup();
  await browser?.close();
});

describe('study pack staff panel (AP-STUDY-01)', () => {
  it('the instructor sees the draft pack, its quality and removed pages, edits it, previews it and submits it', async () => {
    const page = await open('instructor');
    const panel = page.getByTestId('study-pack-panel');
    await panel.getByText(EN.label, { exact: true }).waitFor();
    await panel.getByText(`${EN.working(1)} · ${EN.status.draft}`).waitFor();
    await panel.getByText(EN.noLive).waitFor();

    await page.getByTestId('study-pack-quality').locator('summary').click();
    assert.match(await page.getByTestId('study-pack-quality').innerText(), /Modules\s+4/);
    await page.getByTestId('study-pack-removed').locator('summary').click();
    const removed = await page.getByTestId('study-pack-removed').innerText();
    assert.ok(removed.includes(EN.removed.reasons.toc) && removed.includes(EN.removed.reasons.front_matter) && removed.includes(EN.removed.reasons.header_footer), removed);
    assert.ok(await page.getByTestId('study-pack-removed').getByRole('button', { name: /Restore page/ }).first().isVisible());

    // Rename module 1.
    const module = page.getByTestId('study-pack-module-m1');
    await module.locator('summary').first().click();
    await module.getByRole('button', { name: EN.editor.edit }).first().click();
    await module.getByRole('textbox').first().fill('Module 1 — Foundations');
    await module.getByRole('button', { name: EN.editor.save }).click();
    await panel.getByText(EN.saved).waitFor();
    await module.locator('summary').first().getByText(EN.edited).waitFor();
    assert.match(await module.locator('summary').first().innerText(), /Module 1 — Foundations/);

    // Exclude the first key term.
    await module.getByText(/^Key terms \(/).click();
    const terms = module.locator('details', { has: page.getByText(/^Key terms \(/) });
    await terms.getByRole('button', { name: EN.editor.exclude }).first().click();
    await terms.getByRole('button', { name: EN.editor.include }).first().waitFor();

    // Preview as a student: one module, as students see a course module's PDF, and a quick check without the answer.
    await panel.getByText(EN.preview.show).click();
    const preview = page.getByTestId('study-pack-preview');
    await preview.getByRole('article').waitFor();
    assert.equal(await preview.getByRole('tab').count(), 0, 'one module: nothing to choose');
    await preview.getByText(EN.preview.quickCheck).first().waitFor();
    assert.ok(!(await preview.innerText()).includes(EN.editor.correctMark));

    await panel.getByRole('button', { name: EN.submit }).click();
    await panel.getByText(`${EN.working(1)} · ${EN.status.submitted}`).waitFor();
    assert.equal(await panel.getByRole('button', { name: EN.approve }).count(), 0, 'instructors never approve');
    assert.deepEqual(await interfaceLeaks(page, 'en'), []);
    await page.context().close();
  });

  it('the reviewer approves in Spanish on a 390 px phone; the pack becomes live', async () => {
    const page = await open('reviewer', 'es', 390);
    const panel = page.getByTestId('study-pack-panel');
    await panel.getByText(ES.label, { exact: true }).waitFor();
    await panel.getByText(`${ES.working(1)} · ${ES.status.submitted}`).waitFor();
    // No horizontal scrolling on a phone, also with 1 px wider letter spacing (fonts differ between machines).
    for (const spacing of ['normal', '1px']) {
      const overflowing = await page.evaluate((value) => {
        document.body.style.letterSpacing = value;
        const over = Array.from(document.querySelectorAll('body *')).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1);
        return over.filter((el) => !over.some((other) => other !== el && el.contains(other))).map((el) => (el.textContent ?? '').trim().slice(0, 60));
      }, spacing);
      assert.deepEqual(overflowing, [], `letter spacing ${spacing}: no horizontal scrolling on a phone`);
    }
    await page.evaluate(() => (document.body.style.letterSpacing = ''));
    await panel.getByRole('button', { name: ES.approve }).click();
    await panel.getByText(ES.liveLine(1)).waitFor();
    await panel.getByText(ES.approvedMessage(1)).waitFor();
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);
    await page.context().close();
  });
});
