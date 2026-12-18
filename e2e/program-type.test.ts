/**
 * AP-PROG-01 program types in the browser (run through e2e/run.sh against the production build): a course of an academic
 * program shows an "Academic" badge, has no Certificates link and its certificates page says it doesn't issue
 * certificates; the administrator switches the program to Certification in Academic structure, and the same course then
 * shows a "Certification" badge (also in My courses) and its Certificates page. In English and Spanish. Synthetic data
 * only: a ZZ- program and offering whose enrollments are made inactive at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const PROGRAM = { code: `ZZ-PT-${TAG}`, name: `Program type ${TAG}` };
const EN = MESSAGES.en.programTypes;
const ES = MESSAGES.es.programTypes;
let browser: Browser;
const ids: Record<string, string> = {};
const enrollments: string[] = [];
type Term = { id: string; code: string; academicYear: number; startsOn: string; endsOn: string };

async function open(role: Role, path: string, locale: Locale = 'en'): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const coursePath = () => `/courses/${ids.course}`;
const certificatesLink = (page: Page) => page.locator(`a[href="${coursePath()}/certificates"]`);

before(async () => {
  browser = await launch();
  const today = new Date().toISOString().slice(0, 10);
  const term = (await apiGet<{ items: Term[] }>('admin', '/terms?limit=100')).items.find((item) => item.startsOn <= today && today <= item.endsOn)!;
  assert.ok(term, 'the seed has a current term');
  ids.termCode = term.code;
  ids.year = String(term.academicYear);
  ids.program = (await apiWrite<{ id: string; type: string }>('admin', 'POST', '/programs', { ...PROGRAM, type: 'academic' })).id;
  const template = await apiWrite<{ templateId: string }>('admin', 'POST', '/course-templates', { code: `${PROGRAM.code}-T`, programId: ids.program, title: `Subject ${TAG}`, sections: [{ title: 'Unit 1' }] });
  ids.course = (await apiWrite<{ id: string }>('admin', 'POST', '/courses', { programId: ids.program, termId: term.id, templateId: template.templateId, code: `${PROGRAM.code}-C`, status: 'published' })).id;
  for (const [person, role] of [
    ['instructor', 'instructor'],
    ['student', 'student'],
  ] as const) {
    enrollments.push((await apiWrite<{ id: string }>('admin', 'POST', `${coursePath()}/enrollments`, { email: EMAIL[person], role })).id);
  }
});
after(async () => {
  await browser?.close();
  for (const id of enrollments) await apiWrite('admin', 'PUT', `${coursePath()}/enrollments/${id}`, { status: 'inactive' });
});

describe('program type (AP-PROG-01)', () => {
  it('an academic course shows its badge, has no Certificates link and says it does not issue certificates', async () => {
    for (const locale of ['en', 'es'] as const) {
      const types = locale === 'en' ? EN : ES;
      const home = await open('student', coursePath(), locale);
      await home.locator('main [data-program-type="academic"]').first().getByText(types.types.academic).waitFor();
      assert.equal(await certificatesLink(home).count(), 0, 'no Certificates link');
      assert.deepEqual(await leaks(home, locale), []);
      await home.context().close();
      const page = await open('student', `${coursePath()}/certificates`, locale);
      await page.getByTestId('certificates-not-available').getByText(types.noCertificatesTitle).waitFor();
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    }
    const instructor = await open('instructor', coursePath());
    assert.equal(await certificatesLink(instructor).count(), 0, 'not for the instructor either');
    await instructor.context().close();
  });

  it('the administrator switches the program to Certification; the course then shows its badge and its Certificates page', async () => {
    const h = MESSAGES.en.setup.hierarchy;
    const admin = await open('admin', '/admin/academics');
    await admin.locator('#academic-year').selectOption(ids.year!);
    const tree = admin.getByRole('navigation', { name: MESSAGES.en.academics.treeLabel });
    await tree.getByRole('button', { name: new RegExp(`^${ids.termCode}`) }).click();
    await tree.getByRole('button', { name: new RegExp(PROGRAM.name) }).click();
    const type = admin.locator('#edit-program-type');
    assert.equal(await type.inputValue(), 'academic');
    await type.selectOption('certification');
    await admin.getByRole('button', { name: h.saveProgram }).click();
    await admin.getByText(h.programSaved(PROGRAM.name)).waitFor();
    await admin.locator('main [data-program-type="certification"]').first().waitFor();
    await admin.context().close();
    assert.equal((await apiGet<{ programType: string }>('admin', coursePath())).programType, 'certification');

    const home = await open('student', coursePath(), 'es');
    await home.locator('main [data-program-type="certification"]').first().getByText(ES.types.certification).waitFor();
    await certificatesLink(home).first().waitFor({ state: 'attached' });
    assert.deepEqual(await leaks(home, 'es'), []);
    await home.context().close();
    const page = await open('student', `${coursePath()}/certificates`);
    assert.equal(await page.getByTestId('certificates-not-available').count(), 0);
    await page.context().close();
    const list = await open('student', '/courses');
    // My courses: the offering (titled after its subject) carries the badge too.
    await list.locator('main li', { hasText: `Subject ${TAG}` }).locator('[data-program-type="certification"]').waitFor();
    await list.context().close();
  });
});
