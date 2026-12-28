/**
 * AP-QUIZ-02 import of quiz questions from Aiken text and CSV (PostgreSQL). Preview parses and reports every question
 * (with its correct answer) and every error (with its line) and changes nothing; apply is all-or-nothing and adds the
 * questions to the quiz's WORKING copy only, audited with counts. An approved, published quiz keeps showing students its
 * approved questions until it is approved again, and students never receive an answer key. The same people as for
 * adding a question may import (course editors and administrators); at most 200 questions and 1 MB per file. Skipped
 * unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectProblem, expectStatus, expectUnauthenticated, PEOPLE, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

type Preview = {
  mode: 'preview' | 'apply';
  format: 'aiken' | 'csv';
  questions: Array<{
    line: number;
    type: string | null;
    prompt: string;
    points: number;
    options: Array<{ letter: string; text: string; isCorrect: boolean }>;
    errors: Array<{ line: number; code: string; field?: string }>;
  }>;
  fileErrors: Array<{ line: number; code: string; field?: string }>;
  summary: { total: number; valid: number; withErrors: number };
  existingQuestions: number;
  questionLimit: number;
  applied: boolean;
};

const aiken = (n: number, prefix = 'Q') =>
  Array.from({ length: n }, (_, i) => `${prefix}${i + 1}: which option is right?\nA. Right ${i + 1}\nB. Wrong ${i + 1}\nANSWER: A`).join('\n\n');

describe('AP-QUIZ-02 question import from text (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids = {} as Record<'draft' | 'published' | 'authz', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const url = (quizId: string) => `${w.activityUrl('A', quizId)}/questions/import-text`;
  const importText = (who: Person | null, quizId: string, body: object, options: { csrf?: null } = {}) => w.call(who, 'POST', url(quizId), { payload: body, ...options });
  const preview = async (quizId: string, text: string, format: 'aiken' | 'csv' = 'aiken') =>
    expectStatus(await importText('instructor', quizId, { mode: 'preview', format, text }), 200) as Preview;
  const state = async (quizId: string) => ({
    questions: (await raw<{ n: number }>('SELECT count(*)::int AS n FROM quiz_questions WHERE activity_id = $1', [quizId]))[0]!.n,
    review: (await raw<{ review_status: string }>('SELECT review_status FROM activities WHERE id = $1', [quizId]))[0]!.review_status,
    audits: (await raw<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'quiz.questions_imported'", [quizId]))[0]!.n,
  });

  before(async () => {
    w = await createWorld({ contentReview: true });
    ids.draft = (await w.createActivity('A', { type: 'quiz', title: 'Importado', attemptLimit: 3 })).id;
    ids.published = (await w.quiz('A', 'Publicado', { approved: true })).id;
    ids.authz = (await w.createActivity('A', { type: 'quiz', title: 'Permisos', attemptLimit: 3 })).id;
  });

  after(async () => {
    await w?.close();
  });

  it('preview returns every question with its answer and every error with its line, and changes nothing', async () => {
    const before = await state(ids.draft);
    const text = `${aiken(2)}\n\nThird has no answer\nA. One\nB. Two\n\nIs this true?\nA. Verdadero\nB. Falso\nRESPUESTA: A`;
    const result = await preview(ids.draft, text);
    assert.equal(result.applied, false);
    assert.deepEqual(result.summary, { total: 4, valid: 3, withErrors: 1 });
    assert.deepEqual(
      result.questions.map((q) => [q.line, q.type, q.options.filter((o) => o.isCorrect).map((o) => o.letter), q.errors.map((e) => [e.line, e.code])]),
      [
        [1, 'single_choice', ['A'], []],
        [6, 'single_choice', ['A'], []],
        [11, 'single_choice', [], [[13, 'MISSING_ANSWER']]],
        [15, 'true_false', ['A'], []],
      ],
    );
    assert.deepEqual([result.existingQuestions, result.questionLimit], [0, 100]);
    assert.deepEqual(await state(ids.draft), before, 'nothing stored, nothing audited');
  });

  it('apply is all-or-nothing: any error refuses everything; a valid file adds every question in order', async () => {
    const before = await state(ids.draft);
    expectProblem(await importText('instructor', ids.draft, { mode: 'apply', format: 'aiken', text: `${aiken(2)}\n\nBroken\nA. One\nANSWER: A` }), 422, 'QUESTION_IMPORT_HAS_ERRORS');
    assert.deepEqual(await state(ids.draft), before);
    const csv = 'type;question;option_a;option_b;option_c;correct;points\nsingle_choice;¿Primera?;Sí;No;;A;2\nmultiple_choice;Elige dos;Uno;Dos;Tres;"A;C";\ntrue_false;La tercera es verdadera.;;;;verdadero;5';
    const applied = expectStatus(await importText('instructor', ids.draft, { mode: 'apply', format: 'csv', text: csv }), 200) as Preview;
    assert.deepEqual([applied.applied, applied.summary.valid], [true, 3]);
    const staff = await w.ok<{ items: Array<{ type: string; prompt: string; points: number; position: number; options: Array<{ text: string; isCorrect: boolean }> }> }>(
      'instructor',
      'GET',
      `${w.activityUrl('A', ids.draft)}/questions`,
      200,
    );
    assert.deepEqual(
      staff.items.map((q) => [q.position, q.type, q.prompt, q.points, q.options.filter((o) => o.isCorrect).map((o) => o.text)]),
      [
        [0, 'single_choice', '¿Primera?', 2, ['Sí']],
        [1, 'multiple_choice', 'Elige dos', 1, ['Uno', 'Tres']],
        [2, 'true_false', 'La tercera es verdadera.', 5, ['True']],
      ],
    );
    // Audited once, with counts only (no question text, no answers).
    const [audit] = await raw<{ actor_user_id: string; metadata: { before: unknown; after: Record<string, unknown> } }>(
      "SELECT actor_user_id, metadata FROM audit_log WHERE entity_id = $1 AND action = 'quiz.questions_imported' ORDER BY created_at DESC LIMIT 1",
      [ids.draft],
    );
    assert.deepEqual([audit!.actor_user_id, audit!.metadata.before], [w.userId('instructor'), null]);
    assert.deepEqual(audit!.metadata.after, { source: 'csv', questions: 3, singleChoice: 1, multipleChoice: 1, trueFalse: 1 });
    assert.ok(!JSON.stringify(audit!.metadata).includes('Primera'));
    // More questions than the quiz can hold (100) are refused as a whole.
    expectProblem(await importText('instructor', ids.draft, { mode: 'apply', format: 'aiken', text: aiken(98) }), 409, 'QUIZ_QUESTION_LIMIT');
    assert.equal((await state(ids.draft)).questions, 3);
  });

  it('apply runs in one transaction: a failure while storing leaves the quiz exactly as it was', async () => {
    await raw(`CREATE FUNCTION ap_test_fail_question() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.prompt = 'FAIL-MARKER' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`);
    await raw('CREATE TRIGGER ap_test_fail_question BEFORE INSERT ON quiz_questions FOR EACH ROW EXECUTE FUNCTION ap_test_fail_question()');
    try {
      const before = await state(ids.published);
      assert.equal(before.review, 'approved');
      const res = await importText('instructor', ids.published, { mode: 'apply', format: 'aiken', text: `${aiken(2)}\n\nFAIL-MARKER\nA. One\nB. Two\nANSWER: A` });
      assert.equal(res.statusCode, 500);
      assert.deepEqual(await state(ids.published), before, 'no question, still approved, nothing audited');
    } finally {
      await raw('DROP TRIGGER ap_test_fail_question ON quiz_questions');
      await raw('DROP FUNCTION ap_test_fail_question()');
    }
  });

  it('at most 200 questions and 1 MB per file; strict request fields', async () => {
    for (const mode of ['preview', 'apply'] as const) {
      expectProblem(await importText('instructor', ids.authz, { mode, format: 'aiken', text: aiken(201) }), 422, 'QUESTION_IMPORT_TOO_MANY');
    }
    assert.equal((await preview(ids.authz, aiken(200))).summary.total, 200);
    const big = `${'Long question text '.repeat(56_000)}\nA. Yes\nB. No\nANSWER: A`;
    assert.ok(Buffer.byteLength(big, 'utf8') > 1024 * 1024);
    expectProblem(await importText('instructor', ids.authz, { mode: 'preview', format: 'aiken', text: big }), 413, 'PAYLOAD_TOO_LARGE');
    for (const body of [{ mode: 'preview', format: 'gift', text: 'x' }, { mode: 'later', format: 'aiken', text: 'x' }, { mode: 'preview', format: 'aiken' }, { mode: 'preview', format: 'aiken', text: 'x', extra: 1 }]) {
      expectProblem(await importText('instructor', ids.authz, body), 400, 'VALIDATION_ERROR');
    }
    // A file-level problem is shown in the preview (there is no per-question feedback field) and refused on apply.
    const feedbackCsv = 'type,question,option_a,option_b,correct,feedback\nsingle_choice,Q,a,b,A,Bien';
    const shown = await preview(ids.authz, feedbackCsv, 'csv');
    assert.deepEqual([shown.fileErrors, shown.questions], [[{ line: 1, code: 'UNKNOWN_COLUMN', field: 'feedback' }], []]);
    expectProblem(await importText('instructor', ids.authz, { mode: 'apply', format: 'csv', text: feedbackCsv }), 422, 'QUESTION_IMPORT_HAS_ERRORS');
  });

  it('imported questions go to the working copy: students keep the approved questions until it is approved again, never with answer keys', async () => {
    const approvedPrompts = (await w.ok<{ items: Array<{ prompt: string }> }>('instructor', 'GET', `${w.activityUrl('A', ids.published)}/questions`, 200)).items.map((q) => q.prompt);
    assert.equal(approvedPrompts.length, 3);
    await importText('instructor', ids.published, { mode: 'apply', format: 'aiken', text: aiken(2, 'NEW-') }).then((res) => expectStatus(res, 200));
    assert.equal((await state(ids.published)).review, 'draft', 'an approved quiz becomes a draft revision');
    // The student still takes the approved version: the three approved questions, none of the new ones.
    const attempt = expectStatus(await w.call('student', 'POST', `${w.activityUrl('A', ids.published)}/attempts`), 201) as { questions: Array<{ prompt: string }> };
    assert.deepEqual(attempt.questions.map((q) => q.prompt).sort(), [...approvedPrompts].sort());
    const studentView = JSON.stringify(attempt) + (await w.call('student', 'GET', w.activityUrl('A', ids.published))).body;
    assert.ok(!studentView.includes('NEW-'), 'no unapproved question');
    assert.ok(!/isCorrect|correctAnswer|correctOptionIds/.test(studentView), 'no answer key');
    expectProblem(await w.call('student', 'GET', `${w.activityUrl('A', ids.published)}/questions`), 403, 'FORBIDDEN');
    // After approval, a new attempt has the imported questions too (still without answer keys).
    await w.approve('A', ids.published);
    const fresh = expectStatus(await w.call('classmate', 'POST', `${w.activityUrl('A', ids.published)}/attempts`), 201) as { questions: Array<{ prompt: string }> };
    assert.equal(fresh.questions.length, 5);
    assert.ok(fresh.questions.some((q) => q.prompt.startsWith('NEW-1')));
    assert.ok(!/isCorrect|correctAnswer|correctOptionIds/.test(JSON.stringify(fresh)));
    // Under review, nothing can be imported (as for any question change); a preview still can be shown.
    await w.ok('instructor', 'POST', `${w.activityUrl('A', ids.draft)}/submit`, 200);
    expectProblem(await importText('instructor', ids.draft, { mode: 'apply', format: 'aiken', text: aiken(1) }), 409, 'ACTIVITY_UNDER_REVIEW');
    await preview(ids.draft, aiken(1));
  });

  it('who may import: the same people as for adding a question; every other role, unenrolled and anonymous callers are refused', async () => {
    const outcome = (status: number) => (status >= 200 && status < 300 ? 'allowed' : status);
    const people = Object.keys(PEOPLE) as Person[];
    for (const who of people) {
      const add = await w.call(who, 'POST', `${w.activityUrl('A', ids.authz)}/questions`, { payload: { type: 'true_false', prompt: `Added by ${who}`, points: 1, correctAnswer: true } });
      const preview = await importText(who, ids.authz, { mode: 'preview', format: 'aiken', text: aiken(1) });
      const apply = await importText(who, ids.authz, { mode: 'apply', format: 'aiken', text: aiken(1, `${who}-`) });
      assert.equal(outcome(preview.statusCode), outcome(add.statusCode), `${who}: preview like adding a question`);
      assert.equal(outcome(apply.statusCode), outcome(add.statusCode), `${who}: apply like adding a question`);
      if (outcome(add.statusCode) !== 'allowed') assert.equal(apply.json().code, add.json().code, who);
    }
    // Course editors and administrators only: designer, instructor and the administrator; never a student.
    for (const who of ['admin', 'designer', 'instructor'] as const) expectStatus(await importText(who, ids.authz, { mode: 'preview', format: 'aiken', text: aiken(1) }), 200);
    for (const who of ['assistant', 'student', 'classmate'] as const) expectProblem(await importText(who, ids.authz, { mode: 'preview', format: 'aiken', text: aiken(1) }), 403, 'FORBIDDEN');
    for (const who of ['outsider', 'instructorB'] as const) expectProblem(await importText(who, ids.authz, { mode: 'preview', format: 'aiken', text: aiken(1) }), 404, 'NOT_FOUND');
    expectUnauthenticated(await importText(null, ids.authz, { mode: 'preview', format: 'aiken', text: aiken(1) }));
    expectProblem(await importText('instructor', ids.authz, { mode: 'apply', format: 'aiken', text: aiken(1) }, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    // Not a quiz, or another course's quiz: not found.
    const page = await w.page('A', 'Lectura', 'Texto.');
    expectProblem(await w.call('instructor', 'POST', `${w.activityUrl('A', page)}/questions/import-text`, { payload: { mode: 'preview', format: 'aiken', text: aiken(1) } }), 404, 'NOT_FOUND');
  });
});
