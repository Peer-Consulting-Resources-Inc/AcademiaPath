/**
 * AP-SCORM-02 SCORM packages as activities in the browser (run through e2e/run.sh against the production build and the
 * demo seed), in English and Spanish: the administrators' switch, adding a package, the staff preview, playing a SCORM 1.2
 * and a SCORM 2004 package in the sandboxed player, going on where the student left off, a package that reports only when
 * it is left, the grade after it is released, the staff report and resetting an attempt. The packages are made up here.
 * It uses a course of its own and turns SCORM off again at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, FrameLocator, Page } from 'playwright';
import { buildZip, manifest12, manifest2004 } from '../apps/api/test/helpers/scorm.ts';
import { addContent, apiGet, apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const EN = MESSAGES.en.scormPlayback;
const ES = MESSAGES.es.scormPlayback;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;

const doc = (body: string, script: string) => `<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body>${body}<script src="../shared/find.js"></script><script>${script}</script></body></html>`;
/** How packages look for the API: from their own window up through the windows around it. */
const FIND = `function find(name) { var win = window; for (var n = 0; n < 8; n += 1) { if (win[name]) return win[name]; if (win.parent === win) break; win = win.parent; } return null; }
function show(id, text) { document.getElementById(id).textContent = text; }`;

/**
 * SCORM 1.2, one lesson of two pages in a folder whose name has a space: a bookmark set just before the second page
 * opens, its own data file, a score, and attempts to leave the sandbox.
 */
const harbour = () =>
  buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest12({ title: 'Harbour safety', items: [{ id: 'ITEM', title: 'Harbour safety', ref: 'RES' }], resources: [{ id: 'RES', title: '', href: 'Lesson%20one/start.html' }] }),
    },
    { name: 'shared/find.js', data: FIND },
    { name: 'Lesson one/facts.json', data: '{"fact":"Wear a life jacket"}' },
    {
      name: 'Lesson one/start.html',
      data: doc(
        '<h1>Harbour safety</h1><p id="page"></p><p id="entry"></p><p id="fact"></p><p id="cookie"></p><p id="session"></p><p id="outside"></p><button id="next">Next page</button><button id="finish">Finish</button>',
        `var api = find('API');
        api.LMSInitialize('');
        show('entry', 'Entry: ' + (api.LMSGetValue('cmi.core.entry') || 'none'));
        show('page', 'Page ' + (api.LMSGetValue('cmi.core.lesson_location') || '1') + ' ' + api.LMSGetValue('cmi.suspend_data'));
        fetch('facts.json').then(function (r) { return r.json(); }).then(function (data) { show('fact', data.fact); });
        try { show('cookie', 'Cookie: ' + document.cookie); } catch (error) { show('cookie', 'Cookie: blocked'); }
        fetch('/api/v1/auth/me', { credentials: 'include' }).then(function (r) { show('session', 'Session: ' + r.status); }, function () { show('session', 'Session: blocked'); });
        try { show('outside', 'Outside: ' + window.top.document.title); } catch (error) { show('outside', 'Outside: blocked'); }
        document.getElementById('next').onclick = function () {
          api.LMSSetValue('cmi.core.lesson_location', '2');
          api.LMSSetValue('cmi.suspend_data', 'answers=a,c');
          api.LMSSetValue('cmi.core.lesson_status', 'incomplete');
          location.href = 'page two.html';
        };
        document.getElementById('finish').onclick = function () {
          api.LMSSetValue('cmi.core.score.raw', '80');
          api.LMSSetValue('cmi.core.score.max', '100');
          api.LMSSetValue('cmi.core.lesson_status', 'passed');
          api.LMSSetValue('cmi.core.session_time', '00:02:05');
          show('page', 'Finished: ' + api.LMSFinish(''));
        };`,
      ),
    },
    { name: 'Lesson one/page two.html', data: doc('<p id="page"></p>', "show('page', 'Second page ' + find('API').LMSGetValue('cmi.suspend_data'));") },
  ]);

