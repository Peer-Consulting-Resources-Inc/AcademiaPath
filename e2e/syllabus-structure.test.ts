/**
 * AP-SETUP-01 "Create structure from syllabus" in the browser: on a course's content page an instructor uploads a
 * syllabus, edits the proposed modules (rename, merge, reorder, include a part not used, add and delete) and applies
 * them as sections after the existing ones; students never see the action; the Spanish labels read naturally; on the
 * subject page an administrator saves the modules as a new version, and saving the subject form again keeps the
 * modules' descriptions. Synthetic syllabi only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { SYLLABUS_EXPECTED, syllabusPdf } from '../apps/api/test/helpers/syllabus-fixtures.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const EN = MESSAGES.en.syllabus;
const ES = MESSAGES.es.syllabus;
type Section = { id: string; title: string; summary: string | null; position: number };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role, { width: 1280 })).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}

/** Opens the action, uploads the syllabus and waits for the proposed modules. */
async function readSyllabus(page: Page, messages: typeof EN, locale: 'en' | 'es') {
  await page.getByRole('button', { name: messages.open }).click();
  await page.getByLabel(messages.fileLabel).setInputFiles({ name: `syllabus-${locale}.pdf`, mimeType: 'application/pdf', buffer: syllabusPdf(locale) });
  await page.getByRole('button', { name: messages.read }).click();
  await page.getByRole('status').filter({ hasText: messages.found(3) }).waitFor();
}

