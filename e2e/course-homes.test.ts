/**
 * AP-PROG-02 the student course home by program type (run through e2e/run.sh against the production build). A
 * certification course: exam facts (set by staff, then from the mock exam), closed advice and confused pairs, the cheat
 * sheet with Expand all and Collapse all, chapters with their status, the mock exam and the study assistant, in one row
 * of tabs. An academic course: progress, next class and next due item, one card per session with its linked recording,
 * and the closing card. Both: Previous and Next in the reading view, the staff preview without unapproved content, a
 * 375 px phone, the keyboard, English and Spanish. Synthetic data only: two ZZ- programs whose enrollments are made
 * inactive at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { syntheticHandbook } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const DRAFT = 'Unapproved harbour notes';
const FACTS = { questionCount: 60, timeLimitMinutes: 90, passPercent: 65, answersPerQuestion: 4 };
const inDays = (days: number, hours = 0) => new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();
type Ids = Record<'course' | 'readings' | 'practice' | 'closing' | 'lesson' | 'document' | 'essay' | 'draft' | 'final', string>;
type StaffPack = { revision: number; pack: { modules: Array<{ sections: Array<{ id: string; title: string | null }> }> } };
let browser: Browser;
const cert = {} as Ids;
const academic = {} as Ids;
const enrollments: Array<[string, string]> = [];
let documentText = '';
let adviceId = '';

async function open(role: Role, path: string, options: { locale?: Locale; width?: number } = {}): Promise<Page> {
  const page = await (await context(browser, options.locale ?? 'en', role, { width: options.width })).newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const coursePath = (ids: Ids) => `/courses/${ids.course}`;
const words = (locale: Locale) => MESSAGES[locale].courseHome;
/** Interface text of the other language; the document's own words do not count. */
const interfaceLeaks = async (page: Page, locale: Locale) => (await leaks(page, locale)).filter((phrase) => !documentText.includes(phrase));
const texts = (page: Page, selector: string) => page.locator(selector).evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? '').trim()));

