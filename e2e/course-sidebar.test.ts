/**
 * AP-REBUILD-01 C1: the sidebar collapses to a rail of icons, for every role. The person's choice is remembered in the
 * browser and wins over the defaults (a rail on study pages, quiz attempts and screens under 1280 px; open elsewhere);
 * nothing moves sideways while a page loads. Synthetic data; run through e2e/run.sh.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright';
import { sidebarMode } from '../apps/web/src/components/layout/sidebarState.ts';
import { apiGet, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const RAIL = 64;
const OPEN = 256;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;

const aside = (page: Page) => page.locator('aside[data-sidebar]');
const toggle = (page: Page) => aside(page).locator('[data-sidebar-toggle]');
const widthOf = async (page: Page) => Math.round((await aside(page).boundingBox())!.width);
const mainBox = async (page: Page) => (await page.locator('#main-content').boundingBox())!;
async function visit(ctx: BrowserContext, pathname: string): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(`${BASE}${pathname}`);
  await settle(page);
  await toggle(page).waitFor();
  return page;
}

describe('the collapsible sidebar (AP-REBUILD-01 C1)', () => {
  before(async () => {
    browser = await launch();
    course = await isolatedCourse(`ZZ-SIDE-${TAG}`, `Signal keeping ${TAG}`, [['instructor', 'instructor'], ['reviewer', 'design_team'], ['ta', 'non_editing_instructor'], ['student', 'student']]);
  });
  after(async () => {
    await browser?.close();
    await course?.cleanup();
  });

  it('is a rail by default only while studying or answering a quiz; a choice always wins', () => {
    const base = '/courses/0f0e0d0c-0b0a-4908-8706-050403020100';
    for (const page of ['/activities/a1/study', '/activities/a1/study/flashcards', '/activities/a1/study/practice', '/activities/a1/study/exam', '/attempts/t1', '/practice', '/exam']) {
      assert.equal(sidebarMode(null, base + page), 'rail', page);
      assert.equal(sidebarMode('open', base + page), 'open', page);
    }
    for (const page of ['', '/content', '/activities/a1', '/grades', '/forum']) assert.equal(sidebarMode(null, base + page), 'auto', page);
    assert.equal(sidebarMode('rail', base), 'rail');
    assert.equal(sidebarMode(null, '/admin/users'), 'auto');
  });

  for (const locale of ['en', 'es'] as const satisfies Locale[]) {
    it(`${locale.toUpperCase()}: collapses to icons with names on hover and focus, gives its room to the page, and stays that way`, async () => {
      const n = MESSAGES[locale].nav;
      const ctx = await context(browser, locale, 'student');
      const page = await visit(ctx, `/courses/${course.courseId}`);
      assert.equal(await widthOf(page), OPEN);
      const button = toggle(page);
      assert.deepEqual([await button.innerText(), await button.getAttribute('aria-expanded')], [n.collapseSidebar, 'true']);
      const before = await page.locator('[data-page-width]').first().boundingBox();
      await button.click();
      assert.equal(await widthOf(page), RAIL);
      const opened = aside(page).getByRole('button', { name: n.expandSidebar, exact: true });
      assert.deepEqual([await opened.getAttribute('aria-expanded'), await opened.getAttribute('aria-controls')], ['false', await aside(page).locator('nav').getAttribute('id')]);
      assert.ok((await page.locator('[data-page-width]').first().boundingBox())!.width > before!.width + 150, 'the page uses the freed width');

      // Every link keeps its name; the page's own link stays marked.
      const nav = aside(page).getByRole('navigation', { name: n.main });
      for (const name of [n.courseHome, n.liveClasses, n.discussion, n.grades, n.studyAssistant]) assert.equal(await nav.getByRole('link', { name, exact: true }).count(), 1, name);
      const current = nav.getByRole('link', { name: n.courseHome, exact: true });
      assert.equal(await current.getAttribute('aria-current'), 'page');
      const [highlighted, plain] = await Promise.all([current, nav.getByRole('link', { name: n.grades, exact: true })].map((link) => link.evaluate((el) => getComputedStyle(el).backgroundColor)));
      assert.notEqual(highlighted, plain, 'the current page is highlighted');

      // The name shows beside the icon on hover, and on keyboard focus until Escape.
      const tips = aside(page).locator('[data-rail-tip]:visible');
      await page.mouse.move(700, 500);
      const grades = nav.getByRole('link', { name: n.grades, exact: true });
      await grades.hover();
      assert.deepEqual(await tips.allInnerTexts(), [n.grades]);
      const [icon, tip] = [(await grades.boundingBox())!, (await tips.first().boundingBox())!];
      assert.ok(tip.x >= RAIL && tip.y < icon.y + icon.height && tip.y + tip.height > icon.y, 'beside its icon');
      await page.mouse.move(700, 500);
      assert.equal(await tips.count(), 0);
      await opened.focus();
      await page.keyboard.press('Tab');
      assert.deepEqual(await tips.allInnerTexts(), [n.courseHome]);
      await page.keyboard.press('Escape');
      assert.equal(await tips.count(), 0);
      await page.keyboard.press('Tab');
      assert.deepEqual(await tips.allInnerTexts(), [n.liveClasses]);
      assert.deepEqual(await leaks(page, locale), []);

      // Other pages, a reload and a new tab keep the choice.
      await grades.click();
      await page.waitForURL(/\/grades$/);
      assert.equal(await widthOf(page), RAIL);
      await page.reload();
      await settle(page);
      assert.equal(await widthOf(page), RAIL);
      const other = await visit(ctx, `/courses/${course.courseId}/calendar`);
      assert.equal(await widthOf(other), RAIL);

      // Opened again on a study page, it stays open there too.
      const study = await visit(ctx, `/courses/${course.courseId}/practice`);
      await toggle(study).click();
      assert.equal(await widthOf(study), OPEN);
      const attempt = await visit(ctx, `/courses/${course.courseId}/exam`);
      assert.equal(await widthOf(attempt), OPEN);
      await ctx.close();
    });
  }

  it('without a choice: a rail on study pages and under 1280 px, open elsewhere', async () => {
    const ctx = await context(browser, 'en', 'student');
    assert.equal(await widthOf(await visit(ctx, `/courses/${course.courseId}/practice`)), RAIL);
    const home = await visit(ctx, `/courses/${course.courseId}`);
    assert.equal(await widthOf(home), OPEN);
    await home.setViewportSize({ width: 1279, height: 900 });
    assert.equal(await widthOf(home), RAIL);
    // The width is CSS and changes at once; the button's state follows the browser's screen-size event a moment later.
    const announced = (expanded: boolean) => toggle(home).and(home.locator(`[aria-expanded="${expanded}"]`)).waitFor({ timeout: 5000 });
    await announced(false);
    await home.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await widthOf(home), OPEN);
    await announced(true);
    assert.equal((await ctx.cookies()).filter((cookie) => cookie.name === 'ap_sidebar').length, 0, 'nothing is stored before a choice');
    await ctx.close();
  });

  it('nothing moves sideways while a page loads, with and without a choice', async () => {
    for (const [choice, pathname, width] of [['rail', '', RAIL], ['open', '/practice', OPEN], [null, '/practice', RAIL], [null, '', OPEN]] as const) {
      const ctx = await context(browser, 'en', 'student');
      if (choice) await ctx.addCookies([{ name: 'ap_sidebar', value: choice, url: BASE }]);
      const page = await ctx.newPage();
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route('**/api/v1/me', async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`${BASE}/courses/${course.courseId}${pathname}`, { waitUntil: 'domcontentloaded' });
      await aside(page).and(page.locator('[data-sidebar="loading"]')).waitFor();
      const first = await mainBox(page);
      assert.equal(first.x, width, `${choice} ${pathname}: the sidebar's place is kept`);
      release();
      await toggle(page).waitFor();
      await settle(page);
      const last = await mainBox(page);
      assert.deepEqual([last.x, last.width], [first.x, first.width], `${choice} ${pathname}`);
      await ctx.close();
    }
  });

  it('works the same for staff and administrators, and leaves the phone menu as it was', async () => {
    const id = (await apiGet<{ items: Array<{ id: string }> }>('admin', '/courses?limit=1')).items[0]!.id;
    for (const [role, pathname, name] of [
      ['instructor', `/courses/${course.courseId}`, MESSAGES.en.nav.gradebook],
      ['reviewer', `/courses/${course.courseId}`, MESSAGES.en.nav.rubrics],
      ['ta', `/courses/${course.courseId}`, MESSAGES.en.nav.atRisk],
      ['admin', '/admin', MESSAGES.en.nav.users],
      ['admin', `/courses/${id}`, MESSAGES.en.nav.integrations],
    ] as const) {
      const ctx = await context(browser, 'en', role);
      const page = await visit(ctx, pathname);
      await toggle(page).click();
      assert.equal(await widthOf(page), RAIL, role);
      const link = aside(page).getByRole('link', { name, exact: true });
      await link.hover();
      assert.deepEqual(await aside(page).locator('[data-rail-tip]:visible').allInnerTexts(), [name]);
      const icons = await aside(page).locator('nav a svg').evaluateAll((all) => all.map((svg) => svg.innerHTML));
      if (pathname === '/admin') assert.equal(new Set(icons).size, icons.length, 'every administration icon is different');
      await ctx.close();
    }
    const phone = await context(browser, 'en', 'student', { width: 375 });
    await phone.addCookies([{ name: 'ap_sidebar', value: 'rail', url: BASE }]);
    const page = await phone.newPage();
    await page.goto(`${BASE}/courses/${course.courseId}`);
    await settle(page);
    assert.equal(await aside(page).isVisible(), false);
    await page.getByRole('button', { name: MESSAGES.en.common.openMenu }).click();
    const menu = page.locator('#mobile-navigation');
    assert.equal(await menu.getByRole('link', { name: MESSAGES.en.nav.grades }).innerText(), MESSAGES.en.nav.grades);
    assert.equal(await menu.locator('[data-rail-tip], [data-sidebar-toggle]').count(), 0);
    await phone.close();
  });
});