describe('course structure from a syllabus (AP-SETUP-01)', () => {
  before(async () => {
    browser = await launch();
    course = await isolatedCourse('SYL-E2E', 'Syllabus course', [
      ['instructor', 'instructor'],
      ['student', 'student'],
    ]);
  });
  after(async () => {
    await course?.cleanup();
    await browser?.close();
  });

  it('instructor: preview, edit (rename, merge, reorder, include, add, delete) and apply after the existing section', async () => {
    const page = await open('instructor', `/courses/${course.courseId}`);
    await readSyllabus(page, EN, 'en');
    // The existing section is announced; the modules and the parts not used are shown.
    await page.getByText(EN.existingCourse(1)).waitFor();
    for (const [index, module] of SYLLABUS_EXPECTED.en.modules.entries()) assert.equal(await page.getByLabel(EN.titleLabel(index + 1)).inputValue(), module.title);
    assert.deepEqual(
      await page.locator('[data-syllabus-unused]').evaluateAll((items) => items.map((item) => item.getAttribute('data-syllabus-unused'))),
      SYLLABUS_EXPECTED.en.unused,
    );

    // Rename module 3, merge modules 1 and 2, move the renamed module up, include "Exam", add a module and delete it.
    await page.getByLabel(EN.titleLabel(3)).fill('Presenting Results');
    await page.getByRole('button', { name: EN.mergeNext(1) }).click();
    await page.getByRole('button', { name: EN.moveUp(2) }).click();
    await page.getByRole('button', { name: EN.includeLabel('Exam') }).click();
    assert.ok(await page.getByRole('button', { name: EN.includeLabel('Exam') }).isDisabled(), 'a part is included once');
    await page.getByRole('button', { name: EN.addModule }).click();
    await page.getByLabel(EN.titleLabel(4)).fill('To be deleted');
    await page.getByRole('button', { name: EN.remove(4) }).click();
    await page.getByText(EN.sectionTitle('Module 1: Presenting Results')).waitFor();

    await page.getByRole('button', { name: EN.apply(3) }).click();
    await page.getByText(EN.appliedCourse(3, 1)).waitFor();
    // The page shows the new sections after "Unit 1", with the topics one per line.
    const titles = page.locator('#sections-heading ~ ol > li h3');
    await titles.nth(3).waitFor();
    assert.deepEqual(
      (await titles.allInnerTexts()).map((text) => text.replace(/^\d+\.\s*/, '')),
      ['Unit 1', 'Module 1: Presenting Results', 'Module 2: Foundations of Data Analysis', 'Module 3: Exam'],
    );
    const sections = (await apiGet<{ items: Section[] }>('admin', `/courses/${course.courseId}/sections`)).items;
    const [first, second] = SYLLABUS_EXPECTED.en.modules;
    assert.deepEqual(
      sections.map((section) => [section.position, section.title, section.summary]),
      [
        [0, 'Unit 1', null],
        [1, 'Module 1: Presenting Results', SYLLABUS_EXPECTED.en.modules[2]!.topics.join('\n')],
        [2, 'Module 2: Foundations of Data Analysis', [...first!.topics, ...second!.topics].join('\n')],
        [3, 'Module 3: Exam', 'The exam has 40 multiple-choice questions and lasts 60 minutes.'],
      ],
    );
    await page.context().close();
  });

  it('student: sees a new section with its topics once it has content, never an empty one nor the action (AP-REBUILD-01 C1)', async () => {
    const title = 'Module 1: Presenting Results';
    let page = await open('student', `/courses/${course.courseId}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    assert.equal(await page.getByText(title).count(), 0, 'an empty section is not shown');
    await page.context().close();

    const section = (await apiGet<{ items: Section[] }>('admin', `/courses/${course.courseId}/sections`)).items.find((entry) => entry.title === title)!;
    const activity = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${section.id}/activities`, { type: 'page', title: 'First reading', body: 'A chart shows the result.' });
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${activity.id}/publish`, {});
    page = await open('student', `/courses/${course.courseId}`);
    await page.getByText(title).first().waitFor();
    assert.ok((await page.locator('main').innerText()).includes(section.summary!.split('\n')[0]!), 'its topics');
    assert.equal(await page.getByText('Module 3: Exam').count(), 0);
    assert.equal(await page.getByRole('button', { name: EN.open }).count(), 0);
    assert.equal(await page.locator('[data-syllabus-structure]').count(), 0);
    await page.context().close();
  });

  it('Spanish: the labels read naturally and the proposed sections are titled "Módulo N"', async () => {
    const page = await open('instructor', `/courses/${course.courseId}`, 'es');
    await readSyllabus(page, ES, 'es');
    await page.getByText(ES.existingCourse(4)).waitFor();
    await page.getByText(ES.sectionTitle('Módulo 1: Fundamentos del Análisis de Datos')).waitFor();
    await page.getByRole('button', { name: ES.apply(3) }).waitFor();
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.getByRole('button', { name: ES.cancel }).click();
    await page.getByRole('button', { name: ES.open }).waitFor();
    assert.equal((await apiGet<{ items: Section[] }>('admin', `/courses/${course.courseId}/sections`)).items.length, 4, 'cancel changes nothing');
    await page.context().close();
  });

  it('subject page: an administrator saves the modules as a new version, and a later save keeps their descriptions', async () => {
    const program = (await apiGet<{ items: Array<{ id: string }> }>('admin', '/programs?limit=100')).items[0]!;
    const term = (await apiGet<{ items: Array<{ id: string; academicYear: number }> }>('admin', '/terms?limit=100')).items[0]!;
    const template = await apiWrite<{ templateId: string }>('admin', 'POST', '/course-templates', { code: 'SYL-SUBJ', programId: program.id, title: 'Syllabus subject', sections: [{ title: 'Welcome' }] });
    const page = await open('admin', `/admin/academics?year=${term.academicYear}&term=${term.id}&program=${program.id}&subject=${template.templateId}`);
    await readSyllabus(page, EN, 'en');
    await page.getByText(EN.existingSubject(1)).waitFor();
    await page.getByRole('button', { name: EN.apply(3) }).click();
    await page.getByText(EN.appliedSubject(2, 3)).waitFor();
    // The subject form now builds on version 2: saving it again keeps every section and its description.
    const sectionsField = page.locator('#edit-subject-sections');
    await page.waitForFunction(() => (document.querySelector<HTMLTextAreaElement>('#edit-subject-sections')?.value ?? '').includes('Module 3:'));
    assert.equal((await sectionsField.inputValue()).split('\n').length, 4);
    await page.getByRole('button', { name: MESSAGES.en.setup.hierarchy.saveVersion }).click();
    await page.getByText(MESSAGES.en.setup.hierarchy.savedVersion(3)).waitFor();
    const detail = await apiGet<{ latestVersion: { version: number; sections: Array<{ title: string; summary: string | null }> } }>('admin', `/course-templates/${template.templateId}`);
    assert.equal(detail.latestVersion.version, 3);
    assert.deepEqual(
      detail.latestVersion.sections.map((section) => [section.title, section.summary]),
      [['Welcome', null], ...SYLLABUS_EXPECTED.en.modules.map((module, index) => [`Module ${index + 1}: ${module.title}`, module.topics.join('\n')])],
    );
    await page.context().close();
  });
});
