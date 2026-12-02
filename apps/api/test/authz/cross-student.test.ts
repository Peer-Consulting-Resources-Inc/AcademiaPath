/**
 * AP-QA-07 (2): cross-student isolation. Student A (`student`) cannot read or change another student's attempts,
 * answers, submissions, grades, certificates, conversations or notifications, whether that student is a classmate
 * in the same course (`classmate`, course A) or a student of another course (`studentB`, course B). Every victim
 * record is created through the API first, and checked unchanged afterwards. Skipped unless TEST_DATABASE_URL is set.
 *
 * 403-vs-404 convention: a record the caller may not see is "not found" (404) — another student's attempt,
 * certificate or conversation, anything in a course the caller has no access to. Staff-only views of a course the
 * caller belongs to (results, submission lists, gradebook, certificate lists) answer 403.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { courseCertificates, messages, notifications, quizAttemptAnswers, quizAttempts } from '../../src/db/schema/index.js';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, expectStatus, PEOPLE, type CourseKey, type Person, type World } from '../helpers/authz.js';

type Victim = 'classmate' | 'studentB';
type Records = {
  course: CourseKey;
  quizId: string;
  questionId: string;
  optionId: string;
  attemptId: string;
  assignmentId: string;
  criterionId: string;
  submissionId: string;
  certificateId: string;
  conversationId: string;
  message: string;
  notificationIds: string[];
};

describe('AP-QA-07 cross-student isolation (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const victims = {} as Record<Victim, Records>;
  let ownAttemptId = '';
  const C = (course: CourseKey) => `/courses/${w.courses[course].id}`;

  /** Everything that identifies a victim's records: none of it may appear in what the student receives. */
  const secretsOf = (victim: Victim) => {
    const r = victims[victim];
    return [w.userId(victim), PEOPLE[victim], r.attemptId, r.submissionId, r.certificateId, r.conversationId, r.message, ...r.notificationIds, `Submission text of ${victim}`];
  };
  const assertNoLeak = (res: LightMyRequestResponse, label: string) => {
    for (const victim of ['classmate', 'studentB'] as const) {
      for (const secret of secretsOf(victim)) assert.ok(!res.body.includes(secret), `${label} leaks ${victim}'s ${secret.slice(0, 40)}`);
    }
  };

  /** One victim's records: an attempt with a released grade, a graded and released submission, a certificate, a direct
   * conversation with their instructor (which notifies them), all created through the API by the course's own staff. */
  const build = async (victim: Victim, course: CourseKey, instructor: Person) => {
    const quiz = await w.quiz(course, `Isolation quiz ${course}`, { approved: true, settings: { showFeedback: true } });
    const attemptId = await w.startAttempt(victim, course, quiz.id);
    await w.submitAttempt(victim, course, attemptId, quiz.questions.map((q) => ({ questionId: q.id, selectedOptionIds: q.options.filter((o) => o.isCorrect).map((o) => o.id) })));
    await w.ok(instructor, 'POST', `${w.activityUrl(course, quiz.id)}/grades/release`, 200);
    const assignment = await w.assignment(course, `Isolation essay ${course}`);
    const submission = await w.ok<{ id: string }>(victim, 'POST', `${w.activityUrl(course, assignment.id)}/submissions`, 201, { payload: { body: `Submission text of ${victim}` } });
    await w.ok(instructor, 'PUT', `${w.activityUrl(course, assignment.id)}/submissions/${submission.id}/grade`, 200, {
      payload: { scores: [{ criterionId: assignment.rubric[0], points: 5 }, { criterionId: assignment.rubric[1], points: 4 }], feedback: `Feedback for ${victim}` },
    });
    await w.ok(instructor, 'POST', `${w.activityUrl(course, assignment.id)}/grades/release`, 200);
    // Certificate: every graded item is released, so the final grade qualifies the student.
    const policy = await w.ok<{ version: number }>('admin', 'GET', `${C(course)}/certificate-policy`, 200);
    await w.ok('admin', 'PUT', `${C(course)}/certificate-policy`, 200, {
      payload: { expectedVersion: policy.version, enabled: true, requireCompletion: false, requireFinalGrade: true, minimumGradePercent: null, issuerName: 'Universidad Sintética' },
    });
    const certificate = await w.ok<{ id: string }>('admin', 'POST', `${C(course)}/certificates`, 201, { payload: { userId: w.userId(victim) } });
    const conversation = await w.ok<{ id: string }>(instructor, 'POST', `${C(course)}/conversations`, 201, { payload: { recipientUserId: w.userId(victim) } });
    const message = `Private note for ${victim}`;
    await w.ok(instructor, 'POST', `/conversations/${conversation.id}/messages`, 201, { payload: { body: message, clientMessageId: w.newId() } });
    const rows = await w.database.db.select({ id: notifications.id }).from(notifications).where(eq(notifications.userId, w.userId(victim)));
    assert.ok(rows.length >= 3, `${victim} has notifications (grade, certificate, message): ${rows.length}`);
    victims[victim] = {
      course,
      quizId: quiz.id,
      questionId: quiz.questions[0]!.id,
      optionId: quiz.questions[0]!.options[1]!.id,
      attemptId,
      assignmentId: assignment.id,
      criterionId: assignment.rubric[0]!,
      submissionId: submission.id,
      certificateId: certificate.id,
      conversationId: conversation.id,
      message,
      notificationIds: rows.map((row) => row.id),
    };
  };

  before(async () => {
    w = await createWorld();
    await build('classmate', 'A', 'instructor');
    await build('studentB', 'B', 'instructorB');
    // The student has their own in-progress attempt at the same quiz as the classmate.
    ownAttemptId = await w.startAttempt('student', 'A', victims.classmate.quizId);
  });

  after(async () => {
    await w?.close();
  });

  const targets = () =>
    [
      // [label, victim, course id used in the URL]
      ['classmate (same course)', 'classmate', C('A')],
      ['course B student, via course A', 'studentB', C('A')],
      ['course B student, via course B', 'studentB', C('B')],
    ] as const;

  describe('quiz attempts and answers', () => {
    it("another student's attempt, its feedback, answers and submission are not found (404)", async () => {
      for (const [label, victim, course] of targets()) {
        const v = victims[victim];
        const url = `${course}/attempts/${v.attemptId}`;
        const answers = [{ questionId: v.questionId, selectedOptionIds: [v.optionId] }];
        for (const res of [
          await w.call('student', 'GET', url),
          await w.call('student', 'GET', `${url}/feedback`),
          await w.call('student', 'PUT', `${url}/answers`, { payload: { answers } }),
          await w.call('student', 'POST', `${url}/submit`, { payload: { answers } }),
        ]) {
          expectProblem(res, 404, 'NOT_FOUND');
          assertNoLeak(res, label);
        }
      }
    });

    it('per-attempt results are staff-only (403 in the own course, 404 in another)', async () => {
      const { quizId, attemptId } = victims.classmate;
      expectProblem(await w.call('student', 'GET', `${w.activityUrl('A', quizId)}/results`), 403, 'FORBIDDEN');
      expectProblem(await w.call('student', 'GET', `${w.activityUrl('A', quizId)}/results/${attemptId}`), 403, 'FORBIDDEN');
      const b = victims.studentB;
      expectProblem(await w.call('student', 'GET', `${w.activityUrl('B', b.quizId)}/results/${b.attemptId}`), 404, 'NOT_FOUND');
    });

    it("the student's own attempt list holds only their own attempt", async () => {
      const res = await w.call('student', 'GET', `${w.activityUrl('A', victims.classmate.quizId)}/attempts/mine`);
      const mine = expectStatus(res, 200);
      assert.equal(mine.activeAttemptId, ownAttemptId);
      assertNoLeak(res, 'attempts/mine');
      expectProblem(await w.call('student', 'GET', `${w.activityUrl('B', victims.studentB.quizId)}/attempts/mine`), 404, 'NOT_FOUND');
    });

    it("the victims' attempts are unchanged", async () => {
      const ids = [victims.classmate.attemptId, victims.studentB.attemptId];
      const rows = await w.database.db.select({ status: quizAttempts.status, score: quizAttempts.score }).from(quizAttempts).where(inArray(quizAttempts.id, ids));
      assert.deepEqual(rows.map((row) => [row.status, row.score]), [['submitted', 6], ['submitted', 6]]);
      const answers = await w.database.db.select({ response: quizAttemptAnswers.response }).from(quizAttemptAnswers).where(inArray(quizAttemptAnswers.attemptId, ids));
      assert.ok(answers.every((row) => row.response !== null && row.response.optionIds.length > 0), 'the victims keep their own answers');
    });
  });

  describe('assignment submissions', () => {
    it("another student's submission and the submission list are staff-only (403 in the own course, 404 in another)", async () => {
      const c = victims.classmate;
      const base = `${w.activityUrl('A', c.assignmentId)}/submissions`;
      for (const res of [
        await w.call('student', 'GET', base),
        await w.call('student', 'GET', `${base}/${c.submissionId}`),
        await w.call('student', 'PUT', `${base}/${c.submissionId}/grade`, { payload: { scores: [{ criterionId: c.criterionId, points: 0 }], feedback: 'Changed' } }),
      ]) {
        expectProblem(res, 403, 'FORBIDDEN');
        assertNoLeak(res, 'submissions (course A)');
      }
      const b = victims.studentB;
      const other = `${w.activityUrl('B', b.assignmentId)}/submissions`;
      for (const res of [await w.call('student', 'GET', other), await w.call('student', 'GET', `${other}/${b.submissionId}`), await w.call('student', 'GET', `${other}/mine`)]) {
        expectProblem(res, 404, 'NOT_FOUND');
      }
    });

    it("the student's own submission view does not show the classmate's submission", async () => {
      const res = await w.call('student', 'GET', `${w.activityUrl('A', victims.classmate.assignmentId)}/submissions/mine`);
      expectStatus(res, 200);
      assertNoLeak(res, 'submissions/mine');
    });
  });

  describe('grades', () => {
    it("the student's own grades hold no other student's grades", async () => {
      const res = await w.call('student', 'GET', `${C('A')}/grades/mine`);
      expectStatus(res, 200);
      assertNoLeak(res, 'grades/mine');
      assert.ok(!res.body.includes('Feedback for'), 'no grading feedback of other students');
    });

    it('the gradebook, a student row and the CSV export are staff-only (403), and another course is not found (404)', async () => {
      for (const url of [`${C('A')}/gradebook`, `${C('A')}/gradebook/students/${w.userId('classmate')}`, `${C('A')}/gradebook/export.csv`]) {
        const res = await w.call('student', 'GET', url);
        expectProblem(res, 403, 'FORBIDDEN');
        assertNoLeak(res, url);
      }
      for (const url of [`${C('B')}/grades/mine`, `${C('B')}/gradebook`, `${C('B')}/gradebook/students/${w.userId('studentB')}`]) {
        expectProblem(await w.call('student', 'GET', url), 404, 'NOT_FOUND');
      }
    });
  });

  describe('certificates', () => {
    it("another student's certificate and its PDF are not found (404), exactly like a certificate that does not exist", async () => {
      const missing = w.newId();
      for (const suffix of ['', '/pdf']) {
        const absent = expectProblem(await w.call('student', 'GET', `/certificates/${missing}${suffix}`), 404, 'CERTIFICATE_NOT_FOUND');
        for (const victim of ['classmate', 'studentB'] as const) {
          const url = `/certificates/${victims[victim].certificateId}${suffix}`;
          const res = await w.call('student', 'GET', url);
          assert.deepEqual(expectProblem(res, 404, 'CERTIFICATE_NOT_FOUND'), absent, 'indistinguishable from a missing certificate');
          assertNoLeak(res, url);
        }
      }
    });

    it("the student's own certificate lists hold none of theirs", async () => {
      for (const url of ['/me/certificates', `${C('A')}/certificates/mine`]) {
        const res = await w.call('student', 'GET', url);
        expectStatus(res, 200);
        assertNoLeak(res, url);
      }
      expectProblem(await w.call('student', 'GET', `${C('B')}/certificates/mine`), 404, 'NOT_FOUND');
    });

    it('course certificate lists, eligibility and revocation are staff-only (403 in the own course, 404 in another)', async () => {
      const c = victims.classmate;
      for (const res of [
        await w.call('student', 'GET', `${C('A')}/certificates`),
        await w.call('student', 'GET', `${C('A')}/certificates/eligibility`),
        await w.call('student', 'POST', `${C('A')}/certificates/${c.certificateId}/revoke`, { payload: { reason: 'Not mine to revoke' } }),
      ]) {
        expectProblem(res, 403, 'FORBIDDEN');
        assertNoLeak(res, 'course certificates');
      }
      expectProblem(await w.call('student', 'POST', `${C('B')}/certificates/${victims.studentB.certificateId}/revoke`, { payload: { reason: 'Not mine to revoke' } }), 404, 'NOT_FOUND');
      const rows = await w.database.db
        .select({ status: courseCertificates.status })
        .from(courseCertificates)
        .where(inArray(courseCertificates.id, [c.certificateId, victims.studentB.certificateId]));
      assert.deepEqual(rows.map((row) => row.status), ['issued', 'issued']);
    });
  });

  describe('conversations', () => {
    it("another student's conversation, its messages, posting and read state are not found (404)", async () => {
      for (const victim of ['classmate', 'studentB'] as const) {
        const url = `/conversations/${victims[victim].conversationId}`;
        for (const res of [
          await w.call('student', 'GET', url),
          await w.call('student', 'GET', `${url}/messages`),
          await w.call('student', 'POST', `${url}/messages`, { payload: { body: 'Intruding message', clientMessageId: w.newId() } }),
          await w.call('student', 'PUT', `${url}/read`, { payload: { upToSeq: 1 } }),
        ]) {
          expectProblem(res, 404, 'NOT_FOUND');
          assertNoLeak(res, `${victim} conversation`);
        }
      }
      const rows = await w.database.db.select({ body: messages.body }).from(messages).where(inArray(messages.conversationId, [victims.classmate.conversationId, victims.studentB.conversationId]));
      assert.deepEqual(rows.map((row) => row.body).sort(), [victims.classmate.message, victims.studentB.message].sort());
    });

    it("the student's conversation list and messaging summary hold none of theirs", async () => {
      for (const url of ['/me/conversations', '/me/messaging/summary', `${C('A')}/messaging`]) {
        const res = await w.call('student', 'GET', url);
        expectStatus(res, 200);
        assertNoLeak(res, url);
      }
    });
  });

  describe('notifications', () => {
    it("the student's notification list holds none of theirs", async () => {
      for (const url of ['/me/notifications', '/me/notifications?unread=true']) {
        const res = await w.call('student', 'GET', url);
        expectStatus(res, 200);
        assertNoLeak(res, url);
      }
    });

    it("marking another student's notification read is not found (404), and read-all leaves theirs unread", async () => {
      const others = [...victims.classmate.notificationIds, ...victims.studentB.notificationIds];
      for (const id of others) expectProblem(await w.call('student', 'PUT', `/me/notifications/${id}/read`), 404, 'NOT_FOUND');
      expectStatus(await w.call('student', 'POST', '/me/notifications/read-all'), 200);
      const rows = await w.database.db.select({ readAt: notifications.readAt }).from(notifications).where(inArray(notifications.id, others));
      assert.equal(rows.length, others.length);
      assert.ok(rows.every((row) => row.readAt === null), "the other students' notifications are still unread");
    });
  });
});