/** Nothing reaches past the right edge, apart from what scrolls inside its own row (the tabs). */
async function fitsScreen(page: Page, where: string) {
  const over = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('main *')).filter((el) => /(auto|scroll|hidden)/.test(getComputedStyle(el).overflowX));
    return Array.from(document.querySelectorAll('main *'))
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !rows.some((row) => row !== el && row.contains(el)))
      .map((el) => (el.textContent ?? '').trim().slice(0, 60));
  });
  assert.deepEqual(over, [], `${where}: no sideways scrolling`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${where}: the page itself does not scroll sideways`);
}

async function approve(ids: Ids, activityId: string, part = '') {
  await apiWrite('instructor', 'POST', `${coursePath(ids)}/activities/${activityId}${part}/submit`);
  await apiWrite('reviewer', 'POST', `${coursePath(ids)}/activities/${activityId}${part}/review`, { decision: 'approve' });
}

async function buildCourse(ids: Ids, type: 'certification' | 'academic', termId: string) {
  const code = `ZZ-CH-${type === 'academic' ? 'A' : 'C'}-${TAG}`;
  const program = await apiWrite<{ id: string }>('admin', 'POST', '/programs', { code, name: `Course home ${code}`, type });
  const sections = [{ title: 'Harbour basics', summary: 'Start here.' }, { title: 'Harbour practice' }, { title: 'Final evaluation' }];
  const template = await apiWrite<{ templateId: string }>('admin', 'POST', '/course-templates', { code: `${code}-T`, programId: program.id, title: `Harbour ${type}`, sections });
  ids.course = (await apiWrite<{ id: string }>('admin', 'POST', '/courses', { programId: program.id, termId, templateId: template.templateId, code, status: 'published' })).id;
  for (const [person, role] of [['instructor', 'instructor'], ['reviewer', 'design_team'], ['student', 'student']] as const) {
    enrollments.push([ids.course, (await apiWrite<{ id: string }>('admin', 'POST', `${coursePath(ids)}/enrollments`, { email: EMAIL[person], role })).id]);
  }
  [ids.readings, ids.practice, ids.closing] = (await apiGet<{ items: Array<{ id: string }> }>('admin', `${coursePath(ids)}/sections`)).items.map((item) => item.id) as [string, string, string];
  const add = async (section: string, body: object) => (await apiWrite<{ id: string }>('instructor', 'POST', `${coursePath(ids)}/sections/${section}/activities`, body)).id;
  ids.lesson = await add(ids.readings, { type: 'page', title: 'Welcome aboard', body: 'Synthetic lesson.' });
  const { cookies, csrfToken } = await session('instructor');
  const form = new FormData();
  form.append('title', 'Lighthouse handbook');
  form.append('file', new Blob([new Uint8Array(syntheticHandbook({ pageCount: 30 }).pdf)]), 'lighthouse-handbook.pdf');
  const res = await fetch(`${API}${coursePath(ids)}/sections/${ids.readings}/documents`, { method: 'POST', headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken }, body: form });
  assert.equal(res.status, 201, await res.clone().text());
  ids.document = ((await res.json()) as { activityId: string }).activityId;
  ids.essay = await add(ids.practice, { type: 'assignment', title: 'Harbour essay', instructions: 'Write.', dueAt: inDays(5), rubric: [{ title: 'Content', maxPoints: 20 }] });
  ids.draft = await add(ids.practice, { type: 'page', title: DRAFT, body: DRAFT });
  ids.final = await add(ids.closing, { type: 'assignment', title: 'Harbour project', instructions: 'Build.', dueAt: inDays(20), rubric: [{ title: 'Seamanship', maxPoints: 20 }] });
  for (const id of [ids.lesson, ids.document, ids.essay, ids.final]) await approve(ids, id);
}

withContentReview();
before(async () => {
  browser = await launch();
  const term = (await apiGet<{ items: Array<{ id: string }> }>('admin', '/terms?limit=100')).items[0]!;
  await buildCourse(cert, 'certification', term.id);
  await buildCourse(academic, 'academic', term.id);
  await approve(academic, academic.document, '/study-pack');
  const detail = await apiGet<{ document: { segments: Array<{ text: string }> } }>('instructor', `${coursePath(cert)}/activities/${cert.document}/document`);
  documentText = detail.document.segments.map((segment) => segment.text).join('\n');
  // Classes of the academic course: one with a recording staff linked to the first session, and the next one.
  const event = (title: string, number: number, days: number, unitIds: string[]) => ({
    title, allDay: false, startsAt: inDays(days), endsAt: inDays(days, 2), timeZone: 'America/Lima', status: 'published',
    session: { number, deliveryMode: 'live_online', joinUrl: `https://meet.example.edu/${number}`, unitIds },
  });
  const past = await apiWrite<{ id: string }>('instructor', 'POST', `${coursePath(academic)}/calendar/events`, event('Knots and lines', 1, -7, [academic.readings]));
  await apiWrite('instructor', 'POST', `/calendar/events/${past.id}/recordings`, { title: 'Knots video', url: 'https://video.example.edu/knots' });
  await apiWrite('instructor', 'POST', `${coursePath(academic)}/calendar/events`, event('Tides and charts', 2, 3, [academic.practice]));
});
after(async () => {
  await browser?.close();
  for (const [course, id] of enrollments) await apiWrite('admin', 'PUT', `/courses/${course}/enrollments/${id}`, { status: 'inactive' });
});

