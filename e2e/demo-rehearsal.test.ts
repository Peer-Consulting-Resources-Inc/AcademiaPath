/**
 * AP-DEMO-06 demo rehearsal, run through e2e/run.sh against the production build, a fresh disposable database and the
 * synthetic demo seed. It walks the flow Claudio's demo script follows, through the real interface only (API calls
 * are used only to read ids or check outcomes):
 *
 *   a. the administrator creates a program, a subject and a course in the current term, and assigns an instructor and
 *      a design-team member;
 *   b. student accounts are created and enrolled with the bulk CSV enrollment; one goes through activation and signs in;
 *   c. the design team writes a rich-text lesson (toolbar, preview) and an assignment whose rubric comes from a shared
 *      template with levels; they are approved and the course is published;
 *   d. the instructor schedules a live online session with a meet.google.com link; the student sees "Join Google Meet"
 *      inside the join window; the instructor adds a recording; the student finds it and is notified;
 *   e. a PDF and a DOCX are uploaded and approved; the student opens the summary and the study brief, labelled as
 *      written without generative AI;
 *   f. the student submits; the instructor grades by levels with comments and releases; the student sees the grid;
 *   g. the instructor opens the at-risk report.
 *
 * English throughout, with Spanish spot checks. It records how long each step and each page took and every browser
 * console error, and fails on console errors. Everything it creates uses a unique DEMO-… code and synthetic
 * @academiapath.example accounts; the demo accounts are only used, never changed, and every enrollment in the course is
 * made inactive at the end. External links never leave the machine (the Meet and recording links are answered locally).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { makeDocx, makePdf } from '../apps/api/test/helpers/documents.ts';
import { joinPhase, startsSoon } from '../apps/web/src/components/communications/joinWindow.ts';
import { apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const EN = MESSAGES.en;
const TAG = Date.now().toString(36).toUpperCase();
const PROGRAM = { code: `DEMO-${TAG}`, name: `Digital Services ${TAG}` };
const SUBJECT = { code: `SVC-${TAG}`, title: `Service Design ${TAG}` };
const MEET = 'https://meet.google.com/abc-defg-hij';
const RECORDING = 'https://drive.google.com/file/d/demo-rehearsal/view';
const STUDENTS = [1, 2, 3].map((n) => ({ email: `demo.student${n}.${TAG.toLowerCase()}@academiapath.example`, given: `Student${n}`, family: `Demo ${TAG}` }));
const LESSON = `Welcome to service design ${TAG}`;
const ASSIGNMENT = `Service blueprint ${TAG}`;
const TEMPLATE = `Blueprint rubric ${TAG}`;
const SESSION = `Live kickoff ${TAG}`;
const MINUTE = 60_000;

/** Seconds each step took, page load times (until the network is idle), and console errors, reported at the end. */
const timings: Array<{ step: string; seconds: number }> = [];
const loads: Array<{ page: string; seconds: number }> = [];
const consoleErrors: string[] = [];
/** API and page requests that failed (status 400 or more), to explain console errors. */
const failedRequests: string[] = [];
const ids = { course: '', unit: '', lesson: '', assignment: '', template: '', pdf: '', docx: '', event: '' };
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
function watch(page: Page) {
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${pageName(page.url())}: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`${pageName(page.url())}: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) failedRequests.push(`${pageName(page.url())} → ${response.request().method()} ${pageName(response.url())}${new URL(response.url()).search ? '?…' : ''} ${response.status()}`);
  });
}
/** Waits for the page to settle and records how long it took (network idle includes 0.5 s of quiet, subtracted). */
async function measured(page: Page, started: number) {
  await settle(page);
  loads.push({ page: pageName(page.url()), seconds: seconds(Math.max(0, performance.now() - started - 500)) });
}
async function open(role: Role | null, locale: Locale, path: string): Promise<Page> {
  const ctx = await context(browser, locale, role ?? undefined);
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
  const slow = loads.filter((load) => load.seconds > 2);
  const report = { tag: TAG, timings, loads, slowPages: slow, consoleErrors, failedRequests };
  if (process.env.DEMO_REHEARSAL_REPORT) await writeFile(process.env.DEMO_REHEARSAL_REPORT, JSON.stringify(report, null, 2));
  console.log(`demo rehearsal: ${timings.map((t) => `${t.step} ${t.seconds}s`).join(' | ')}`);
  console.log(`slow pages (>2 s): ${slow.length ? slow.map((s) => `${s.page} ${s.seconds}s`).join(', ') : 'none'}`);
  console.log(`failed requests: ${failedRequests.length ? failedRequests.join(' | ') : 'none'}`);
});

describe('demo rehearsal (AP-DEMO-06)', () => {
  it('a. the administrator creates a program, a subject and a course in the current term, and assigns its staff', async () => {
    const h = EN.setup.hierarchy;
    const today = lima(new Date()).date;
    const term = (await apiGet<{ items: Array<{ id: string; code: string; academicYear: number; startsOn: string; endsOn: string }> }>('admin', '/terms?limit=100')).items.find(
      (item) => item.startsOn <= today && today <= item.endsOn,
    );
    assert.ok(term, 'the seed has a term that contains today');
    const page = await open('admin', 'en', '/admin');
    await step('a. program, subject and course', async () => {
      await follow(page, () => page.locator('aside nav').getByRole('link', { name: EN.nav.academicStructure, exact: true }).click(), /\/admin\/academics/);
      await page.locator('#academic-year').selectOption(String(term.academicYear));
      const tree = page.getByRole('navigation', { name: EN.academics.treeLabel });
      await tree.getByRole('button', { name: new RegExp(`^${term.code}`) }).click();
      await page.locator('#program-code').fill(PROGRAM.code);
      await page.locator('#program-name').fill(PROGRAM.name);
      await page.getByRole('button', { name: h.createProgram }).click();
      await page.getByText(h.programCreated(PROGRAM.name)).waitFor();
      await tree.getByRole('button', { name: new RegExp(PROGRAM.name) }).click();
      await page.locator('#subject-code').fill(SUBJECT.code);
      await page.locator('#subject-title').fill(SUBJECT.title);
      await page.locator('#subject-sections').fill('Unit 1 · Foundations\nUnit 2 · Practice');
      await page.getByRole('button', { name: h.createSubject }).click();
      await page.getByText(h.subjectCreated(SUBJECT.code)).waitFor();
      await tree.getByRole('button', { name: new RegExp(SUBJECT.title) }).click();
      courseCode = await page.locator('#offering-code').inputValue();
      assert.equal(courseCode, `${SUBJECT.code}-${term.code}`.slice(0, 32), 'a course code is suggested');
      await page.getByRole('button', { name: h.createOffering }).click();
      await page.getByText(h.offeringCreated(courseCode, term.code)).waitFor();
      await shot(page, 'a-offering-created');
    });
    ids.course = (await apiGet<{ items: Array<{ id: string; code: string }> }>('admin', '/courses?limit=100')).items.find((c) => c.code === courseCode)!.id;

    await step('a. assign instructor and design team', async () => {
      // AP-DEMO-06 fix: "Enrollments" next to the new offering opens that course's management page (it used to open
      // the list of every course, where the course had to be found again).
      await follow(page, () => page.getByRole('link', { name: new RegExp(`${h.enrollments}.*${courseCode}`) }).click(), new RegExp(`/admin/courses/${ids.course}$`));
      await shot(page, 'a-course-manage');
      const c = EN.courseAdmin;
      for (const [email, role] of [
        [EMAIL.instructor, 'instructor'],
        [EMAIL.reviewer, 'design_team'],
      ] as const) {
        await page.locator('#course-enroll-email').fill(email);
        await page.locator('#course-enroll-role').selectOption(role);
        await page.getByRole('button', { name: c.enroll, exact: true }).click();
        await page.getByText(c.enrolled(email)).waitFor();
      }
    });
    assert.deepEqual(await leaks(page, 'en'), []);
    await close(page);
  });

  it('b. students: accounts, bulk CSV enrollment, and one student activates the account and signs in', async () => {
    const u = EN.users;
    const page = await open('admin', 'en', '/admin/users');
    await step('b. create student accounts', async () => {
      for (const student of STUDENTS) {
        await follow(page, () => page.getByRole('link', { name: u.newUser }).first().click(), /\/admin\/users\/new$/);
        await page.getByLabel(u.givenName).fill(student.given);
        await page.getByLabel(u.familyName).fill(student.family);
        await page.getByLabel(u.email).fill(student.email);
        await page.getByRole('button', { name: u.create, exact: true }).click();
        await page.getByRole('link', { name: u.openUser }).waitFor();
        await follow(page, () => page.locator('aside nav').getByRole('link', { name: EN.nav.users, exact: true }).click(), /\/admin\/users$/);
      }
    });
    await step('b. bulk CSV enrollment', async () => {
      await follow(page, () => page.getByRole('link', { name: u.bulkEnroll }).first().click(), /\/admin\/users\/import$/);
      await page.locator('#import-course').selectOption(ids.course);
      await page.locator('#import-csv').fill(['email,role', ...STUDENTS.map((s) => `${s.email},student`), `${EMAIL.student},student`].join('\n'));
      await page.getByRole('button', { name: u.preview, exact: true }).click();
      await page.getByText(u.previewSummary(4, 0, 0, 0)).waitFor();
      await page.getByRole('button', { name: u.apply, exact: true }).click();
      await page.getByText(u.applied(4, 0)).waitFor();
      await shot(page, 'b-bulk-enrollment');
    });
    await close(page);

    await step('b. activation and first sign-in', async () => {
      const userId = (await apiGet<{ items: Array<{ id: string; email: string }> }>('admin', `/users?limit=100&q=${encodeURIComponent(STUDENTS[0]!.email)}`)).items.find((x) => x.email === STUDENTS[0]!.email)!.id;
      const admin = await open('admin', 'en', `/admin/users/${userId}`);
      await admin.getByLabel(u.confirmIdentity).check();
      await admin.getByRole('button', { name: u.newLink }).click();
      const link = await admin.getByRole('textbox', { name: u.linkLabel }).inputValue();
      await close(admin);
      studentPassword = `Rehearsal ${randomBytes(9).toString('base64url')}`;
      const person = await open(null, 'en', new URL(link).pathname + new URL(link).hash);
      await person.getByRole('heading', { name: EN.activation.title }).waitFor();
      await person.getByLabel(EN.activation.password, { exact: true }).fill(studentPassword);
      await person.getByLabel(EN.activation.confirm, { exact: true }).fill(studentPassword);
      await person.getByRole('button', { name: EN.activation.submit }).click();
      await person.getByRole('heading', { name: EN.activation.doneTitle }).waitFor();
      await follow(person, () => person.getByRole('link', { name: EN.activation.goToSignIn }).click(), /\/login/);
      const form = person.locator('form');
      await form.getByLabel(EN.login.email).fill(STUDENTS[0]!.email);
      await form.getByLabel(EN.login.password).fill(studentPassword);
      const started = performance.now();
      await form.getByRole('button', { name: EN.login.submit }).click();
      await person.waitForURL((url) => !url.pathname.startsWith('/login'));
      await measured(person, started);
      await close(person);
    });
  });

  it('c. content: a shared rubric template, a rich-text lesson and an assignment from the template, approved; the course is published', async () => {
    const m = EN.assignments.templates;
    const r = EN.assignments.rubric;
    const f = EN.content.form;
    const review = EN.content.review;
    await step('c. shared rubric template with levels (administrator)', async () => {
      const page = await open('admin', 'en', '/admin');
      await follow(page, () => page.locator('aside nav').getByRole('link', { name: EN.nav.sharedRubrics, exact: true }).click(), /\/admin\/rubrics$/);
      await page.getByRole('button', { name: m.newTemplate }).click();
      await page.locator('#template-new-title').fill(TEMPLATE);
      await page.locator('#template-new-criterion-0-title').fill('Clarity');
      await page.locator('#template-new-criterion-0-points').fill('6');
      await page.getByRole('button', { name: r.addLevels }).first().click();
      await page.locator('#template-new-criterion-0-level-0-title').fill('Excellent');
      await page.locator('#template-new-criterion-0-level-1-title').fill('Developing');
      await page.getByRole('button', { name: r.add }).click();
      await page.locator('#template-new-criterion-1-title').fill('Completeness');
      await page.locator('#template-new-criterion-1-points').fill('4');
      await page.getByRole('button', { name: m.create, exact: true }).click();
      await page.getByText(m.created).waitFor();
      await close(page);
    });
    ids.template = (await apiGet<{ items: Array<{ id: string; title: string }> }>('admin', '/rubric-templates')).items.find((t) => t.title === TEMPLATE)!.id;
    ids.unit = (await apiGet<{ items: Array<{ id: string }> }>('reviewer', `/courses/${ids.course}/sections`)).items[0]!.id;
    const prefix = `#new-${ids.unit}`;

    const page = await open('reviewer', 'en', '/dashboard');
    await step('c. rich-text lesson with toolbar and preview (design team)', async () => {
      await follow(page, () => page.getByRole('link', { name: new RegExp(SUBJECT.title) }).first().click(), new RegExp(`/courses/${ids.course}$`));
      const unit = page.locator(`#section-${ids.unit}`);
      await unit.getByRole('button', { name: EN.content.section.addContent }).click();
      await page.locator(`${prefix}-title`).fill(LESSON);
      const toolbar = page.getByRole('toolbar', { name: f.toolbar });
      await page.locator(`${prefix}-body`).focus();
      await toolbar.getByRole('button', { name: f.tools.h2, exact: true }).click();
      await page.keyboard.type('What a service blueprint shows');
      await page.keyboard.press('End');
      await page.keyboard.type('\n\nA blueprint maps every ');
      await toolbar.getByRole('button', { name: f.tools.bold, exact: true }).click();
      await page.keyboard.type('customer action');
      await page.keyboard.press('End');
      await page.keyboard.type(' to the work behind it.\n');
      await page.getByRole('tab', { name: f.preview }).click();
      const preview = page.locator('[data-lesson-preview]');
      await preview.getByRole('heading', { level: 2, name: 'What a service blueprint shows' }).waitFor();
      assert.equal(await preview.locator('strong').innerText(), 'customer action');
      await shot(page, 'c-lesson-preview');
      await page.getByRole('button', { name: EN.content.section.saveDraft }).click();
      await unit.getByRole('link', { name: LESSON }).waitFor();
    });
    await step('c. assignment with the shared rubric template (design team)', async () => {
      const unit = page.locator(`#section-${ids.unit}`);
      await unit.getByRole('button', { name: EN.content.section.addContent }).click();
      await page.locator(`${prefix}-type`).selectOption('assignment');
      await page.locator(`${prefix}-title`).fill(ASSIGNMENT);
      await page.locator(`${prefix}-assignment-instructions`).fill('Draw a service blueprint for enrolling in a course, and explain one improvement.');
      const due = new Date(Date.now() + 7 * 86_400_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      await page.locator(`${prefix}-due`).fill(`${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T18:00`);
      await page.getByRole('button', { name: m.apply }).click();
      await page.locator(`[data-template-option="${TEMPLATE}"] input[type="radio"]`).check();
      await page.getByRole('button', { name: m.applyChosen, exact: true }).click();
      const replace = page.getByRole('button', { name: m.replace });
      if (await replace.isVisible().catch(() => false)) await replace.click();
      await page.locator('[data-template-notice]').filter({ hasText: m.appliedDraft(TEMPLATE) }).waitFor();
      await shot(page, 'c-assignment-template');
      await page.getByRole('button', { name: EN.content.section.saveDraft }).click();
      await unit.getByRole('link', { name: ASSIGNMENT }).waitFor();
    });
    const activities = (await apiGet<{ items: Array<{ id: string; title: string }> }>('reviewer', `/courses/${ids.course}/sections/${ids.unit}/activities?limit=100`)).items;
    ids.lesson = activities.find((a) => a.title === LESSON)!.id;
    ids.assignment = activities.find((a) => a.title === ASSIGNMENT)!.id;
    await step('c. submit both for review (design team)', async () => {
      for (const title of [LESSON, ASSIGNMENT]) {
        await follow(page, () => page.getByRole('link', { name: title }).first().click(), /\/activities\//);
        await page.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: review.submit }).click();
        await page.getByText(review.submitted).first().waitFor();
        // A design-team member cannot approve what they submitted: the page says so.
        await page.getByText(review.ownSubmission).waitFor();
        await follow(page, () => page.getByRole('navigation', { name: EN.common.breadcrumb }).getByRole('link', { name: SUBJECT.title }).click(), new RegExp(`/courses/${ids.course}$`));
      }
    });
    await close(page);
    await step('c. approve both and publish the course (administrator)', async () => {
      const admin = await open('admin', 'en', `/courses/${ids.course}/activities/${ids.lesson}`);
      for (const id of [ids.lesson, ids.assignment]) {
        if (!admin.url().endsWith(id)) {
          const started = performance.now();
          await admin.goto(`${BASE}/courses/${ids.course}/activities/${id}`);
          await measured(admin, started);
        }
        await admin.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: review.approve, exact: true }).click();
        await admin.getByText(EN.content.review.approved).first().waitFor();
      }
      const started = performance.now();
      await admin.goto(`${BASE}/admin/courses/${ids.course}`);
      await measured(admin, started);
      await admin.getByRole('button', { name: EN.courseAdmin.publish }).click();
      await admin.getByRole('button', { name: EN.courseAdmin.confirm }).click();
      await admin.getByText(EN.courseAdmin.published).waitFor();
      await close(admin);
    });
  });

  it('d. live session with a Google Meet link: the student joins inside the window, then finds the recording and is notified', async () => {
    const cal = EN.communications.calendar;
    const s = cal.session;
    // AP-DEMO-06 fix: during the 15 minutes before the start the badge says "starting soon", not "live now".
    const timed = { allDay: false, startsAt: '2027-04-05T19:00:00-05:00', endsAt: '2027-04-05T21:00:00-05:00', timeZone: 'America/Lima' };
    assert.deepEqual([joinPhase(timed, new Date('2027-04-05T18:45:00-05:00')), startsSoon(timed, new Date('2027-04-05T18:45:00-05:00'))], ['open', true]);
    assert.equal(startsSoon(timed, new Date('2027-04-05T18:59:59-05:00')), true);
    assert.equal(startsSoon(timed, new Date('2027-04-05T19:00:00-05:00')), false, 'live from the start');
    assert.equal(startsSoon(timed, new Date('2027-04-05T18:44:59-05:00')), false, 'not open yet');
    const allDay = { allDay: true, startsAt: '2027-04-05T05:00:00Z', endsAt: '2027-04-06T05:00:00Z', startDate: '2027-04-05', endDate: '2027-04-05', timeZone: 'America/Lima' };
    assert.equal(startsSoon(allDay, new Date('2027-04-05T05:00:00Z')), false);
    await step('d. schedule the live session (instructor)', async () => {
      const page = await open('instructor', 'en', `/courses/${ids.course}`);
      // AP-DEMO-06 fix: the course's own calendar has its own name in the sidebar (it was a second "Calendar").
      const nav = page.locator('aside nav');
      assert.equal(await nav.getByRole('link', { name: EN.nav.calendar, exact: true }).count(), 1, 'one "Calendar" (all courses)');
      assert.equal(await nav.getByRole('link', { name: EN.nav.announcements, exact: true }).count(), 1, 'one "Announcements"');
      await follow(page, () => nav.getByRole('link', { name: EN.nav.courseCalendar, exact: true }).click(), new RegExp(`/courses/${ids.course}/calendar$`));
      const form = page.locator('form[data-event-form="create"]');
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
      await form.getByLabel(s.form.joinUrl).fill(MEET);
      await form.getByRole('button', { name: cal.manage.create }).click();
      await form.getByText(cal.manage.created).waitFor();
      await page.locator(`[data-agenda] [data-event="${SESSION}"]`).waitFor();
      await close(page);
    });
    for (const locale of ['en', 'es'] as const) {
      await step(`d. student sees "Join Google Meet" (${locale})`, async () => {
        const page = await open('student', locale, `/courses/${ids.course}/calendar`);
        const entry = page.locator(`[data-agenda] [data-event="${SESSION}"]`);
        await entry.locator('[data-join-state="open"]').waitFor();
        const join = entry.getByRole('link', { name: MESSAGES[locale].communications.calendar.session.joinMeet });
        assert.equal(await join.getAttribute('href'), MEET);
        // The session starts in about 5 minutes: joinable already, labelled "starting soon".
        assert.equal(await entry.locator('[data-join-live]').getAttribute('data-join-live'), 'soon');
        assert.ok(await entry.getByText(MESSAGES[locale].communications.calendar.session.joinSoon).isVisible());
        assert.equal(await entry.getByText(MESSAGES[locale].communications.calendar.session.joinOpen, { exact: true }).count(), 0);
        await shot(page, `d-student-join-${locale}`);
        assert.deepEqual(await leaks(page, locale), []);
        await close(page);
      });
    }
    await step('d. add the recording link (instructor)', async () => {
      const page = await open('instructor', 'en', `/courses/${ids.course}/calendar`);
      const entry = page.locator(`[data-agenda] [data-event="${SESSION}"]`);
      await entry.getByRole('button', { name: s.manageRecordings(0) }).click();
      const form = entry.locator('form[data-recording-form]');
      await form.getByLabel(s.recordingTitle).fill('Kickoff — recording');
      await form.getByLabel(s.recordingUrl).fill(RECORDING);
      await form.getByRole('button', { name: s.addRecording }).click();
      await entry.getByText(s.recordingAdded).waitFor();
      await close(page);
    });
    await step('d. student finds the recording and the notification', async () => {
      const page = await open('student', 'en', `/courses/${ids.course}`);
      await follow(page, () => page.locator('aside nav').getByRole('link', { name: EN.nav.classRecordings, exact: true }).click(), /\/recordings$/);
      const link = page.locator('[data-recordings-session="1"] [data-recording="Kickoff — recording"]').getByRole('link');
      assert.equal(await link.getAttribute('href'), RECORDING);
      await follow(page, () => page.getByRole('link', { name: new RegExp(EN.nav.notifications) }).first().click(), /\/notifications$/);
      await page.locator('[data-notification="recording_available"]').filter({ hasText: 'Kickoff — recording' }).first().waitFor();
      await close(page);
    });
  });

  it('e. documents: a PDF and a DOCX are uploaded and approved; the student reads the summary and the study brief (no generative AI)', async () => {
    const lib = EN.documents.library;
    const files = [
      { name: 'service-blueprints.pdf', title: `Blueprint guide ${TAG}`, mime: 'application/pdf', data: makePdf([['A service blueprint maps customer actions to frontstage and backstage work.', 'Every customer action is linked to the support processes behind it.', 'Teams use the blueprint to find failure points before they reach customers.'], ['Lines of visibility separate what customers see from internal work.', 'A good blueprint names the evidence a customer sees at each step.']]) },
      { name: 'enrolment-journey.docx', title: `Enrolment journey ${TAG}`, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: makeDocx(['The enrolment journey starts when a student chooses a course.', 'Each step of the journey should have a clear owner and a measurable outcome.', 'Feedback from students shows where the journey is slow or confusing.']) },
    ];
    await step('e. upload a PDF and a DOCX (instructor)', async () => {
      const page = await open('instructor', 'en', `/courses/${ids.course}`);
      const form = page.locator('form:has(#document-file)');
      for (const file of files) {
        await form.locator('#document-section').selectOption(ids.unit);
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
    await step('e. submit (instructor) and approve (design team) both documents', async () => {
      for (const [role, button] of [
        ['instructor', EN.content.review.submit],
        ['reviewer', EN.content.review.approve],
      ] as const) {
        for (const id of [ids.pdf, ids.docx]) {
          const page = await open(role, 'en', `/courses/${ids.course}/activities/${id}`);
          await page.locator('section[aria-labelledby="review-heading"]').getByRole('button', { name: button, exact: true }).click();
          await page.getByText(role === 'instructor' ? EN.content.review.submitted : EN.content.review.approved).first().waitFor();
          await close(page);
        }
      }
    });
    await step('e. student reads the summary and the study brief', async () => {
      const page = await open('student', 'en', `/courses/${ids.course}/activities/${ids.pdf}`);
      await page.getByText(EN.documents.panel.mockLabel).first().waitFor();
      // AP-DEMO-06 fix: the tutor button on a document names a document, not a lesson.
      assert.ok(await page.getByRole('link', { name: EN.tutor.askAboutDocument }).isVisible());
      assert.equal(await page.getByRole('link', { name: EN.tutor.askAboutLesson }).count(), 0);
      await shot(page, 'e-document-summary');
      await follow(page, () => page.getByRole('link', { name: EN.documents.brief.create }).click(), /\/brief$/);
      await page.getByText(EN.documents.brief.badge).first().waitFor();
      await shot(page, 'e-study-brief');
      assert.deepEqual(await leaks(page, 'en'), []);
      await close(page);
      const spanish = await open('student', 'es', `/courses/${ids.course}/activities/${ids.docx}`);
      await spanish.getByText(MESSAGES.es.documents.panel.mockLabel).first().waitFor();
      assert.ok(await spanish.getByRole('link', { name: MESSAGES.es.tutor.askAboutDocument }).isVisible());
      await follow(spanish, () => spanish.getByRole('link', { name: MESSAGES.es.documents.brief.create }).click(), /\/brief$/);
      await spanish.getByText(MESSAGES.es.documents.brief.badge).first().waitFor();
      assert.deepEqual(await leaks(spanish, 'es'), []);
      await close(spanish);
    });
  });

  it('f. the student submits; the instructor grades by levels with comments and releases; the student sees the grid', async () => {
    const a = EN.assignments;
    const g = a.grading;
    const path = `/courses/${ids.course}/activities/${ids.assignment}`;
    await step('f. student submits', async () => {
      const page = await open('student', 'en', path);
      await page.locator('#submission-body').fill('My blueprint covers choosing, paying and starting the course; the improvement is a single sign-up page.');
      await page.getByRole('button', { name: a.student.submit, exact: true }).click();
      await page.getByRole('button', { name: a.student.confirmSubmit, exact: true }).click();
      await page.getByText(a.student.recorded).waitFor();
      await close(page);
    });
    await step('f. instructor grades by levels, comments and releases', async () => {
      const page = await open('instructor', 'en', path);
      await page.getByRole('button', { name: g.submissionOf(EMAIL.student) }).click();
      const group = page.getByRole('radiogroup', { name: g.levelGroup('Clarity', 6) });
      await group.getByRole('radio', { name: g.levelOption('Excellent', 6) }).check();
      await page.getByLabel(g.pointsLabel('Completeness', 4)).fill('3');
      await page.getByLabel(g.comment('Clarity')).fill('Clear lanes and actions; add the evidence the student sees.');
      await page.getByRole('button', { name: g.save }).click();
      await page.getByText(g.liveTotal(9, 10)).first().waitFor();
      await shot(page, 'f-grading');
      await page.getByRole('button', { name: g.release }).click();
      await page.getByText(a.release.released(1)).waitFor();
      await close(page);
    });
    for (const locale of ['en', 'es'] as const) {
      await step(`f. student sees the released grid (${locale})`, async () => {
        const page = await open('student', locale, path);
        const clarity = page.locator('[data-released-criterion="Clarity"]');
        await clarity.waitFor();
        assert.equal(await clarity.locator('[data-chosen="true"]').getAttribute('data-level'), 'Excellent');
        assert.ok((await clarity.locator('[data-criterion-comment]').innerText()).includes('Clear lanes and actions'));
        await shot(page, `f-released-${locale}`);
        assert.deepEqual(await leaks(page, locale), []);
        await close(page);
      });
    }
  });

  it('g. the instructor opens the at-risk report', async () => {
    for (const locale of ['en', 'es'] as const) {
      await step(`g. at-risk report (${locale})`, async () => {
        const page = await open('instructor', locale, `/courses/${ids.course}`);
        await follow(page, () => page.locator('aside nav').getByRole('link', { name: MESSAGES[locale].nav.atRisk, exact: true }).click(), /\/at-risk$/);
        await page.getByRole('heading', { level: 1, name: MESSAGES[locale].atRisk.title }).waitFor();
        await page.locator(`[data-risk-student="${EMAIL.student}"]`).waitFor();
        await shot(page, `g-at-risk-${locale}`);
        assert.deepEqual(await leaks(page, locale), []);
        await close(page);
      });
    }
  });

  it('no browser console errors on any page of the flow (except the anonymous session check on the activation page)', () => {
    // Known, not fixed: a page opened without a session asks GET /api/v1/me, which answers 401, and the browser logs it.
    const anonymousCheck = /^\/activate: Failed to load resource: the server responded with a status of 401/;
    assert.deepEqual(consoleErrors.filter((error) => !anonymousCheck.test(error)), []);
    assert.ok(failedRequests.every((request) => request === '/activate → GET /api/v1/me 401'), failedRequests.join(' | '));
  });
});
