/**
 * AP-CONTENT-01 rich-text lessons in the browser (run through e2e/run.sh against the production build): an instructor
 * formats a lesson with the toolbar and the keyboard, checks the preview (unsafe links are refused before saving), the
 * design team approves it, and the student sees the formatted lesson in English and in Spanish. Raw HTML and a
 * javascript: link written straight into the stored lesson stay inert; a plain lesson renders exactly as before; switching
 * a plain lesson to Markdown opens the preview. The course is isolated (isolatedCourse) and its enrollments are made
 * inactive at the end. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { applyMarkdown, changedRange, MARKDOWN_ACTIONS } from '../apps/web/src/components/content/markdownEditing.ts';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Value streams ${TAG}`;
const PLAIN_TITLE = `Plain notes ${TAG}`;
const PLAIN_BODY = `Line one\n# not a heading\n**not bold** and <b>not html</b>\n- not a list ${TAG}`;
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
const ids: Record<'lesson' | 'plain', string> = { lesson: '', plain: '' };

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const lessonPath = (id: string) => `/courses/${course.courseId}/activities/${id}`;

/** Runs SQL on the run's disposable database (to plant content the API would refuse). */
async function sql(query: string, params: unknown[]) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(query, params);
  } finally {
    await client.end();
  }
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-MD-${TAG}`, `Rich lessons course ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('rich-text lessons (AP-CONTENT-01)', () => {
  it('the toolbar inserts Markdown at the cursor or around the selection', () => {
    const text = MESSAGES.en.content.form.insert;
    assert.deepEqual(applyMarkdown('bold', 'make this strong', 10, 16, text), { value: 'make this **strong**', selectionStart: 12, selectionEnd: 18 });
    assert.deepEqual(applyMarkdown('italic', '', 0, 0, text), { value: '*italic text*', selectionStart: 1, selectionEnd: 12 });
    assert.deepEqual(applyMarkdown('link', 'see docs', 4, 8, text), { value: 'see [docs](https://)', selectionStart: 11, selectionEnd: 19 });
    assert.deepEqual(applyMarkdown('h2', 'Intro\n', 6, 6, text), { value: 'Intro\n## Heading', selectionStart: 9, selectionEnd: 16 });
    assert.equal(applyMarkdown('ol', 'a\nb', 0, 3, text).value, '1. a\n2. b');
    assert.equal(applyMarkdown('ul', '1. a', 0, 4, text).value, '- a', 'replaces an existing list mark');
    assert.equal(applyMarkdown('quote', 'wise words', 0, 0, text).value, '> wise words');
    assert.equal(applyMarkdown('code', 'x\ny', 0, 3, text).value, '```\nx\ny\n```\n');
    assert.equal(applyMarkdown('table', 'Intro', 5, 5, text).value, 'Intro\n\n| Column 1 | Column 2 |\n| --- | --- |\n| Text | Text |\n');
  });

  it('every toolbar change is one replacement of the changed range, which the editor sends to the browser (AP-FIX-01)', () => {
    const text = MESSAGES.en.content.form.insert;
    for (const value of ['', 'Service value', 'line one\nline two\n', '## Heading\n\n- item']) {
      for (const action of MARKDOWN_ACTIONS) {
        for (const [from, to] of [[0, 0], [0, value.length], [Math.min(3, value.length), value.length]] as const) {
          const after = applyMarkdown(action, value, from, to, text).value;
          const { start, end, text: inserted } = changedRange(value, after);
          assert.equal(value.slice(0, start) + inserted + value.slice(end), after, `${action} on ${JSON.stringify(value)} [${from}, ${to}]`);
        }
      }
    }
    assert.deepEqual(changedRange('Service value', 'Service **value**'), { start: 8, end: 13, text: '**value**' });
    assert.deepEqual(changedRange('### x', '## x'), { start: 2, end: 3, text: '' }, 'a pure deletion');
  });

  it('EN: the instructor formats a lesson with the toolbar and the keyboard, previews it, and unsafe links are refused', async () => {
    const t = MESSAGES.en;
    const f = t.content.form;
    const page = await open('instructor', 'en', `/courses/${course.courseId}`);
    const unit = page.locator(`#section-${course.sectionId}`);
    await unit.getByRole('button', { name: t.content.section.addContent }).click();
    const prefix = `#new-${course.sectionId}`;
    await page.locator(`${prefix}-title`).fill(TITLE);
    assert.equal(await page.getByRole('radio', { name: f.formatMarkdown }).isChecked(), true, 'new lessons start as formatted text');
    const body = page.locator(`${prefix}-body`);
    const toolbar = page.getByRole('toolbar', { name: f.toolbar });
    // Heading from the toolbar (keyboard: Enter on the focused button), then typed over the selected placeholder.
    await body.focus();
    await toolbar.getByRole('button', { name: f.tools.h2, exact: true }).press('Enter');
    await page.keyboard.type('Value streams');
    await body.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Teams create ');
    await page.keyboard.press('Control+B');
    await page.keyboard.type('value');
    await page.keyboard.press('End');
    await page.keyboard.type(' together. Read ');
    await page.keyboard.press('Control+K');
    await page.keyboard.type('https://example.edu/streams');
    await page.keyboard.press('End');
    await page.keyboard.type('.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    // Arrow keys move along the toolbar (one Tab stop).
    await toolbar.getByRole('button', { name: f.tools.h2, exact: true }).focus();
    for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tool')), 'ul');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Plan');
    await body.press('End');
    await page.keyboard.type('\n- Improve\n\n<script>alert(1)</script> stays text.\n\n');
    await toolbar.getByRole('button', { name: f.tools.table, exact: true }).click();
    const value = await body.inputValue();
    assert.match(value, /^## Value streams\n\nTeams create \*\*value\*\* together\. Read \[link text\]\(https:\/\/example\.edu\/streams\)\.\n\n- Plan\n- Improve/);
    assert.match(value, /\| Column 1 \| Column 2 \|\n\| --- \| --- \|\n\| Text \| Text \|/);

    // Preview with the keyboard: arrows move between the tabs.
    await page.getByRole('tab', { name: f.write }).focus();
    await page.keyboard.press('ArrowRight');
    const preview = page.locator('[data-lesson-preview]');
    assert.equal(await page.getByRole('tab', { name: f.preview }).getAttribute('aria-selected'), 'true');
    await preview.getByRole('heading', { level: 2, name: 'Value streams' }).waitFor();
    assert.equal(await preview.locator('strong').innerText(), 'value');
    const link = preview.getByRole('link', { name: /link text/ });
    assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('target'), await link.getAttribute('rel')], ['https://example.edu/streams', '_blank', 'noopener noreferrer']);
    assert.ok(await preview.getByText('<script>alert(1)</script> stays text.').isVisible(), 'raw HTML is shown as text');
    assert.equal(await preview.locator('script').count(), 0);
    assert.equal(await preview.locator('table th').count(), 2);

    // A javascript: link is refused before saving, next to the text.
    await page.getByRole('tab', { name: f.write }).click();
    await body.press('Control+End');
    await page.keyboard.type('\n\n[bad](javascript:alert(1))');
    await page.getByRole('button', { name: t.content.section.saveDraft }).click();
    await page.getByText(f.markdownUnsafe).waitFor();
    await body.fill(value);
    await page.getByRole('button', { name: t.content.section.saveDraft }).click();
    await unit.getByRole('link', { name: TITLE }).waitFor();
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();

    const lessons = await apiGet<{ items: Array<{ id: string; title: string; content: { body: string; format: string } }> }>('instructor', `/courses/${course.courseId}/sections/${course.sectionId}/activities?limit=100`);
    const created = lessons.items.find((a) => a.title === TITLE)!;
    assert.deepEqual([created.content.format, created.content.body], ['markdown', value]);
    ids.lesson = created.id;
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${ids.lesson}/submit`, {});
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${ids.lesson}/review`, { decision: 'approve' });
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: the student sees the formatted lesson`, async () => {
      const page = await open('student', locale, lessonPath(ids.lesson));
      const content = page.locator('[data-lesson-format="markdown"]');
      await content.getByRole('heading', { level: 2, name: 'Value streams' }).waitFor();
      assert.equal(await content.locator('strong').innerText(), 'value');
      const link = content.getByRole('link', { name: /link text/ });
      assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('target'), await link.getAttribute('rel')], ['https://example.edu/streams', '_blank', 'noopener noreferrer']);
      assert.ok((await link.innerText()).includes(MESSAGES[locale].content.view.newTab) || (await link.textContent())!.includes(MESSAGES[locale].content.view.newTab));
      assert.deepEqual(await content.locator('ul > li').allInnerTexts(), ['Plan', 'Improve']);
      assert.ok(await content.getByRole('region', { name: MESSAGES[locale].content.view.table }).isVisible(), 'tables scroll sideways on small screens');
      assert.ok(await content.getByText('<script>alert(1)</script> stays text.').isVisible());
      assert.equal(await page.locator('main script').count(), 0);
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }

  it('content the API would refuse stays inert if it is ever stored: javascript: links, images and event handlers', async () => {
    const planted = '[evil](javascript:alert(1)) and [data](data:text/html;base64,PHNjcmlwdD4=)\n\n![x](https://example.edu/track.png)\n\n<img src=x onerror="alert(2)">';
    await sql(`UPDATE activities SET approved_config = jsonb_build_object('body', $2::text, 'format', 'markdown', 'plainText', 'planted') WHERE id = $1`, [ids.lesson, planted]);
    const page = await open('student', 'en', lessonPath(ids.lesson));
    let dialogs = 0;
    page.on('dialog', (dialog) => {
      dialogs += 1;
      void dialog.dismiss();
    });
    const content = page.locator('[data-lesson-format="markdown"]');
    await content.getByText('evil').waitFor();
    assert.equal(await content.locator('a').count(), 0, 'no link with a refused scheme');
    assert.equal(await content.locator('img').count(), 0, 'no image is loaded');
    assert.equal(await page.locator('main [onerror]').count(), 0);
    assert.ok(await content.getByText('<img src=x onerror="alert(2)">').isVisible(), 'raw HTML is shown as text');
    await page.waitForTimeout(300);
    assert.equal(dialogs, 0);
    await page.context().close();
  });

  it('a plain lesson renders exactly as before, and switching it to Markdown opens the preview', async () => {
    ids.plain = (await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/sections/${course.sectionId}/activities`, { type: 'page', title: PLAIN_TITLE, body: PLAIN_BODY })).id;
    await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${ids.plain}/submit`, {});
    await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${ids.plain}/review`, { decision: 'approve' });
    const student = await open('student', 'en', lessonPath(ids.plain));
    const text = student.locator('main div.whitespace-pre-wrap').filter({ hasText: 'Line one' });
    assert.equal(await text.innerText(), PLAIN_BODY, 'the body as written, line breaks kept');
    assert.equal(await text.locator('*').count(), 0, 'no element inside: nothing is interpreted');
    assert.equal(await student.locator('[data-lesson-format="markdown"]').count(), 0);
    await student.context().close();

    const f = MESSAGES.en.content.form;
    const staff = await open('instructor', 'en', lessonPath(ids.plain));
    await staff.getByRole('button', { name: MESSAGES.en.content.review.edit, exact: true }).click();
    assert.equal(await staff.getByRole('radio', { name: f.formatPlain }).isChecked(), true, 'an existing plain lesson stays plain');
    await staff.getByRole('radio', { name: f.formatMarkdown }).check();
    await staff.getByText(f.switchedToMarkdown).waitFor();
    assert.equal(await staff.getByRole('tab', { name: f.preview }).getAttribute('aria-selected'), 'true');
    await staff.locator('[data-lesson-preview]').getByRole('heading', { level: 2, name: 'not a heading' }).waitFor();
    await staff.context().close();
  });

  it('EN: toolbar and shortcut changes are undone with Ctrl+Z and redone with Ctrl+Shift+Z or Ctrl+Y (AP-FIX-01)', async () => {
    const t = MESSAGES.en;
    const f = t.content.form;
    const page = await open('instructor', 'en', `/courses/${course.courseId}`);
    await page.locator(`#section-${course.sectionId}`).getByRole('button', { name: t.content.section.addContent }).click();
    const body = page.locator(`#new-${course.sectionId}-body`);
    const toolbar = page.getByRole('toolbar', { name: f.toolbar });
    const select = (start: number, end: number) => body.evaluate((element, range) => (element as HTMLTextAreaElement).setSelectionRange(range[0]!, range[1]!), [start, end]);
    await body.focus();
    await page.keyboard.type('Service value');
    // Bold from the toolbar around "value", then Ctrl+Z: the previous text returns.
    await select(8, 13);
    await toolbar.getByRole('button', { name: f.tools.bold, exact: true }).click();
    assert.equal(await body.inputValue(), 'Service **value**');
    await body.press('Control+Z');
    assert.equal(await body.inputValue(), 'Service value', 'Ctrl+Z undoes the toolbar change');
    await body.press('Control+Shift+Z');
    assert.equal(await body.inputValue(), 'Service **value**', 'Ctrl+Shift+Z redoes it');
    await body.press('Control+Z');
    await body.press('Control+Y');
    assert.equal(await body.inputValue(), 'Service **value**', 'Ctrl+Y redoes it too');
    // The shortcuts (Ctrl+I, Ctrl+K) and a line mark from the toolbar are undone one step at a time.
    await select(0, 7);
    await body.press('Control+I');
    assert.equal(await body.inputValue(), '*Service* **value**');
    await body.press('Control+K');
    assert.equal(await body.inputValue(), '*[Service](https://)* **value**');
    await body.press('Control+Z');
    assert.equal(await body.inputValue(), '*Service* **value**', 'Ctrl+Z undoes Ctrl+K');
    await body.press('Control+Z');
    assert.equal(await body.inputValue(), 'Service **value**', 'Ctrl+Z undoes Ctrl+I');
    await toolbar.getByRole('button', { name: f.tools.h2, exact: true }).click();
    assert.equal(await body.inputValue(), '## Service **value**');
    await body.press('Control+Z');
    assert.equal(await body.inputValue(), 'Service **value**', 'Ctrl+Z undoes a line mark');
    // The form follows the restored text, not only the text box: the preview shows it.
    await page.getByRole('tab', { name: f.preview }).click();
    const preview = page.locator('[data-lesson-preview]');
    await preview.locator('strong', { hasText: 'value' }).waitFor();
    assert.equal(await preview.locator('h2, em, a').count(), 0);
    // Without the native editing command (an older browser) the toolbar still changes the text.
    await page.getByRole('tab', { name: f.write }).click();
    await page.evaluate(() => {
      document.execCommand = () => false;
    });
    await select(0, 7);
    await toolbar.getByRole('button', { name: f.tools.italic, exact: true }).click();
    assert.equal(await body.inputValue(), '*Service* **value**');
    await page.getByRole('tab', { name: f.preview }).click();
    await preview.locator('em', { hasText: 'Service' }).waitFor();
    await page.context().close();
  });
});
