/**
 * AP-TUTOR-02 guided tutor over a whole approved document in the browser (run through e2e/run.sh against the production
 * build). A 190-page PDF (about 100,000 characters, in a course with no lessons) is uploaded and approved; in English and
 * in Spanish the student asks a question answered on page 150, sees the quoted answer with a page-150 citation, and the
 * citation opens the document at that page. Synthetic data only: an isolated ZZ- course whose enrollments are made
 * inactive at the end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { makePdf } from '../apps/api/test/helpers/documents.ts';
import { API, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, session, settle, withContentReview, type Locale } from './support.ts';

const TAG = Date.now().toString(36).toUpperCase();
const TITLE = `Operations manual ${TAG}`;
const THEMES = ['sprint cadence and backlog refinement', 'stakeholder interviews and journey mapping', 'release calendars and deployment windows', 'capacity planning for support rotations', 'onboarding checklists for new analysts'];
const page = (n: number) => [
  `Unit ${n} covers ${THEMES[n % THEMES.length]} for the operations team.`,
  `The team reads the notes for unit ${n} before the weekly meeting and writes down two questions about the topic.`,
  'Each practice in this unit is described with its purpose, its inputs and the people who take part in it.',
  `The facilitator keeps the discussion short and records the agreements in the shared notebook for unit ${n}.`,
];
const ANSWER = 'The escalation matrix assigns each incident a severity level between one and four and names the duty manager who decides.';
const PAGES = Array.from({ length: 190 }, (_, i) => (i + 1 === 150 ? [...page(150).slice(0, 2), ANSWER, ...page(150).slice(2)] : page(i + 1)));
const QUESTION: Record<Locale, string> = { en: 'What does the escalation matrix assign?', es: '¿Qué asigna la escalation matrix?' };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let documentId = '';

async function upload(fileName: string, data: Buffer, title: string): Promise<string> {
  const { cookies, csrfToken } = await session('instructor');
  const form = new FormData();
  form.append('title', title);
  form.append('file', new Blob([new Uint8Array(data)]), fileName);
  const res = await fetch(`${API}/courses/${course.courseId}/sections/${course.sectionId}/documents`, {
    method: 'POST',
    headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken },
    body: form,
  });
  if (res.status !== 201) throw new Error(`upload ${fileName}: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { activityId: string }).activityId;
}

withContentReview();
before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-TUT-${TAG}`, `Tutor documents ${TAG}`, [
    ['instructor', 'instructor'],
    ['reviewer', 'design_team'],
    ['student', 'student'],
  ]);
  documentId = await upload('operations-manual.pdf', makePdf(PAGES), TITLE);
  await apiWrite('instructor', 'POST', `/courses/${course.courseId}/activities/${documentId}/submit`);
  await apiWrite('reviewer', 'POST', `/courses/${course.courseId}/activities/${documentId}/review`, { decision: 'approve' });
});
after(async () => {
  await browser?.close();
  await course?.cleanup();
});

describe('guided tutor over a whole approved document (AP-TUTOR-02)', () => {
  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: a question answered on page 150 of a 190-page manual is quoted with a page citation that opens that page`, async () => {
      const t = MESSAGES[locale].tutor;
      const pageLabel = MESSAGES[locale].documents.segmentLabel.page('150');
      const tab: Page = await (await context(browser, locale, 'student')).newPage();
      await tab.goto(`${BASE}/courses/${course.courseId}/tutor`);
      await settle(tab);
      await tab.locator('[role="log"] article').first().waitFor({ timeout: 15_000 });
      await tab.getByLabel(t.question).fill(QUESTION[locale]);
      await tab.getByRole('button', { name: t.ask, exact: true }).click();
      const answer = tab.locator('[role="log"] article').nth(1);
      await answer.locator('blockquote', { hasText: 'escalation matrix assigns' }).waitFor({ timeout: 15_000 });
      assert.equal(await answer.getByText(t.notFound, { exact: true }).count(), 0, 'found in the course material');
      // The citation names the document and the page, and links to that page of the document.
      const citation = answer.getByRole('link', { name: `${TITLE} · ${pageLabel}` });
      await citation.waitFor();
      assert.equal(await citation.getAttribute('href'), `/courses/${course.courseId}/activities/${documentId}#segment-149`);
      assert.deepEqual(await leaks(tab, locale), []);
      await citation.click();
      await tab.waitForURL(new RegExp(`/activities/${documentId}#segment-149$`));
      // AP-STUDY-07A: students get the document's file (its study pack is not approved yet), never its extracted text.
      await tab.getByTestId('document-file').waitFor({ timeout: 15_000 });
      await tab.getByTestId('study-pack-coming-soon').waitFor();
      assert.equal(await tab.locator('#segment-149').count(), 0);
      await tab.context().close();
      // Staff following the same link find page 150 in the source text of the study pack panel.
      const staff: Page = await (await context(browser, locale, 'instructor')).newPage();
      await staff.goto(`${BASE}/courses/${course.courseId}/activities/${documentId}#segment-149`);
      const target = staff.locator('#segment-149');
      await target.waitFor({ timeout: 15_000 });
      await staff.waitForFunction(() => document.activeElement?.id === 'segment-149', undefined, { timeout: 15_000 });
      assert.ok((await target.innerText()).includes('escalation matrix assigns'), 'the source text opens at page 150');
      await staff.context().close();
    });
  }
});
