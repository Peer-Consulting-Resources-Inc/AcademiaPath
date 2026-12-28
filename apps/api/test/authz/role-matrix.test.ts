/**
 * AP-QA-07 (4): all five roles on every route that touches grades, submissions, attempts or unapproved content, plus
 * no session (401) and a signed-in user enrolled in no course (404). Each row states the exact status every caller
 * gets; denied callers go first, and allowed callers of a write act on a fresh resource so their success is real.
 * The expected statuses follow COURSE_ROLE_PERMISSIONS (src/auth/authorization.ts): `canInCourse` grants the
 * administrator override, `canAsCourseRole` (taking quizzes, submitting work, grading, releasing grades, reading
 * one's own grades and certificates) never does. Skipped unless TEST_DATABASE_URL is set.
 *
 * 403-vs-404 convention: a course the caller has no access to, and content a student may not see (drafts, content
 * under review, unapproved documents), is "not found" (404); an action the caller's role does not allow is 403.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { grades } from '../../src/db/schema/index.js';
import { testServerUrl } from '../helpers/database.js';
import { makePdf, multipartBody } from '../helpers/documents.js';
import { COOKIE, createWorld, expectProblem, expectStatus, IN_A, ROLES, type Method, type Person, type Role, type World } from '../helpers/authz.js';

type Caller = Role | 'none' | 'outsider';
type Req = { url: string; payload?: object; upload?: boolean };
type Row = { method: Method; route: string; expect: Record<Role, number>; request: (caller: Caller, allowed: boolean) => Promise<Req> | Req };

const CALLERS: readonly Caller[] = ['none', 'outsider', ...ROLES];
const person = (caller: Caller): Person | null => (caller === 'none' ? null : caller === 'outsider' ? 'outsider' : IN_A[caller]);
/** Expected statuses for administrator, design team, instructor, non-editing instructor, student. */
const roles = (administrator: number, design_team: number, instructor: number, non_editing_instructor: number, student: number): Record<Role, number> => ({
  administrator,
  design_team,
  instructor,
  non_editing_instructor,
  student,
});
const STUDENT_ONLY = (status: number) => roles(403, 403, 403, 403, status);