/** SCORM 2004, two parts: a page inside a frame that finds the API around it, and a part that only reports when it is left. */
const dataCare = () =>
  buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest2004({
        title: 'Cuidado de datos',
        sequencing: true,
        items: [
          { id: 'ITEM-1', title: 'Privacidad', ref: 'SCO-1' },
          { id: 'ITEM-2', title: 'Práctica', ref: 'SCO-2' },
        ],
        resources: [
          { id: 'SCO-1', title: '', href: 'privacidad/index.html' },
          { id: 'SCO-2', title: '', href: 'practica/index.html' },
        ],
      }),
    },
    { name: 'shared/find.js', data: FIND },
    { name: 'privacidad/index.html', data: '<!doctype html><html><head><title>x</title></head><body><iframe src="pagina.html" style="width:100%;height:300px"></iframe></body></html>' },
    {
      name: 'privacidad/pagina.html',
      data: doc(
        '<h1>Privacidad</h1><p id="state"></p><button id="done">Terminar</button>',
        `window.addEventListener('load', function () {
          var api = find('API_1484_11');
          show('state', 'Inicio: ' + api.Initialize(''));
          document.getElementById('done').onclick = function () {
            api.SetValue('cmi.score.scaled', '0.9');
            api.SetValue('cmi.completion_status', 'completed');
            api.SetValue('cmi.success_status', 'passed');
            show('state', 'Fin: ' + api.Terminate(''));
          };
        });`,
      ),
    },
    {
      name: 'practica/index.html',
      data: doc(
        '<h1>Práctica</h1><p id="state"></p>',
        `var api = find('API_1484_11');
        show('state', 'Inicio: ' + api.Initialize(''));
        window.onunload = function () {
          api.SetValue('cmi.score.scaled', '0.5');
          api.SetValue('cmi.session_time', 'PT1M5S');
          api.SetValue('cmi.completion_status', 'completed');
          api.Terminate('');
        };`,
      ),
    },
  ]);

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const player = (page: Page): FrameLocator => page.frameLocator('[data-scorm-player] iframe');
/** Closes the player with its button and waits until the page behind it shows the new state. */
async function close(page: Page, label: string) {
  await page.locator('[data-scorm-player]').getByRole('button', { name: label, exact: true }).click();
  await page.locator('[data-scorm-player]').waitFor({ state: 'detached', timeout: 10_000 });
  await page.waitForLoadState('networkidle');
}
/** Adds a package through the course page and returns its activity id. */
async function addPackage(page: Page, locale: Locale, name: string, buffer: Buffer, title: string): Promise<string> {
  const m = MESSAGES[locale].scormPlayback.add;
  await addContent(page.locator(`#section-${course.sectionId}`), 'scorm');
  const form = page.locator('[data-scorm-add]');
  await form.locator('input[type="file"]').setInputFiles({ name, mimeType: 'application/zip', buffer });
  await form.getByRole('button', { name: m.submit, exact: true }).click();
  await page.getByText(m.added(title)).waitFor({ timeout: 20_000 });
  const items = (await apiGet<{ items: Array<{ id: string; title: string }> }>('instructor', `/courses/${course.courseId}/sections/${course.sectionId}/activities?limit=100`)).items;
  return items.find((item) => item.title === title)!.id;
}
async function publish(activityId: string) {
  const url = `/courses/${course.courseId}/activities/${activityId}`;
  await apiWrite('instructor', 'POST', `${url}/submit`);
  await apiWrite('reviewer', 'POST', `${url}/review`, { decision: 'approve' });
}
const path = (activityId: string) => `/courses/${course.courseId}/activities/${activityId}`;
const reportRow = (page: Page) => page.locator(`[data-scorm-student="${EMAIL.student}"]`);

