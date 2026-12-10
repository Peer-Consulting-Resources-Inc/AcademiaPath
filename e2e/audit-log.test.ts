/**
 * AP-AUDIT-01 audit log viewer in the browser (run through e2e/run.sh against the production build). In English and in
 * Spanish, the administrator opens Administration › Audit log, filters by course and by an action chosen by its label,
 * opens an entry (the detail drawer shows its before/after data), closes it and exports the filtered entries as CSV;
 * the export itself appears in the audit log. Synthetic data only: an isolated ZZ- course and a zz. student whose
 * enrollment is made inactive at the end.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import type { Browser } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const CODE = `ZZ-AUD-${TAG}`;
const STUDENT = `zz.aud.${TAG.toLowerCase()}@academiapath.example`;
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let enrollmentId = '';

before(async () => {
  browser = await launch();
  course = await isolatedCourse(CODE, `Audit ${TAG}`, []);
  await apiWrite('admin', 'POST', '/users', { email: STUDENT, givenName: 'Zoe', familyName: `Audit ${TAG}` });
  enrollmentId = (await apiWrite<{ id: string }>('admin', 'POST', `/courses/${course.courseId}/enrollments`, { email: STUDENT, role: 'student' })).id;
});
after(async () => {
  await browser?.close();
  if (enrollmentId) await apiWrite('admin', 'PUT', `/courses/${course.courseId}/enrollments/${enrollmentId}`, { status: 'inactive' });
});

describe('audit log viewer (AP-AUDIT-01)', () => {
  for (const locale of ['en', 'es'] as const satisfies readonly Locale[]) {
    it(`${locale.toUpperCase()}: filter by course and action, open an entry, export CSV`, async () => {
      const m = MESSAGES[locale];
      const a = m.auditLog;
      const page = await (await context(browser, locale, 'admin')).newPage();
      await page.goto(`${BASE}/admin`);
      await settle(page);
      await page.locator('aside nav').getByRole('link', { name: m.nav.auditLog, exact: true }).click();
      await page.waitForURL(/\/admin\/audit-log$/);
      await page.getByRole('heading', { name: a.title, level: 1 }).waitFor();
      await settle(page);

      // Filters: the course, then one action chosen by its label in this language.
      await page.locator('#audit-course').selectOption(course.courseId);
      await page.locator('[data-audit-actions] summary').click();
      await page.getByRole('checkbox', { name: a.actionLabels['enrollment.created'], exact: true }).check();
      await page.locator('[data-audit-actions] summary').getByText(a.actionsSummary(1)).waitFor();
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('[data-audit-row]')];
        return rows.length > 0 && rows.every((row) => row.getAttribute('data-action') === 'enrollment.created');
      });
      const rows = page.locator('[data-audit-row]');
      assert.equal(await rows.count(), 1, 'one enrollment in this course');
      const row = rows.first();
      assert.ok((await row.innerText()).includes(CODE), 'the course column');
      assert.ok((await row.innerText()).includes(a.actionLabels['enrollment.created']), 'the action label');
      assert.deepEqual(await leaks(page, locale), []);

      // The detail drawer: a modal dialog with the entry's before/after data; Close returns to the list.
      await row.getByRole('button', { name: new RegExp(`^${a.details}`) }).click();
      const dialog = page.getByRole('dialog', { name: a.actionLabels['enrollment.created'] });
      await dialog.waitFor();
      const recorded = dialog.locator('[data-audit-data="after"]');
      await recorded.waitFor();
      assert.match(await recorded.innerText(), new RegExp(`"courseId": "${course.courseId}"`));
      assert.ok((await dialog.innerText()).includes(`${CODE} — Audit ${TAG}`));
      assert.deepEqual(await leaks(page, locale), []);
      await dialog.getByRole('button', { name: a.close }).click();
      await dialog.waitFor({ state: 'hidden' });

      // Export: the same filters as a CSV download; the export is itself audited.
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: a.exportCsv }).click()]);
      assert.match(download.suggestedFilename(), /^audit-log-\d{8}-\d{8}\.csv$/);
      const csv = (await readFile((await download.path())!, 'utf8')).replace(/^﻿/, '').split('\r\n').filter(Boolean);
      assert.equal(csv[0], '"created_at","actor_name","actor_email","action","entity_type","entity_id","course_code","ip_address","before","after","context"');
      assert.equal(csv.length, 2, 'a header and the one filtered entry');
      assert.ok(csv[1]!.includes('"enrollment.created"') && csv[1]!.includes(`"${CODE}"`));
      await page.getByText(a.exported(download.suggestedFilename())).waitFor();
      const exports = await apiGet<{ items: Array<{ action: string; actor: { email: string } | null }> }>('admin', `/audit-log?from=${TODAY}&to=${TODAY}&action=audit_log.exported&limit=5`);
      assert.ok(exports.items.length >= 1 && exports.items[0]!.actor?.email === 'admin@academiapath.example');
      await page.context().close();
    });
  }
});
