/**
 * AP-ENROLL-02 bulk student onboarding in the browser (run through e2e/run.sh against the production build). An
 * administrator uploads a semicolon-separated CSV (as Spanish-locale Excel saves it: BOM, CRLF) with three new students
 * and one existing account to an isolated course, previews it (each row's action), applies it, and downloads the
 * one-time activation links file; one new student activates and signs in in English, another in Spanish. The Spanish
 * page explains a row's problem. Synthetic @academiapath.example accounts only; the course's enrollments are made
 * inactive at the end.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale } from './support.ts';
import { decodeCsvBytes } from '../apps/web/src/lib/csv/decode.ts';

const TAG = Date.now().toString(36).toLowerCase();
// The accounts this file creates sort after the demo accounts (like the ZZ- course codes): the user list is ordered by
// email, 20 per page, and later files expect the demo accounts on its first page.
const NEW = [
  { email: `zz.onb.ana.${TAG}@academiapath.example`, given: 'Ana', family: 'Quispe Mamani', language: 'es' },
  { email: `zz.onb.luis.${TAG}@academiapath.example`, given: 'Luis', family: 'Huamán', language: 'es' },
  { email: `zz.onb.mary.${TAG}@academiapath.example`, given: 'Mary', family: 'Smith', language: 'en' },
];
const EXISTING = `zz.onb.existing.${TAG}@academiapath.example`;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let courseCode = '';
let links = new Map<string, string>();

async function adminPage(locale: Locale): Promise<Page> {
  const page = await (await context(browser, locale, 'admin')).newPage();
  await page.goto(`${BASE}/admin/users`);
  await settle(page);
  await page.getByRole('link', { name: MESSAGES[locale].users.bulkEnroll }).first().click();
  await page.waitForURL(/\/admin\/users\/import$/);
  await settle(page);
  return page;
}

/** The person opens their link in a browser without a session, chooses a password and signs in. */
async function activateAndSignIn(locale: Locale, email: string) {
  const m = MESSAGES[locale];
  const link = links.get(email);
  assert.ok(link, `a link for ${email}`);
  const page = await (await context(browser, locale)).newPage();
  await page.goto(link);
  await page.getByRole('heading', { name: m.activation.title }).waitFor();
  assert.ok((await page.locator('main').innerText()).includes(email));
  const password = `Onboarding ${TAG} ${locale}`;
  await page.getByLabel(m.activation.password, { exact: true }).fill(password);
  await page.getByLabel(m.activation.confirm, { exact: true }).fill(password);
  await page.getByRole('button', { name: m.activation.submit }).click();
  await page.getByRole('heading', { name: m.activation.doneTitle }).waitFor();
  assert.deepEqual(await leaks(page, locale), []);
  await page.getByRole('link', { name: m.activation.goToSignIn }).click();
  await page.waitForURL(/\/login/);
  const form = page.locator('form');
  await form.getByLabel(m.login.email).fill(email);
  await form.getByLabel(m.login.password).fill(password);
  await form.getByRole('button', { name: m.login.submit }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await settle(page);
  // The new student sees the course on their dashboard.
  await page.getByText(courseCode).first().waitFor();
  await page.context().close();
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-ONB-${TAG.toUpperCase()}`, `Onboarding ${TAG}`, []);
  courseCode = `ZZ-ONB-${TAG.toUpperCase()}`;
  await apiWrite('admin', 'POST', '/users', { email: EXISTING, givenName: 'Existing', familyName: 'Student' });
});
after(async () => {
  await browser?.close();
  if (course) {
    const roster = await apiGet<{ items: Array<{ id: string; status: string }> }>('admin', `/courses/${course.courseId}/enrollments?limit=100`);
    for (const enrollment of roster.items.filter((item) => item.status === 'active')) {
      await apiWrite('admin', 'PUT', `/courses/${course.courseId}/enrollments/${enrollment.id}`, { status: 'inactive' });
    }
  }
});

describe('bulk student onboarding (AP-ENROLL-02)', () => {
  it('EN: the administrator uploads a semicolon CSV, previews each row, applies it and downloads the activation links once', async () => {
    const u = MESSAGES.en.users;
    const page = await adminPage('en');
    await page.locator('#import-course').selectOption(course.courseId);
    const file = '﻿email;given_name;family_name;preferred_language\r\n' + [...NEW.map((s) => `${s.email};${s.given};${s.family};${s.language}`), `${EXISTING};;;`].join('\r\n') + '\r\n';
    await page.setInputFiles('#import-file', { name: 'estudiantes.csv', mimeType: 'text/csv', buffer: Buffer.from(file, 'utf8') });
    await page.waitForFunction(() => (document.querySelector('#import-csv') as HTMLTextAreaElement | null)?.value.includes('given_name'));
    await page.getByRole('button', { name: u.preview, exact: true }).click();
    await page.getByRole('heading', { name: u.previewSummary(1, 3, 0, 0) }).waitFor();
    const outcomes = await page.locator('[data-import-row]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-import-outcome')));
    assert.deepEqual(outcomes, ['create_account', 'create_account', 'create_account', 'enroll']);
    assert.ok(await page.getByText(u.outcomeCreateAccount).first().isVisible());
    assert.ok(await page.getByRole('cell', { name: 'Ana Quispe Mamani' }).isVisible());
    assert.deepEqual(await leaks(page, 'en'), []);

    await page.getByRole('button', { name: u.apply, exact: true }).click();
    await page.getByText(u.applied(4, 3)).waitFor();
    const panel = page.locator('[data-activation-links]');
    await panel.getByText(u.linksCount(3)).waitFor();
    assert.ok(await panel.getByText(u.linksWarning).isVisible(), 'the links are said to work like passwords');
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: u.downloadLinks }).click()]);
    assert.match(download.suggestedFilename(), new RegExp(`^activation-links-${courseCode}-\\d{8}-\\d{4}\\.csv$`));
    const text = (await readFile((await download.path())!, 'utf8')).replace(/^﻿/, '');
    const lines = text.split('\r\n').filter(Boolean);
    assert.equal(lines[0], 'email;given_name;family_name;activation_link;expires_at', 'the uploaded file’s delimiter');
    links = new Map(lines.slice(1).map((line) => [line.split(';')[0]!, line.split(';')[3]!]));
    assert.deepEqual([...links.keys()].sort(), NEW.map((s) => s.email).sort());
    for (const link of links.values()) assert.match(link, new RegExp(`^${BASE}/activate#token=[A-Za-z0-9_-]{43}$`));
    assert.equal(await page.getByRole('button', { name: u.apply, exact: true }).count(), 0, 'applied: nothing more to apply');
    await page.context().close();

    // Applying the same file again changes nothing and offers no links.
    const again = await apiWrite<{ summary: { unchanged: number }; activationLinks: unknown }>('admin', 'POST', `/courses/${course.courseId}/enrollments/import`, { csv: file, apply: true });
    assert.deepEqual([again.summary.unchanged, again.activationLinks], [4, null]);
  });

  it('EN: a new student activates the account with the downloaded link and signs in', async () => {
    await activateAndSignIn('en', NEW[2]!.email);
  });

  it('ES: another new student activates and signs in in Spanish', async () => {
    await activateAndSignIn('es', NEW[0]!.email);
  });

  it('ES: the page explains each row’s problem in Spanish, and nothing is applied while a row has an error', async () => {
    const u = MESSAGES.es.users;
    const page = await adminPage('es');
    await page.locator('#import-course').selectOption(course.courseId);
    await page.locator('#import-csv').fill(`email;given_name;family_name\nzz.onb.nuevo.${TAG}@academiapath.example;Nuevo;\n${NEW[1]!.email};;`);
    await page.getByRole('button', { name: u.preview, exact: true }).click();
    await page.getByRole('heading', { name: u.previewSummary(0, 0, 1, 1) }).waitFor();
    const problem = page.locator('[data-import-row="2"]');
    assert.ok((await problem.innerText()).includes(u.importErrors.NAME_REQUIRED!));
    assert.ok((await problem.innerText()).includes(u.inColumn('family_name')));
    assert.ok(await page.getByText(u.fixErrors).isVisible());
    assert.equal(await page.getByRole('button', { name: u.apply, exact: true }).isDisabled(), true);
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
  });

  // ---- AP-FIX-02: plain "CSV" from Spanish-locale Excel is Windows-1252, not UTF-8 ----

  /** Windows-1252 bytes, as Excel writes them (é E9, ñ F1, Í CD, and ’ 92, which only Windows-1252 maps). */
  const cp1252 = (text: string) => Buffer.from([...text].map((char) => (char === '\u2019' ? 0x92 : char.charCodeAt(0))));
  const LATIN = `email;given_name;family_name\r\nzz.onb.jose.${TAG}@academiapath.example;José;Peña\r\nzz.onb.inigo.${TAG}@academiapath.example;Íñigo;D\u2019Arcy\r\n`;

  it('reads Windows-1252 bytes as Windows-1252 and valid UTF-8 (with or without a BOM) exactly as before', () => {
    const bytes = cp1252(LATIN);
    assert.ok(bytes.includes(0xe9) && bytes.includes(0xf1) && bytes.includes(0xcd) && bytes.includes(0x92), 'real cp1252 bytes');
    assert.deepEqual(decodeCsvBytes(bytes), { text: LATIN, encoding: 'windows-1252' });
    assert.deepEqual(decodeCsvBytes(Buffer.from(LATIN, 'utf8')), { text: LATIN, encoding: 'utf-8' });
    assert.deepEqual(decodeCsvBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(LATIN, 'utf8')])), { text: LATIN, encoding: 'utf-8' });
    assert.deepEqual(decodeCsvBytes(Buffer.from('email\nana@academiapath.example\n', 'utf8')), { text: 'email\nana@academiapath.example\n', encoding: 'utf-8' });
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a Windows-1252 file keeps "José Peña" and "Íñigo", and the preview says how it was read`, async () => {
      const u = MESSAGES[locale].users;
      const page = await adminPage(locale);
      await page.locator('#import-course').selectOption(course.courseId);
      await page.setInputFiles('#import-file', { name: 'estudiantes.csv', mimeType: 'text/csv', buffer: cp1252(LATIN) });
      await page.waitForFunction(() => (document.querySelector('#import-csv') as HTMLTextAreaElement | null)?.value.includes('Peña'));
      await page.getByRole('button', { name: u.preview, exact: true }).click();
      await page.getByRole('heading', { name: u.previewSummary(0, 2, 0, 0) }).waitFor();
      const notice = page.locator('[data-encoding-notice]');
      assert.equal((await notice.innerText()).trim(), u.readAsWindows1252);
      assert.ok(await page.getByRole('cell', { name: 'José Peña' }).isVisible());
      assert.ok(await page.getByRole('cell', { name: 'Íñigo D\u2019Arcy' }).isVisible());
      assert.ok(!(await page.locator('[data-import-report]').innerText()).includes('\uFFFD'), 'nothing garbled');
      assert.deepEqual(await leaks(page, locale), []);
      // A UTF-8 file afterwards: no notice.
      await page.setInputFiles('#import-file', { name: 'utf8.csv', mimeType: 'text/csv', buffer: Buffer.from(LATIN, 'utf8') });
      await page.getByRole('button', { name: u.preview, exact: true }).click();
      // The same rows, so the same heading: wait for the new preview to replace the notice.
      await page.locator('[data-encoding-notice]').waitFor({ state: 'detached' });
      await page.getByRole('heading', { name: u.previewSummary(0, 2, 0, 0) }).waitFor();
      await page.context().close();
    });
  }
});
