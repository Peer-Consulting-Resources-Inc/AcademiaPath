/**
 * AP-DEMO-07 demo rehearsal (extends AP-DEMO-06), run through e2e/run.sh against the production build, a fresh
 * disposable database, the synthetic demo seed and a FAKE Google (apps/api/test/helpers/fake-google-server.ts on
 * 127.0.0.1; no real Google endpoint is called). It follows the university demo script's seven use cases in order,
 * with the interface in Spanish, through the real interface only (API calls only read ids or check outcomes):
 *
 *   ENV. Administración › Integraciones: the organizer Google account is connected; automatic recording is on;
 *   UC1. academic structure: a program, a subject with its units and a draft course offering in the current term,
 *        with an instructor and a design-team member;
 *   UC2. bulk enrollment by pasting CSV rows (new accounts and an existing one), the one-time links file, and one
 *        student activating the account and signing in;
 *   UC3. a shared rubric template with levels, a rich-text lesson and an assignment from the template, review by
 *        another person, approval and publication of the course;
 *   UC4. a live online session with "Crear Google Meet automáticamente"; the student sees "Unirse a Google Meet",
 *        starting soon;
 *   UC5. after the session, its recording is imported and the student is notified; "Buscar grabaciones ahora"; a PDF
 *        and a DOCX with the extractive summary, the study brief and the guided tutor quoting the approved notes; the
 *        PDF's study pack reviewed and approved, started by the student from the course home and shown in "Lo que
 *        sigue", and the course team's insights;
 *   UC6. the student sees the rubric levels, submits; the instructor grades by levels and points, the server computes
 *        9 / 10 (18.0 / 20); nothing is visible to the student until the grades are released;
 *   UC7. at-risk report, course communication pages, the audit log entries of this rehearsal's own approvals,
 *        publication and grade release (who and when), a certificate and its public verification page, and the course
 *        page at phone width.
 *
 * It records how long each step and each page took and every browser console error, fails on console errors, and
 * checks that every screen it opens has the EN/ES switch. Everything it creates uses a unique DEMO-… code and synthetic
 * @academiapath.example accounts; the demo accounts are only used, never changed. At the end every enrollment in the
 * course is made inactive and the Google account is disconnected. External links never leave the machine (Meet and
 * Drive links are answered locally).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { makeDocx, makePdf } from '../apps/api/test/helpers/documents.ts';
import { joinPhase, startsSoon } from '../apps/web/src/components/communications/joinWindow.ts';
import { apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const ES = MESSAGES.es;
const FAKE = process.env.E2E_FAKE_GOOGLE ?? 'http://127.0.0.1:4555';
const TAG = Date.now().toString(36).toUpperCase();
const PROGRAM = { code: `DEMO-${TAG}`, name: `Servicios Digitales ${TAG}` };
const SUBJECT = { code: `SVC-${TAG}`, title: `Diseño de Servicios ${TAG}` };
const STUDENTS = [1, 2, 3].map((n) => ({ email: `demo.estudiante${n}.${TAG.toLowerCase()}@academiapath.example`, given: `Estudiante${n}`, family: `Demo ${TAG}` }));
const LESSON = `Bienvenida al diseño de servicios ${TAG}`;
const ASSIGNMENT = `Mapa del servicio ${TAG}`;
const TEMPLATE = `Rúbrica del mapa ${TAG}`;
const SESSION = `Sesión inaugural ${TAG}`;
const RUBRIC = { clarity: 'Claridad', excellent: 'Excelente', developing: 'En desarrollo', completeness: 'Completitud' };
const MINUTE = 60_000;

/** Seconds each step took, page load times (until the network is idle), and console errors, reported at the end. */
const timings: Array<{ step: string; seconds: number }> = [];
const loads: Array<{ page: string; seconds: number }> = [];
const consoleErrors: string[] = [];
/** API and page requests that failed (status 400 or more), to explain console errors. */
const failedRequests: string[] = [];
/** Screens opened without the EN/ES switch (the script switches language on every screen). */
const withoutSwitch: string[] = [];
const ids = { course: '', unit: '', lesson: '', assignment: '', template: '', pdf: '', docx: '', event: '', space: '', meetUri: '', certificate: '' };
let courseCode = '';
let studentPassword = '';
let browser: Browser;

const seconds = (ms: number) => Math.round(ms / 100) / 10;
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } finally {
    timings.push({ step: name, seconds: seconds(performance.now() - started) });
  }
}
/** Ids and long codes in paths are replaced so the report groups pages. */
const pageName = (url: string) => new URL(url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
/** The fake Google consent page is not part of AcademiaPath: its own requests are not reported. */
const external = (url: string) => url.startsWith(FAKE);
function watch(page: Page) {
  page.on('console', (message) => {
    if (message.type() === 'error' && !external(page.url())) consoleErrors.push(`${pageName(page.url())}: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`${pageName(page.url())}: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400 && !external(response.url()) && !external(page.url())) {
      failedRequests.push(`${pageName(page.url())} → ${response.request().method()} ${pageName(response.url())}${new URL(response.url()).search ? '?…' : ''} ${response.status()}`);
    }
  });
}
/** Waits for the page to settle, records how long it took (network idle includes 0.5 s of quiet, subtracted), and checks the EN/ES switch. */
async function measured(page: Page, started: number) {
  await settle(page);
  loads.push({ page: pageName(page.url()), seconds: seconds(Math.max(0, performance.now() - started - 500)) });
  if ((await page.locator('button[lang="en"]').count()) === 0 || (await page.locator('button[lang="es"]').count()) === 0) withoutSwitch.push(pageName(page.url()));
}
async function open(role: Role | null, path: string, options: { locale?: Locale; width?: number } = {}): Promise<Page> {
  const ctx = await context(browser, options.locale ?? 'es', role ?? undefined, { width: options.width });
  // The Meet and Drive links are external: answered locally so nothing leaves the test machine.
  await ctx.route(/^https:\/\/(meet|drive)\.google\.com\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>External</title><p>External</p>' }));
  const page = await ctx.newPage();
  watch(page);
  const started = performance.now();
  await page.goto(`${BASE}${path}`);
  await measured(page, started);
  return page;
}
/** Follows an in-app link or button that navigates, and measures the next page. */
async function follow(page: Page, click: () => Promise<void>, url: RegExp | string) {
  const started = performance.now();
  await click();
  await page.waitForURL(url);
  await measured(page, started);
}
const close = (page: Page) => page.context().close();
const sidebar = (page: Page, name: string) => page.locator('aside nav').getByRole('link', { name, exact: true });
/** Screenshots for reviewing the screens by eye (only when DEMO_REHEARSAL_SHOTS names a directory). */
async function shot(page: Page, name: string) {
  if (process.env.DEMO_REHEARSAL_SHOTS) await page.screenshot({ path: `${process.env.DEMO_REHEARSAL_SHOTS}/${name}.png`, fullPage: true });
}
/** Today's date and a time of day in Lima (the forms' default zone). */
function lima(at: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}
/** SQL on the run's disposable database (only to move the live session into the past, as time would). */
async function sql(query: string, params: unknown[]) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(query, params)).rows;
  } finally {
    await client.end();
  }
}
/** The fake Google reports a finished conference in the session's space with one generated recording. */
async function conferenceWithRecording(startedMinutesAgo: number) {
  const start = new Date(Date.now() - startedMinutesAgo * MINUTE);
  const res = await fetch(`${FAKE}/__fake/conference`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spaceName: ids.space, startTime: start.toISOString(), endTime: new Date(start.getTime() + 30 * MINUTE).toISOString(), recordings: [{ state: 'FILE_GENERATED', startTime: start.toISOString() }] }),
  });
  assert.equal(res.status, 200, await res.text());
}

