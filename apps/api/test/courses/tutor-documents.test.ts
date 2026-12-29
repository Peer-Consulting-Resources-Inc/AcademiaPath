/**
 * AP-TUTOR-02: the guided tutor searches and uses WHOLE approved documents (PostgreSQL). A course with no lessons and a
 * 190-page synthetic manual (about 100,000 characters, like the CertiProf manual of the demo): a typed question answered
 * on page 150 is found by every typed path (guided "ask", the message endpoint and practice by topic) with a page-150
 * citation; focused actions on the manual draw passages from the whole document, not only its first 20,000 characters;
 * drafts, returned and replaced versions are never searched; hidden content only for staff; the source language is
 * detected per passage. Deterministic, no model, no network. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectStatus, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { makePdf } from '../helpers/documents.js';

type Location = { segmentIndex: number; kind: string; label: string };
type Reference = { ref: number; activityId: string; title: string; type: string; sourceLanguage: string | null; matchesRequestedLanguage: boolean; location?: Location };
type Block = { kind: string; text: string | null; items: string[]; ref: number | null; sourceLanguage: string | null };
type Guide = { grounding: string; blocks: Block[]; references: Reference[]; focus: { activityId: string } | null; practice: { questionId: string; options: Array<{ id: string }> } | null };
type Citation = { ref: number; activityId: string; title: string; excerpt: string; sourceLanguage: string; location?: Location };

const THEMES = [
  'sprint cadence and backlog refinement',
  'stakeholder interviews and journey mapping',
  'release calendars and deployment windows',
  'capacity planning for support rotations',
  'onboarding checklists for new analysts',
  'workshop facilitation and timeboxing',
  'dashboard hygiene and metric definitions',
  'vendor reviews and contract renewals',
  'knowledge articles and search tagging',
  'retrospective formats and team agreements',
];
/** About 520 characters of ordinary English per page, unique per page (Unit N), with no search term of the tests. */
const fillerPage = (n: number) => [
  `Unit ${n} covers ${THEMES[n % THEMES.length]} for the operations team.`,
  `The team reads the notes for unit ${n} before the weekly meeting and writes down two questions about the topic.`,
  `Each practice in this unit is described with its purpose, its inputs and the people who take part in it.`,
  `The facilitator keeps the discussion short and records the agreements in the shared notebook for unit ${n}.`,
  `At the end of the unit the team compares the notes with the previous unit and plans the next steps.`,
];
const ANSWER_150 = 'The escalation matrix assigns each incident a severity level between one and four and names the duty manager who decides.';
const PAGES = Array.from({ length: 190 }, (_, i) => (i + 1 === 150 ? [...fillerPage(150).slice(0, 2), ANSWER_150, ...fillerPage(150).slice(2)] : fillerPage(i + 1)));
const unitOf = (text: string) => Number(/Unit (\d+)/i.exec(text)?.[1] ?? /unit (\d+)/.exec(text)?.[1] ?? NaN);
/** Characters before page `n` (1-based) in the extracted text (pages joined like the extraction keeps them). */
const offsetOfPage = (n: number) => PAGES.slice(0, n - 1).reduce((total, lines) => total + lines.join('\n').length + 2, 0);
const FIRST_PAGE_BEYOND_20K = PAGES.findIndex((_, i) => offsetOfPage(i + 1) > 20_000) + 1;

/** English pages first, Spanish pages after the first 4,000 characters (per-passage language). */
const SPANISH_ANSWER = 'La matriz de priorización ordena las solicitudes según su urgencia y su impacto en el servicio de la universidad.';
const MIXED_PAGES = [
  ...Array.from({ length: 12 }, (_, i) => fillerPage(i + 1)),
  ...Array.from({ length: 6 }, (_, i) =>
    i === 3
      ? ['Capítulo de priorización para el equipo de soporte.', SPANISH_ANSWER, 'El equipo revisa la matriz cada semana y registra los cambios en el cuaderno compartido.']
      : [`Capítulo ${i + 1} sobre los acuerdos del equipo.`, 'El equipo lee las notas antes de la reunión semanal y escribe dos preguntas sobre el tema.', 'Cada práctica se describe con su propósito, sus entradas y las personas que participan.'],
  ),
];

