/**
 * AP-REBUILD-01 Phase B in the browser, through e2e/run.sh against the production build with the real PDF reader: a
 * long scanned PDF is read while the module's card shows how far it is (ES, 375 px), also after the page was closed and
 * opened again; a PDF with an unreadable page is published without it, and the quality report names the page (EN,
 * keyboard); a PDF that cannot be read never replaces the module and says why; the document's page shows the same
 * report; and rebuilding a course, or outdated packs, waits for PDFs that are still being read. The PDFs are made up
 * here; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { flowPage, layoutPdf, scanned, type Part } from '../apps/api/test/helpers/pdf-layout.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, setContentReview, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const words = ['faros', 'boyas', 'muelles', 'mareas', 'cabos', 'turnos', 'registros', 'lentes', 'botes', 'radios', 'mapas', 'llaves'];
const lesson = (word: string, n: number): Part[] => [
  { h1: `Unidad ${n}: ${word}` },
  { p: `El trabajo con ${word} empieza con un plan que todo el equipo puede leer. El plan dice quién es responsable de ${word}, cuándo empieza el trabajo y qué debe estar listo antes.` },
  { h2: `Reglas para ${word}` },
  { bullets: [`Revisión diaria: la persona de turno revisa ${word} antes de abrir la estación y anota lo que falta.`, `Paso libre: nadie deja cajas cerca de ${word}, porque la salida debe quedar libre.`] },
  { p: `Un error con ${word} se informa el mismo día. El informe nombra el lugar y la hora, y el equipo lo conversa en la siguiente reunión para que no vuelva a ocurrir.` },
  { p: `La persona nueva acompaña a otra durante tres turnos antes de trabajar sola con ${word}. Al final de cada turno las dos comparan sus notas y corrigen las diferencias.` },
];
const pages = (count: number) => layoutPdf(Array.from({ length: count }, (_, index) => flowPage(lesson(`${words[index % words.length]!} ${index + 1}`, index + 1))));
const PAGES = 24;
const LONG = { name: `estacion-escaneada-${TAG}.pdf`, data: scanned(pages(PAGES), { dpi: 150, noise: 2 }) };
const poor = { blur: 2.2, noise: 10, dpi: 100 } as const;
const MIXED = { name: `station-mixed-${TAG}.pdf`, data: scanned(pages(4), { ...poor, only: 3 }) };
const POOR = { name: `station-blurred-${TAG}.pdf`, data: scanned(pages(1), poor) };

let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
const sections: string[] = [];
type Item = { sectionId: string; main: { activityId: string; state: string; visibleToStudents: boolean; reading: { status: string; pagesRead: number } | null }; refusedUpload: { fileName: string } | null };

async function open(role: Role, locale: Locale, path: string, width?: number): Promise<Page> {
  const page = await (await context(browser, locale, role, { width })).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const home = () => `/courses/${course.courseId}`;
const card = (page: Page, index: number) => page.locator(`#section-${sections[index]} [data-module-document]`);
const itemOf = async (index: number) => (await apiGet<{ items: Item[] }>('instructor', `${home()}/module-documents`)).items.find((item) => item.sectionId === sections[index]);
const choose = (page: Page, index: number, file: { name: string; data: Buffer }) => page.locator(`#section-${sections[index]} [data-module-file]`).setInputFiles({ name: file.name, mimeType: 'application/pdf', buffer: file.data });
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

before(async () => {
  browser = await launch();
  await setContentReview(false);
  course = await isolatedCourse(`ZZ-READPDF-${TAG}`, `PDF quality ${TAG}`, [
    ['instructor', 'instructor'],
    ['ta', 'non_editing_instructor'],
    ['student', 'student'],
  ]);
  sections.push(course.sectionId);
  for (const title of ['Unit 2', 'Unit 3']) sections.push((await apiWrite<{ id: string }>('admin', 'POST', `${home()}/sections`, { title, isVisible: true })).id);
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('module PDF: reading in steps and the quality report (AP-REBUILD-01 B)', () => {
  it('ES, 375 px: a long scan is read while the card shows its progress; closing the page only pauses it; then it is published', async () => {
    const r = MESSAGES.es.publishing.reading;
    const m = MESSAGES.es.publishing.module;
    let page = await open('instructor', 'es', home(), 375);
    await choose(page, 0, LONG);
    const progress = card(page, 0).locator('[data-document-reading]');
    await progress.waitFor({ timeout: 60_000 });
    assert.match(await progress.innerText(), new RegExp(`Leyendo el PDF: \\d+ de ${PAGES} páginas`));
    await progress.getByText(r.keepOpen).waitFor();
    await card(page, 0).getByText(m.reading, { exact: true }).waitFor();
    assert.equal(await card(page, 0).getByText(m.none).count(), 0);
    assert.ok(await fits(page));
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    const paused = (await itemOf(0))!;
    assert.equal(paused.main.visibleToStudents, false, 'students see nothing half read');
    assert.ok(paused.main.reading!.pagesRead > 0);
    // Teaching assistants see how far it is; their page does not read on.
    if (paused.main.reading!.status === 'reading') {
      const ta = await open('ta', 'es', home());
      await card(ta, 0).locator('[data-document-reading]').getByText(r.byTeam).waitFor();
      await ta.context().close();
    }

    page = await open('instructor', 'es', home(), 375);
    const quality = card(page, 0).locator('[data-reading-quality="good"]');
    await quality.waitFor({ timeout: 180_000 });
    await quality.getByText(r.verdicts.good, { exact: true }).waitFor();
    await quality.locator('summary').click();
    await quality.getByText(new RegExp(`^${PAGES}: 1–${PAGES} · confianza \\d+\\s?%$`)).waitFor();
    assert.equal(await quality.locator('[data-left-out]').count(), 0);
    assert.ok(await fits(page));
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    const item = (await itemOf(0))!;
    assert.deepEqual([item.main.state, item.main.visibleToStudents], ['published', true]);
    const student = await open('student', 'es', `${home()}/activities/${item.main.activityId}/study`);
    await student.getByTestId('reader-module').waitFor();
    assert.equal(await student.locator('[data-reading-quality]').count(), 0, 'the report is for the course team');
    await student.context().close();
  });

  it('EN: a page that cannot be read is left out and named in the report, on the card and on the document’s page', async () => {
    const r = MESSAGES.en.publishing.reading;
    const page = await open('instructor', 'en', home());
    await choose(page, 1, MIXED);
    const quality = card(page, 1).locator('[data-reading-quality="needs_attention"]');
    await quality.waitFor({ timeout: 60_000 });
    await quality.getByText(r.summary.needs_attention).waitFor();
    await quality.getByText(r.reasons.pages_left_out).waitFor();
    await quality.locator('summary').focus();
    await page.keyboard.press('Enter');
    await quality.getByText(r.readable('75%', 3, 4), { exact: true }).waitFor();
    assert.match(await quality.locator('[data-left-out]').innerText(), /Page 3 \(\d+%\): the scan is too poor to read/);
    assert.deepEqual(await leaks(page, 'en'), []);
    const { main } = (await itemOf(1))!;
    assert.deepEqual([main.state, main.visibleToStudents], ['published', true]);
    await page.goto(`${BASE}${home()}/activities/${main.activityId}`);
    await page.getByTestId('study-pack-panel').locator('[data-reading-quality="needs_attention"]').getByText(r.reasons.pages_left_out).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: a PDF that cannot be read says why; it never replaces the module’s document', async () => {
    const { reading: r, module: m } = MESSAGES.en.publishing;
    const why = MESSAGES.en.studyPacks.failureReasons.not_usable;
    const page = await open('instructor', 'en', home());
    const before = (await itemOf(1))!.main.activityId;
    await choose(page, 1, POOR);
    await card(page, 1).locator('[data-module-confirm]').getByRole('button', { name: m.confirmButton, exact: true }).click();
    await card(page, 1).getByText(m.refused(POOR.name, why)).waitFor({ timeout: 60_000 });
    await card(page, 1).locator('[data-reading-quality="not_usable"]').getByText(r.reasons.no_readable_text).waitFor();
    const kept = (await itemOf(1))!;
    assert.deepEqual([kept.main.activityId, kept.main.state, kept.refusedUpload?.fileName], [before, 'published', POOR.name]);

    await choose(page, 2, POOR);
    await card(page, 2).getByText(m.failed(why)).waitFor({ timeout: 60_000 });
    await card(page, 2).locator('[data-reading-quality="not_usable"]').getByText(r.summary.not_usable).waitFor();
    assert.equal((await itemOf(2))!.main.visibleToStudents, false);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN: a reading that stops says so and goes on with one click', async () => {
    const r = MESSAGES.en.publishing.reading;
    const page = await open('instructor', 'en', home());
    // The API answers as if the first module's PDF were still being read, then refuses to go on, then finishes.
    let answer: 'refuse' | 'finish' = 'refuse';
    let finished = false;
    await page.route('**/module-documents', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: Array<{ sectionId: string; main: { reading: unknown } }> };
      if (!finished) body.items.find((item) => item.sectionId === sections[0])!.main.reading = { status: 'reading', pagesRead: 10, pageCount: 24, quality: null };
      await route.fulfill({ response, json: body });
    });
    await page.route('**/document/reading', async (route) => {
      if (answer === 'refuse') return route.fulfill({ status: 404, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Not Found', status: 404, code: 'NOT_FOUND', detail: 'This document is not being read.' }) });
      finished = true;
      return route.continue();
    });
    await page.reload();
    const progress = card(page, 0).locator('[data-document-reading]');
    await progress.getByText(r.progress(10, 24)).waitFor();
    await progress.getByText(r.stopped).waitFor();
    answer = 'finish';
    await progress.getByRole('button', { name: r.resume }).click();
    await card(page, 0).locator('[data-reading-quality="good"]').waitFor();
    await page.context().close();
  });

  it('EN: rebuilding the course, and outdated packs, wait for a PDF that is still being read', async () => {
    const s = MESSAGES.en.studyPacks;
    const title = LONG.name.replace(/\.pdf$/, '');
    const { main } = (await itemOf(0))!;
    const stillReading = { activityId: main.activityId, courseId: course.courseId, title, outcome: 'reading', revision: null, failure: null };
    const page = await open('instructor', 'en', home());
    let sent: unknown[] = [];
    await page.route('**/study-packs/rebuild', async (route) => {
      sent.push(route.request().postDataJSON());
      return sent.length === 1 ? route.fulfill({ json: { processed: [stillReading], total: 3, remaining: 3, next: null } }) : route.continue();
    });
    const panel = page.locator('[data-study-rebuild]');
    await panel.getByRole('button', { name: s.rebuildCourse.action }).click();
    await panel.getByText(s.rebuildCourse.reading(title)).waitFor();
    await panel.getByText(s.rebuildCourse.finished(2, 0, 1)).waitFor({ timeout: 60_000 });
    assert.deepEqual(sent.slice(0, 2), [{}, {}], 'the first module again, not the next one');
    await page.context().close();

    const admin = await open('admin', 'en', '/admin/study-packs');
    await admin.locator('#study-pack-course').selectOption(course.courseId);
    await admin.locator(`[data-study-pack-row="${main.activityId}"]`).waitFor();
    sent = [];
    await admin.route('**/study-packs/batches', async (route) => {
      sent.push(route.request().postDataJSON());
      return sent.length === 1 ? route.fulfill({ json: { mode: 'missing', processed: [stillReading], remaining: 1 } }) : route.continue();
    });
    await admin.getByRole('button', { name: s.admin.buildMissing }).click();
    await admin.getByTestId('study-pack-progress-text').getByText(s.admin.progress(0, 1)).waitFor();
    await admin.getByTestId('study-pack-progress-text').getByText(s.admin.nothing).waitFor({ timeout: 30_000 });
    assert.equal(sent.length, 2);
    assert.deepEqual(await leaks(admin, 'en'), []);
    await admin.context().close();
  });
});
