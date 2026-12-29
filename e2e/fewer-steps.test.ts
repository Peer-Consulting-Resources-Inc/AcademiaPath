/**
 * AP-UX-01 fewer steps for the course team (run through e2e/run.sh against the production build and the FAKE Microsoft).
 * The administrator's demo flow (program, subject, offering, lesson, Teams class) is counted click by click against the
 * 30 clicks it took before. Also: the New course page (suggestions typed over, a failed step tried again, program
 * managers, 375 px in Spanish), programs and subjects edited where they are listed, a new program without a term, the
 * course home's order, the Import tools page, the class form (duration, other events), the student preview's own menu,
 * and who can approve content its author cannot. Synthetic data only; enrollments and settings are put back at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, setContentReview, settle, type Locale, type Role } from './support.ts';

/** Measured on main before AP-UX-01, with the same counting: 30 clicks and 3 page loads. */
const BEFORE = { clicks: 30, pageLoads: 3 };
/** AP-REBUILD-01: "Add content" shows a list to choose from (one click more), and the lesson is published, not a draft. */
const AT_MOST = { clicks: 21, pageLoads: 3 };
const TAG = Date.now().toString(36).toUpperCase();
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let programId = '';
let managerId = '';
type SharedProgram = { programId: string; programType: 'academic' | 'certification' };
let sharedProgram: SharedProgram | null = null;

async function open(role: Role, path: string, options: { locale?: Locale; width?: number } = {}): Promise<Page> {
  const page = await (await context(browser, options.locale ?? 'en', role, { width: options.width })).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const top = (locator: Locator) => locator.first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);