describe('AP-TUTOR-02 guided tutor over whole approved documents (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids = {} as Record<'manual' | 'mixed' | 'draft' | 'returned' | 'replaced' | 'hidden' | 'lessonB', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const upload = async (who: Person, course: 'A' | 'B', fileName: string, pages: string[][], title: string) => {
    const res = await w.upload(who, course, { filename: fileName, data: makePdf(pages) }, title);
    return (expectStatus(res, 201) as { activityId: string }).activityId;
  };
  const guide = (who: Person, body: object, course: 'A' | 'B' = 'A') => w.ok<Guide>(who, 'POST', `/courses/${w.courses[course].id}/tutor/guide`, 200, { payload: { language: 'en', ...body } });
  const ask = (who: Person, question: string, language = 'en', course: 'A' | 'B' = 'A') => guide(who, { action: 'ask', question, language }, course);
  const quotesOf = (response: Guide) => response.blocks.filter((block) => block.kind === 'quote');
  const pageRef = (response: Guide, label: string) => response.references.find((reference) => reference.location?.label === label);
  const found = (response: Guide, text: string) => quotesOf(response).some((block) => block.text?.includes(text));

  before(async () => {
    w = await createWorld({ contentReview: true });
    ids.manual = await upload('instructor', 'A', 'operations-manual.pdf', PAGES, 'Operations manual');
    await w.approve('A', ids.manual);
    ids.mixed = await upload('instructor', 'A', 'manual-bilingue.pdf', MIXED_PAGES, 'Manual bilingüe');
    await w.approve('A', ids.mixed);
    // Never searched: a draft, a returned document, and (below) the earlier version of a replaced one.
    ids.draft = await upload('instructor', 'A', 'draft.pdf', [['The quarantine protocol isolates affected laptops for forty eight hours before any repair.']], 'Draft notes');
    ids.returned = await upload('instructor', 'A', 'returned.pdf', [['The rollback runbook restores the previous release within thirty minutes of the alert.']], 'Returned notes');
    await w.ok('instructor', 'POST', `${w.activityUrl('A', ids.returned)}/submit`, 200);
    await w.ok('designer', 'POST', `${w.activityUrl('A', ids.returned)}/review`, 200, { payload: { decision: 'return', comment: 'Add the owner.' } });
    ids.replaced = await upload('instructor', 'A', 'policy-v1.pdf', [['The archival policy keeps tickets for seven years in the cold storage tier.']], 'Archival policy');
    await w.approve('A', ids.replaced);
    // Hidden from students, readable by staff (as for lessons).
    ids.hidden = await upload('instructor', 'A', 'facilitator.pdf', [['The facilitator briefing explains the hidden scoring rubric for the capstone workshop.']], 'Facilitator briefing');
    await w.approve('A', ids.hidden);
    await raw('UPDATE activities SET is_visible = false WHERE id = $1', [ids.hidden]);
    // Course B: a lesson only (lessons behave as before).
    ids.lessonB = await w.page('B', 'Change enablement', 'Change enablement maximizes the number of successful service and product changes.\n\nEach change is assessed for risk by a change authority.', { approved: true });
  });

  after(async () => {
    await w?.close();
  });

  it('a course with only documents: a question answered on page 150 of a 190-page manual is found, with a page-150 citation', async () => {
    assert.ok(offsetOfPage(150) > 70_000, 'page 150 is far beyond the first 20,000 characters');
    for (const language of ['en', 'es']) {
      const response = await ask('student', 'What does the escalation matrix assign?', language);
      assert.equal(response.grounding, 'grounded', language);
      assert.ok(found(response, 'escalation matrix assigns'), `${language}: the answer is quoted`);
      const reference = pageRef(response, 'Page 150');
      assert.ok(reference, `${language}: a page-150 reference`);
      assert.deepEqual([reference.activityId, reference.title, reference.type, reference.location], [ids.manual, 'Operations manual', 'file', { segmentIndex: 149, kind: 'page', label: 'Page 150' }]);
      const quote = quotesOf(response).find((block) => block.text?.includes('escalation matrix assigns'))!;
      assert.equal(quote.ref, reference.ref, 'the quote cites page 150');
      assert.equal(quote.sourceLanguage, 'en');
      assert.equal(reference.matchesRequestedLanguage, language === 'en');
    }
    // The message endpoint and practice by topic search the documents too.
    const message = await w.ok<{ grounding: string; citations: Citation[] }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/messages`, 200, { payload: { question: 'What does the escalation matrix assign?', language: 'en' } });
    assert.equal(message.grounding, 'grounded');
    assert.deepEqual([message.citations[0]!.activityId, message.citations[0]!.title, message.citations[0]!.location], [ids.manual, 'Operations manual', { segmentIndex: 149, kind: 'page', label: 'Page 150' }]);
    assert.ok(message.citations[0]!.excerpt.includes('escalation matrix assigns'));
    const practice = await w.ok<{ grounding: string; prompts: Array<{ citation: Citation }> }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/practice`, 200, { payload: { topic: 'escalation matrix severity', language: 'en' } });
    assert.equal(practice.grounding, 'grounded');
    assert.ok(practice.prompts.every((prompt) => prompt.citation.activityId === ids.manual && prompt.citation.location?.label === 'Page 150'));
  });

  it('focused Explain and Summarize on the long manual use passages from the whole document, not only its first 20,000 characters', async () => {
    assert.ok(FIRST_PAGE_BEYOND_20K > 30 && FIRST_PAGE_BEYOND_20K < 50, String(FIRST_PAGE_BEYOND_20K));
    const summary = await guide('student', { action: 'summarize', activityId: ids.manual });
    const items = summary.blocks.filter((block) => block.kind === 'list').flatMap((block) => block.items);
    assert.ok(items.length > 0 && items.length <= 6, 'the summary keeps its size limit');
    const units = items.map(unitOf).filter(Number.isFinite);
    assert.ok(units.some((unit) => unit >= FIRST_PAGE_BEYOND_20K), `summary units ${units.join(', ')}`);
    assert.ok(Math.max(...units) > 150, 'the summary reaches the end of the manual');
    // Explain, variant after variant, walks through passages spread over the whole manual (each quote one passage).
    const explained: number[] = [];
    for (let variant = 0; variant < 8; variant += 1) {
      const response = await guide('student', { action: 'explain', activityId: ids.manual, variant });
      const quotes = quotesOf(response);
      assert.equal(quotes.length, 1, 'one passage per explanation');
      explained.push(unitOf(quotes[0]!.text!));
      const reference = response.references.find((item) => item.ref === quotes[0]!.ref)!;
      assert.match(reference.location?.label ?? '', /^Page \d+$/, 'each quote cites its page');
    }
    assert.ok(explained.some((unit) => unit >= FIRST_PAGE_BEYOND_20K), `explained units ${explained.join(', ')}`);
    // "Explain" with a topic quotes the most relevant page, wherever it is.
    const topical = await ask('student', 'Explain the escalation matrix');
    assert.ok(found(topical, 'escalation matrix assigns') && pageRef(topical, 'Page 150'));
    // Practice questions built from the manual can be answered (the same passages are rebuilt for the check).
    const practice = await guide('student', { action: 'practice', activityId: ids.manual });
    assert.ok(practice.practice, 'a practice question');
    const check = await w.ok<{ status: string }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/practice/check`, 200, {
      payload: { questionId: practice.practice!.questionId, optionId: practice.practice!.options[0]!.id, language: 'en' },
    });
    assert.notEqual(check.status, 'unavailable');
  });

  it('only approved versions are searched: never a draft, a returned document or the earlier version of a replaced one', async () => {
    for (const who of ['student', 'instructor'] as const) {
      assert.ok(!found(await ask(who, 'What does the quarantine protocol isolate?'), 'quarantine protocol'), `${who}: draft`);
      assert.ok(!found(await ask(who, 'What does the rollback runbook restore?'), 'rollback runbook'), `${who}: returned`);
    }
    assert.ok(found(await ask('student', 'What does the archival policy keep?'), 'archival policy keeps'), 'the approved version is found');
    // A new version of the document is approved (a new immutable document row; the approved version points at it).
    const [v2] = await raw<{ id: string }>(
      `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, extraction_detail, segments, character_count, truncated, malware_scan_status, malware_scanner, uploaded_by_user_id)
       SELECT activity_id, gen_random_uuid(), 'policy-v2.pdf', format, byte_size, sha256, extraction_status, extraction_detail,
              '[{"index":0,"kind":"page","label":"Page 1","text":"The retention schedule keeps tickets for ten years in the archive vault."}]'::jsonb, 74, false, malware_scan_status, malware_scanner, uploaded_by_user_id
       FROM course_documents WHERE activity_id = $1 RETURNING id`,
      [ids.replaced],
    );
    await raw(`UPDATE activities SET config = jsonb_set(config, '{documentId}', to_jsonb($2::text)), approved_config = jsonb_set(approved_config, '{documentId}', to_jsonb($2::text)) WHERE id = $1`, [ids.replaced, v2!.id]);
    assert.ok(!found(await ask('student', 'What does the archival policy keep?'), 'archival policy keeps'), 'the replaced version is gone');
    assert.ok(found(await ask('student', 'What does the retention schedule keep?'), 'retention schedule keeps'), 'the new approved version is found');
    // A newer working copy that is not approved yet is not searched either.
    const [v3] = await raw<{ id: string }>(
      `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, extraction_detail, segments, character_count, truncated, malware_scan_status, malware_scanner, uploaded_by_user_id)
       SELECT activity_id, gen_random_uuid(), 'policy-v3.pdf', format, byte_size, sha256, extraction_status, extraction_detail,
              '[{"index":0,"kind":"page","label":"Page 1","text":"The deletion register lists every ticket removed after the retention period."}]'::jsonb, 76, false, malware_scan_status, malware_scanner, uploaded_by_user_id
       FROM course_documents WHERE id = $1 RETURNING id`,
      [v2!.id],
    );
    await raw(`UPDATE activities SET config = jsonb_set(config, '{documentId}', to_jsonb($2::text)) WHERE id = $1`, [ids.replaced, v3!.id]);
    assert.ok(!found(await ask('instructor', 'What does the deletion register list?'), 'deletion register lists'), 'a working copy is never searched');
    assert.ok(found(await ask('student', 'What does the retention schedule keep?'), 'retention schedule keeps'), 'the approved version still is');
    // The search table only ever holds approved documents.
    const indexed = await raw<{ document_id: string }>('SELECT DISTINCT document_id FROM document_search_pages WHERE activity_id = ANY($1::uuid[])', [[ids.draft, ids.returned, ids.replaced]]);
    assert.deepEqual(indexed.map((row) => row.document_id), [v2!.id]);
  });

  it('hidden content: students never find it, teaching staff do (as for lessons); other courses never see it', async () => {
    assert.ok(!found(await ask('student', 'What does the facilitator briefing explain?'), 'facilitator briefing explains'), 'student');
    assert.ok(found(await ask('instructor', 'What does the facilitator briefing explain?'), 'facilitator briefing explains'), 'instructor');
    const message = await w.ok<{ citations: Citation[] }>('student', 'POST', `/courses/${w.courses.A.id}/tutor/messages`, 200, { payload: { question: 'What does the facilitator briefing explain?', language: 'en' } });
    assert.ok(!message.citations.some((citation) => citation.activityId === ids.hidden));
    assert.ok(!found(await ask('studentB', 'What does the escalation matrix assign?', 'en', 'B'), 'escalation matrix'), 'course B');
  });

  it('the source language is detected per passage, not from the first 4,000 characters', async () => {
    const response = await ask('student', '¿Qué es la matriz de priorización?', 'es');
    const quote = quotesOf(response).find((block) => block.text?.includes('matriz de priorización ordena'));
    assert.ok(quote, 'the Spanish page is found');
    assert.equal(quote.sourceLanguage, 'es');
    const reference = response.references.find((item) => item.ref === quote.ref)!;
    assert.deepEqual([reference.activityId, reference.sourceLanguage, reference.matchesRequestedLanguage, reference.location?.label], [ids.mixed, 'es', true, 'Page 16']);
  });

  it('lessons work as before: no page location, the lesson cited once', async () => {
    const response = await ask('studentB', 'What does change enablement maximize?', 'en', 'B');
    assert.equal(response.grounding, 'grounded');
    assert.deepEqual(response.references.map((reference) => [reference.activityId, reference.type, 'location' in reference]), [[ids.lessonB, 'page', false]]);
    const message = await w.ok<{ citations: Citation[] }>('studentB', 'POST', `/courses/${w.courses.B.id}/tutor/messages`, 200, { payload: { question: 'What does change enablement maximize?', language: 'en' } });
    assert.deepEqual(message.citations.map((citation) => [citation.activityId, 'location' in citation]), [[ids.lessonB, false]]);
  });

  it('AP-REBUILD-01 C1: a header that repeats with the page number is neither quoted nor a match', async () => {
    const running = 'Introduction to Harbour Lights';
    const pages = [
      [`${running} 1`, 'A lantern gallery is the walkway around the lamp where keepers clean the outer glass.'],
      [`${running} 2`, 'A sounding weight measures the depth of the channel before a vessel enters the harbour.'],
      [`${running} 3`, 'A signal mast carries the flags that announce the state of the tide to every vessel.'],
    ];
    const short = await upload('instructorB', 'B', 'harbour-lights.pdf', pages, 'Harbour lights');
    await w.approve('B', short);
    const answers = [
      await ask('studentB', 'What does the sounding weight measure?', 'en', 'B'),
      await guide('studentB', { action: 'summarize', activityId: short }, 'B'),
      await guide('studentB', { action: 'explain', activityId: short }, 'B'),
      await w.ok<{ citations: Citation[] }>('studentB', 'POST', `/courses/${w.courses.B.id}/tutor/messages`, 200, { payload: { question: 'What does the sounding weight measure?', language: 'en' } }),
    ];
    assert.ok(found(answers[0] as Guide, 'A sounding weight measures the depth'));
    for (const answer of answers) {
      assert.match(JSON.stringify(answer), /lantern gallery|sounding weight/);
      assert.doesNotMatch(JSON.stringify(answer), /Introduction to Harbour/);
    }
    const header = await ask('studentB', 'What is the introduction to harbour lights?', 'en', 'B');
    assert.doesNotMatch(JSON.stringify(header.blocks), /Introduction to Harbour/);
  });
});