before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
  // Like every isolated course of the suite: its enrollments are made inactive, so no later test (for example the
  // instructor dashboard's request budget) sees the demo accounts in this extra course.
  if (ids.course) {
    const roster = await apiGet<{ items: Array<{ id: string; status: string }> }>('admin', `/courses/${ids.course}/enrollments?limit=100`);
    for (const enrollment of roster.items.filter((item) => item.status === 'active')) {
      await apiWrite('admin', 'PUT', `/courses/${ids.course}/enrollments/${enrollment.id}`, { status: 'inactive' });
    }
  }
  // No Google connection is left behind for later suites (the Meet suite starts disconnected).
  const meet = await apiGet<{ status: string }>('admin', '/integrations/google-meet').catch(() => null);
  if (meet && meet.status !== 'disconnected' && meet.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/google-meet').catch(() => undefined);
  const slow = loads.filter((load) => load.seconds > 2);
  const report = { tag: TAG, timings, loads, slowPages: slow, consoleErrors, failedRequests, withoutSwitch };
  if (process.env.DEMO_REHEARSAL_REPORT) await writeFile(process.env.DEMO_REHEARSAL_REPORT, JSON.stringify(report, null, 2));
  console.log(`demo rehearsal: ${timings.map((t) => `${t.step} ${t.seconds}s`).join(' | ')}`);
  console.log(`slow pages (>2 s): ${slow.length ? slow.map((s) => `${s.page} ${s.seconds}s`).join(', ') : 'none'}`);
  console.log(`failed requests: ${failedRequests.length ? failedRequests.join(' | ') : 'none'}`);
});