before(async () => {
  browser = await launch();
  course = await isolatedCourse('ZZ-SCORM-02', 'Port operations', [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
});

after(async () => {
  await apiWrite('admin', 'PUT', '/integrations/scorm', { enabled: false }).catch(() => undefined);
  await course?.cleanup();
  await browser?.close();
});

describe('SCORM packages as activities (browser)', { timeout: 240_000 }, () => {
  let lesson = '';
  let parts = '';

  it('EN: off, a course offers no packages; an administrator turns them on; an instructor adds one and previews it', async () => {
    const staff = await open('instructor', `/courses/${course.courseId}`);
    await staff.getByRole('button', { name: MESSAGES.en.content.section.addContent }).click();
    await staff.locator('[data-add-choice="page"]').waitFor();
    assert.equal(await staff.locator('[data-add-choice="scorm"]').count(), 0);
    await staff.goto(`${BASE}/courses/${course.courseId}/import-tools`);
    await staff.getByText(MESSAGES.en.scorm.libraryHint).waitFor();

    const admin = await open('admin', '/admin/integrations');
    const card = admin.locator('[data-integration="scorm"]');
    await card.locator('[data-scorm-enabled="false"]').waitFor();
    await card.getByRole('button', { name: EN.switch.turnOn }).click();
    await card.getByText(EN.switch.turnedOn, { exact: true }).waitFor();
    await card.locator('[data-scorm-enabled="true"]').waitFor();
    assert.deepEqual(await leaks(admin, 'en'), []);
    await admin.context().close();

    await staff.reload();
    await staff.getByText(MESSAGES.en.scorm.libraryHintNow).waitFor();
    await staff.goto(`${BASE}/courses/${course.courseId}`);
    await settle(staff);
    // A package with problems is explained, and nothing is added.
    await addContent(staff.locator(`#section-${course.sectionId}`), 'scorm');
    const form = staff.locator('[data-scorm-add]');
    await form.getByRole('button', { name: EN.add.submit, exact: true }).click();
    await form.getByText(EN.add.chooseFile).waitFor();
    await form.locator('input[type="file"]').setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: buildZip([{ name: 'index.html', data: 'x' }]) });
    await form.getByRole('button', { name: EN.add.submit, exact: true }).click();
    await form.locator('[data-scorm-problems] li').first().waitFor();
    assert.deepEqual(await leaks(staff, 'en'), []);
    await form.getByRole('button', { name: MESSAGES.en.common.cancel }).click();
    await staff.getByRole('button', { name: MESSAGES.en.publishing.add.close, exact: true }).click();
    lesson = await addPackage(staff, 'en', 'harbour.zip', harbour(), 'Harbour safety');

    await staff.goto(`${BASE}${path(lesson)}`);
    await staff.locator('[data-scorm-panel="staff"]').getByRole('button', { name: EN.play.preview, exact: true }).click();
    await staff.getByText(EN.player.preview).waitFor();
    await player(staff).getByText('Page 1').waitFor();
    await player(staff).getByRole('button', { name: 'Finish' }).click();
    await player(staff).getByText('Finished: true').waitFor();
    await close(staff, EN.player.close);
    assert.match(await reportRow(staff).innerText(), new RegExp(`${EN.play.statuses.not_started}[\\s\\S]*${EN.report.never}`), 'a preview records nothing');

    // Its settings say how it is graded and that sequencing is not applied.
    await staff.getByRole('button', { name: MESSAGES.en.content.review.edit, exact: true }).click();
    const settings = staff.locator('[data-scorm-settings]');
    await settings.getByText(EN.add.sequencingNote).waitFor();
    await settings.getByLabel(EN.add.grading).selectOption('last');
    await settings.getByRole('button', { name: MESSAGES.en.content.review.saveChanges }).click();
    await staff.getByText(EN.add.gradingOptions.last, { exact: true }).waitFor();
    assert.deepEqual(await leaks(staff, 'en'), []);
    await staff.context().close();
    await publish(lesson);
  });

  it('EN: a student plays the SCORM 1.2 package in the sandbox, goes on where they were and finishes it', async () => {
    const page = await open('student', path(lesson));
    const refused: string[] = [];
    page.on('response', (response) => {
      if (response.url().endsWith('/auth/me') && response.frame() !== page.mainFrame()) refused.push(`${response.status()}`);
    });
    const panel = page.locator('[data-scorm-panel="student"]');
    await page.getByText(EN.play.completesOnFinish).waitFor();
    await panel.getByRole('button', { name: EN.play.start, exact: true }).click();
    const frame = player(page);
    await frame.getByText('Entry: ab-initio').waitFor();
    await frame.getByText('Wear a life jacket').waitFor();
    // The package's code has no cookie, no session and no way to the page around it.
    await frame.getByText('Cookie: blocked').waitFor();
    await frame.getByText('Session: blocked').waitFor();
    await frame.getByText('Outside: blocked').waitFor();
    assert.equal(await page.locator('[data-scorm-player] iframe').getAttribute('sandbox'), 'allow-scripts allow-forms allow-popups');
    assert.ok(!refused.includes('200'), 'the session cookie is never sent for the package');
    await frame.getByRole('button', { name: 'Next page' }).click();
    await frame.getByText('Second page answers=a,c').waitFor();
    await page.locator('[data-scorm-save="saved"]').waitFor();
    await close(page, EN.player.saveAndClose);
    await panel.locator('[data-scorm-attempt="in_progress"]').waitFor();

    await panel.getByRole('button', { name: EN.play.resume, exact: true }).click();
    await player(page).getByText('Page 2 answers=a,c').waitFor();
    await player(page).getByRole('button', { name: 'Finish' }).click();
    await page.getByText(EN.player.finished).waitFor();
    await close(page, EN.player.saveAndClose);
    await panel.locator('[data-scorm-attempt="completed"]').waitFor();
    assert.ok(!(await panel.innerText()).includes(EN.play.statuses.passed), 'the result shows once it is released');
    await page.getByText(`✓ ${MESSAGES.en.progress.completed}`).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);

    await page.goto(`${BASE}/courses/${course.courseId}/grades`);
    await settle(page);
    assert.ok(!(await page.locator('main').innerText()).includes('16.0 / 20'), 'not released yet');
    await page.context().close();
  });

  it('EN: the staff report shows the result; once released, the score is in the student\'s grades', async () => {
    const staff = await open('instructor', path(lesson));
    const row = reportRow(staff);
    await row.waitFor();
    const text = await row.innerText();
    for (const part of [EN.play.statuses.passed, '80%', '16.0 / 20', EN.report.duration(0, 2, 5)]) assert.ok(text.includes(part), `${part} in ${text}`);
    await staff.getByRole('button', { name: EN.report.release }).click();
    await staff.getByText(MESSAGES.en.assignments.release.released(1)).waitFor();
    assert.deepEqual(await leaks(staff, 'en'), []);
    await staff.context().close();

    const page = await open('student', `/courses/${course.courseId}/grades`);
    const main = await page.locator('main').innerText();
    assert.ok(main.includes('Harbour safety') && main.includes('16.0 / 20'), main);
    assert.ok(main.includes(MESSAGES.en.activityType.scorm));
    await page.context().close();
  });

  it('ES: a SCORM 2004 package with two parts is a list; each part is tracked, one of them only when it is left', async () => {
    const staff = await open('instructor', `/courses/${course.courseId}`, 'es');
    parts = await addPackage(staff, 'es', 'datos.zip', dataCare(), 'Cuidado de datos');
    assert.deepEqual(await leaks(staff, 'es'), []);
    await staff.context().close();
    await publish(parts);

    const page = await open('student', path(parts), 'es');
    const panel = page.locator('[data-scorm-panel="student"]');
    await panel.getByText(ES.play.partsHeading, { exact: true }).waitFor();
    await page.getByText(ES.add.sequencingNote).waitFor();
    const part = (title: string) => panel.locator(`[data-scorm-part="${title}"]`);
    await part('Privacidad').getByRole('button', { name: ES.play.start }).click();
    const inner = player(page).frameLocator('iframe');
    await inner.getByText('Inicio: true').waitFor();
    await inner.getByRole('button', { name: 'Terminar' }).click();
    await inner.getByText('Fin: true').waitFor();
    await page.getByText(ES.player.finished).waitFor();
    await close(page, ES.player.saveAndClose);
    assert.equal(await part('Privacidad').getAttribute('data-scorm-part-status'), 'completed');
    await panel.locator('[data-scorm-attempt="in_progress"]').waitFor();

    await part('Práctica').getByRole('button', { name: ES.play.start }).click();
    await player(page).getByText('Inicio: true').waitFor();
    await close(page, ES.player.saveAndClose);
    await page.locator('[data-scorm-part="Práctica"][data-scorm-part-status="completed"]').waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  it('ES: the report shows the average of the parts; resetting the attempt lets the student start again', async () => {
    const staff = await open('instructor', path(parts), 'es');
    const row = reportRow(staff);
    await row.waitFor();
    const text = await row.innerText();
    for (const part of ['70%', '14.0 / 20', ES.report.duration(0, 1, 5)]) assert.ok(text.includes(part), `${part} in ${text}`);
    await row.getByRole('button', { name: ES.report.reset }).click();
    await row.getByRole('button', { name: ES.report.confirmYes }).click();
    await staff.getByText(ES.report.resetDone(1)).waitFor();
    await row.getByText(ES.play.statuses.not_started, { exact: true }).waitFor();
    assert.deepEqual(await leaks(staff, 'es'), []);
    await staff.context().close();

    const page = await open('student', path(parts), 'es');
    await page.locator('[data-scorm-part="Privacidad"][data-scorm-part-status="not_started"]').waitFor();
    await page.context().close();
  });

  it('turned off, the packages disappear from the course and the grades', async () => {
    await apiWrite('admin', 'PUT', '/integrations/scorm', { enabled: false });
    const page = await open('student', path(lesson));
    await page.getByRole('heading', { name: MESSAGES.en.content.view.notAvailableTitle }).waitFor();
    for (const url of [`/courses/${course.courseId}`, `/courses/${course.courseId}/grades`]) {
      await page.goto(`${BASE}${url}`);
      await settle(page);
      assert.ok(!(await page.locator('main').innerText()).includes('Harbour safety'), url);
    }
    await page.context().close();
  });
});
