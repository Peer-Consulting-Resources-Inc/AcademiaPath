/**
 * AP-QA-07 (3): answer keys and unapproved content never reach students. Approved content is edited afterwards (a
 * hidden draft revision), and other content is still a draft or under review; every student-facing quiz, attempt and
 * lesson payload (and the progress, calendar, tutor and notification views built from them) must carry only the
 * approved version, and never an answer key — before release not even a score or correctness. After release the
 * feedback shows correctness per question but still never which option is correct. Staff see the working copy (positive
 * control: the markers really exist). Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, expectStatus, type World } from '../helpers/authz.js';

/** Text that only exists in content no student may see. */
const UNAPPROVED = /UNAPPROVED|NEVER-APPROVED|UNDER-REVIEW/;
/** Fields that carry an answer key (correct options or answers). */
const ANSWER_KEY = /isCorrect|correctAnswer|correctOption/;
/** Values that reveal results before release (a null `score` or `passed` placeholder reveals nothing). */
const RESULT = /"score":\s*[0-9]|"passed":\s*(true|false)|awardedPoints|isCorrect/;

describe('AP-QA-07 answer keys and unapproved content in student payloads (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  let quiz: Awaited<ReturnType<World['quiz']>>;
  const A = () => `/courses/${w.courses.A.id}`;
  const sectionA = () => w.courses.A.sectionId;

  /** A student-facing response: successful, no unapproved text, no answer key. */
  const clean = (res: LightMyRequestResponse, label: string, status = 200, key = ANSWER_KEY) => {
    const body = expectStatus(res, status);
    assert.doesNotMatch(res.body, UNAPPROVED, `${label} contains unapproved content`);
    assert.doesNotMatch(res.body, key, `${label} contains an answer key`);
    return body;
  };
  const get = (url: string) => w.call('student', 'GET', url);

  before(async () => {
    w = await createWorld();
    // An approved quiz with feedback, then edited: a new question, a changed prompt and a new title (hidden draft revision).
    quiz = await w.quiz('A', 'Approved quiz', { approved: true, settings: { showFeedback: true } });
    await w.addQuestion('A', quiz.id, { type: 'true_false', prompt: 'UNAPPROVED-QUESTION-MARKER is true.', points: 5, correctAnswer: true });
    await w.ok('instructor', 'PUT', `${w.activityUrl('A', quiz.id)}/questions/${quiz.questions[0]!.id}`, 200, {
      payload: { type: 'single_choice', prompt: 'UNAPPROVED-EDIT-MARKER?', points: 2, options: [{ text: 'UNAPPROVED-OPTION-MARKER', isCorrect: true }, { text: 'Other', isCorrect: false }] },
    });
    await w.ok('instructor', 'PUT', w.activityUrl('A', quiz.id), 200, { payload: { title: 'UNAPPROVED-QUIZ-TITLE-MARKER', attemptLimit: 3, showFeedback: true } });
    // An approved lesson, then edited.
    ids.page = await w.page('A', 'Approved lesson', 'The approved body of this lesson explains service value.', { approved: true });
    await w.ok('instructor', 'PUT', w.activityUrl('A', ids.page), 200, { payload: { title: 'UNAPPROVED-PAGE-TITLE-MARKER', body: 'UNAPPROVED-PAGE-BODY-MARKER' } });
    // A lesson that was never approved, and one waiting for review.
    ids.draft = await w.page('A', 'NEVER-APPROVED-TITLE-MARKER', 'NEVER-APPROVED-BODY-MARKER');
    ids.review = await w.page('A', 'UNDER-REVIEW-TITLE-MARKER', 'UNDER-REVIEW-BODY-MARKER');
    await w.ok('instructor', 'POST', `${w.activityUrl('A', ids.review)}/submit`, 200);
    // An approved assignment, then edited.
    const assignment = await w.assignment('A', 'Approved essay');
    ids.assignment = assignment.id;
    await w.ok('instructor', 'PUT', w.activityUrl('A', ids.assignment), 200, {
      payload: {
        title: 'UNAPPROVED-ASSIGNMENT-TITLE-MARKER',
        instructions: 'UNAPPROVED-ASSIGNMENT-INSTRUCTIONS-MARKER',
        dueAt: new Date(w.app.now().getTime() + 14 * 86_400_000).toISOString(),
        rubric: [{ title: 'UNAPPROVED-CRITERION-MARKER', maxPoints: 10 }],
      },
    });
  });

  after(async () => {
    await w?.close();
  });

  it('positive control: staff see the working copies, so the markers really exist', async () => {
    const staffQuiz = await w.call('instructor', 'GET', w.activityUrl('A', quiz.id));
    assert.match(staffQuiz.body, /UNAPPROVED-QUIZ-TITLE-MARKER/);
    assert.match((await w.call('instructor', 'GET', `${w.activityUrl('A', quiz.id)}/questions`)).body, /UNAPPROVED-QUESTION-MARKER/);
    assert.match((await w.call('instructor', 'GET', w.activityUrl('A', ids.page!))).body, /UNAPPROVED-PAGE-BODY-MARKER/);
    assert.match((await w.call('instructor', 'GET', `${A()}/sections/${sectionA()}/activities`)).body, /NEVER-APPROVED-TITLE-MARKER/);
  });

  it('the activity list and the approved lesson, quiz and assignment show only their approved versions', async () => {
    const list = clean(await get(`${A()}/sections/${sectionA()}/activities`), 'activity list');
    assert.deepEqual(list.items.map((item: { title: string }) => item.title).sort(), ['Approved essay', 'Approved lesson', 'Approved quiz']);
    const lesson = clean(await get(w.activityUrl('A', ids.page!)), 'lesson');
    assert.deepEqual([lesson.title, lesson.content.body], ['Approved lesson', 'The approved body of this lesson explains service value.']);
    const quizView = clean(await get(w.activityUrl('A', quiz.id)), 'quiz');
    assert.deepEqual([quizView.title, quizView.content.questionCount, quizView.content.totalPoints], ['Approved quiz', 3, 6]);
    assert.ok(!('questions' in quizView.content), 'the quiz view lists no questions');
    assert.doesNotMatch((await get(w.activityUrl('A', quiz.id))).body, RESULT);
    const essay = clean(await get(w.activityUrl('A', ids.assignment!)), 'assignment');
    assert.equal(essay.title, 'Approved essay');
  });

  it('draft lessons and lessons under review are not found (404), and their questions are staff-only (403)', async () => {
    for (const id of [ids.draft!, ids.review!]) {
      const res = await get(w.activityUrl('A', id));
      expectProblem(res, 404, 'NOT_FOUND');
      assert.doesNotMatch(res.body, UNAPPROVED);
    }
    const questions = await get(`${w.activityUrl('A', quiz.id)}/questions`);
    expectProblem(questions, 403, 'FORBIDDEN');
    assert.doesNotMatch(questions.body, UNAPPROVED);
    assert.doesNotMatch(questions.body, ANSWER_KEY);
  });

  it('an attempt carries only approved questions and no answer key or result, from start to submission', async () => {
    const started = await w.call('student', 'POST', `${w.activityUrl('A', quiz.id)}/attempts`);
    const attempt = clean(started, 'started attempt', 201);
    assert.doesNotMatch(started.body, RESULT);
    ids.attempt = attempt.id;
    assert.deepEqual(attempt.questions.map((q: { prompt: string }) => q.prompt).sort(), quiz.questions.map((q) => q.prompt).sort());
    for (const question of attempt.questions as Array<{ options: Array<Record<string, unknown>> }>) {
      for (const option of question.options) assert.deepEqual(Object.keys(option).sort(), ['id', 'text']);
    }
    const reopened = await get(`${A()}/attempts/${ids.attempt}`);
    clean(reopened, 'reopened attempt');
    assert.doesNotMatch(reopened.body, RESULT);
    // Answer the first question wrongly and the others correctly.
    const [first, ...rest] = quiz.questions;
    const answers = [
      { questionId: first!.id, selectedOptionIds: [first!.options.find((o) => !o.isCorrect)!.id] },
      ...rest.map((q) => ({ questionId: q.id, selectedOptionIds: q.options.filter((o) => o.isCorrect).map((o) => o.id) })),
    ];
    const saved = await w.call('student', 'PUT', `${A()}/attempts/${ids.attempt}/answers`, { payload: { answers } });
    clean(saved, 'saved answers');
    assert.doesNotMatch(saved.body, RESULT);
    expectProblem(await get(`${A()}/attempts/${ids.attempt}/feedback`), 403, 'FEEDBACK_NOT_AVAILABLE');
    const submitted = await w.call('student', 'POST', `${A()}/attempts/${ids.attempt}/submit`, { payload: { answers } });
    clean(submitted, 'submitted attempt');
    assert.doesNotMatch(submitted.body, RESULT);
    const mine = await get(`${w.activityUrl('A', quiz.id)}/attempts/mine`);
    clean(mine, 'attempts/mine');
    assert.doesNotMatch(mine.body, RESULT);
  });

  it('before release: no feedback, and the grade, progress and calendar views show nothing unapproved', async () => {
    expectProblem(await get(`${A()}/attempts/${ids.attempt}/feedback`), 403, 'FEEDBACK_NOT_AVAILABLE');
    const grades = await get(`${A()}/grades/mine`);
    clean(grades, 'grades/mine before release');
    assert.doesNotMatch(grades.body, /awardedPoints|isCorrect/);
    for (const url of [`${A()}/progress`, `${A()}/sections/${sectionA()}/progress`, '/me/progress', `${A()}/calendar`, '/me/calendar']) clean(await get(url), url);
  });

  it('the guided tutor quotes only the approved lesson', async () => {
    const guide = await w.call('student', 'POST', `${A()}/tutor/guide`, { payload: { action: 'explain', activityId: ids.page, language: 'en' } });
    clean(guide, 'tutor guide');
  });

  it('after release: feedback shows correctness per question, never the correct options, and no unapproved content', async () => {
    await w.ok('instructor', 'POST', `${w.activityUrl('A', quiz.id)}/grades/release`, 200);
    const res = await get(`${A()}/attempts/${ids.attempt}/feedback`);
    const feedback = expectStatus(res, 200);
    assert.doesNotMatch(res.body, UNAPPROVED);
    assert.doesNotMatch(res.body, /correctAnswer|correctOption/);
    assert.deepEqual([feedback.score, feedback.maxScore], [4, 6]);
    const wrong = feedback.questions.find((q: { questionId: string }) => q.questionId === quiz.questions[0]!.id);
    assert.equal(wrong.isCorrect, false);
    for (const question of feedback.questions as Array<{ options: Array<Record<string, unknown>> }>) {
      for (const option of question.options) assert.deepEqual(Object.keys(option).sort(), ['id', 'text'], 'options never say which one is correct');
    }
    clean(await get(`${A()}/grades/mine`), 'grades/mine after release', 200, /correctAnswer|correctOption/);
  });

  it("the grade notification names the activity by its approved title, never the unapproved working title", async () => {
    const res = await get('/me/notifications');
    const list = expectStatus(res, 200);
    const grade = list.items.find((item: { type: string }) => item.type === 'grade_released');
    assert.ok(grade, 'the student was notified of the released grade');
    assert.doesNotMatch(res.body, UNAPPROVED, 'the notification leaks the unapproved working title');
    assert.equal(grade.data.activityTitle, 'Approved quiz');
  });

  it('no grade, and so no grade notification, can exist for an activity without an approved title', async () => {
    const { pool } = w.database;
    const count = async (sql: string, params: unknown[]) => Number((await pool.query<{ n: string }>(sql, params)).rows[0]!.n);
    const draftQuiz = await w.quiz('A', 'NEVER-APPROVED quiz for grades');
    const draftEssay = await w.createActivity('A', {
      type: 'assignment',
      title: 'NEVER-APPROVED essay for grades',
      instructions: 'Never approved.',
      dueAt: new Date(w.app.now().getTime() + 7 * 86_400_000).toISOString(),
      rubric: [{ title: 'Content', maxPoints: 5 }],
    });
    const drafts = [draftQuiz.id, draftEssay.id];
    assert.equal(await count('SELECT count(*) AS n FROM activities WHERE id = ANY($1::uuid[]) AND approved_title IS NULL', [drafts]), 2);
    const notifications = await count('SELECT count(*) AS n FROM notifications', []);
    // Every grade comes from a quiz attempt or an assignment submission, and neither can be created without an approved version.
    expectProblem(await w.call('student', 'POST', `${w.activityUrl('A', draftQuiz.id)}/attempts`), 404, 'NOT_FOUND');
    expectProblem(await w.call('student', 'POST', `${w.activityUrl('A', draftEssay.id)}/submissions`, { payload: { body: 'My work.' } }), 404, 'NOT_FOUND');
    // Releasing such an activity, per activity or per course, releases nothing.
    for (const activityId of drafts) {
      assert.deepEqual(expectStatus(await w.call('instructor', 'POST', `${w.activityUrl('A', activityId)}/grades/release`), 200), { activityId, releasedCount: 0, releasedAt: null });
    }
    const release = expectStatus(
      await w.call('instructor', 'POST', `${A()}/grades/release`, { payload: { items: drafts.map((activityId) => ({ activityId, userId: w.userId('student'), revision: 1 })) } }),
      200,
    );
    assert.deepEqual([release.releasedCount, release.results.map((item: { outcome: string }) => item.outcome)], [0, ['not_graded', 'not_graded']]);
    assert.equal(await count('SELECT count(*) AS n FROM grades WHERE activity_id = ANY($1::uuid[])', [drafts]), 0);
    assert.equal(await count('SELECT count(*) AS n FROM notifications', []), notifications);
    // The database refuses to clear the approved title of an approved activity that already has grades.
    assert.ok((await count('SELECT count(*) AS n FROM grades WHERE activity_id = $1', [quiz.id])) > 0);
    await assert.rejects(pool.query('UPDATE activities SET approved_title = NULL WHERE id = $1', [quiz.id]), (error: { code?: string; constraint?: string }) => {
      assert.deepEqual([error.code, error.constraint], ['23514', 'activities_approved_version_check']);
      return true;
    });
  });
});
