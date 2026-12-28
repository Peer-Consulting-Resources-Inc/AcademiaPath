/**
 * AP-STUDY-07A study packs everywhere, in the browser (run through e2e/run.sh against the production build): two
 * documents uploaded to one section, where only the main study document gets a study pack; the student sees that pack
 * (modules, states, Start) and the material's file, never raw extracted text; a main document without a pack gets its
 * draft built as soon as content staff open it; and Administration › Study packs builds the missing packs of a course in
 * batches with a progress bar (in Spanish). Synthetic data only: an isolated ZZ- course whose enrollments are made
 * inactive at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { makePdf } from '../apps/api/test/helpers/documents.ts';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const CODE = `ZZ-SPE-${TAG}`;
const TITLE = `Study packs everywhere ${TAG}`;
const EN = MESSAGES.en;
const ES = MESSAGES.es;
const MATERIAL_SENTENCE = 'The shift log records every handover between the morning and the night teams.';
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
const sections: string[] = [];
const ids: Record<string, string> = {};

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}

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

/** Uploads a document through the API as the instructor (the section's first document becomes its main one). */
async function upload(sectionId: string, fileName: string, data: Buffer, title: string): Promise<string> {
  const { cookies, csrfToken } = await session('instructor');
  const form = new FormData();
  form.append('title', title);
  form.append('file', new Blob([new Uint8Array(data)]), fileName);
  const res = await fetch(`${API}/courses/${course.courseId}/sections/${sectionId}/documents`, {
    method: 'POST',
    headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken },
    body: form,
  });
  assert.equal(res.status, 201, await res.clone().text());
  return ((await res.json()) as { activityId: string }).activityId;
}
/** A main document from before study packs existed: its pack revisions are removed. */
const withoutPack = (activityId: string) => sql('DELETE FROM study_packs WHERE activity_id = $1', [activityId]);
const docPath = (activityId: string) => `/courses/${course.courseId}/activities/${activityId}`;

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse(CODE, TITLE, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  sections.push(course.sectionId);
  for (const title of ['Unit 2', 'Unit 3', 'Unit 4']) {
    sections.push((await apiWrite<{ id: string }>('admin', 'POST', `/courses/${course.courseId}/sections`, { title, isVisible: true })).id);
  }
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('study packs everywhere (AP-STUDY-07A)', () => {
  it('two documents uploaded to a section: only the main study document gets a study pack; the other is a material', async () => {
    const lib = EN.documents.library;
    const page = await open('instructor', `/courses/${course.courseId}`);
    await page.locator('[data-upload-toggle]').click();
    const form = page.locator('form:has(#document-file)');
    const files = [
      { name: 'operations-handbook.pdf', title: `Operations handbook ${TAG}`, data: syntheticHandbook({ pageCount: 24, seed: 3 }).pdf, main: true },
      { name: 'shift-log.pdf', title: `Shift log ${TAG}`, data: makePdf([[MATERIAL_SENTENCE, 'Each entry names the person on duty and the open incidents.']]), main: false },
    ];
    for (const file of files) {
      await form.locator('#document-section').selectOption(sections[0]!);
      // Ticked by default only while the section has no main study document.
      assert.equal(await form.getByLabel(lib.mainStudyDocument).isChecked(), file.main, file.name);
      await form.locator('#document-title').fill(file.title);
      await page.setInputFiles('#document-file', { name: file.name, mimeType: 'application/pdf', buffer: file.data });
      await form.getByRole('button', { name: lib.upload }).click();
      await page.getByText(lib.uploadedDraft(file.title)).waitFor({ timeout: 30_000 });
    }
    const listed = (await apiGet<{ items: Array<{ id: string; title: string; mainStudyDocument?: boolean }> }>('instructor', `/courses/${course.courseId}/sections/${sections[0]}/activities?limit=100`)).items;
    ids.main = listed.find((a) => a.title === files[0]!.title)!.id;
    ids.material = listed.find((a) => a.title === files[1]!.title)!.id;
    assert.deepEqual([listed.find((a) => a.id === ids.main)!.mainStudyDocument, listed.find((a) => a.id === ids.material)!.mainStudyDocument], [true, false]);
    const library = page.locator('ul[aria-label="Documents"]');
    await library.locator('li', { hasText: files[0]!.title }).locator('[data-main-study-document]').waitFor();
    assert.equal(await library.locator('li', { hasText: files[1]!.title }).locator('[data-main-study-document]').count(), 0);
    await page.context().close();

    const mainPack = await apiGet<{ mainStudyDocument: boolean; working: { status: string } | null }>('instructor', `${docPath(ids.main)}/study-pack`);
    const materialPack = await apiGet<{ mainStudyDocument: boolean; working: unknown; live: unknown }>('instructor', `${docPath(ids.material)}/study-pack`);
    assert.deepEqual([mainPack.mainStudyDocument, mainPack.working?.status], [true, 'draft']);
    assert.deepEqual([materialPack.mainStudyDocument, materialPack.working, materialPack.live], [false, null, null], 'no pack for a material');

    // Staff on the material: it is a material, it can be made the main document, and its text is there to check.
    const staff = await open('instructor', docPath(ids.material));
    const panel = staff.getByTestId('study-pack-panel');
    await panel.getByText(EN.studyPacks.main.notMain).waitFor();
    await panel.getByRole('button', { name: EN.studyPacks.main.makeMain }).waitFor();
    const source = panel.getByTestId('study-pack-source');
    assert.equal(await source.getAttribute('open'), null, 'the source text is closed by default');
    await source.getByText(EN.studyPacks.sourceText.show).click();
    await source.getByText(MATERIAL_SENTENCE).waitFor();
    assert.deepEqual(await leaks(staff, 'en'), []);
    await staff.context().close();
  });

  it('the student sees the main document’s study pack and the material’s file, with no raw text', async () => {
    for (const id of [ids.main!, ids.material!]) {
      await apiWrite('instructor', 'POST', `${docPath(id)}/submit`);
      await apiWrite('reviewer', 'POST', `${docPath(id)}/review`, { decision: 'approve' });
    }
    // Before its pack is approved, the main document says the pack is coming.
    const early = await open('student', docPath(ids.main!));
    await early.getByTestId('study-pack-coming-soon').getByText(EN.documents.panel.comingSoon).waitFor();
    await early.context().close();
    await apiWrite('instructor', 'POST', `${docPath(ids.main!)}/study-pack/submit`);
    await apiWrite('reviewer', 'POST', `${docPath(ids.main!)}/study-pack/review`, { decision: 'approve' });

    const page = await open('student', docPath(ids.main!));
    const entry = page.getByTestId('study-pack-entry');
    await entry.locator('[data-module]').first().waitFor();
    assert.ok((await entry.locator('[data-module]').count()) > 0, 'its modules with their states');
    await entry.getByRole('link', { name: new RegExp(`^${EN.studyPacks.home.start}`) }).waitFor();
    await page.getByTestId('document-file').getByRole('link', { name: new RegExp(`^${EN.documents.panel.download}`) }).waitFor();
    assert.equal(await page.locator('[id^="segment-"]').count(), 0, 'no extracted text');
    assert.equal(await page.getByTestId('study-pack-source').count(), 0);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const material = await open('student', docPath(ids.material!));
    await material.getByTestId('document-file').getByRole('link', { name: new RegExp(`^${EN.documents.panel.download}`) }).waitFor();
    assert.equal(await material.getByTestId('study-pack-entry').count(), 0);
    assert.equal(await material.getByTestId('study-pack-coming-soon').count(), 0);
    assert.ok(!(await material.locator('main').innerText()).includes(MATERIAL_SENTENCE), 'the material’s text is never shown');
    assert.deepEqual(await leaks(material, 'en'), []);
    await material.context().close();
  });

  it('a main document without a pack gets its draft built as soon as content staff open it', async () => {
    ids.legacy = await upload(sections[1]!, 'legacy-guide.pdf', syntheticHandbook({ pageCount: 24, seed: 5 }).pdf, `Legacy guide ${TAG}`);
    await withoutPack(ids.legacy);
    const page = await open('instructor', docPath(ids.legacy));
    const panel = page.getByTestId('study-pack-panel');
    await panel.getByText(`${EN.studyPacks.working(1)} · ${EN.studyPacks.status.draft}`).waitFor({ timeout: 30_000 });
    const view = await apiGet<{ working: { status: string; revision: number } | null }>('instructor', `${docPath(ids.legacy)}/study-pack`);
    assert.deepEqual([view.working?.status, view.working?.revision], ['draft', 1]);
    await page.context().close();
  });

  it('Administration › Study packs builds the missing packs of a course in batches, with a progress bar (ES)', async () => {
    const a = ES.studyPacks.admin;
    ids.legacyA = await upload(sections[2]!, 'legacy-a.pdf', syntheticHandbook({ pageCount: 24, seed: 7 }).pdf, `Legacy A ${TAG}`);
    ids.legacyB = await upload(sections[3]!, 'legacy-b.pdf', syntheticHandbook({ pageCount: 24, seed: 8 }).pdf, `Legacy B ${TAG}`);
    await withoutPack(ids.legacyA);
    await withoutPack(ids.legacyB);
    const page = await open('admin', '/admin/study-packs', 'es');
    await page.getByRole('heading', { name: a.heading, level: 1 }).waitFor();
    await page.locator('#study-pack-course').selectOption({ label: `${CODE} — ${TITLE}` });
    const row = (id: string) => page.locator(`[data-study-pack-row="${id}"]`);
    // One row per main study document of the course, once the filter has applied.
    await page.waitForFunction(() => document.querySelectorAll('[data-study-pack-row]').length === 4);
    await row(ids.legacyA).waitFor();
    assert.deepEqual([await row(ids.legacyA).getAttribute('data-status'), await row(ids.legacyB).getAttribute('data-status')], ['none', 'none']);
    assert.equal(await page.getByTestId('study-pack-counts').innerText(), a.counts(2, 0, 0));
    assert.deepEqual(await leaks(page, 'es'), []);

    await page.getByRole('button', { name: a.buildMissing }).click();
    await page.getByTestId('study-pack-progress-text').getByText(a.finished(2, 0)).waitFor({ timeout: 60_000 });
    assert.equal(await page.getByTestId('study-pack-progress').getAttribute('aria-valuenow'), '2');
    await page.waitForFunction((id) => document.querySelector(`[data-study-pack-row="${id}"]`)?.getAttribute('data-status') === 'draft', ids.legacyB);
    assert.equal(await row(ids.legacyA).getAttribute('data-status'), 'draft');
    assert.equal(await page.getByTestId('study-pack-counts').innerText(), a.counts(0, 0, 0));
    // Each row opens its document, where the course team reviews the draft as usual.
    await row(ids.legacyA).getByRole('link', { name: `Legacy A ${TAG}` }).click();
    await page.waitForURL(new RegExp(`/activities/${ids.legacyA}$`));
    await page.getByTestId('study-pack-panel').waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });
});
