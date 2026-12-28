/**
 * AP-TUTOR-02 performance budget (PostgreSQL): a course with 20 approved documents of 200 pages each (4,000 pages, about
 * 6 million characters) answers a typed question in under 500 ms through the guided tutor and the message endpoint,
 * the answer being on page 180 of the 17th document. The documents are cloned in SQL from one uploaded and approved
 * document (the approval trigger indexes each one). Measured times are reported as test diagnostics. Skipped unless
 * TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectStatus, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { makePdf } from '../helpers/documents.js';

const DOCUMENTS = 20;
const PAGES = 200;
const BUDGET_MS = 500;
const WORDS = 'planning review backlog cadence release window capacity rotation onboarding checklist workshop timebox dashboard metric vendor contract article tagging retrospective agreement'.split(' ');
/** About 1,500 characters of English per page, different on every page and document. */
const page = (doc: number, n: number) =>
  Array.from({ length: 10 }, (_, s) => `Document ${doc} page ${n} sentence ${s} explains the ${WORDS[(doc + n + s) % WORDS.length]} and the ${WORDS[(doc * 7 + n * 3 + s) % WORDS.length]} for the support team with care.`).join(' ');
const ANSWER = 'The continuity ledger records every outage window together with the recovery owner and the final verdict.';

describe('AP-TUTOR-02 typed questions over 20 documents of 200 pages (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let target = '';
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];

  before(async () => {
    w = await createWorld({ contentReview: true });
    const res = await w.upload('instructor', 'A', { filename: 'template.pdf', data: makePdf([['A short template document for the performance test.']]) }, 'Template');
    const template = (expectStatus(res, 201) as { activityId: string }).activityId;
    await w.approve('A', template);
    for (let doc = 1; doc <= DOCUMENTS; doc += 1) {
      const segments = Array.from({ length: PAGES }, (_, i) => ({ index: i, kind: 'page', label: `Page ${i + 1}`, text: doc === 17 && i === 179 ? `${page(doc, i + 1)} ${ANSWER}` : page(doc, i + 1) }));
      const [activity] = await raw<{ id: string }>(
        `INSERT INTO activities (section_id, type, title, position, is_visible, config, review_status, approved_title, approved_config, approved_at, approved_by_user_id, submitted_at, reviewed_at)
         SELECT section_id, type, $2, position + $3, true, config, 'approved', $2, approved_config, now(), approved_by_user_id, now(), now() FROM activities WHERE id = $1 RETURNING id`,
        [template, `Manual ${doc}`, doc],
      );
      const [document] = await raw<{ id: string }>(
        `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, extraction_detail, segments, character_count, truncated, malware_scan_status, malware_scanner, uploaded_by_user_id)
         SELECT $1, gen_random_uuid(), $3, format, byte_size, sha256, extraction_status, extraction_detail, $2::jsonb, $4, false, malware_scan_status, malware_scanner, uploaded_by_user_id
         FROM course_documents WHERE activity_id = $5 RETURNING id`,
        [activity!.id, JSON.stringify(segments), `manual-${doc}.pdf`, segments.reduce((n, s) => n + s.text.length, 0), template],
      );
      // Approving the cloned document (the approved version now points at it) indexes its pages.
      await raw(`UPDATE activities SET config = jsonb_set(config, '{documentId}', to_jsonb($2::text)), approved_config = jsonb_set(approved_config, '{documentId}', to_jsonb($2::text)) WHERE id = $1`, [activity!.id, document!.id]);
      if (doc === 17) target = activity!.id;
    }
    await raw('ANALYZE document_search_pages');
    const n = (await raw<{ n: number }>('SELECT count(*)::int AS n FROM document_search_pages p JOIN activities a ON a.id = p.activity_id WHERE a.title LIKE $1', ['Manual %']))[0]!.n;
    assert.equal(n, DOCUMENTS * PAGES);
  });

  after(async () => {
    await w?.close();
  });

  const timed = async <T>(run: () => Promise<T>) => {
    await run(); // warm up (first request of a kind)
    const start = performance.now();
    const value = await run();
    return { value, ms: performance.now() - start };
  };

  it(`a typed question to the guided tutor is answered from page 180 of the 17th document in under ${BUDGET_MS} ms`, async (t) => {
    const { value, ms } = await timed(() =>
      w.ok<{ grounding: string; references: Array<{ activityId: string; location?: { label: string } }> }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/guide`, 200, {
        payload: { action: 'ask', language: 'en', question: 'What does the continuity ledger record?' },
      }),
    );
    assert.equal(value.grounding, 'grounded');
    assert.ok(value.references.some((reference) => reference.activityId === target && reference.location?.label === 'Page 180'));
    t.diagnostic(`guided ask over ${DOCUMENTS} x ${PAGES} pages: ${ms.toFixed(1)} ms`);
    assert.ok(ms < BUDGET_MS, `${ms} ms`);
  });

  it(`the message endpoint answers the same question in under ${BUDGET_MS} ms`, async (t) => {
    const { value, ms } = await timed(() =>
      w.ok<{ citations: Array<{ activityId: string; location?: { label: string } }> }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/messages`, 200, {
        payload: { question: 'What does the continuity ledger record?', language: 'en' },
      }),
    );
    assert.equal(value.citations[0]?.activityId, target);
    assert.equal(value.citations[0]?.location?.label, 'Page 180');
    t.diagnostic(`message over ${DOCUMENTS} x ${PAGES} pages: ${ms.toFixed(1)} ms`);
    assert.ok(ms < BUDGET_MS, `${ms} ms`);
  });

  it(`opening the tutor and a focused summary of a 200-page document stay under ${BUDGET_MS} ms`, async (t) => {
    const start = await timed(() => w.ok('student', 'POST', `/courses/${w.courses.A.id}/tutor/guide`, 200, { payload: { action: 'start', language: 'en' } }));
    const summary = await timed(() => w.ok('student', 'POST', `/courses/${w.courses.A.id}/tutor/guide`, 200, { payload: { action: 'summarize', language: 'en', activityId: target } }));
    t.diagnostic(`start: ${start.ms.toFixed(1)} ms; summarize one document: ${summary.ms.toFixed(1)} ms`);
    assert.ok(start.ms < BUDGET_MS && summary.ms < BUDGET_MS, `${start.ms} ms, ${summary.ms} ms`);
  });
});
