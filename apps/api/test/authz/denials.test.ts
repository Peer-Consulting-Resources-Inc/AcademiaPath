/**
 * AP-QA-07 (1): denial coverage for the seven write routes that had none. For each route: no session (401), every
 * role that must be denied, a signed-in user enrolled in no course and a student of another course, and a role that
 * is allowed in course A acting on a course B resource. Denied requests must change nothing; a positive control shows
 * the allowed roles still succeed. Skipped unless TEST_DATABASE_URL is set. Synthetic users; random password per run.
 *
 * 403-vs-404 convention (the API's own, asserted here): a resource the caller may not see at all is "not found"
 * (404): another course, another student's record, a scheduled announcement for someone who cannot read it, a
 * conversation the caller is not part of. A resource the caller can see but may not change is 403.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { conversations, quizAttemptAnswers } from '../../src/db/schema/index.js';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, expectStatus, expectUnauthenticated, type Person, type World } from '../helpers/authz.js';

const LESSON_A = [
  'Incident management restores normal service operation as quickly as possible after an unplanned interruption.',
  'Problem management identifies the underlying causes of incidents and manages them until they are resolved.',
].join('\n\n');
const LESSON_A2 = 'Change enablement maximises the number of successful service changes by assessing risks before they happen.';
const LESSON_B = 'Supervised learning trains a model on labelled examples so that it can predict the labels of new inputs.';
const LESSON_B2 = 'Unsupervised learning finds structure in unlabelled data without being told what the right answer is.';

describe('AP-QA-07 denial coverage for seven write routes (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const A = () => `/courses/${w.courses.A.id}`;
  const B = () => `/courses/${w.courses.B.id}`;

  before(async () => {
    w = await createWorld();
  });

  after(async () => {
    await w?.close();
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('PUT and DELETE /courses/:id/activities/:activityId/questions/:questionId', () => {
    let quizA: Awaited<ReturnType<World['quiz']>>;
    let quizA2: Awaited<ReturnType<World['quiz']>>;
    let quizB: Awaited<ReturnType<World['quiz']>>;
    const question = (quizId: string, questionId: string, course = A()) => `${course}/activities/${quizId}/questions/${questionId}`;
    const edit = { type: 'true_false', prompt: 'Changed by an unauthorized caller.', points: 1, correctAnswer: false };
    const prompts = async (course: 'A' | 'B', quizId: string) =>
      (await w.ok<{ items: Array<{ id: string; prompt: string }> }>(course === 'A' ? 'instructor' : 'instructorB', 'GET', `${w.activityUrl(course, quizId)}/questions`, 200)).items;

    before(async () => {
      // Course A: a draft quiz (questions can change) and an approved one (students can see it). Course B: its own quiz.
      quizA = await w.quiz('A', 'Draft quiz A');
      quizA2 = await w.quiz('A', 'Approved quiz A', { approved: true });
      quizB = await w.quiz('B', 'Quiz B');
    });

    it('no session: 401 for both methods', async () => {
      const url = question(quizA.id, quizA.questions[0]!.id);
      expectUnauthenticated(await w.call(null, 'PUT', url, { payload: edit }));
      expectUnauthenticated(await w.call(null, 'DELETE', url));
    });

    it('roles without content.edit (non-editing instructor, student) get 403, on draft and approved quizzes', async () => {
      for (const who of ['assistant', 'student', 'classmate'] as const) {
        for (const quiz of [quizA, quizA2]) {
          const url = question(quiz.id, quiz.questions[0]!.id);
          expectProblem(await w.call(who, 'PUT', url, { payload: edit }), 403, 'FORBIDDEN');
          expectProblem(await w.call(who, 'DELETE', url), 403, 'FORBIDDEN');
        }
      }
    });

    it('signed-in users without access to the course (no enrollment, or another course) get 404', async () => {
      for (const who of ['outsider', 'studentB', 'instructorB', 'designerB'] as const) {
        const url = question(quizA.id, quizA.questions[0]!.id);
        expectProblem(await w.call(who, 'PUT', url, { payload: edit }), 404, 'NOT_FOUND');
        expectProblem(await w.call(who, 'DELETE', url), 404, 'NOT_FOUND');
      }
    });

    it("course A's content authors cannot touch course B's questions, whichever course id they put in the URL (404)", async () => {
      for (const who of ['instructor', 'designer'] as const) {
        const targets = [
          question(quizB.id, quizB.questions[0]!.id, B()), // course B itself: no access
          question(quizB.id, quizB.questions[0]!.id, A()), // course A in the URL, course B's quiz
          question(quizA.id, quizB.questions[0]!.id, A()), // course A's quiz, course B's question
        ];
        for (const url of targets) {
          expectProblem(await w.call(who, 'PUT', url, { payload: edit }), 404, 'NOT_FOUND');
          expectProblem(await w.call(who, 'DELETE', url), 404, 'NOT_FOUND');
        }
      }
    });

    it('denied requests changed nothing', async () => {
      for (const [course, quiz] of [['A', quizA], ['A', quizA2], ['B', quizB]] as const) {
        const items = await prompts(course, quiz.id);
        assert.deepEqual(items.map((q) => [q.id, q.prompt]), quiz.questions.map((q) => [q.id, q.prompt]));
      }
    });

    it('positive control: administrator, design team and instructor may change and remove questions', async () => {
      const allowed: Person[] = ['admin', 'designer', 'instructor'];
      for (const [index, who] of allowed.entries()) {
        const url = question(quizA.id, quizA.questions[index]!.id);
        const changed = expectStatus(await w.call(who, 'PUT', url, { payload: { ...edit, prompt: `Edited by ${who}.` } }), 200);
        assert.equal(changed.prompt, `Edited by ${who}.`);
        expectStatus(await w.call(who, 'DELETE', url), 204);
      }
      assert.equal((await prompts('A', quizA.id)).length, 0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('PUT /courses/:id/attempts/:attemptId/answers', () => {
    let quizA: Awaited<ReturnType<World['quiz']>>;
    let quizB: Awaited<ReturnType<World['quiz']>>;
    const attempts: Record<string, string> = {};
    const answersUrl = (attemptId: string, course = A()) => `${course}/attempts/${attemptId}/answers`;
    const answer = () => ({ answers: [{ questionId: quizA.questions[0]!.id, selectedOptionIds: [quizA.questions[0]!.options[1]!.id] }] });
    const saved = async (attemptId: string) =>
      (await w.database.db.select({ response: quizAttemptAnswers.response }).from(quizAttemptAnswers).where(eq(quizAttemptAnswers.attemptId, attemptId))).map((row) => row.response);

    before(async () => {
      quizA = await w.quiz('A', 'Attempt quiz A', { approved: true });
      quizB = await w.quiz('B', 'Attempt quiz B', { approved: true });
      attempts.student = await w.startAttempt('student', 'A', quizA.id);
      attempts.classmate = await w.startAttempt('classmate', 'A', quizA.id);
      attempts.studentB = await w.startAttempt('studentB', 'B', quizB.id);
    });

    it('no session: 401', async () => {
      expectUnauthenticated(await w.call(null, 'PUT', answersUrl(attempts.student!), { payload: answer() }));
    });

    it('every non-student role gets 403, including the administrator (role-only: staff never answer attempts)', async () => {
      for (const who of ['admin', 'designer', 'instructor', 'assistant'] as const) {
        expectProblem(await w.call(who, 'PUT', answersUrl(attempts.student!), { payload: answer() }), 403, 'FORBIDDEN');
      }
    });

    it("a classmate in the same course cannot answer another student's attempt (404)", async () => {
      expectProblem(await w.call('classmate', 'PUT', answersUrl(attempts.student!), { payload: answer() }), 404, 'NOT_FOUND');
    });

    it('signed-in users without access to the course get 404', async () => {
      for (const who of ['outsider', 'studentB'] as const) {
        expectProblem(await w.call(who, 'PUT', answersUrl(attempts.student!), { payload: answer() }), 404, 'NOT_FOUND');
      }
    });

    it("a course A student cannot answer a course B student's attempt, with either course id in the URL (404)", async () => {
      const payload = { answers: [{ questionId: quizB.questions[0]!.id, selectedOptionIds: [quizB.questions[0]!.options[0]!.id] }] };
      expectProblem(await w.call('student', 'PUT', answersUrl(attempts.studentB!, A()), { payload }), 404, 'NOT_FOUND');
      expectProblem(await w.call('student', 'PUT', answersUrl(attempts.studentB!, B()), { payload }), 404, 'NOT_FOUND');
    });

    it('denied requests saved no answer', async () => {
      for (const attemptId of [attempts.student!, attempts.classmate!, attempts.studentB!]) {
        assert.ok((await saved(attemptId)).every((response) => response === null), `answers were saved on ${attemptId}`);
      }
    });

    it('positive control: the student answers their own attempt', async () => {
      const view = expectStatus(await w.call('student', 'PUT', answersUrl(attempts.student!), { payload: answer() }), 200);
      const first = view.questions.find((q: { questionId: string }) => q.questionId === quizA.questions[0]!.id);
      assert.deepEqual(first.selectedOptionIds, [quizA.questions[0]!.options[1]!.id]);
      assert.ok((await saved(attempts.classmate!)).every((response) => response === null), "the classmate's attempt is untouched");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('POST /announcements/:announcementId/unschedule', () => {
    const ids: Record<string, string> = {};
    const unschedule = (who: Person | null, id: string) => w.call(who, 'POST', `/announcements/${id}/unschedule`);
    const statusOf = async (id: string, who: Person = 'admin') => (await w.ok<{ status: string }>(who, 'GET', `/announcements/${id}`, 200)).status;
    const nextWeek = () => new Date(w.app.now().getTime() + 7 * 86_400_000).toISOString();
    const announce = async (who: Person, url: string, title: string, publishAt: string | null) => {
      const created = await w.ok<{ id: string }>(who, 'POST', url, 201, { payload: { title, body: `${title} body.` } });
      await w.ok(who, 'POST', `/announcements/${created.id}/publish`, 200, { payload: { publishAt } });
      return created.id;
    };

    before(async () => {
      ids.scheduledA = await announce('instructor', `${A()}/announcements`, 'Scheduled in A', nextWeek());
      ids.scheduledA2 = await announce('instructor', `${A()}/announcements`, 'Second scheduled in A', nextWeek());
      ids.publishedA = await announce('instructor', `${A()}/announcements`, 'Published in A', null);
      ids.scheduledB = await announce('instructorB', `${B()}/announcements`, 'Scheduled in B', nextWeek());
      ids.institution = await announce('admin', '/announcements', 'Scheduled for everyone', nextWeek());
      assert.equal(await statusOf(ids.scheduledA), 'scheduled');
      assert.equal(await statusOf(ids.publishedA), 'published');
    });

    it('no session: 401', async () => {
      expectUnauthenticated(await unschedule(null, ids.scheduledA!));
    });

    it('the non-editing instructor reads every announcement but may not change one (403)', async () => {
      expectProblem(await unschedule('assistant', ids.scheduledA!), 403, 'FORBIDDEN');
    });

    it('design team and students cannot see a scheduled announcement at all (404)', async () => {
      for (const who of ['designer', 'student', 'classmate'] as const) expectProblem(await unschedule(who, ids.scheduledA!), 404, 'NOT_FOUND');
    });

    it('a student who can read a published announcement still may not change it (403)', async () => {
      expectProblem(await unschedule('student', ids.publishedA!), 403, 'FORBIDDEN');
    });

    it('signed-in users without access to the course get 404', async () => {
      for (const who of ['outsider', 'studentB', 'assistantB'] as const) expectProblem(await unschedule(who, ids.scheduledA!), 404, 'NOT_FOUND');
    });

    it("course instructors cannot unschedule another course's announcement (404), nor an institution-wide one", async () => {
      expectProblem(await unschedule('instructor', ids.scheduledB!), 404, 'NOT_FOUND');
      expectProblem(await unschedule('instructorB', ids.scheduledA!), 404, 'NOT_FOUND');
      // An institution-wide announcement is managed by administrators only; while scheduled nobody else can see it.
      for (const who of ['instructor', 'designer', 'assistant', 'student'] as const) expectProblem(await unschedule(who, ids.institution!), 404, 'NOT_FOUND');
    });

    it('denied requests changed nothing', async () => {
      assert.equal(await statusOf(ids.scheduledA!), 'scheduled');
      assert.equal(await statusOf(ids.scheduledB!), 'scheduled');
      assert.equal(await statusOf(ids.publishedA!), 'published');
      assert.equal(await statusOf(ids.institution!), 'scheduled');
    });

    it('positive control: the course instructor and the administrator may unschedule', async () => {
      assert.equal(expectStatus(await unschedule('instructor', ids.scheduledA!), 200).status, 'draft');
      assert.equal(expectStatus(await unschedule('admin', ids.scheduledA2!), 200).status, 'draft');
      assert.equal(expectStatus(await unschedule('admin', ids.institution!), 200).status, 'draft');
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('POST /courses/:id/course-conversation', () => {
    const open = (who: Person | null, course = A()) => w.call(who, 'POST', `${course}/course-conversation`);
    const courseConversations = async (courseId: string) =>
      (await w.database.db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.kind, 'course'), eq(conversations.courseId, courseId)))).length;

    it('no session: 401', async () => {
      expectUnauthenticated(await open(null));
    });

    it('roles that can see the course but are not part of its messaging (administrator, design team) get 403', async () => {
      for (const who of ['admin', 'designer'] as const) expectProblem(await open(who), 403, 'MESSAGING_NOT_AVAILABLE');
    });

    it('signed-in users without access to the course get 404', async () => {
      for (const who of ['outsider', 'studentB', 'instructorB'] as const) expectProblem(await open(who), 404, 'NOT_FOUND');
    });

    it("course A's teaching staff and students cannot open course B's conversation (404)", async () => {
      for (const who of ['instructor', 'assistant', 'student'] as const) expectProblem(await open(who, B()), 404, 'NOT_FOUND');
    });

    it('denied requests created no conversation', async () => {
      assert.equal(await courseConversations(w.courses.A.id), 0);
      assert.equal(await courseConversations(w.courses.B.id), 0);
    });

    it('positive control: students, instructors and non-editing instructors open the same course conversation', async () => {
      const first = expectStatus(await open('student'), 201);
      for (const who of ['instructor', 'assistant', 'classmate'] as const) assert.equal(expectStatus(await open(who), 200).id, first.id);
      assert.equal(await courseConversations(w.courses.A.id), 1);
      assert.equal(await courseConversations(w.courses.B.id), 0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('POST /conversations/:conversationId/unlock', () => {
    const ids: Record<string, string> = {};
    const unlock = (who: Person | null, id: string) => w.call(who, 'POST', `/conversations/${id}/unlock`);
    const lockedAt = async (id: string) => (await w.database.db.select({ lockedAt: conversations.lockedAt }).from(conversations).where(eq(conversations.id, id)))[0]?.lockedAt ?? null;

    /** Opens (or finds) the course conversation: 201 the first time, 200 afterwards. */
    const courseConversation = async (who: Person, course: string) => {
      const res = await w.call(who, 'POST', `${course}/course-conversation`);
      assert.ok([200, 201].includes(res.statusCode), res.body);
      return res.json().id as string;
    };

    before(async () => {
      ids.courseA = await courseConversation('instructor', A());
      ids.courseB = await courseConversation('instructorB', B());
      ids.direct = (await w.ok<{ id: string }>('student', 'POST', `${A()}/conversations`, 201, { payload: { recipientUserId: w.userId('instructor') } })).id;
      await w.ok('instructor', 'POST', `/conversations/${ids.courseA}/lock`, 200);
      await w.ok('instructorB', 'POST', `/conversations/${ids.courseB}/lock`, 200);
    });

    it('no session: 401', async () => {
      expectUnauthenticated(await unlock(null, ids.courseA!));
    });

    it('course members who may not moderate (non-editing instructor, students) get 403', async () => {
      for (const who of ['assistant', 'student', 'classmate'] as const) expectProblem(await unlock(who, ids.courseA!), 403, 'FORBIDDEN');
    });

    it('the design team is not part of the conversation (404)', async () => {
      expectProblem(await unlock('designer', ids.courseA!), 404, 'NOT_FOUND');
    });

    it('signed-in users without access to the course get 404', async () => {
      for (const who of ['outsider', 'studentB'] as const) expectProblem(await unlock(who, ids.courseA!), 404, 'NOT_FOUND');
    });

    it("an instructor cannot unlock another course's conversation (404), nor a direct conversation", async () => {
      expectProblem(await unlock('instructor', ids.courseB!), 404, 'NOT_FOUND');
      expectProblem(await unlock('instructorB', ids.courseA!), 404, 'NOT_FOUND');
      expectProblem(await unlock('instructor', ids.direct!), 404, 'NOT_FOUND');
    });

    it('denied requests changed nothing', async () => {
      assert.ok(await lockedAt(ids.courseA!), 'course A conversation is still locked');
      assert.ok(await lockedAt(ids.courseB!), 'course B conversation is still locked');
    });

    it('positive control: the course instructor and the administrator may unlock', async () => {
      assert.deepEqual(expectStatus(await unlock('instructor', ids.courseA!), 200), { conversationId: ids.courseA, locked: false });
      assert.deepEqual(expectStatus(await unlock('admin', ids.courseB!), 200), { conversationId: ids.courseB, locked: false });
      assert.equal(await lockedAt(ids.courseA!), null);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('POST /courses/:id/tutor/practice/check', () => {
    type Practice = { questionId: string; options: Array<{ id: string; text: string }> };
    const practice: Record<string, Practice> = {};
    const lesson: Record<string, string> = {};
    const check = (who: Person | null, course: string, question: Practice, optionId = question.options[0]!.id) =>
      w.call(who, 'POST', `${course}/tutor/practice/check`, { payload: { questionId: question.questionId, optionId, language: 'en' } });
    const practiceFor = async (who: Person, course: string, activityId: string) => {
      const guide = await w.ok<{ practice: Practice | null }>(who, 'POST', `${course}/tutor/guide`, 200, { payload: { action: 'practice', activityId, language: 'en' } });
      assert.ok(guide.practice, 'the lesson yields a practice question');
      return guide.practice;
    };

    before(async () => {
      lesson.A = await w.page('A', 'Service management basics', LESSON_A, { approved: true });
      await w.page('A', 'Change enablement', LESSON_A2, { approved: true });
      lesson.B = await w.page('B', 'Machine learning basics', LESSON_B, { approved: true });
      await w.page('B', 'Learning without labels', LESSON_B2, { approved: true });
      practice.A = await practiceFor('student', A(), lesson.A);
      practice.B = await practiceFor('studentB', B(), lesson.B);
    });

    it('no session: 401', async () => {
      expectUnauthenticated(await check(null, A(), practice.A!));
    });

    it('administrator and design team are not granted the tutor (403)', async () => {
      for (const who of ['admin', 'designer'] as const) expectProblem(await check(who, A(), practice.A!), 403, 'FORBIDDEN');
    });

    it('signed-in users without access to the course get 404', async () => {
      for (const who of ['outsider', 'studentB', 'instructorB'] as const) expectProblem(await check(who, A(), practice.A!), 404, 'NOT_FOUND');
    });

    it("a course A student cannot use course B's tutor (404), and a course B question checked in course A reveals nothing", async () => {
      expectProblem(await check('student', B(), practice.B!), 404, 'NOT_FOUND');
      for (const option of practice.B!.options) {
        const result = expectStatus(await check('student', A(), practice.B!, option.id), 200);
        assert.deepEqual([result.status, result.correctOptionId], ['unavailable', null]);
      }
    });

    it('positive control: students, instructors and non-editing instructors check practice answers', async () => {
      for (const who of ['student', 'instructor', 'assistant'] as const) {
        const result = expectStatus(await check(who, A(), practice.A!), 200);
        assert.ok(['correct', 'incorrect'].includes(result.status), `${who}: ${result.status}`);
      }
    });
  });
});
