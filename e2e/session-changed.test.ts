/**
 * AP-FIX-02 friendly session message (run through e2e/run.sh against the production build). A student's page has its
 * CSRF token; then the same browser signs in as someone else in another tab, so the session cookie changes. The next
 * write is refused by the API (403 CSRF_TOKEN_INVALID; the API's security behavior is unchanged) and the page says, in
 * English or Spanish, that the session changed, with a Reload button, never "Missing or invalid CSRF token."; reloading
 * shows the page as the account that is now signed in.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser } from 'playwright';
import { BASE, context, launch, leaks, MESSAGES, session, settle } from './support.ts';

let browser: Browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

describe('session changed in another tab (AP-FIX-02)', () => {
  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a write after another sign-in says the session changed and offers Reload`, async () => {
      const t = MESSAGES[locale];
      const n = t.messaging.notifications;
      const ctx = await context(browser, locale, 'student');
      const page = await ctx.newPage();
      const refused: number[] = [];
      page.on('response', (response) => {
        if (response.url().includes('/api/v1/') && response.request().method() !== 'GET' && response.status() === 403) refused.push(response.status());
      });
      await page.goto(`${BASE}/notifications/preferences`);
      await settle(page);
      await page.getByRole('button', { name: n.preferences.save }).click();
      await page.getByRole('status').filter({ hasText: n.preferences.saved }).waitFor();

      // Another tab of this browser signs in as the instructor: the session cookie now belongs to someone else.
      const instructor = await session('instructor');
      await ctx.addCookies(instructor.cookies.map((cookie) => ({ ...cookie, url: BASE })));
      await page.getByRole('button', { name: n.preferences.save }).click();
      const notice = page.locator('[data-session-changed]');
      await notice.waitFor();
      assert.equal(await notice.getAttribute('role'), 'alert');
      assert.ok((await notice.innerText()).includes(t.errors.sessionChanged));
      assert.deepEqual(refused, [403], 'the API still refuses the write');
      const body = await page.locator('body').innerText();
      assert.ok(!body.includes('Missing or invalid CSRF token'), 'never the raw API message');
      assert.ok(body.includes(t.errors.sessionChanged), 'the action itself says the same');
      assert.deepEqual(await leaks(page, locale), []);

      // Reload: the page now shows the account that is signed in (the instructor).
      await Promise.all([page.waitForEvent('load'), notice.getByRole('button', { name: t.errors.reload }).click()]);
      await settle(page);
      assert.equal(await page.locator('[data-session-changed]').count(), 0);
      // AP-UI-02: the header names the signed-in account on its profile menu button.
      assert.equal(await page.locator('[data-profile-button]').getAttribute('aria-label'), t.nav.accountMenu('Demo Instructor'));
      await ctx.close();
    });
  }
});