describe('course homes by program type (AP-PROG-02)', () => {
  it('staff set the exam facts while the course has no mock exam, and students see the four tiles', async () => {
    const student = await open('student', coursePath(cert));
    await student.getByTestId('course-home-tabs').waitFor();
    for (const id of ['exam-facts', 'tackle', 'confused-pairs']) assert.equal(await student.getByTestId(id).count(), 0, `${id} is hidden when empty`);
    await student.context().close();

    const staff = await open('instructor', coursePath(cert));
    const editor = staff.getByTestId('exam-facts-editor');
    const field = (name: string) => editor.getByRole('spinbutton', { name });
    await field(words('en').questions).fill(String(FACTS.questionCount));
    await field(words('en').minutes).fill(String(FACTS.timeLimitMinutes));
    await field(words('en').passMark).fill('650');
    await editor.getByRole('button', { name: MESSAGES.en.common.save }).click();
    await editor.getByText(words('en').factsInvalid).waitFor();
    assert.equal(await field(words('en').passMark).getAttribute('aria-invalid'), 'true');
    await field(words('en').passMark).fill(String(FACTS.passPercent));
    await editor.getByRole('button', { name: MESSAGES.en.common.save }).click();
    await editor.getByText(words('en').factsSaved).waitFor();
    await staff.context().close();

    const facts = await open('student', coursePath(cert));
    await facts.getByTestId('exam-facts').waitFor();
    assert.deepEqual(await texts(facts, '[data-exam-fact] dd'), ['60', '90', '65%', '4']);
    await facts.context().close();
  });

  it('certification overview: facts from the mock exam; advice and confused pairs are closed until opened', async () => {
    // The course team names the document's advice section and sets the mock exam, then the pack is approved.
    const packPath = `${coursePath(cert)}/activities/${cert.document}/study-pack`;
    const { revision, pack } = (await apiGet<{ working: StaffPack }>('instructor', packPath)).working;
    adviceId = pack.modules[1]!.sections[1]!.id;
    await apiWrite('instructor', 'PATCH', packPath, {
      revision,
      edits: [
        { target: 'section', id: adviceId, title: 'How to tackle the exam questions' },
        { target: 'mockExam', id: 'mockExam', questionCount: 10, timeLimitMinutes: 25, passPercent: 75 },
      ],
    });
    await approve(cert, cert.document, '/study-pack');

    for (const locale of ['en', 'es'] as const) {
      const h = words(locale);
      const page = await open('student', coursePath(cert), { locale });
      await page.locator('[data-course-home="certification"] [data-program-type="certification"]').waitFor();
      assert.deepEqual(await texts(page, '[data-testid="course-home-tabs"] a'), Object.values(h.tabs), locale);
      assert.equal(await page.getByTestId('course-home-tabs').locator('[aria-current="page"]').innerText(), h.tabs.overview);
      assert.deepEqual(await texts(page, '[data-exam-fact] dd'), ['10', '25', h.percent(75), '4']);
      for (const [id, title] of [['tackle', h.tackle], ['confused-pairs', h.pairs]] as const) {
        const section = page.getByTestId(id);
        assert.equal(await section.evaluate((el) => (el as HTMLDetailsElement).open), false, `${id} starts closed`);
        await section.locator('summary').getByText(title).waitFor();
        await section.locator('summary').focus();
        await page.keyboard.press('Enter');
        await section.getByRole('link', { name: new RegExp(`^${h.readSection}`) }).first().waitFor();
      }
      assert.match(await page.getByTestId('tackle').innerText(), /Check the fuel level/, 'the document’s own words');
      assert.deepEqual(await interfaceLeaks(page, locale), []);
      await page.context().close();
    }
    // The course team now sees where the facts come from, without a form.
    const staff = await open('instructor', coursePath(cert));
    const editor = staff.getByTestId('exam-facts-editor');
    await editor.getByText(words('en').factsFromMock('Lighthouse handbook')).waitFor();
    assert.equal(await editor.getByRole('spinbutton').count(), 0);
    await staff.context().close();
  });

  it('cheat sheet: grouped by section, Expand all and Collapse all, each card linked to its section in the reader', async () => {
    for (const locale of ['en', 'es'] as const) {
      const h = words(locale);
      const page = await open('student', coursePath(cert), { locale });
      await page.getByTestId('course-home-tabs').getByRole('link', { name: h.tabs['cheat-sheet'] }).click();
      await page.waitForURL(/tab=cheat-sheet/);
      const sheet = page.getByTestId('cheat-sheet');
      await sheet.getByRole('heading', { name: 'Harbour basics' }).waitFor();
      const cards = sheet.locator('[data-cheat-card]');
      const opened = () => cards.evaluateAll((nodes) => nodes.filter((node) => (node as HTMLDetailsElement).open).length);
      const total = await cards.count();
      assert.ok(total > 1);
      assert.equal(await opened(), 0, 'closed by default');
      await sheet.getByRole('button', { name: h.expandAll }).click();
      assert.equal(await opened(), total);
      assert.ok(!(await cards.locator('summary').allInnerTexts()).some((text) => text.includes(MESSAGES[locale].studyPacks.reader.moduleNumber(1))), 'the rows name no module: their heading does');
      assert.deepEqual(await interfaceLeaks(page, locale), []);
      await sheet.getByRole('button', { name: h.collapseAll }).click();
      assert.equal(await opened(), 0);
      await cards.first().locator('summary').click();
      assert.equal(await opened(), 1);
      const section = await cards.first().getAttribute('data-cheat-card');
      // The reader saves where the student is, which starts the chapter: wait for that before leaving.
      const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/study-pack/student/me/position'));
      await cards.first().getByRole('link', { name: new RegExp(`^${h.readSection}`) }).click();
      await page.waitForURL(new RegExp(`/activities/${cert.document}/study\\?section=${section}$`));
      await page.getByTestId('reader-section').waitFor();
      assert.equal((await saved).ok(), true);
      await page.context().close();
    }
  });

  it('chapters, mock exam and study assistant tabs; a link to a section opens Chapters there', async () => {
    const h = words('en');
    const page = await open('student', `${coursePath(cert)}#section-${cert.practice}`);
    await page.waitForURL(new RegExp(`tab=chapters#section-${cert.practice}$`));
    const chapters = page.locator('[data-home-section="chapter"]');
    assert.deepEqual(await chapters.locator('h3').allInnerTexts(), ['Harbour basics', 'Harbour practice', 'Final evaluation']);
    // The cheat sheet test opened the study reader, so the first chapter has been started.
    const statuses = () => page.locator('[data-section-status]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-section-status')));
    assert.deepEqual(await statuses(), ['in_progress', 'not_started', 'not_started']);
    const first = page.locator(`#section-${cert.readings}`);
    await first.locator(`[data-study-pack="${cert.document}"]`).getByRole('link', { name: new RegExp(`^${MESSAGES.en.studyPacks.home.continue}`) }).waitFor();
    // Marking its two activities complete finishes the chapter.
    for (const title of ['Welcome aboard', 'Lighthouse handbook']) {
      await first.locator(`[data-activity="${title}"]`).getByRole('button', { name: new RegExp(MESSAGES.en.progress.markComplete) }).click();
      await first.locator(`[data-activity="${title}"]`).getByRole('button', { name: new RegExp(MESSAGES.en.progress.markIncomplete) }).waitFor();
    }
    await first.locator('[data-section-status="done"]').getByText(h.status.done).waitFor();
    assert.deepEqual(await statuses(), ['done', 'not_started', 'not_started']);

    const tabs = page.getByTestId('course-home-tabs');
    await tabs.getByRole('link', { name: h.tabs['mock-exam'] }).click();
    const exam = page.getByTestId('mock-exam');
    // One PDF: the exam names the module it covers instead of claiming the whole course.
    const { exam: facts } = (await apiGet<{ study: { exam: { questionCount: number; timeLimitMinutes: number; passPercent: number; modules: string[] } } }>('student', `${coursePath(cert)}/home`)).study;
    assert.deepEqual(facts.modules, ['Harbour basics']);
    await exam.getByText(MESSAGES.en.studyPacks.exam.intro(facts.questionCount, facts.timeLimitMinutes, facts.passPercent, facts.modules)).waitFor();
    await exam.getByRole('button', { name: MESSAGES.en.studyPacks.exam.start }).click();
    await exam.getByRole('radio').first().waitFor();
    await tabs.getByRole('link', { name: h.tabs.assistant }).click();
    await page.getByTestId('course-assistant').getByText(MESSAGES.en.tutor.badge).waitFor();
    await page.getByTestId('course-assistant').getByText(MESSAGES.en.tutor.note).waitFor();
    // Each tab has its own address: Back returns to the previous one.
    await page.goBack();
    await page.waitForURL(/tab=mock-exam/);
    await page.getByTestId('mock-exam').waitFor();
    await page.context().close();
  });

  it('academic home: progress, next class and next due, session cards with the linked recording, and the closing card', async () => {
    for (const locale of ['en', 'es'] as const) {
      const h = words(locale);
      const page = await open('student', coursePath(academic), { locale });
      await page.locator('[data-course-home="academic"] [data-program-type="academic"]').waitFor();
      assert.equal(await page.getByTestId('course-home-tabs').count(), 0, 'no exam-prep tabs');
      await page.locator('section[aria-labelledby="my-progress-heading"]').getByRole('progressbar').waitFor();
      await page.getByTestId('home-next-class').getByText('Tides and charts').waitFor();
      await page.getByTestId('home-next-due').getByRole('link', { name: 'Harbour essay' }).waitFor();
      const sessions = page.locator('[data-home-section="session"]');
      assert.equal(await sessions.count(), 3);
      const first = sessions.nth(0);
      for (const text of [h.session(1), 'Start here.', h.classOf(1, 'Knots and lines')]) await first.getByText(text, { exact: true }).waitFor();
      await first.locator('[data-section-status="not_started"]').getByText(h.status.not_started).waitFor();
      assert.equal(await first.getByRole('link', { name: /Knots video/ }).getAttribute('href'), 'https://video.example.edu/knots');
      assert.equal(await sessions.nth(1).locator('[data-class-recordings]').count(), 0, 'no recording that staff did not link');
      await first.locator(`[data-study-pack="${academic.document}"]`).waitFor();
      await sessions.nth(1).locator('[data-activity="Harbour essay"]').getByText(MESSAGES[locale].progress.notCompleted).waitFor();
      const closing = page.getByTestId('course-closing');
      assert.deepEqual(await closing.locator('[data-closing-activity]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-closing-activity'))), ['Harbour project']);
      assert.match(await closing.innerText(), new RegExp(`${h.rubric}: Seamanship`));
      assert.ok(!(await page.locator('main').innerText()).includes(DRAFT));
      assert.deepEqual(await interfaceLeaks(page, locale), []);
      await page.context().close();
    }
  });

  it('reading view: Previous and Next cross the sections in order, by keyboard, and lead back to the section', async () => {
    const h = words('es');
    const page = await open('student', `${coursePath(academic)}/activities/${academic.lesson}`, { locale: 'es' });
    const bar = page.getByTestId('reading-bar');
    await bar.getByText(h.position(1, 4)).waitFor();
    assert.equal(await bar.locator('[data-reading-step="previous"]').count(), 0);
    for (const [index, title] of ['Lighthouse handbook', 'Harbour essay', 'Harbour project'].entries()) {
      await bar.locator('[data-reading-step="next"]').focus();
      await page.keyboard.press('Enter');
      await page.locator('main h1').getByText(title, { exact: true }).waitFor();
      await bar.getByText(h.position(index + 2, 4)).waitFor();
    }
    assert.equal(await bar.locator('[data-reading-step="next"]').count(), 0);
    await page.getByTestId('reading-steps').getByText(h.lastOne).waitFor();
    assert.deepEqual(await interfaceLeaks(page, 'es'), []);
    await page.getByTestId('reading-steps').getByRole('link', { name: /Harbour essay/ }).click();
    await page.locator('main h1').getByText('Harbour essay', { exact: true }).waitFor();
    await bar.getByRole('link', { name: h.backToCourse }).click();
    await page.waitForURL(new RegExp(`/courses/${academic.course}#section-${academic.practice}$`));
    await page.locator(`#section-${academic.practice}`).waitFor();
    await page.context().close();
  });

  it('study steps: the current module, then the content, practice and exam pages; the course team previews the same (AP-REBUILD-01 C1)', async () => {
    for (const [ids, locale] of [[academic, 'es'], [cert, 'en']] as const) {
      const s = words(locale).study;
      const r = MESSAGES[locale].studyPacks.reader;
      const p = MESSAGES[locale].studyPacks.practice;
      const summary = async () => (await apiGet<{ study: { sectionCount: number; readCount: number; exam: { questionCount: number; timeLimitMinutes: number; modules: string[] } } }>('student', `${coursePath(ids)}/home`)).study;
      const { sectionCount, readCount, exam } = await summary();
      const page = await open('student', coursePath(ids), { locale });
      const card = page.getByTestId('current-module');
      await card.getByRole('heading', { name: 'Harbour basics' }).waitFor();
      await card.getByText(r.sectionsRead(readCount, sectionCount)).waitFor();
      assert.ok((await card.getByTestId('next-section').innerText()).length > 3);
      const steps = page.getByTestId('study-steps').locator('[data-step]');
      assert.deepEqual(await steps.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-step'))), ['content', 'practice', 'assistant', 'exam']);
      await steps.nth(2).getByText(s.ruleBased).waitFor();
      await steps.nth(3).getByText(s.examText(exam.questionCount, exam.timeLimitMinutes, exam.modules)).waitFor();

      // Content: the module with its number and progress; reading a section there moves both.
      await steps.nth(0).getByRole('link').click();
      await page.waitForURL(new RegExp(`${coursePath(ids)}/content$`));
      const row = page.locator(`[data-module-row="${ids.document}"]`);
      await row.getByText(r.moduleNumber(1)).waitFor();
      await page.getByTestId('overall-progress').getByText(s.overallText(0, 1, readCount, sectionCount)).waitFor();
      assert.deepEqual(await interfaceLeaks(page, locale), []);
      await page.goto(`${BASE}${coursePath(ids)}/activities/${ids.document}/study?section=m1s1`);
      await page.getByTestId('mark-read').click();
      await page.locator('[data-testid="mark-read"][aria-pressed="true"]').waitFor();
      await page.goto(`${BASE}${coursePath(ids)}/content`);
      await page.getByTestId('overall-progress').getByText(s.overallText(0, 1, readCount + 1, sectionCount)).waitFor();
      await row.getByRole('link', { name: new RegExp(`^${s.moduleContinue}`) }).waitFor();

      // Practice lists the modules with questions; the exam step opens the mock exam, unlocked.
      await page.goto(`${BASE}${coursePath(ids)}/practice`);
      await page.locator(`[data-practice-module="${ids.document}"]`).getByText(p.questions(10)).waitFor();
      assert.deepEqual(await interfaceLeaks(page, locale), []);
      await page.goto(`${BASE}${coursePath(ids)}/exam`);
      // (An earlier test left one open in the certification course.)
      const mock = MESSAGES[locale].studyPacks.exam;
      await page.getByTestId('mock-exam').getByRole('button', { name: new RegExp(`^(${mock.start}|${mock.resume})`) }).waitFor();
      await page.goto(`${BASE}${coursePath(ids)}`);
      await card.getByRole('link', { name: s.continue }).click();
      await page.waitForURL(/\/study\?section=/);
      await page.getByTestId('reader-section').waitFor();
      await page.context().close();
    }
    // The course team's preview shows the same screens, with nobody's progress.
    const s = words('en').study;
    const team = await open('instructor', `${coursePath(academic)}?view=student`);
    await team.getByTestId('current-module').getByRole('link', { name: s.start }).waitFor();
    await team.locator('[data-step="content"]').getByRole('link').click();
    await team.waitForURL(/\/content\?view=student$/);
    await team.getByText(words('en').previewNotice).waitFor();
    await team.locator(`[data-module-row="${academic.document}"]`).getByRole('link', { name: new RegExp(`^${s.moduleStart}`) }).click();
    await team.getByTestId('module-start').click();
    await team.getByTestId('reader-section').getByTestId('section-continue').waitFor();
    assert.match(team.url(), /view=student/);
    await team.context().close();
  });

  it('staff keep their tools and preview the student view, without unapproved content', async () => {
    const h = words('en');
    for (const ids of [cert, academic]) {
      const page = await open('instructor', coursePath(ids));
      await page.locator('[data-course-actions]').waitFor();
      await page.locator(`[data-activity="${DRAFT}"]`).waitFor();
      await page.getByRole('link', { name: h.previewLink }).click();
      await page.getByText(h.previewNotice).waitFor();
      assert.equal(await page.locator('[data-course-actions]').count(), 0);
      assert.equal(await page.locator('#my-progress-heading').count(), 0, 'nobody’s progress');
      if (ids === cert) await page.getByTestId('course-home-tabs').getByRole('link', { name: h.tabs.chapters }).click();
      await page.locator(`#section-${ids.practice} [data-activity="Harbour essay"]`).waitFor();
      assert.ok(!(await page.locator('main').innerText()).includes(DRAFT));
      // The preview goes on in the reading view, over the draft.
      await page.locator(`#section-${ids.practice}`).getByRole('link', { name: 'Harbour essay' }).click();
      await page.waitForURL(/view=student/);
      await page.getByText(h.previewNotice).waitFor();
      await page.getByTestId('reading-bar').getByText(h.position(3, 4)).waitFor();
      assert.equal(await page.locator('#review-heading').count(), 0, 'no staff tools in the preview');
      await page.locator('[data-reading-step="next"]').click();
      await page.locator('main h1').getByText('Harbour project', { exact: true }).waitFor();
      await page.getByText(h.previewNotice).waitFor();
      await page.getByRole('link', { name: h.previewBack }).click();
      await page.locator('#review-heading').waitFor();
      await page.context().close();
    }
    const hidden = await open('instructor', `${coursePath(cert)}/activities/${cert.draft}?view=student`);
    await hidden.getByText(h.previewHidden).waitFor();
    assert.ok(!(await hidden.locator('main').innerText()).includes(DRAFT));
    await hidden.context().close();
    // The address gives a student nothing more than their own page.
    const student = await open('student', `${coursePath(academic)}?view=student`);
    await student.locator('#my-progress-heading').waitFor();
    assert.equal(await student.getByText(h.previewNotice).count(), 0);
    await student.context().close();
  });

  it('a 375 px phone: both homes and the reading view fit, and the row of tabs keeps the open one in sight', async () => {
    const check = async (locale: Locale) => {
      const page = await open('student', coursePath(cert), { locale, width: 375 });
      for (const tab of ['overview', 'cheat-sheet', 'chapters', 'mock-exam', 'assistant']) {
        await page.goto(`${BASE}${coursePath(cert)}?tab=${tab}`);
        await settle(page);
        await page.locator(`[data-home-tab="${tab}"]`).waitFor();
        await fitsScreen(page, `${tab} ${locale}`);
        const active = (await page.getByTestId('course-home-tabs').locator('[aria-current="page"]').boundingBox())!;
        assert.ok(active.x >= 0 && active.x + active.width <= 376, `${tab} ${locale}: the open tab is in sight`);
      }
      for (const path of [coursePath(academic), `${coursePath(academic)}/content`, `${coursePath(academic)}/practice`, `${coursePath(academic)}/exam`, `${coursePath(academic)}/activities/${academic.lesson}`, `${coursePath(academic)}/activities/${academic.document}`]) {
        await page.goto(`${BASE}${path}`);
        await settle(page);
        await fitsScreen(page, `${path} ${locale}`);
      }
      await page.context().close();
    };
    // Both languages at the same time: twenty-two pages one after another is slow.
    await Promise.all([check('en'), check('es')]);
  });

  it('the SCORM refusal page shows its heading once', async () => {
    for (const locale of ['en', 'es'] as const) {
      const s = MESSAGES[locale].scorm;
      const page = await open('student', `${coursePath(cert)}/scorm-inspection`, { locale });
      await page.getByText(s.forbidden).waitFor();
      assert.equal(await page.getByRole('heading', { name: s.title }).count(), 1);
      await page.context().close();
    }
  });
});