describe('demo rehearsal: the university demo script, use cases 1–7, in Spanish (AP-DEMO-07)', () => {
  it('ENV. Integraciones: the organizer Google account is connected and automatic recording is on', async () => {
    const g = ES.integrations.meet;
    const page = await open('admin', '/admin');
    await step('ENV. connect Google Meet (administrator)', async () => {
      await follow(page, () => sidebar(page, ES.nav.integrations).click(), /\/admin\/integrations$/);
      await page.getByRole('heading', { level: 2, name: g.heading }).waitFor();
      await page.locator('[data-meet-status="disconnected"]').waitFor();
      await page.getByRole('button', { name: g.connect }).click();
      // The (fake) Google consent page.
      await page.waitForURL((url) => url.href.startsWith(`${FAKE}/o/oauth2/v2/auth`));
      await page.getByRole('link', { name: 'Allow' }).click();
      await page.waitForURL(`${BASE}/admin/integrations?googleMeet=connected`);
      await measured(page, performance.now());
      await page.locator('[data-meet-status="connected"]').getByText(g.status.connected).waitFor();
      assert.ok(await page.getByText(g.autoRecording, { exact: true }).isVisible());
      assert.ok(await page.getByText(g.autoRecordingOn).isVisible(), 'automatic recording: on');
      await shot(page, 'env-integrations');
    });
    assert.deepEqual(await leaks(page, 'es'), []);
    await close(page);
  });

  it('UC1. academic structure: program, subject with units and a draft offering in the current term, with its staff', async () => {
    const h = ES.setup.hierarchy;
    const today = lima(new Date()).date;
    const term = (await apiGet<{ items: Array<{ id: string; code: string; academicYear: number; startsOn: string; endsOn: string }> }>('admin', '/terms?limit=100')).items.find(
      (item) => item.startsOn <= today && today <= item.endsOn,
    );
    assert.ok(term, 'the seed has a term that contains today');
    const page = await open('admin', '/admin');
    await step('UC1. program, subject and offering', async () => {
      await follow(page, () => sidebar(page, ES.nav.academicStructure).click(), /\/admin\/academics/);
      await page.locator('#academic-year').selectOption(String(term.academicYear));
      const tree = page.getByRole('navigation', { name: ES.academics.treeLabel });
      await tree.getByRole('button', { name: new RegExp(`^${term.code}`) }).click();
      await page.getByText(h.newProgram, { exact: true }).first().waitFor();
      await page.locator('#program-code').fill(PROGRAM.code);
      await page.locator('#program-name').fill(PROGRAM.name);
      // AP-PROG-01: a certification program, so the offering can issue the UC7 certificate.
      await page.locator('#program-type').selectOption('certification');
      await page.getByRole('button', { name: h.createProgram }).click();
      await page.getByText(h.programCreated(PROGRAM.name)).waitFor();
      await tree.getByRole('button', { name: new RegExp(PROGRAM.name) }).click();
      await page.getByText(h.newSubject, { exact: true }).first().waitFor();
      await page.locator('#subject-code').fill(SUBJECT.code);
      await page.locator('#subject-title').fill(SUBJECT.title);
      await page.locator('#subject-sections').fill('Unidad 1 · Fundamentos\nUnidad 2 · Práctica');
      await page.getByRole('button', { name: h.createSubject }).click();
      await page.getByText(h.subjectCreated(SUBJECT.code)).waitFor();
      await tree.getByRole('button', { name: new RegExp(SUBJECT.title) }).click();
      courseCode = await page.locator('#offering-code').inputValue();
      assert.equal(courseCode, `${SUBJECT.code}-${term.code}`.slice(0, 32), 'a course code is suggested');
      await page.locator('#offering-status').selectOption('draft');
      assert.equal(await page.locator('#offering-status option:checked').innerText(), h.draftStaffOnly);
      await page.getByRole('button', { name: h.createOffering }).click();
      await page.getByText(h.offeringCreated(courseCode, term.code)).waitFor();
      await shot(page, 'uc1-offering-created');
    });
    ids.course = (await apiGet<{ items: Array<{ id: string; code: string; status: string }> }>('admin', '/courses?limit=100')).items.find((c) => c.code === courseCode)!.id;

    await step('UC1. assign instructor and design team', async () => {
      // AP-DEMO-06: "Matrículas" next to the new offering opens that course's management page.
      await follow(page, () => page.getByRole('link', { name: new RegExp(`${h.enrollments}.*${courseCode}`) }).click(), new RegExp(`/admin/courses/${ids.course}$`));
      const c = ES.courseAdmin;
      for (const [email, role] of [
        [EMAIL.instructor, 'instructor'],
        [EMAIL.reviewer, 'design_team'],
      ] as const) {
        await page.locator('#course-enroll-email').fill(email);
        await page.locator('#course-enroll-role').selectOption(role);
        assert.equal(await page.locator('#course-enroll-role option:checked').innerText(), ES.roles[role]);
        await page.getByRole('button', { name: c.enroll, exact: true }).click();
        await page.getByText(c.enrolled(email)).waitFor();
      }
      await shot(page, 'uc1-course-staff');
    });
    assert.deepEqual(await leaks(page, 'es'), []);
    await close(page);
  });

  it('UC2. students: pasted CSV rows create and enroll them; the links file is offered once; one student activates and signs in', async () => {
    const u = ES.users;
    const page = await open('admin', '/admin');
    await step('UC2. bulk enrollment by pasting CSV rows', async () => {
      await follow(page, () => sidebar(page, ES.nav.users).click(), /\/admin\/users$/);
      await follow(page, () => page.getByRole('link', { name: u.bulkEnroll }).first().click(), /\/admin\/users\/import$/);
      await page.locator('#import-course').selectOption(ids.course);
      // Pasted (not uploaded): the header line, three new students and one existing account.
      const rows = ['email;given_name;family_name', ...STUDENTS.map((s) => `${s.email};${s.given};${s.family}`), `${EMAIL.student};;`];
      await page.locator('#import-csv').fill(rows.join('\n'));
      await page.getByRole('button', { name: u.preview, exact: true }).click();
      await page.getByText(u.previewSummary(1, 3, 0, 0)).waitFor();
      // With administrator hand-over of links (the deployed demo's setting) the identity box must be ticked first; this
      // run issues local links for synthetic addresses, where the box is not shown.
      const identities = page.getByLabel(u.confirmIdentities);
      if (await identities.count()) await identities.check();
      await page.getByRole('button', { name: u.apply, exact: true }).click();
      await page.getByText(u.applied(4, 3)).waitFor();
      const links = page.locator('[data-activation-links]');
      await links.getByText(u.linksCount(3)).waitFor();
      assert.ok(await links.getByText(u.linksWarning).isVisible(), 'shown only this once');
      const [download] = await Promise.all([page.waitForEvent('download'), links.getByRole('button', { name: u.downloadLinks }).click()]);
      const csv = (await readFile((await download.path())!, 'utf8')).replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
      assert.equal(csv.length, 4, 'a header and one link per new account');
      assert.ok(STUDENTS.every((s) => csv.some((line) => line.includes(s.email))));
      await shot(page, 'uc2-bulk-enrollment');
    });
    assert.deepEqual(await leaks(page, 'es'), []);
    await close(page);

    await step('UC2. a new activation link, activation and first sign-in', async () => {
      const userId = (await apiGet<{ items: Array<{ id: string; email: string }> }>('admin', `/users?limit=100&q=${encodeURIComponent(STUDENTS[0]!.email)}`)).items.find((x) => x.email === STUDENTS[0]!.email)!.id;
      const admin = await open('admin', `/admin/users/${userId}`);
      await admin.getByLabel(u.confirmIdentity).check();
      await admin.getByRole('button', { name: u.newLink }).click();
      const link = await admin.getByRole('textbox', { name: u.linkLabel }).inputValue();
      await close(admin);
      studentPassword = `Ensayo ${randomBytes(9).toString('base64url')}`;
      const person = await open(null, new URL(link).pathname + new URL(link).hash);
      await person.getByRole('heading', { name: ES.activation.title }).waitFor();
      await person.getByLabel(ES.activation.password, { exact: true }).fill(studentPassword);
      await person.getByLabel(ES.activation.confirm, { exact: true }).fill(studentPassword);
      await person.getByRole('button', { name: ES.activation.submit }).click();
      await person.getByRole('heading', { name: ES.activation.doneTitle }).waitFor();
      assert.deepEqual(await leaks(person, 'es'), []);
      await follow(person, () => person.getByRole('link', { name: ES.activation.goToSignIn }).click(), /\/login/);
      const form = person.locator('form');
      await form.getByLabel(ES.login.email).fill(STUDENTS[0]!.email);
      await form.getByLabel(ES.login.password).fill(studentPassword);
      const started = performance.now();
      await form.getByRole('button', { name: ES.login.submit }).click();
      await person.waitForURL((url) => !url.pathname.startsWith('/login'));
      await measured(person, started);
      assert.deepEqual(await leaks(person, 'es'), []);
      await close(person);
    });
  });

  it('UC3. content: shared rubric with levels, rich-text lesson, assignment from the template, review by another person, approval and publication', async () => {
    const m = ES.assignments.templates;
    const r = ES.assignments.rubric;
    const f = ES.content.form;
    const review = ES.content.review;
    await step('UC3. shared rubric template with levels (administrator)', async () => {
      const page = await open('admin', '/admin');
      await follow(page, () => sidebar(page, ES.nav.sharedRubrics).click(), /\/admin\/rubrics$/);
      await page.getByRole('button', { name: m.newTemplate }).click();
      await page.locator('#template-new-title').fill(TEMPLATE);
      await page.locator('#template-new-criterion-0-title').fill(RUBRIC.clarity);
      await page.locator('#template-new-criterion-0-points').fill('6');
      await page.getByRole('button', { name: r.addLevels }).first().click();
      await page.locator('#template-new-criterion-0-level-0-title').fill(RUBRIC.excellent);
      await page.locator('#template-new-criterion-0-level-1-title').fill(RUBRIC.developing);
      assert.deepEqual([await page.locator('#template-new-criterion-0-level-0-points').inputValue(), await page.locator('#template-new-criterion-0-level-1-points').inputValue()], ['6', '0']);
      await page.getByRole('button', { name: r.add }).click();
      await page.locator('#template-new-criterion-1-title').fill(RUBRIC.completeness);
      await page.locator('#template-new-criterion-1-points').fill('4');
      await page.getByRole('button', { name: m.create, exact: true }).click();
      await page.getByText(m.created).waitFor();
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    ids.unit = (await apiGet<{ items: Array<{ id: string }> }>('reviewer', `/courses/${ids.course}/sections`)).items[0]!.id;
    const prefix = `#new-${ids.unit}`;

    const page = await open('reviewer', '/dashboard');
    await step('UC3. rich-text lesson with heading, bold and preview (design team)', async () => {
      await follow(page, () => page.getByRole('link', { name: new RegExp(SUBJECT.title) }).first().click(), new RegExp(`/courses/${ids.course}$`));
      const unit = page.locator(`#section-${ids.unit}`);
      await unit.getByRole('button', { name: ES.content.section.addContent }).click();
      assert.equal(await page.locator(`${prefix}-type option:checked`).innerText(), ES.content.form.typeOptions.page);
      await page.locator(`${prefix}-title`).fill(LESSON);
      const toolbar = page.getByRole('toolbar', { name: f.toolbar });
      await page.locator(`${prefix}-body`).focus();
      await toolbar.getByRole('button', { name: f.tools.h2, exact: true }).click();
      await page.keyboard.type('Qué muestra un mapa del servicio');
      await page.keyboard.press('End');
      await page.keyboard.type('\n\nUn mapa del servicio enlaza cada ');
      await toolbar.getByRole('button', { name: f.tools.bold, exact: true }).click();
      await page.keyboard.type('acción del cliente');
      await page.keyboard.press('End');
      await page.keyboard.type(' con el trabajo interno que la sostiene.\n');
      await page.getByRole('tab', { name: f.preview }).click();
      const preview = page.locator('[data-lesson-preview]');
      await preview.getByRole('heading', { level: 2, name: 'Qué muestra un mapa del servicio' }).waitFor();
      assert.equal(await preview.locator('strong').innerText(), 'acción del cliente');
      await shot(page, 'uc3-lesson-preview');
      await page.getByRole('button', { name: ES.content.section.saveDraft }).click();
      await unit.getByRole('link', { name: LESSON }).waitFor();
    });
    await step('UC3. assignment with due date and the shared rubric template (design team)', async () => {
      const unit = page.locator(`#section-${ids.unit}`);
      await unit.getByRole('button', { name: ES.content.section.addContent }).click();
      await page.locator(`${prefix}-type`).selectOption('assignment');
      await page.locator(`${prefix}-title`).fill(ASSIGNMENT);
      await page.locator(`${prefix}-assignment-instructions`).fill('Dibuja el mapa del servicio de matrícula en un curso y explica una mejora.');
      assert.ok(await page.getByLabel(f.dueAt).isVisible());
      const due = new Date(Date.now() + 7 * 86_400_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      await page.locator(`${prefix}-due`).fill(`${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T18:00`);
      await page.getByRole('button', { name: m.apply }).click();
      await page.locator(`[data-template-option="${TEMPLATE}"] input[type="radio"]`).check();
      await page.getByRole('button', { name: m.applyChosen, exact: true }).click();
      const replace = page.getByRole('button', { name: m.replace });
      if (await replace.isVisible().catch(() => false)) await replace.click();
      await page.locator('[data-template-notice]').filter({ hasText: m.appliedDraft(TEMPLATE) }).waitFor();
      await shot(page, 'uc3-assignment-template');
      await page.getByRole('button', { name: ES.content.section.saveDraft }).click();
      await unit.getByRole('link', { name: ASSIGNMENT }).waitFor();
    });
    const activities = (await apiGet<{ items: Array<{ id: string; title: string }> }>('reviewer', `/courses/${ids.course}/sections/${ids.unit}/activities?limit=100`)).items;
    ids.lesson = activities.find((a) => a.title === LESSON)!.id;
    ids.assignment = activities.find((a) => a.title === ASSIGNMENT)!.id;
    await step('UC3. submit both for review: another reviewer must approve (design team)', async () => {
      for (const title of [LESSON, ASSIGNMENT]) {
        await follow(page, () => page.getByRole('link', { name: title }).first().click(), /\/activities\//);
        await page.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: review.submit }).click();
        await page.getByText(review.submitted).first().waitFor();
        await page.getByText(review.ownSubmission).waitFor();
        assert.deepEqual(await leaks(page, 'es'), []);
        await follow(page, () => page.getByRole('navigation', { name: ES.common.breadcrumb }).getByRole('link', { name: SUBJECT.title }).click(), new RegExp(`/courses/${ids.course}$`));
      }
    });
    await close(page);
    await step('UC3. approve both and publish the course (administrator)', async () => {
      const admin = await open('admin', `/courses/${ids.course}/activities/${ids.lesson}`);
      for (const id of [ids.lesson, ids.assignment]) {
        if (!admin.url().endsWith(id)) {
          const started = performance.now();
          await admin.goto(`${BASE}/courses/${ids.course}/activities/${id}`);
          await measured(admin, started);
        }
        await admin.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: review.approve, exact: true }).click();
        await admin.getByText(review.approved).first().waitFor();
      }
      await follow(admin, () => sidebar(admin, ES.nav.coursesEnrollments).click(), /\/admin\/courses$/);
      await admin.locator('#course-search').fill(courseCode);
      await follow(admin, () => admin.locator('tr', { hasText: courseCode }).getByRole('link', { name: ES.courseAdmin.manage }).click(), new RegExp(`/admin/courses/${ids.course}$`));
      await admin.getByRole('button', { name: ES.courseAdmin.publish }).click();
      await admin.getByRole('button', { name: ES.courseAdmin.confirm }).click();
      await admin.getByText(ES.courseAdmin.published).waitFor();
      assert.deepEqual(await leaks(admin, 'es'), []);
      await close(admin);
    });
  });

  it('UC4. a live online session with an automatic Google Meet; the student sees "Unirse a Google Meet", starting soon', async () => {
    const cal = ES.communications.calendar;
    const s = cal.session;
    // AP-DEMO-06: during the 15 minutes before the start the badge says "starting soon", from the start "live now".
    const timed = { allDay: false, startsAt: '2027-04-05T19:00:00-05:00', endsAt: '2027-04-05T21:00:00-05:00', timeZone: 'America/Lima' };
    assert.deepEqual([joinPhase(timed, new Date('2027-04-05T18:45:00-05:00')), startsSoon(timed, new Date('2027-04-05T18:45:00-05:00'))], ['open', true]);
    assert.equal(startsSoon(timed, new Date('2027-04-05T19:00:00-05:00')), false, 'live from the start');
    assert.equal(startsSoon(timed, new Date('2027-04-05T18:44:59-05:00')), false, 'not open yet');
    await step('UC4. schedule the live session with an automatic Meet (instructor)', async () => {
      const page = await open('instructor', `/courses/${ids.course}`);
      // AP-UI-02: "Calendario" (all courses) is in the top bar; the course's own calendar is "Clases en vivo".
      assert.equal(await page.locator('header nav[data-top-nav]').getByRole('link', { name: ES.nav.calendar, exact: true }).count(), 1, 'one "Calendario"');
      assert.equal(await page.locator('aside nav').getByRole('link', { name: ES.nav.calendar, exact: true }).count(), 0);
      await follow(page, () => sidebar(page, ES.nav.liveClasses).click(), new RegExp(`/courses/${ids.course}/calendar$`));
      const form = page.locator('form[data-event-form="create"]');
      await page.getByRole('heading', { name: cal.manage.heading }).waitFor();
      const start = lima(new Date(Date.now() + 5 * MINUTE));
      const end = lima(new Date(Date.now() + 65 * MINUTE));
      await form.getByLabel(cal.manage.title).fill(SESSION);
      await form.getByLabel(cal.manage.startDate).fill(start.date);
      await form.getByLabel(cal.manage.startTime).fill(start.time);
      await form.getByLabel(cal.manage.endDate).fill(end.date);
      await form.getByLabel(cal.manage.endTime).fill(end.time);
      await form.getByLabel(cal.manage.visibility).selectOption('published');
      await form.getByLabel(s.form.toggle).check();
      await form.getByLabel(s.form.number).fill('1');
      // Without the automatic Meet, the classroom link field is the fallback; with it, the field is not needed.
      assert.ok(await form.getByLabel(s.form.joinUrl).isVisible(), 'fallback: Enlace del aula virtual');
      await form.getByLabel(s.form.autoMeet).check();
      assert.equal(await form.getByLabel(s.form.joinUrl).count(), 0);
      await form.getByRole('button', { name: cal.manage.create }).click();
      await form.getByText(`${cal.manage.created} ${s.form.meetCreated}`).waitFor();
      const entry = page.locator(`[data-agenda] [data-event="${SESSION}"]`);
      const join = entry.getByRole('link', { name: s.joinMeet });
      await join.waitFor();
      ids.meetUri = (await join.getAttribute('href')) ?? '';
      assert.match(ids.meetUri, /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
      await shot(page, 'uc4-session-created');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    const spaces = (await (await fetch(`${FAKE}/__fake/spaces`)).json()) as { spaces: Array<{ name: string; meetingUri: string; config: Record<string, unknown> }> };
    const space = spaces.spaces.find((item) => item.meetingUri === ids.meetUri);
    assert.ok(space, 'the space exists at (fake) Google');
    assert.deepEqual(space.config.artifactConfig, { recordingConfig: { autoRecordingGeneration: 'ON' } }, 'recorded automatically');
    ids.space = space.name;
    ids.event = (await sql('SELECT event_id FROM calendar_event_meet_spaces WHERE space_name = $1', [ids.space]))[0].event_id;

    await step('UC4. student sees "Unirse a Google Meet", starting soon', async () => {
      const page = await open('student', `/courses/${ids.course}`);
      await follow(page, () => sidebar(page, ES.nav.liveClasses).click(), new RegExp(`/courses/${ids.course}/calendar$`));
      const entry = page.locator(`[data-agenda] [data-event="${SESSION}"]`);
      await entry.locator('[data-join-state="open"]').waitFor();
      const join = entry.getByRole('link', { name: s.joinMeet });
      assert.deepEqual([await join.getAttribute('href'), await join.getAttribute('target')], [ids.meetUri, '_blank']);
      assert.equal(await entry.locator('[data-join-live]').getAttribute('data-join-live'), 'soon');
      assert.ok(await entry.getByText(s.joinSoon).isVisible(), 'Empieza pronto: ya puedes unirte');
      assert.equal(await entry.getByText(s.joinOpen, { exact: true }).count(), 0);
      await shot(page, 'uc4-student-join');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
  });

  it('UC5. the recording is imported after the session and the student is notified; documents with summary, study brief, tutor and study pack', async () => {
    const s = ES.communications.calendar.session;
    // The session took place: move it into the past (kept within today in Lima, so the calendar's default window still
    // shows it), and the (fake) Google reports its recording.
    await sql("UPDATE calendar_events SET starts_at = now() - interval '65 minutes', ends_at = now() - interval '5 minutes' WHERE id = $1", [ids.event]);
    await conferenceWithRecording(63);
    await step('UC5. student finds "Recording – <date>" and the bell notification', async () => {
      const page = await open('student', `/courses/${ids.course}`);
      await follow(page, () => sidebar(page, ES.nav.liveClasses).click(), /\/calendar$/);
      await follow(page, () => page.getByRole('navigation', { name: ES.nav.liveClasses }).getByRole('link', { name: ES.nav.recordings }).click(), /\/recordings$/);
      const recordings = page.locator('[data-recordings-session="1"] [data-recording]');
      await recordings.first().waitFor();
      assert.match((await recordings.first().getAttribute('data-recording')) ?? '', /^Recording – \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      assert.match((await recordings.first().getByRole('link').getAttribute('href')) ?? '', /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9]+\/view$/);
      await shot(page, 'uc5-recordings');
      assert.deepEqual(await leaks(page, 'es'), []);
      await follow(page, () => page.locator('header a[href="/notifications"]').click(), /\/notifications$/);
      await page.locator('[data-notification="recording_available"]').filter({ hasText: 'Recording –' }).first().waitFor();
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    await step('UC5. "Buscar grabaciones ahora" in "Gestionar grabaciones" (instructor)', async () => {
      await conferenceWithRecording(40);
      const page = await open('instructor', `/courses/${ids.course}/calendar`);
      const entry = page.locator(`[data-agenda] [data-event="${SESSION}"]`);
      await entry.getByRole('button', { name: s.manageRecordings(1) }).click();
      await entry.getByRole('button', { name: s.checkRecordings }).click();
      await entry.getByText(s.checkResult.checked(1)).waitFor();
      await entry.locator('[data-manage-recording]').nth(1).waitFor();
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });

    const lib = ES.documents.library;
    const files = [
      {
        name: 'mapas-del-servicio.pdf',
        title: `Guía de mapas del servicio ${TAG}`,
        mime: 'application/pdf',
        data: makePdf([
          ['Un mapa del servicio muestra cada acción del cliente y el trabajo interno que la sostiene.', 'La línea de visibilidad separa lo que el cliente ve del trabajo interno.', 'Los equipos usan el mapa para encontrar puntos de falla antes de que afecten al cliente.'],
          ['Un buen mapa nombra la evidencia que el cliente ve en cada paso.', 'Cada paso del recorrido tiene un responsable y un resultado medible.'],
        ]),
      },
      {
        name: 'recorrido-de-matricula.docx',
        title: `Recorrido de matrícula ${TAG}`,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        data: makeDocx(['El recorrido de matrícula empieza cuando un estudiante elige un curso.', 'Cada paso del recorrido debe tener un responsable y un resultado medible.', 'Los comentarios de los estudiantes muestran dónde el recorrido es lento o confuso.']),
      },
    ];
    await step('UC5. upload a PDF and a DOCX and submit them for review (instructor)', async () => {
      const page = await open('instructor', `/courses/${ids.course}`);
      await page.getByRole('heading', { name: lib.uploadHeading }).waitFor();
      const form = page.locator('form:has(#document-file)');
      for (const [index, file] of files.entries()) {
        await form.locator('#document-section').selectOption(ids.unit);
        // AP-STUDY-07A: the first upload of the section is ticked as its main study document (the one with a study pack);
        // the second stays a material.
        assert.equal(await form.getByLabel(lib.mainStudyDocument).isChecked(), index === 0, file.name);
        await form.locator('#document-title').fill(file.title);
        await page.setInputFiles('#document-file', { name: file.name, mimeType: file.mime, buffer: file.data });
        await form.getByRole('button', { name: lib.upload }).click();
        await page.getByText(lib.uploadedDraft(file.title)).waitFor({ timeout: 30_000 });
      }
      await close(page);
    });
    const activities = (await apiGet<{ items: Array<{ id: string; title: string }> }>('instructor', `/courses/${ids.course}/sections/${ids.unit}/activities?limit=100`)).items;
    ids.pdf = activities.find((a) => a.title === files[0]!.title)!.id;
    ids.docx = activities.find((a) => a.title === files[1]!.title)!.id;
    await step('UC5. submit (instructor) and approve (design team) both documents', async () => {
      for (const [role, button, done] of [
        ['instructor', ES.content.review.submit, ES.content.review.submitted],
        ['reviewer', ES.content.review.approve, ES.content.review.approved],
      ] as const) {
        for (const id of [ids.pdf, ids.docx]) {
          const page = await open(role, `/courses/${ids.course}/activities/${id}`);
          await page.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: button, exact: true }).click();
          await page.getByText(done).first().waitFor();
          await close(page);
        }
      }
    });
    await step('UC5. student opens the documents: the main one says "study pack coming soon", the material shows its file; never raw text', async () => {
      const page = await open('student', `/courses/${ids.course}/activities/${ids.pdf}`);
      await page.getByTestId('document-file').getByText(ES.studyPacks.main.badge).waitFor();
      await page.getByTestId('study-pack-coming-soon').getByText(ES.documents.panel.comingSoon).waitFor();
      assert.equal(ES.documents.panel.comingSoon, 'Paquete de estudio próximamente');
      assert.equal(await page.locator('[id^="segment-"]').count(), 0, 'no extracted text');
      await shot(page, 'uc5-document-coming-soon');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
      const material = await open('student', `/courses/${ids.course}/activities/${ids.docx}`);
      await material.getByTestId('document-file').getByRole('link', { name: new RegExp(`^${ES.documents.panel.download}`) }).waitFor();
      assert.equal(await material.getByTestId('study-pack-coming-soon').count(), 0, 'a material has no study pack');
      assert.equal(await material.locator('[id^="segment-"]').count(), 0, 'no extracted text');
      await close(material);
    });
    await step('UC5. the guided tutor answers by quoting the approved document', async () => {
      const t = ES.tutor;
      const page = await open('student', `/courses/${ids.course}/activities/${ids.docx}`);
      await page.getByTestId('document-file').waitFor();
      await follow(page, () => page.getByRole('link', { name: t.askAboutDocument }).click(), /\/tutor/);
      await page.locator('[role="log"] article').first().waitFor({ timeout: 15_000 });
      await page.getByLabel(t.question).fill('¿Qué debe tener cada paso del recorrido de matrícula?');
      await page.getByRole('button', { name: t.ask, exact: true }).click();
      const answer = page.locator('[role="log"] article').nth(1);
      await answer.locator('blockquote', { hasText: 'responsable y un resultado medible' }).first().waitFor({ timeout: 15_000 });
      assert.equal(await answer.getByText(t.notFound, { exact: true }).count(), 0, 'found in the approved material');
      await shot(page, 'uc5-tutor');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    // AP-STUDY-04: the PDF's study pack, built at upload, goes through its own review; students then study it from the
    // course home and their home page, and the course team sees insights per module.
    const sp = ES.studyPacks;
    await step('UC5. the instructor submits the PDF\'s study pack and the design team approves it', async () => {
      for (const [role, button, done] of [
        ['instructor', sp.submit, sp.submitted],
        ['reviewer', sp.approve, null],
      ] as const) {
        const page = await open(role, `/courses/${ids.course}/activities/${ids.pdf}`);
        const panel = page.getByTestId('study-pack-panel');
        await panel.getByRole('button', { name: button, exact: true }).click();
        if (done) await panel.getByText(done).waitFor();
        else await panel.getByText(sp.liveLine(1)).waitFor();
        assert.deepEqual(await leaks(page, 'es'), [], role);
        await close(page);
      }
    });
    await step('UC5. the student starts the study pack from the course home and sees it on the home page', async () => {
      // AP-STUDY-07A: the PDF's own page now shows its study pack: modules with their states and Start.
      const document = await open('student', `/courses/${ids.course}/activities/${ids.pdf}`);
      const entry = document.getByTestId('study-pack-entry');
      await entry.locator('[data-module]').first().waitFor();
      await entry.getByRole('link', { name: new RegExp(`^${sp.home.start}`) }).waitFor();
      assert.equal(await document.locator('[id^="segment-"]').count(), 0, 'no extracted text');
      await shot(document, 'uc5-document-study-pack');
      await close(document);
      const page = await open('student', `/courses/${ids.course}`);
      // AP-PROG-02: a certification course opens on its exam-prep tabs; the study pack is in its chapter.
      const tabs = page.getByTestId('course-home-tabs');
      await tabs.getByRole('link', { name: ES.courseHome.tabs.overview }).waitFor();
      await shot(page, 'uc5-course-overview');
      await tabs.getByRole('link', { name: ES.courseHome.tabs.chapters }).click();
      const overview = page.locator(`#section-${ids.unit} [data-study-pack="${ids.pdf}"]`);
      await overview.getByText(sp.label).first().waitFor();
      assert.equal(sp.label, 'Paquete de estudio — creado a partir del documento con reglas fijas, sin IA generativa · revisado por el equipo del curso');
      await shot(page, 'uc5-course-study-pack');
      await follow(page, () => overview.getByRole('link', { name: new RegExp(`^${sp.home.start}`) }).click(), /\/study\?section=/);
      await page.getByTestId('reader-section').waitFor();
      await shot(page, 'uc5-study-reader');
      await follow(page, () => page.getByRole('navigation', { name: sp.tabs.label }).getByRole('link', { name: sp.tabs.exam }).click(), /\/study\/exam$/);
      await page.getByTestId('mock-exam').waitFor();
      assert.deepEqual(await leaks(page, 'es'), []);
      await follow(page, () => page.locator('[data-top-bar]').getByRole('link', { name: ES.nav.home, exact: true }).click(), /\/dashboard$/);
      const next = page.getByTestId('whats-next');
      await next.getByRole('heading', { name: ES.dashboard.whatsNext.heading }).waitFor();
      await next.getByTestId('continue-module').getByRole('link', { name: new RegExp(`^${sp.home.continue}`) }).waitFor();
      await shot(page, 'uc5-home-whats-next');
      await close(page);
    });
    await step('UC5. the instructor sees the study pack insights per module', async () => {
      const page = await open('instructor', `/courses/${ids.course}/activities/${ids.pdf}`);
      const insights = page.getByTestId('study-pack-insights');
      await insights.getByRole('heading', { name: sp.insights.heading }).waitFor();
      await insights.locator('[data-insight-module]').first().waitFor();
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
  });

  it('UC6. the student sees the levels and submits; the instructor grades (9 / 10, 18.0 / 20); nothing shows until release', async () => {
    const a = ES.assignments;
    const g = a.grading;
    const path = `/courses/${ids.course}/activities/${ids.assignment}`;
    await step('UC6. student sees the rubric levels and submits', async () => {
      const page = await open('student', path);
      const scale = page.locator(`[data-level-scale="${RUBRIC.clarity}"]`);
      await scale.waitFor();
      assert.ok((await scale.innerText()).includes(RUBRIC.excellent) && (await scale.innerText()).includes(RUBRIC.developing), 'levels before submitting');
      await page.locator('#submission-body').fill('Mi mapa cubre elegir, pagar y empezar el curso; la mejora es una sola página de inscripción.');
      await page.getByRole('button', { name: a.student.submit, exact: true }).click();
      await page.getByRole('button', { name: a.student.confirmSubmit, exact: true }).click();
      await page.getByText(a.student.recorded).waitFor();
      await close(page);
    });
    await step('UC6. instructor grades by level and points with a comment', async () => {
      const page = await open('instructor', path);
      await page.getByRole('heading', { name: g.heading }).waitFor();
      await page.getByRole('button', { name: g.submissionOf(EMAIL.student) }).click();
      const group = page.getByRole('radiogroup', { name: g.levelGroup(RUBRIC.clarity, 6) });
      await group.getByRole('radio', { name: g.levelOption(RUBRIC.excellent, 6) }).check();
      await page.getByLabel(g.pointsLabel(RUBRIC.completeness, 4)).fill('3');
      await page.getByLabel(g.comment(RUBRIC.clarity)).fill('Carriles y acciones claros; agrega la evidencia que ve el estudiante.');
      await page.getByRole('button', { name: g.save }).click();
      await page.getByText(g.saved(9, 10, '18.0 / 20')).waitFor();
      await shot(page, 'uc6-grading');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    await step('UC6. before release the student sees no grade', async () => {
      const page = await open('student', path);
      await page.locator(`[data-level-scale="${RUBRIC.clarity}"]`).waitFor();
      assert.equal(await page.locator('[data-released-criterion]').count(), 0);
      await follow(page, () => sidebar(page, ES.nav.grades).click(), new RegExp(`/courses/${ids.course}/grades$`));
      const row = page.locator(`[data-activity="${ASSIGNMENT}"]`);
      await row.waitFor();
      assert.ok(!(await row.innerText()).includes('18.0 / 20'), 'nothing before release');
      await close(page);
    });
    await step('UC6. instructor releases the grades', async () => {
      const page = await open('instructor', path);
      await page.getByRole('button', { name: g.release }).click();
      await page.getByText(a.release.released(1)).waitFor();
      await close(page);
    });
    await step('UC6. student sees the grid and "Mis calificaciones" on the 0–20 scale', async () => {
      const page = await open('student', path);
      const clarity = page.locator(`[data-released-criterion="${RUBRIC.clarity}"]`);
      await clarity.waitFor();
      assert.equal(await clarity.locator('[data-chosen="true"]').getAttribute('data-level'), RUBRIC.excellent);
      assert.ok((await clarity.locator('[data-criterion-comment]').innerText()).includes('Carriles y acciones claros'));
      await follow(page, () => sidebar(page, ES.nav.grades).click(), new RegExp(`/courses/${ids.course}/grades$`));
      await page.locator(`[data-activity="${ASSIGNMENT}"]`).getByText('18.0 / 20').first().waitFor();
      await shot(page, 'uc6-my-grades');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
  });

  it('UC7. at-risk report, communication pages, audit log, a verified certificate and the course page at phone width', async () => {
    await step('UC7. at-risk students: notice, thresholds and CSV (instructor)', async () => {
      const r = ES.atRisk;
      const page = await open('instructor', `/courses/${ids.course}`);
      await follow(page, () => sidebar(page, ES.nav.atRisk).click(), /\/at-risk$/);
      await page.getByRole('heading', { level: 1, name: r.title }).waitFor();
      assert.ok(await page.getByText(r.notice).isVisible(), 'students never see the flags');
      await page.getByText(r.settings.heading, { exact: true }).first().waitFor();
      await page.locator(`[data-risk-student="${EMAIL.student}"]`).waitFor();
      assert.ok(await page.getByRole('button', { name: r.exportCsv }).isVisible());
      await shot(page, 'uc7-at-risk');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    await step('UC7. communication pages (student)', async () => {
      // AP-UI-02: course announcements from the course home ("Ver todos"); the course calendar under "Clases en vivo";
      // forum and messages under "Comunicación" (tabs); "Mis grupos" in the profile menu.
      const page = await open('student', `/courses/${ids.course}`);
      const visit = async (label: string, click: () => Promise<void>, url: RegExp, heading: string | null) => {
        await follow(page, click, url);
        await page.locator('main h1').waitFor();
        if (heading) assert.equal(await page.locator('main h1').innerText(), heading);
        assert.deepEqual(await leaks(page, 'es'), [], label);
      };
      const announcements = ES.communications.announcements;
      await visit('announcements', () => page.locator('[data-course-home-announcements]').getByRole('link', { name: new RegExp(`^${announcements.seeAll}`) }).click(), /\/announcements$/, announcements.courseTitle);
      await visit('calendar', () => sidebar(page, ES.nav.liveClasses).click(), /\/calendar$/, ES.communications.calendar.courseTitle);
      await visit('forum', () => sidebar(page, ES.nav.discussion).click(), /\/forum$/, null);
      await visit('messages', () => page.getByRole('navigation', { name: ES.nav.discussion }).getByRole('link', { name: ES.nav.messages }).click(), /\/messages$/, null);
      await page.locator('[data-profile-button]').click();
      await visit('groups', () => page.locator('[data-profile-menu]').getByRole('link', { name: ES.nav.myGroups }).click(), /\/groups$/, ES.groups.list.myTitle);
      await close(page);
    });
    await step('UC7. the audit log shows this rehearsal\'s approvals, publication and grade release, with who and when (administrator)', async () => {
      const l = ES.auditLog;
      const page = await open('admin', '/admin');
      await follow(page, () => sidebar(page, ES.nav.auditLog).click(), /\/admin\/audit-log$/);
      await page.locator('#audit-course').selectOption(ids.course);
      await page.locator('[data-audit-actions] summary').click();
      const wanted = ['activity.approved', 'course.published', 'grades.released'] as const;
      for (const action of wanted) await page.getByRole('checkbox', { name: l.actionLabels[action], exact: true }).check();
      await page.locator('[data-audit-actions] summary').getByText(l.actionsSummary(3)).waitFor();
      await page.waitForFunction((actions) => {
        const rows = [...document.querySelectorAll('[data-audit-row]')];
        return rows.length >= 6 && rows.every((row) => actions.includes(row.getAttribute('data-action') ?? ''));
      }, [...wanted] as string[]);
      const rows = await page
        .locator('[data-audit-row]')
        .evaluateAll((elements) => elements.map((el) => ({ action: el.getAttribute('data-action'), when: el.querySelector('td')?.textContent ?? '', text: (el as HTMLElement).innerText })));
      // Who (the actor's e-mail), when (the first column) and the course, for each entry.
      const by = (action: string, email: string) => rows.filter((row) => row.action === action && row.text.includes(email) && row.text.includes(courseCode) && /\d{1,2}.*\d{1,2}:\d{2}/.test(row.when)).length;
      assert.equal(by('activity.approved', EMAIL.admin), 2, 'lesson and assignment approved by the administrator');
      assert.equal(by('activity.approved', EMAIL.reviewer), 2, 'documents approved by the design team');
      assert.equal(by('course.published', EMAIL.admin), 1);
      assert.equal(by('grades.released', EMAIL.instructor), 1);
      await shot(page, 'uc7-audit-log');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
    await step('UC7. a certificate is issued and its public verification page shows it as valid', async () => {
      const c = ES.certificates;
      const page = await open('instructor', `/courses/${ids.course}`);
      await follow(page, () => sidebar(page, ES.nav.certificates).click(), /\/certificates$/);
      await page.getByLabel(c.policy.enabled).check();
      await page.getByLabel(c.policy.requireCompletion).uncheck();
      await page.getByLabel(c.policy.requireFinalGrade).check();
      await page.locator('#certificate-issuer').fill('AcademiaPath');
      await page.getByRole('button', { name: c.policy.save, exact: true }).click();
      await page.getByText(c.policy.saved).waitFor();
      const student = page.locator(`[data-student="${EMAIL.student}"]`);
      await student.getByRole('button', { name: c.eligibility.issue }).click();
      const number = student.getByRole('link', { name: /^[A-Z0-9-]+$/ });
      await number.waitFor();
      const certificateNumber = (await number.innerText()).trim();
      await follow(page, () => number.click(), /\/certificates\/[0-9a-f-]+$/);
      const verify = page.getByRole('link', { name: c.verifyLink });
      const verifyPath = new URL((await verify.getAttribute('href'))!, BASE).pathname;
      assert.match(verifyPath, /^\/verify\//);
      await close(page);
      const anonymous = await open(null, verifyPath);
      await anonymous.locator('[data-verification="valid"]').waitFor();
      const text = await anonymous.locator('main').innerText();
      assert.ok(text.includes(c.verify.valid) && text.includes(certificateNumber) && text.includes(SUBJECT.title), 'valid, with the details printed on it');
      await shot(anonymous, 'uc7-verify');
      assert.deepEqual(await leaks(anonymous, 'es'), []);
      await close(anonymous);
    });
    await step('UC7. the course page at phone width (student)', async () => {
      const page = await open('student', `/courses/${ids.course}?tab=chapters`, { width: 390 });
      await page.locator('main h1').waitFor();
      assert.ok(await page.getByRole('link', { name: LESSON, exact: true }).isVisible(), 'the course content is listed');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `no horizontal scrolling at 390 px (${overflow}px)`);
      await shot(page, 'uc7-phone');
      assert.deepEqual(await leaks(page, 'es'), []);
      await close(page);
    });
  });

  it('every screen has the EN/ES switch, and no browser console errors (except the anonymous session check on public pages)', () => {
    assert.deepEqual(withoutSwitch, []);
    // Known, not fixed: a page opened without a session asks GET /api/v1/me, which answers 401, and the browser logs it.
    const anonymousCheck = /^\/(activate|verify\/[^:]+): Failed to load resource: the server responded with a status of 401/;
    assert.deepEqual(consoleErrors.filter((error) => !anonymousCheck.test(error)), []);
    assert.ok(failedRequests.every((request) => /^\/(activate|verify\/\S+) → GET \/api\/v1\/me 401$/.test(request)), failedRequests.join(' | '));
  });
});
