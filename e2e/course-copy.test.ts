/**
 * AP-TERM-01 copying a course into a new term, in the browser (run through e2e/run.sh against the production build): the
 * design team opens a new, empty draft offering of a seeded subject, chooses the seeded offering under "Copy content from
 * another offering", checks the preview (counts, documents, dates moving to the new term) and copies it with a progress
 * bar; once the offering is published, a student opens the copied study pack. The seeded course is only read. Synthetic
 * data only: a ZZ- term and offering whose enrollments are made inactive (and which is unpublished) at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const SOURCE_CODE = 'ITIL4-F-2026-2-A';
const SEEDED_DOCUMENT = 'Service value chain overview';
const EN = MESSAGES.en.courseCopy;
const ES = MESSAGES.es.courseCopy;
type Course = { id: string; code: string; programId: string | null; templateId: string | null; status: string };
let browser: Browser;
const ids: Record<string, string> = {};
const enrollments: string[] = [];

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const target = () => `/courses/${ids.target}`;

withContentReview();
before(async () => {
  browser = await launch();
  const source = (await apiGet<{ items: Course[] }>('instructor', '/courses?limit=100')).items.find((course) => course.code === SOURCE_CODE)!;
  assert.ok(source?.templateId, 'the seeded offering');
  ids.source = source.id;
  // In the seed's academic year, so the academic structure page still opens on it for the other tests.
  const term = await apiWrite<{ id: string }>('admin', 'POST', '/terms', { code: `ZZ-${TAG}`, name: `ZZ term ${TAG}`, academicYear: 2026, startsOn: '2027-03-01', endsOn: '2027-07-09' });
  ids.target = (await apiWrite<{ id: string }>('admin', 'POST', '/courses', { programId: source.programId, termId: term.id, templateId: source.templateId, code: `ZZ-COPY-${TAG}`, status: 'draft' })).id;
  for (const [person, role] of [
    ['reviewer', 'design_team'],
    ['instructor', 'instructor'],
    ['student', 'student'],
  ] as const) {
    enrollments.push((await apiWrite<{ id: string }>('admin', 'POST', `${target()}/enrollments`, { email: EMAIL[person], role })).id);
  }
});
after(async () => {
  await browser?.close();
  if (ids.target) {
    for (const id of enrollments) await apiWrite('admin', 'PUT', `${target()}/enrollments/${id}`, { status: 'inactive' });
    const lifecycle = await apiGet<{ course: { version: number; status: string } }>('admin', `${target()}/lifecycle`);
    if (lifecycle.course.status === 'published') await apiWrite('admin', 'POST', `${target()}/unpublish`, { version: lifecycle.course.version });
  }
});

describe('copy a course into a new term (AP-TERM-01)', () => {
  it('the design team previews the seeded offering and copies it into the new draft offering, with a progress bar', async () => {
    const page = await open('reviewer', target());
    await page.getByRole('button', { name: EN.open }).click();
    await page.getByLabel(EN.source).selectOption(ids.source!);
    const preview = page.getByTestId('course-copy-preview');
    await preview.waitFor();
    await preview.getByTestId('course-copy-documents').getByText(SEEDED_DOCUMENT).waitFor();
    assert.ok(Number(await preview.locator('[data-count="sections"] dd').innerText()) > 0, 'sections to copy');
    assert.ok(Number(await preview.locator('[data-count="documents"] dd').innerText()) >= 1, 'documents to copy');
    assert.match(await preview.innerText(), / days later /, 'dates move to the new term');
    await page.getByRole('button', { name: EN.start, exact: true }).click();
    await page.getByTestId('course-copy-progress-text').getByText(EN.finished).waitFor({ timeout: 60_000 });
    const bar = page.getByTestId('course-copy-progress');
    assert.equal(await bar.getAttribute('aria-valuenow'), await bar.getAttribute('aria-valuemax'));
    assert.ok(Number(await page.getByTestId('course-copy-counts').locator('[data-count="documents"] dd').innerText()) >= 1);
    // The copied content is on the course page straight away.
    await page.locator('main').getByText(SEEDED_DOCUMENT).first().waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    // In Spanish, the course page says where the content came from.
    const es = await open('reviewer', target(), 'es');
    await es.locator('[data-course-copy]').getByText(new RegExp(`^${ES.lastCopy(SOURCE_CODE, 'DATE').split('DATE')[0]}`)).waitFor();
    assert.deepEqual(await leaks(es, 'es'), []);
    await es.context().close();
  });

  it('a student opens the copied study pack once the offering is published', async () => {
    const sections = (await apiGet<{ items: Array<{ id: string }> }>('reviewer', `${target()}/sections`)).items;
    for (const section of sections) {
      const activities = (await apiGet<{ items: Array<{ id: string; type: string; title: string; mainStudyDocument?: boolean }> }>('reviewer', `${target()}/sections/${section.id}/activities`)).items;
      const main = activities.find((activity) => activity.type === 'file' && activity.mainStudyDocument);
      if (main) ids.document = main.id;
    }
    assert.ok(ids.document, 'the copied main study document');
    const docPath = `${target()}/activities/${ids.document}`;
    // The copied pack keeps its source state; a draft goes through this offering's review like any other.
    const staff = await apiGet<{ working: { status: string } | null; live: { revision: number } | null }>('reviewer', `${docPath}/study-pack`);
    assert.ok(staff.working || staff.live, 'the study pack was copied');
    if (!staff.live) {
      await apiWrite('instructor', 'POST', `${docPath}/study-pack/submit`);
      await apiWrite('reviewer', 'POST', `${docPath}/study-pack/review`, { decision: 'approve' });
    }
    const lifecycle = await apiGet<{ course: { version: number } }>('admin', `${target()}/lifecycle`);
    await apiWrite('admin', 'POST', `${target()}/publish`, { version: lifecycle.course.version });

    const page = await open('student', docPath);
    const entry = page.getByTestId('study-pack-entry');
    await entry.locator('[data-module]').first().waitFor();
    assert.ok((await entry.locator('[data-module]').count()) > 0, 'the copied pack’s modules');
    assert.equal(await page.locator('[id^="segment-"]').count(), 0, 'no extracted text');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });
});