/** One click for each click, field entered or box ticked; two for a list (open it, choose). A page load is a new address. */
function meter(page: Page) {
  let clicks = 0;
  const loads: string[] = [];
  let last = new URL(page.url()).pathname;
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const path = new URL(frame.url()).pathname;
    if (path !== last) loads.push((last = path));
  });
  return {
    click: async (target: Locator) => { await target.click(); clicks += 1; },
    fill: async (target: Locator, text: string) => { await target.click(); clicks += 1; await target.fill(text); },
    choose: async (target: Locator, value: string) => { await target.selectOption(value); clicks += 2; },
    result: () => ({ clicks, pageLoads: loads.length, loads }),
  };
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-STEPS-${TAG}`, `Fewer steps ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['ta', 'non_editing_instructor'],
    ['student', 'student'],
  ]);
});
after(async () => {
  // Back to the default platform, which the API only accepts while a Google account is connected.
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query('DELETE FROM live_class_settings');
  await client.end();
  const teams = await apiGet<{ status: string }>('admin', '/integrations/microsoft-teams').catch(() => null);
  if (teams && teams.status !== 'disconnected' && teams.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams').catch(() => undefined);
  if (sharedProgram && sharedProgram.programType !== 'certification') await apiWrite('admin', 'PUT', `/programs/${sharedProgram.programId}/type`, { type: sharedProgram.programType });
  if (managerId) await apiWrite('admin', 'DELETE', `/programs/${programId}/managers/${managerId}`).catch(() => undefined);
  await browser?.close();
  await course?.cleanup();
});

describe('Fewer steps for the course team (AP-UX-01)', () => {
  it('from the admin overview to a scheduled Teams class takes at most 21 clicks and 3 page loads', async (t) => {
    const m = MESSAGES.en;
    const page = await open('admin', '/admin/integrations');
    await page.getByRole('button', { name: m.integrations.teams.connect }).click();
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.locator('[data-teams-status="connected"]').waitFor();
    await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'microsoft_teams' });
    await page.goto(`${BASE}/admin`);
    await settle(page);

    const count = meter(page);
    // Program, subject and offering on one page.
    await count.click(page.locator('main').getByRole('link', { name: m.newCourse.action }).first());
    const form = page.locator('[data-new-course]');
    await count.click(form.locator('input[name="program-source"][value="new"]'));
    await count.fill(form.locator('#new-course-programCode'), `ST-${TAG}`);
    await count.fill(form.locator('#new-course-programName'), `Harbour ${TAG}`);
    await count.fill(form.locator('#new-course-subjectCode'), `SS-${TAG}`);
    await count.fill(form.locator('#new-course-subjectTitle'), `Harbour pilots ${TAG}`);
    await count.fill(form.locator('#new-course-subjectSections'), 'Week 1\nWeek 2');
    await count.click(form.locator('input[name="offering-status"][value="published"]'));
    await count.click(form.getByRole('button', { name: m.newCourse.createOpen }));
    await page.waitForURL(/\/courses\/[0-9a-f-]{36}$/);
    await settle(page);
    assert.equal(await page.locator('main h1').innerText(), `Harbour pilots ${TAG}`);
    // A lesson in the first section, which is in sight without scrolling.
    const add = page.getByRole('button', { name: m.content.section.addContent }).first();
    assert.ok((await top(page.locator('#sections-heading'))) < 900, 'the sections start on the first screen');
    await count.click(add);
    await count.click(page.locator('[data-add-choice="page"]'));
    const lesson = page.locator('form').filter({ has: page.getByRole('button', { name: m.content.section.saveDraft }) }).first();
    await count.fill(lesson.locator('input[id$="-title"]'), 'Welcome lesson');
    await count.fill(lesson.locator('textarea').first(), 'Read this before the first class.');
    await count.click(lesson.getByRole('button', { name: m.publishing.panel.publish, exact: true }));
    await page.getByText(m.publishing.panel.publishedItem('Welcome lesson')).waitFor();
    await page.getByRole('link', { name: 'Welcome lesson' }).waitFor();
    // A Teams class: type, number, length, time zone and meeting are already right.
    await count.click(page.locator('aside').getByRole('link', { name: m.nav.liveClasses }));
    await page.waitForURL(/\/calendar$/);
    await settle(page);
    const k = m.communications.calendar;
    const event = page.locator('form[data-event-form="create"]');
    await event.getByLabel(k.session.form.autoTeams).waitFor();
    assert.equal(await event.getByLabel(k.session.form.autoTeams).isChecked(), true);
    assert.equal(await event.getByLabel(k.session.form.number).inputValue(), '1');
    assert.equal(await event.getByLabel(k.manage.timeZone).inputValue(), 'America/Lima');
    await count.fill(event.getByLabel(k.manage.title), 'First class');
    await count.fill(event.getByLabel(k.manage.startDate), new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    await count.fill(event.getByLabel(k.manage.startTime), '18:00');
    await count.choose(event.getByLabel(k.manage.visibility), 'published');
    await count.click(event.getByRole('button', { name: k.manage.create }));
    await event.getByText(k.session.form.teamsCreated).waitFor();

    const after = count.result();
    t.diagnostic(`before: ${BEFORE.clicks} clicks, ${BEFORE.pageLoads} page loads; now: ${after.clicks} clicks, ${after.pageLoads} page loads (${after.loads.map((path) => path.replace(/[0-9a-f-]{36}/, ':id')).join(', ')})`);
    assert.ok(after.clicks <= AT_MOST.clicks, `${after.clicks} clicks`);
    assert.ok(after.pageLoads <= AT_MOST.pageLoads, `${after.loads.join(', ')}`);
    // The next class is number 2, one hour long.
    assert.equal(await event.getByLabel(k.session.form.number).inputValue(), '2');
    const id = new URL(page.url()).pathname.split('/')[2]!;
    const range = `from=${new Date().toISOString()}&to=${new Date(Date.now() + 10 * 86_400_000).toISOString()}`;
    const saved = (await apiGet<{ events: Array<{ title: string; startsAt: string; endsAt: string; status: string; session: { number: number; deliveryMode: string } | null }> }>('admin', `/courses/${id}/calendar?${range}`)).events[0]!;
    assert.deepEqual([saved.title, saved.status, saved.session?.number, saved.session?.deliveryMode], ['First class', 'published', 1, 'live_online']);
    assert.equal(Date.parse(saved.endsAt) - Date.parse(saved.startsAt), 3_600_000);
    await page.context().close();
  });

  it('New course: suggestions are typed over, a problem moves to its field, and a failed step is tried again without making anything twice', async () => {
    const n = MESSAGES.en.newCourse;
    const page = await open('admin', '/courses/new');
    const form = page.locator('[data-new-course]');
    await form.getByRole('button', { name: n.createOpen }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'new-course-programId', 'the first problem gets the focus');
    await form.locator('input[name="program-source"][value="new"]').check();
    await form.locator('#new-course-programCode').fill(`RT-${TAG}`);
    await form.locator('#new-course-programName').fill(`Lagoon ${TAG}`);
    await form.locator('#new-course-subjectCode').fill(`RS-${TAG}`);
    await form.locator('#new-course-subjectTitle').fill(`Lagoon pilots ${TAG}`);
    await form.locator('#new-course-subjectSections').fill('Unit 1');
    // The code and the title are suggested; a click selects the whole value and typing replaces it.
    const code = form.locator('#new-course-courseCode');
    assert.ok((await code.inputValue()).startsWith(`RS-${TAG}-`));
    assert.equal(await form.locator('#new-course-courseTitle').inputValue(), `Lagoon pilots ${TAG}`);
    await code.click();
    await page.keyboard.type(`ZZ-STEPS-${TAG}`);
    assert.equal(await code.inputValue(), `ZZ-STEPS-${TAG}`);
    const widths = await form.locator('[data-new-course-step] input:not([type="radio"]), [data-new-course-step] select, [data-new-course-step] textarea').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width / el.closest('[data-new-course-step]')!.getBoundingClientRect().width));
    assert.ok(widths.every((share) => share > 0.9), `full-width fields: ${widths.join(', ')}`);
    // The test's own course already has this code in that term, so the API refuses the offering.
    await form.locator('#new-course-term').selectOption({ value: (await apiGet<{ termId: string }>('admin', `/courses/${course.courseId}`)).termId });
    await form.getByRole('button', { name: n.createOpen }).click();
    await form.getByText(n.kept([`Lagoon ${TAG}`, `Lagoon pilots ${TAG}`])).waitFor();
    assert.equal(await form.locator('input[name="program-source"][value="existing"]').isChecked(), true);
    await code.fill(`RC-${TAG}`);
    await form.getByRole('button', { name: n.createOpen }).click();
    await page.waitForURL(/\/courses\/[0-9a-f-]{36}$/);
    const programs = (await apiGet<{ items: Array<{ id: string; code: string }> }>('admin', '/programs?limit=100')).items.filter((item) => item.code === `RT-${TAG}`);
    assert.equal(programs.length, 1);
    programId = programs[0]!.id;
    await page.context().close();
  });

  it('New course: a course can open without sections, to be set up from a syllabus', async () => {
    const n = MESSAGES.en.newCourse;
    const page = await open('admin', '/courses/new');
    const form = page.locator('[data-new-course]');
    await form.locator('#new-course-programId').selectOption({ value: programId });
    await form.locator('input[name="subject-source"][value="new"]').check();
    await form.locator('#new-course-subjectCode').fill(`SY-${TAG}`);
    await form.locator('#new-course-subjectTitle').fill(`Lagoon syllabus ${TAG}`);
    await form.getByRole('radio', { name: n.sectionOptions.syllabus }).check();
    await form.getByText(n.syllabusHint).waitFor();
    assert.equal(await form.locator('#new-course-subjectSections').count(), 0);
    await form.locator('#new-course-term').selectOption({ value: (await apiGet<{ termId: string }>('admin', `/courses/${course.courseId}`)).termId });
    await form.getByRole('button', { name: n.createOpen }).click();
    await page.waitForURL(/\/courses\/[0-9a-f-]{36}$/);
    await page.getByText(MESSAGES.en.courses.noSectionsForTeam).waitFor();
    await page.getByRole('button', { name: MESSAGES.en.syllabus.open }).waitFor();
    const { items } = await apiGet<{ items: unknown[] }>('admin', `${new URL(page.url()).pathname}/sections`);
    assert.deepEqual(items, []);
    await page.context().close();
  });

  it('New course: a program manager prepares a subject of their own program, and is told who opens the course', async () => {
    const n = MESSAGES.es.newCourse;
    managerId = (await apiWrite<{ userId: string }>('admin', 'POST', `/programs/${programId}/managers`, { email: EMAIL.instructor })).userId;
    const page = await open('instructor', '/courses', { locale: 'es', width: 375 });
    await page.locator('main').getByRole('link', { name: n.action }).click();
    await page.waitForURL(/\/courses\/new$/);
    const form = page.locator('[data-new-course]');
    await form.waitFor();
    assert.deepEqual(await form.locator('#new-course-programId option').allInnerTexts(), [`Lagoon ${TAG} (RT-${TAG})`], 'only their own program');
    await form.getByText(n.managerOffering).waitFor();
    assert.equal(await form.locator('#new-course-term').count(), 0);
    await form.locator('input[name="subject-source"][value="new"]').check();
    await form.locator('#new-course-subjectCode').fill(`MS-${TAG}`);
    await form.locator('#new-course-subjectTitle').fill(`Lagoon charts ${TAG}`);
    await form.locator('#new-course-subjectSections').fill('Unidad 1');
    assert.ok(await fits(page), 'no sideways scrolling at 375 px');
    assert.deepEqual(await leaks(page, 'es'), []);
    await form.getByRole('button', { name: MESSAGES.es.setup.hierarchy.createSubject }).click();
    await form.getByText(n.subjectReady(`Lagoon charts ${TAG}`)).waitFor();
    await page.context().close();
    // Anyone else is told so; the API refuses them anyway.
    const student = await open('student', '/courses/new');
    await student.getByRole('heading', { level: 1, name: MESSAGES.en.newCourse.notAllowedTitle }).waitFor();
    await student.context().close();
  });

  it('Programs & subjects are created and edited in place; the structure page creates a program without a term', async () => {
    const m = MESSAGES.en;
    const h = m.setup.hierarchy;
    const page = await open('admin', '/admin/programs');
    const card = page.locator(`[data-program="RT-${TAG}"]`);
    await card.getByRole('button', { name: h.editProgram }).click();
    await card.locator('#edit-program-name').fill(`Lagoon south ${TAG}`);
    await card.locator('#edit-program-name').press('Enter');
    await card.getByRole('heading', { level: 2, name: `Lagoon south ${TAG}` }).waitFor();
    await card.getByRole('button', { name: h.newSubject }).focus();
    await page.keyboard.press('Enter');
    await card.locator('#subject-code').fill(`IS-${TAG}`);
    await card.locator('#subject-title').fill(`Lagoon tides ${TAG}`);
    await card.locator('#subject-sections').fill('Unit 1');
    await card.getByRole('button', { name: h.createSubject, exact: true }).click();
    await card.getByText(`Lagoon tides ${TAG}`, { exact: true }).first().waitFor();
    await card.locator('li', { hasText: `Lagoon tides ${TAG}` }).getByRole('button', { name: m.admin.editSubject }).click();
    await card.locator('#edit-subject-title').fill(`Lagoon currents ${TAG}`);
    await card.locator('#edit-subject-title').press('Enter');
    await card.getByText(`Lagoon currents ${TAG}`, { exact: true }).first().waitFor();
    await page.getByRole('button', { name: h.newProgram }).click();
    await page.locator('#program-code').fill(`IP-${TAG}`);
    await page.locator('#program-name').fill(`Estuary ${TAG}`);
    await page.getByRole('button', { name: h.createProgram, exact: true }).click();
    await page.locator(`[data-program="IP-${TAG}"]`).waitFor();
    await page.context().close();

    const structure = await open('admin', '/admin/academics', { locale: 'es', width: 375 });
    const button = structure.getByRole('button', { name: MESSAGES.es.setup.hierarchy.newProgram });
    await button.click();
    await structure.locator('#program-code').fill(`TP-${TAG}`);
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    await structure.locator('#program-name').fill(`Delta ${TAG}`);
    assert.ok(await fits(structure));
    await structure.getByRole('button', { name: MESSAGES.es.setup.hierarchy.createProgram, exact: true }).click();
    await structure.getByText(MESSAGES.es.setup.hierarchy.programCreated(`Delta ${TAG}`)).waitFor();
    await structure.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: the team's course home starts with its sections; upload opens on demand and package checks are under Import tools`, async (t) => {
      const m = MESSAGES[locale];
      const page = await open('reviewer', `/courses/${course.courseId}`, { locale, width: locale === 'es' ? 375 : undefined });
      // The review queue comes first while content review is on; without it (the default) there is none.
      const order = () => page.locator('#review-queue-heading, #sections-heading, #documents-heading').evaluateAll((els) => els.map((el) => el.id));
      assert.deepEqual(await order(), ['sections-heading', 'documents-heading']);
      await setContentReview(true);
      t.after(() => setContentReview(false));
      await page.reload();
      await settle(page);
      await page.locator('#review-queue-heading').waitFor();
      assert.deepEqual(await order(), ['review-queue-heading', 'sections-heading', 'documents-heading']);
      assert.equal(await page.locator('#document-file').count(), 0);
      assert.equal(await page.locator('main a[href$="-inspection"]').count(), 0, 'no package checks on the course home');
      const upload = page.locator('[data-upload-toggle]');
      await upload.focus();
      await page.keyboard.press('Enter');
      await page.locator('#document-file').waitFor();
      assert.equal(await upload.getAttribute('aria-expanded'), 'true');
      assert.ok(await fits(page));
      assert.deepEqual(await leaks(page, locale), []);
      await page.goto(`${BASE}/courses/${course.courseId}/import-tools`);
      await settle(page);
      assert.equal(await page.title().then((title) => title.includes(m.nav.importTools)), true);
      await page.getByRole('link', { name: `${m.courseHome.importTools.open}: ${m.scorm.libraryLink}` }).waitFor();
      assert.ok(await fits(page));
      assert.deepEqual(await leaks(page, locale), []);
      await page.getByRole('link', { name: `${m.courseHome.importTools.open}: ${m.cartridge.libraryLink}` }).click();
      await page.waitForURL(/\/cartridge-inspection$/);
      await page.locator('main nav').getByRole('link', { name: m.nav.importTools }).waitFor();
      await page.context().close();
      // Someone who cannot edit content neither sees the link nor the tools.
      const ta = await open('ta', `/courses/${course.courseId}`, { locale });
      assert.equal(await ta.locator('aside').getByRole('link', { name: m.nav.importTools }).count(), 0);
      assert.equal(await ta.locator('[data-upload-toggle]').count(), 0);
      await ta.goto(`${BASE}/courses/${course.courseId}/import-tools`);
      await ta.getByText(m.courseHome.importTools.forbidden).waitFor();
      await ta.context().close();
    });

    it(`${locale.toUpperCase()}: the class form follows the duration; another length, an all-day event and a plain event need no class fields`, async () => {
      const k = MESSAGES[locale].communications.calendar;
      const page = await open('instructor', `/courses/${course.courseId}/calendar`, { locale, width: 375 });
      const form = page.locator('form[data-event-form="create"]');
      const name = `Workshop ${locale} ${TAG}`;
      await form.getByLabel(k.manage.title).fill(name);
      assert.deepEqual(await form.locator('#course-event-duration option').evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value)), ['30', '45', '60', '90', '120', 'custom']);
      assert.equal(await form.getByLabel(k.manage.endDate).count(), 0);
      // "Other" starts from the end the chosen duration gave, past midnight included.
      await form.getByLabel(k.manage.startDate).fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
      await form.getByLabel(k.manage.startTime).fill('23:00');
      await form.locator('#course-event-duration').selectOption('120');
      await form.locator('#course-event-duration').selectOption('custom');
      assert.equal(await form.getByLabel(k.manage.endTime).inputValue(), '01:00');
      assert.equal(await form.getByLabel(k.manage.endDate).inputValue(), new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10));
      assert.ok(await fits(page));
      await form.getByLabel(k.manage.allDay).check();
      assert.equal(await form.locator('#course-event-duration').count(), 0);
      await form.getByLabel(k.manage.allDay).uncheck();
      await form.locator('#course-event-duration').selectOption('90');
      await form.locator('#course-event-kind').selectOption('event');
      assert.equal(await form.locator('[data-session-form], #course-session-number').count(), 0);
      assert.deepEqual(await leaks(page, locale), []);
      await form.getByRole('button', { name: k.manage.create }).click();
      await form.getByText(k.manage.created).waitFor();
      const entry = page.locator(`[data-agenda] [data-event="${name}"]`);
      await entry.waitFor();
      // Editing opens with the same duration.
      await entry.getByRole('button', { name: k.manage.edit }).click();
      const edit = page.locator('form[data-event-form="edit"]');
      assert.equal(await edit.getByLabel(k.manage.duration).inputValue(), '90');
      assert.equal(await edit.locator('select[id$="-event-kind"]').inputValue(), 'event');
      await page.context().close();
    });
  }

  it('the preview shows a student\'s menu and top bar with one line back to the team\'s view; exam facts that are not set are not mentioned', async () => {
    const m = MESSAGES.en;
    const h = m.courseHome;
    // The course's program is shared with the seeded courses: its type goes back in after().
    sharedProgram = await apiGet<SharedProgram>('admin', `/courses/${course.courseId}`);
    if (sharedProgram.programType !== 'certification') await apiWrite('admin', 'PUT', `/programs/${sharedProgram.programId}/type`, { type: 'certification' });
    const page = await open('instructor', `/courses/${course.courseId}`);
    const team = await page.locator('aside a').allInnerTexts();
    assert.ok(team.includes(m.nav.importTools));
    await page.getByRole('link', { name: h.previewLink }).click();
    const banner = page.locator('[data-student-preview]');
    await banner.getByText(h.previewNotice).waitFor();
    assert.equal(await banner.count(), 1);
    assert.ok((await banner.boundingBox())!.height < 60, 'one slim line');
    // The same menu a student gets: compare with a real one.
    const student = await open('student', `/courses/${course.courseId}`);
    const menu = (target: Page) => target.locator('aside li').evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()));
    const bar = (target: Page) => target.locator('header nav a').evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()));
    assert.deepEqual(await menu(page), await menu(student));
    assert.deepEqual(await bar(page), await bar(student));
    // Its other pages belong to a student, so they are shown but do not open.
    assert.ok((await page.locator('aside [aria-disabled="true"]').count()) > 0);
    assert.equal(await page.locator('aside a').first().getAttribute('href'), `/courses/${course.courseId}?view=student`);
    assert.ok(!(await page.locator('main').innerText()).toLowerCase().includes('not set yet'));
    assert.equal(await student.locator('[data-student-preview]').count(), 0);
    await student.context().close();
    await banner.getByRole('link', { name: h.previewBack }).focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-course-actions]').waitFor();
    assert.deepEqual(await page.locator('aside a').allInnerTexts(), team);
    await page.context().close();
    const phone = await open('reviewer', `/courses/${course.courseId}?view=student`, { locale: 'es', width: 375 });
    await phone.locator('[data-student-preview]').getByText(MESSAGES.es.courseHome.previewNotice).waitFor();
    assert.ok(await fits(phone));
    assert.deepEqual(await leaks(phone, 'es'), []);
    await phone.context().close();
  });

  it('with content review on, whoever submitted content sees who can approve it: the course\'s reviewers, then administrators', async (t) => {
    await setContentReview(true);
    t.after(() => setContentReview(false));
    const path = `/courses/${course.courseId}/sections/${course.sectionId}/activities`;
    const lesson = (await apiWrite<{ id: string }>('reviewer', 'POST', path, { type: 'page', title: 'Own submission', body: 'Synthetic lesson.' })).id;
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${lesson}/submit`);
    for (const locale of ['en', 'es'] as const) {
      const r = MESSAGES[locale].content.review;
      const page = await open('reviewer', `/courses/${course.courseId}/activities/${lesson}`, { locale });
      const list = page.locator('[data-who-can-approve]');
      await list.getByText(r.whoCanApprove).waitFor();
      const people = await list.locator('li').allInnerTexts();
      assert.ok(people.length > 0 && people[0]!.includes(r.approverAs.administrator), `${people.join('; ')}: an administrator, not themselves`);
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    }
    // The administrator, who can approve it, sees the buttons and no list.
    const admin = await open('admin', `/courses/${course.courseId}/activities/${lesson}`);
    assert.equal(await admin.getByRole('button', { name: MESSAGES.en.content.review.approve, exact: true }).isEnabled(), true);
    assert.equal(await admin.locator('[data-who-can-approve]').count(), 0);
    await admin.context().close();
  });
});