describe('AP-QA-07 role matrix: grades, submissions, attempts and unapproved content (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const A = () => `/courses/${w.courses.A.id}`;
  const act = (id: string) => w.activityUrl('A', id);
  const id = (key: string) => {
    const value = ids[key];
    assert.ok(value, `missing fixture ${key}`);
    return value;
  };

  /** A fresh unapproved lesson (a draft, or submitted for review). */
  const draftPage = async (submitted = false) => {
    const page = await w.page('A', 'Fresh draft lesson', 'A draft lesson that students must never see.');
    if (submitted) await w.ok('instructor', 'POST', `${act(page)}/submit`, 200);
    return page;
  };
  const freshQuestion = async () =>
    (await w.addQuestion('A', id('draftQuiz'), { type: 'true_false', prompt: 'A fresh question for the matrix.', points: 1, correctAnswer: true })).id;
  const pdf = () => ({ filename: 'reading.pdf', data: makePdf([['A reading for the role matrix.', 'It has a second line of text.']]) });

  before(async () => {
    w = await createWorld({ contentReview: true });
    // Content: an approved lesson, an unapproved draft lesson and an unapproved (never approved) document.
    ids.page = await w.page('A', 'Approved lesson', 'An approved lesson.', { approved: true });
    ids.draft = await draftPage();
    ids.doc = expectStatus(await w.upload('instructor', 'A', pdf(), 'Draft reading'), 201).activityId;
    // Quizzes: an approved quiz with the student's open attempt, one whose attempt is submitted and released (feedback),
    // one with an open attempt to submit, and a draft quiz whose questions change.
    const matrixQuiz = await w.quiz('A', 'Matrix quiz', { approved: true });
    ids.quiz = matrixQuiz.id;
    lists.answer = [matrixQuiz.questions[0]!.id, matrixQuiz.questions[0]!.options[0]!.id];
    ids.openAttempt = await w.startAttempt('student', 'A', id('quiz'));
    const feedbackQuiz = await w.quiz('A', 'Feedback quiz', { approved: true, settings: { showFeedback: true } });
    ids.feedbackQuiz = feedbackQuiz.id;
    ids.releasedAttempt = await w.startAttempt('student', 'A', feedbackQuiz.id);
    await w.submitAttempt('student', 'A', id('releasedAttempt'), [{ questionId: feedbackQuiz.questions[0]!.id, selectedOptionIds: [feedbackQuiz.questions[0]!.options[0]!.id] }]);
    await w.ok('instructor', 'POST', `${act(feedbackQuiz.id)}/grades/release`, 200);
    ids.submitQuiz = (await w.quiz('A', 'Submit quiz', { approved: true })).id;
    ids.submitAttempt = await w.startAttempt('student', 'A', id('submitQuiz'));
    ids.draftQuiz = (await w.quiz('A', 'Draft quiz')).id;
    // Assignments: the student's submission (graded during the matrix), one still to submit, and the classmate's graded
    // submission waiting for a course-level release.
    const essay = await w.assignment('A', 'Matrix essay');
    ids.essay = essay.id;
    lists.rubric = essay.rubric;
    ids.submission = (await w.ok<{ id: string }>('student', 'POST', `${act(essay.id)}/submissions`, 201, { payload: { body: 'My essay.' } })).id;
    ids.essay2 = (await w.assignment('A', 'Second essay')).id;
    const essay3 = await w.assignment('A', 'Third essay');
    ids.essay3 = essay3.id;
    const classmateWork = await w.ok<{ id: string }>('classmate', 'POST', `${act(essay3.id)}/submissions`, 201, { payload: { body: 'Classmate essay.' } });
    await w.ok('instructor', 'PUT', `${act(essay3.id)}/submissions/${classmateWork.id}/grade`, 200, {
      payload: { scores: essay3.rubric.map((criterionId) => ({ criterionId, points: 3 })) },
    });
  });

  after(async () => {
    await w?.close();
  });

  const scores = () => ({ scores: lists.rubric!.map((criterionId) => ({ criterionId, points: 4 })), feedback: 'Good work.' });
  const policyPayload = async () => {
    const current = await w.ok<{ version: number }>('admin', 'GET', `${A()}/grading-policy`, 200);
    return { expectedVersion: current.version, status: 'draft', categories: [] };
  };
  const releaseItem = async () => {
    const [grade] = await w.database.db
      .select({ revision: grades.revision })
      .from(grades)
      .where(and(eq(grades.activityId, id('essay3')), eq(grades.userId, w.userId('classmate'))));
    assert.ok(grade);
    return { items: [{ activityId: id('essay3'), userId: w.userId('classmate'), revision: grade.revision }] };
  };

  const ROWS: Row[] = [
    // ---- Unapproved content: lessons and their review ----
    { method: 'GET', route: '/courses/:id/sections/:sectionId/activities', expect: roles(200, 200, 200, 200, 200), request: () => ({ url: `${A()}/sections/${w.courses.A.sectionId}/activities` }) },
    { method: 'POST', route: '/courses/:id/sections/:sectionId/activities', expect: roles(201, 201, 201, 403, 403), request: () => ({ url: `${A()}/sections/${w.courses.A.sectionId}/activities`, payload: { type: 'page', title: 'New lesson', body: 'New body.' } }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId (unapproved draft)', expect: roles(200, 200, 200, 200, 404), request: () => ({ url: act(id('draft')) }) },
    { method: 'PUT', route: '/courses/:id/activities/:activityId', expect: roles(200, 200, 200, 403, 403), request: async (_c, allowed) => ({ url: act(allowed ? await draftPage() : id('draft')), payload: { title: 'Edited lesson', body: 'Edited body.' } }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/submit', expect: roles(200, 200, 200, 403, 403), request: async (_c, allowed) => ({ url: `${act(allowed ? await draftPage() : id('draft'))}/submit` }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/review', expect: roles(200, 200, 403, 403, 403), request: async () => ({ url: `${act(await draftPage(true))}/review`, payload: { decision: 'approve' } }) },
    // ---- Unapproved content: quiz questions and answer keys ----
    { method: 'GET', route: '/courses/:id/activities/:activityId/questions', expect: roles(200, 200, 200, 200, 403), request: () => ({ url: `${act(id('quiz'))}/questions` }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/questions', expect: roles(201, 201, 201, 403, 403), request: () => ({ url: `${act(id('draftQuiz'))}/questions`, payload: { type: 'true_false', prompt: 'Added in the matrix.', points: 1, correctAnswer: false } }) },
    { method: 'PUT', route: '/courses/:id/activities/:activityId/questions/:questionId', expect: roles(200, 200, 200, 403, 403), request: async () => ({ url: `${act(id('draftQuiz'))}/questions/${await freshQuestion()}`, payload: { type: 'true_false', prompt: 'Edited in the matrix.', points: 2, correctAnswer: false } }) },
    { method: 'DELETE', route: '/courses/:id/activities/:activityId/questions/:questionId', expect: roles(204, 204, 204, 403, 403), request: async () => ({ url: `${act(id('draftQuiz'))}/questions/${await freshQuestion()}` }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/questions/import', expect: roles(200, 200, 200, 403, 403), request: () => ({ url: `${act(id('draftQuiz'))}/questions/import`, payload: { sourceActivityId: id('quiz') } }) },
    // ---- Unapproved content: quality checks and exports (the export carries working copies and answer keys) ----
    { method: 'GET', route: '/courses/:id/quality', expect: roles(200, 200, 200, 403, 403), request: () => ({ url: `${A()}/quality` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/quality', expect: roles(200, 200, 200, 403, 403), request: () => ({ url: `${act(id('quiz'))}/quality` }) },
    { method: 'GET', route: '/courses/:id/export', expect: roles(200, 200, 200, 403, 403), request: () => ({ url: `${A()}/export` }) },
    { method: 'GET', route: '/courses/:id/export/archive', expect: roles(200, 200, 200, 403, 403), request: () => ({ url: `${A()}/export/archive` }) },
    // ---- Unapproved content: documents ----
    { method: 'POST', route: '/courses/:id/sections/:sectionId/documents', expect: roles(201, 201, 201, 403, 403), request: () => ({ url: `${A()}/sections/${w.courses.A.sectionId}/documents`, upload: true }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/document (unapproved)', expect: roles(200, 200, 200, 200, 404), request: () => ({ url: `${act(id('doc'))}/document` }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/document/summaries', expect: roles(201, 201, 201, 403, 403), request: () => ({ url: `${act(id('doc'))}/document/summaries` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/document/brief (unapproved)', expect: roles(200, 200, 200, 200, 404), request: () => ({ url: `${act(id('doc'))}/document/brief` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/document/file (unapproved)', expect: roles(200, 200, 200, 200, 404), request: () => ({ url: `${act(id('doc'))}/document/file` }) },
    // ---- Attempts (taking a quiz is the student's own; results are staff reports) ----
    { method: 'POST', route: '/courses/:id/activities/:activityId/attempts', expect: STUDENT_ONLY(200), request: () => ({ url: `${act(id('quiz'))}/attempts` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/attempts/mine', expect: STUDENT_ONLY(200), request: () => ({ url: `${act(id('quiz'))}/attempts/mine` }) },
    { method: 'GET', route: '/courses/:id/attempts/:attemptId', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/attempts/${id('openAttempt')}` }) },
    { method: 'GET', route: '/courses/:id/attempts/:attemptId/feedback', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/attempts/${id('releasedAttempt')}/feedback` }) },
    { method: 'PUT', route: '/courses/:id/attempts/:attemptId/answers', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/attempts/${id('openAttempt')}/answers`, payload: { answers: [{ questionId: lists.answer![0]!, selectedOptionIds: [lists.answer![1]!] }] } }) },
    { method: 'POST', route: '/courses/:id/attempts/:attemptId/submit', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/attempts/${id('submitAttempt')}/submit`, payload: {} }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/results', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${act(id('feedbackQuiz'))}/results` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/results/:attemptId', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${act(id('feedbackQuiz'))}/results/${id('releasedAttempt')}` }) },
    // ---- Submissions and grading ----
    { method: 'POST', route: '/courses/:id/activities/:activityId/submissions', expect: STUDENT_ONLY(201), request: () => ({ url: `${act(id('essay2'))}/submissions`, payload: { body: 'Submitted in the matrix.' } }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/submissions/mine', expect: STUDENT_ONLY(200), request: () => ({ url: `${act(id('essay'))}/submissions/mine` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/submissions', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${act(id('essay'))}/submissions` }) },
    { method: 'GET', route: '/courses/:id/activities/:activityId/submissions/:submissionId', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${act(id('essay'))}/submissions/${id('submission')}` }) },
    { method: 'PUT', route: '/courses/:id/activities/:activityId/submissions/:submissionId/grade', expect: roles(403, 403, 200, 200, 403), request: () => ({ url: `${act(id('essay'))}/submissions/${id('submission')}/grade`, payload: scores() }) },
    { method: 'POST', route: '/courses/:id/activities/:activityId/grades/release', expect: roles(403, 403, 200, 403, 403), request: () => ({ url: `${act(id('essay'))}/grades/release` }) },
    // ---- Gradebook and grading policy ----
    { method: 'GET', route: '/courses/:id/gradebook', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${A()}/gradebook` }) },
    { method: 'GET', route: '/courses/:id/grades/mine', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/grades/mine` }) },
    { method: 'GET', route: '/courses/:id/grading-policy', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${A()}/grading-policy` }) },
    { method: 'PUT', route: '/courses/:id/grading-policy', expect: roles(200, 403, 200, 403, 403), request: async () => ({ url: `${A()}/grading-policy`, payload: await policyPayload() }) },
    { method: 'GET', route: '/courses/:id/gradebook/students/:userId', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${A()}/gradebook/students/${w.userId('student')}` }) },
    { method: 'POST', route: '/courses/:id/grades/release', expect: roles(403, 403, 200, 403, 403), request: async () => ({ url: `${A()}/grades/release`, payload: await releaseItem() }) },
    { method: 'GET', route: '/courses/:id/gradebook/export.csv', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${A()}/gradebook/export.csv` }) },
    // ---- Certificate views built from released grades ----
    { method: 'GET', route: '/courses/:id/certificates/eligibility', expect: roles(200, 403, 200, 200, 403), request: () => ({ url: `${A()}/certificates/eligibility` }) },
    { method: 'GET', route: '/courses/:id/certificates/mine', expect: STUDENT_ONLY(200), request: () => ({ url: `${A()}/certificates/mine` }) },
  ];

  /** Sends one matrix request as `caller` (multipart uploads included). */
  const send = (caller: Caller, method: Method, req: Req) => {
    const who = person(caller);
    if (!req.upload) return w.call(who, method, req.url, req.payload ? { payload: req.payload } : {});
    const session = who ? w.sessionOf(who) : null;
    const { payload, contentType } = multipartBody([{ name: 'title', value: 'Matrix reading' }, { name: 'file', ...pdf() }]);
    return w.app.inject({
      method,
      url: `/api/v1${req.url}`,
      payload,
      cookies: session ? { [COOKIE]: session.token } : {},
      headers: { 'content-type': contentType, ...(session ? { 'x-csrf-token': session.csrfToken } : {}) },
    });
  };

  it('covers every route that touches grades, submissions, attempts or unapproved content, each once', () => {
    const keys = ROWS.map((row) => `${row.method} ${row.route.replace(/ \(.*\)$/, '')}`);
    assert.equal(new Set(keys).size, keys.length, 'no route appears twice');
    assert.equal(ROWS.length, 43);
  });

  for (const row of ROWS) {
    it(`${row.method} ${row.route}`, async () => {
      // Denied and anonymous callers first, so an allowed write never changes what a denied caller sees.
      const order = [...CALLERS].sort((a, b) => Number(a !== 'none' && a !== 'outsider' && row.expect[a] < 400) - Number(b !== 'none' && b !== 'outsider' && row.expect[b] < 400));
      for (const caller of order) {
        const expected = caller === 'none' ? 401 : caller === 'outsider' ? 404 : row.expect[caller];
        const allowed = expected < 400;
        const res = await send(caller, row.method, await row.request(caller, allowed));
        const label = `${row.method} ${row.route} as ${caller}`;
        if (allowed) assert.equal(res.statusCode, expected, `${label}: ${res.statusCode} ${res.body.slice(0, 300)}`);
        else {
          assert.equal(res.statusCode, expected, `${label}: ${res.statusCode} ${res.body.slice(0, 300)}`);
          expectProblem(res, expected, caller === 'none' ? 'UNAUTHENTICATED' : undefined);
        }
      }
    });
  }
});
