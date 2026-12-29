/**
 * AP-STUDY-03 flashcards, practice tests and the mock exam against a temporary PostgreSQL database: Leitner reviews,
 * attempts checked on the server (answers never sent before they are revealed), exam-mode deadlines, module mastery,
 * the staff-set mock exam count, privacy between students and rate limits. Ungraded throughout. Skipped unless
 * TEST_DATABASE_URL is set. Users and documents are synthetic; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { studyPackAttempts, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
import { STUDY_PACK_ATTEMPT_START_RATE_LIMIT } from '../../src/routes/study-packs.js';
import { studentPack } from '../../src/study-packs/student-pack.js';
import type { StudyPack } from '../../src/study-packs/types.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  reviewer: DEV_USERS[3]!.email,
  classmate: 'classmate3@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
const DAY = 24 * 60 * 60 * 1000;

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  assert.equal(res.json().title, STATUS_CODES[status]);
  assert.equal(res.json().code, code);
}
function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, out);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) (out.add(key), keysOf(item, out));
  return out;
}

describe('study pack flashcards, practice and mock exam API (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const sessions = new Map<Person, { token: string; csrfToken: string }>();
  const ids: Record<string, string> = {};
  let pack: StudyPack;

  const call = (who: Person, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) => {
    const current = sessions.get(who)!;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(payload ? { payload } : {}),
      cookies: { [COOKIE]: current.token },
      headers: method !== 'GET' ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const base = () => `/courses/${ids.course}/activities/${ids.activity}`;
  const me = () => `${base()}/study-pack/student/me`;
  const correctOf = (questionId: string) => {
    for (const module of pack.modules) for (const question of module.questions) if (question.id === questionId) return question.correct;
    throw new Error(questionId);
  };
  const approvePack = async () => {
    expectStatus(await call('instructor', 'POST', `${base()}/study-pack/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/study-pack/review`, { decision: 'approve' }), 200);
    const [row] = await database.db.select().from(studyPacks).where(and(eq(studyPacks.activityId, ids.activity!), eq(studyPacks.status, 'approved')));
    // As students read it: one module, named after the course section.
    pack = studentPack(row!.pack!, 'Readings');
  };

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-practice-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    const [classmate] = await database.db.insert(users).values({ email: EMAILS.classmate, givenName: 'Test', familyName: 'Classmate' }).returning();
    await database.db.insert(userCredentials).values({ userId: classmate!.id, passwordHash: await hashPassword(PASSWORD) });
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5' }),
      database: database.db,
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { code: 'LH-PR', name: 'Lighthouse Practice' }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { code: 'T-P', name: 'Term practice', startsOn: '2026-08-17', endsOn: '2026-12-11' }), 201);
    const template = expectStatus(await call('admin', 'POST', '/course-templates', { code: 'LH-P1', programId: program.id, title: 'Lighthouse practice', sections: [{ title: 'Readings' }] }), 201);
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: template.templateId, code: 'LH-P', status: 'published' }), 201).id;
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['reviewer', 'design_team'],
      ['student', 'student'],
      ['classmate', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { email: EMAILS[person], role }), 201);
    }
    const section = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items[0].id;
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Practice handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/v1/courses/${ids.course}/sections/${section}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
    ids.activity = expectStatus(upload, 201).activityId;
    expectStatus(await call('instructor', 'POST', `${base()}/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/review`, { decision: 'approve' }), 200);
    await approvePack();
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('flashcards: Knew it moves a card up a box, Not yet back to box 1 and counts a mistake; per person', async () => {
    const card = pack.modules[0]!.flashcards[0]!.id;
    const empty = expectStatus(await call('student', 'GET', `${me()}/flashcards?moduleId=m1`), 200);
    assert.deepEqual(empty.items, []);
    assert.ok(Date.parse(empty.now) > 0);
    const known = expectStatus(await call('student', 'PUT', `${me()}/flashcards/${card}`, { known: true }), 200);
    assert.deepEqual([known.cardId, known.box, known.wrongCount, known.lastResult], [card, 2, 0, 'known']);
    assert.ok(Math.abs(Date.parse(known.dueAt) - Date.parse(known.reviewedAt) - DAY) < 5000, 'box 2 is due in a day');
    const again = expectStatus(await call('student', 'PUT', `${me()}/flashcards/${card}`, { known: true }), 200);
    assert.equal(again.box, 3);
    assert.ok(Math.abs(Date.parse(again.dueAt) - Date.parse(again.reviewedAt) - 3 * DAY) < 5000, 'box 3 is due in three days');
    const missed = expectStatus(await call('student', 'PUT', `${me()}/flashcards/${card}`, { known: false }), 200);
    assert.deepEqual([missed.box, missed.wrongCount, missed.lastResult, missed.dueAt === missed.reviewedAt], [1, 1, 'unknown', true]);
    assert.equal(expectStatus(await call('student', 'GET', `${me()}/flashcards?moduleId=m1`), 200).items.length, 1);
    assert.deepEqual(expectStatus(await call('classmate', 'GET', `${me()}/flashcards?moduleId=m1`), 200).items, []);
    expectProblem(await call('student', 'PUT', `${me()}/flashcards/m9-fc1`, { known: true }), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'GET', `${me()}/flashcards?moduleId=m9`), 404, 'NOT_FOUND');
  });

  it('practice test: one answer at a time, revealed and locked once given, scored on the server; never an answer key before', async () => {
    const test = pack.modules[0]!.practiceTests[0]!;
    const started = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId: test.id }), 201);
    assert.deepEqual([started.kind, started.mode, started.testId, started.moduleId, started.status, started.deadlineAt, started.total], ['practice', 'practice', test.id, 'm1', 'in_progress', null, test.questionIds.length]);
    assert.deepEqual(started.questions.map((question: { id: string }) => question.id), test.questionIds);
    const keys = keysOf(started.questions);
    for (const secret of ['correct', 'correctIndex', 'explanations', 'termId']) assert.ok(!keys.has(secret), secret);
    assert.ok(started.answers.every((answer: { feedback: unknown; choice: unknown }) => answer.feedback === null && answer.choice === null));
    // Starting again resumes the same attempt.
    assert.equal(expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId: test.id }), 200).id, started.id);
    const first = test.questionIds[0]!;
    const answer = (questionId: string, choice: number | null) => call('student', 'PUT', `${me()}/attempts/${started.id}/answers/${questionId}`, { choice });
    const outcome = expectStatus(await answer(first, correctOf(first)), 200);
    assert.deepEqual([outcome.feedback.correct, outcome.feedback.correctIndex, outcome.feedback.explanations.length], [true, correctOf(first), 4]);
    expectProblem(await answer(first, 0), 409, 'ANSWER_LOCKED');
    expectProblem(await answer(test.questionIds[1]!, null), 422, 'ANSWER_REQUIRED');
    expectProblem(await answer(pack.modules[0]!.questions.find((question) => !test.questionIds.includes(question.id))!.id, 0), 404, 'NOT_FOUND');
    // Only the answered question carries feedback.
    const read = expectStatus(await call('student', 'GET', `${me()}/attempts/${started.id}`), 200);
    assert.deepEqual(read.answers.map((entry: { feedback: unknown }) => entry.feedback !== null), test.questionIds.map((_, index) => index === 0));
    // Wrong answer to the second; the rest unanswered (count as wrong).
    const second = test.questionIds[1]!;
    assert.equal(expectStatus(await answer(second, (correctOf(second) + 1) % 4), 200).feedback.correct, false);
    const finished = expectStatus(await call('student', 'POST', `${me()}/attempts/${started.id}/finish`), 200);
    assert.equal(finished.status, 'finished');
    assert.deepEqual([finished.result.correctCount, finished.result.total, finished.result.passed], [1, test.questionIds.length, null]);
    assert.equal(finished.percent, Math.round(100 / test.questionIds.length));
    assert.ok(finished.answers.every((entry: { feedback: unknown }) => entry.feedback !== null), 'everything revealed once finished');
    expectProblem(await answer(test.questionIds[2]!, 0), 409, 'ATTEMPT_FINISHED');
    // A new start after finishing is a new attempt.
    const next = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId: test.id }), 201);
    assert.notEqual(next.id, started.id);
    expectProblem(await call('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId: 'm9-pt1' }), 404, 'NOT_FOUND');
  });

  it('mastery: every section read and a practice score of at least 80 %', async () => {
    const states = async () => expectStatus(await call('student', 'GET', me()), 200);
    let progress = expectStatus(await call('student', 'GET', me()), 200);
    assert.deepEqual(progress.modules[0], { moduleId: 'm1', state: 'practising', readCount: 0, sectionCount: progress.modules[0].sectionCount, bestPracticePercent: progress.modules[0].bestPracticePercent });
    assert.equal(progress.modules.length, 1);
    // Read every section of the module and score 100 % on its second practice test.
    for (const section of pack.modules[0]!.sections) expectStatus(await call('student', 'PUT', `${me()}/sections/${section.id}`, { read: true }), 200);
    const test = pack.modules[0]!.practiceTests[1]!;
    const attempt = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'practice', testId: test.id }), 201);
    for (const questionId of test.questionIds) expectStatus(await call('student', 'PUT', `${me()}/attempts/${attempt.id}/answers/${questionId}`, { choice: correctOf(questionId) }), 200);
    assert.equal(expectStatus(await call('student', 'POST', `${me()}/attempts/${attempt.id}/finish`), 200).percent, 100);
    progress = await states();
    assert.deepEqual([progress.modules[0].state, progress.modules[0].bestPracticePercent], ['mastered', 100]);
    // Another student's progress is their own.
    assert.ok(expectStatus(await call('classmate', 'GET', me()), 200).modules.every((module: { state: string }) => module.state === 'not_started'));
  });

  it('mock exam, exam mode: timed, nothing revealed until finished, answers changeable and flaggable, pass mark', async () => {
    expectProblem(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock' }), 422, 'MODE_REQUIRED');
    const exam = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'exam' }), 201);
    const bank = pack.modules.reduce((sum, module) => sum + module.questions.length, 0);
    assert.deepEqual([exam.total, exam.timeLimitMinutes, exam.passPercent], [Math.min(40, bank), 60, 65]);
    assert.ok(Math.abs(Date.parse(exam.deadlineAt) - Date.parse(exam.startedAt) - 60 * 60_000) < 1000);
    assert.deepEqual([...new Set(exam.questions.map((question: { activityId: string; moduleId: string; moduleTitle: string }) => `${question.activityId} ${question.moduleId} ${question.moduleTitle}`))], [`${ids.activity} m1 Readings`]);
    const [q1, q2] = exam.questions.map((question: { id: string }) => question.id) as string[];
    const put = (questionId: string, body: object) => call('student', 'PUT', `${me()}/attempts/${exam.id}/answers/${questionId}`, body);
    assert.equal(expectStatus(await put(q1!, { choice: (correctOf(q1!) + 1) % 4 }), 200).feedback, null);
    assert.deepEqual(expectStatus(await put(q1!, { choice: correctOf(q1!), flagged: true }), 200), { questionId: q1, choice: correctOf(q1!), flagged: true, feedback: null });
    assert.deepEqual(expectStatus(await put(q2!, { choice: null, flagged: true }), 200).flagged, true);
    const during = expectStatus(await call('student', 'GET', `${me()}/attempts/${exam.id}`), 200);
    for (const secret of ['correct', 'correctIndex', 'explanations']) assert.ok(!keysOf(during.questions).has(secret) && !keysOf(during.answers).has(secret), secret);
    assert.equal(during.result, null);
    // A classmate cannot see it.
    expectProblem(await call('classmate', 'GET', `${me()}/attempts/${exam.id}`), 404, 'NOT_FOUND');
    assert.deepEqual(expectStatus(await call('classmate', 'GET', `${me()}/attempts`), 200).items, []);
    const finished = expectStatus(await call('student', 'POST', `${me()}/attempts/${exam.id}/finish`), 200);
    assert.equal(finished.result.correctCount, 1);
    assert.equal(finished.result.passed, false);
    assert.deepEqual(finished.result.modules, [{ activityId: ids.activity, moduleId: 'm1', title: 'Readings', correct: 1, total: exam.total }]);
    assert.ok(finished.answers.every((entry: { feedback: { explanations: unknown[] } | null }) => entry.feedback && entry.feedback.explanations.length === 4));
    // Finishing twice returns the same result.
    assert.equal(expectStatus(await call('student', 'POST', `${me()}/attempts/${exam.id}/finish`), 200).finishedAt, finished.finishedAt);
  });

  it('mock exam: time up finishes the exam; practice mode reveals each answer; restart starts over', async () => {
    const exam = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'exam' }), 201);
    await database.db.update(studyPackAttempts).set({ deadlineAt: new Date(Date.now() - 60_000) }).where(eq(studyPackAttempts.id, exam.id));
    expectProblem(await call('student', 'PUT', `${me()}/attempts/${exam.id}/answers/${exam.questions[0].id}`, { choice: 0 }), 409, 'ATTEMPT_FINISHED');
    const read = expectStatus(await call('student', 'GET', `${me()}/attempts/${exam.id}`), 200);
    assert.deepEqual([read.status, read.timedOut, read.percent], ['finished', true, 0]);

    const practice = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'practice' }), 201);
    assert.deepEqual([practice.deadlineAt, practice.timeLimitMinutes], [null, null]);
    const q = practice.questions[0].id;
    assert.equal(expectStatus(await call('student', 'PUT', `${me()}/attempts/${practice.id}/answers/${q}`, { choice: correctOf(q) }), 200).feedback.correct, true);
    const restarted = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'practice', restart: true }), 201);
    assert.notEqual(restarted.id, practice.id);
    assert.equal(expectStatus(await call('student', 'GET', `${me()}/attempts/${practice.id}`), 200).status, 'finished');
    const list = expectStatus(await call('student', 'GET', `${me()}/attempts?kind=mock`), 200).items;
    assert.deepEqual(list.map((entry: { id: string }) => entry.id).slice(0, 3), [restarted.id, practice.id, exam.id]);
  });

  it('staff set the mock exam question count through the reviewed draft', async () => {
    const draft = expectStatus(await call('instructor', 'POST', `${base()}/study-pack/build`), 201);
    expectProblem(await call('instructor', 'PATCH', `${base()}/study-pack`, { revision: draft.working.revision, edits: [{ target: 'mockExam', id: 'mockExam', questionCount: 0 }] }), 400, 'VALIDATION_ERROR');
    expectProblem(await call('instructor', 'PATCH', `${base()}/study-pack`, { revision: draft.working.revision, edits: [{ target: 'mockExam', id: 'mockExam', questionCount: 5, excluded: true }] }), 422, 'STUDY_PACK_EDIT_INVALID');
    const edited = expectStatus(await call('instructor', 'PATCH', `${base()}/study-pack`, { revision: draft.working.revision, edits: [{ target: 'mockExam', id: 'mockExam', questionCount: 12 }] }), 200);
    assert.equal(edited.working.pack.mockExam.questionCount, 12);
    // Students keep the approved count until the draft is approved.
    assert.equal(expectStatus(await call('student', 'GET', `${base()}/study-pack/student`), 200).mockExam.questionCount, 40);
    await approvePack();
    assert.equal(expectStatus(await call('student', 'GET', `${base()}/study-pack/student`), 200).mockExam.questionCount, 12);
    assert.equal(expectStatus(await call('classmate', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'exam' }), 201).total, 12);
  });

  it("AP-REBUILD-01 C1 a module's practice: up to 10 of its questions, resumed, restarted, new questions first", async () => {
    const start = (body: object, who: Person = 'student') => call(who, 'POST', `${me()}/attempts`, { kind: 'practice', ...body });
    type Attempt = { id: string; testId: string; moduleId: string; total: number; questions: Array<{ id: string; moduleId: string }> };
    const first: Attempt = expectStatus(await start({ moduleId: 'm1', restart: true }), 201);
    assert.deepEqual([first.testId, first.moduleId, first.total, first.questions.length], ['m1-practice', 'm1', 10, 10]);
    assert.ok(first.questions.every((question) => question.moduleId === 'm1'));
    for (const secret of ['correct', 'correctIndex', 'explanations']) assert.ok(!keysOf(first).has(secret), secret);
    // An answer is checked at once, with an explanation per option, and cannot be changed.
    const [asked] = first.questions;
    const answer = expectStatus(await call('student', 'PUT', `${me()}/attempts/${first.id}/answers/${asked!.id}`, { choice: correctOf(asked!.id) }), 200);
    assert.deepEqual([answer.feedback.correct, answer.feedback.explanations.length], [true, 4]);
    // Leaving and coming back continues it; another person has their own.
    assert.equal(expectStatus(await start({ moduleId: 'm1' }), 200).id, first.id);
    assert.notEqual(expectStatus(await start({ moduleId: 'm1' }, 'reviewer'), 201).id, first.id);
    // Starting over closes it, and asks the questions not answered yet before any answered one.
    const second: Attempt = expectStatus(await start({ moduleId: 'm1', restart: true }), 201);
    assert.equal(expectStatus(await call('student', 'GET', `${me()}/attempts/${first.id}`), 200).status, 'finished');
    assert.ok(second.questions.every((question) => question.id !== asked!.id));
    // A practice test of the pack left open belongs to the module too.
    expectStatus(await call('student', 'POST', `${me()}/attempts/${second.id}/finish`), 200);
    const test = expectStatus(await start({ testId: 'm3-pt1' }), 201);
    assert.equal(expectStatus(await start({ moduleId: 'm1' }), 200).id, test.id);
    // Unknown modules (a chapter is not a module), and nothing to say which practice, do not exist; a wrong shape is refused.
    expectProblem(await start({ moduleId: 'm3' }), 404, 'NOT_FOUND');
    expectProblem(await start({}), 404, 'NOT_FOUND');
    expectProblem(await start({ moduleId: 'exam' }), 400, 'VALIDATION_ERROR');
  });

  it('AP-REBUILD-01 C1 weak key terms: hidden from students with their questions, listed for staff, shown once edited', async () => {
    const [row] = await database.db.select().from(studyPacks).where(and(eq(studyPacks.activityId, ids.activity!), eq(studyPacks.status, 'approved')));
    const original = structuredClone(row!.pack!);
    const weak = structuredClone(original);
    const term = weak.modules[0]!.keyTerms[0]!;
    term.definition = 'Keepers sometimes write a plan before the night.';
    await database.db.update(studyPacks).set({ pack: weak }).where(eq(studyPacks.id, row!.id));
    const path = `${base()}/study-pack/student/modules/m1`;
    const about = new Set(weak.modules[0]!.questions.filter((question) => question.termId === term.id).map((question) => question.id));
    assert.ok(about.size > 0);
    type Shown = { keyTerms: Array<{ id: string }>; flashcards: Array<{ id: string }>; questions: Array<{ id: string }>; sections: Array<{ visuals: Array<{ kind: string }> }> };
    for (const who of ['student', 'instructor'] as const) {
      const shown: Shown = expectStatus(await call(who, 'GET', path), 200).module;
      assert.ok(shown.keyTerms.length > 0 && shown.keyTerms.every((entry) => entry.id !== term.id));
      assert.ok(shown.questions.length > 0 && shown.questions.every((entry) => !about.has(entry.id)));
      const cards = new Set(weak.modules[0]!.flashcards.filter((card) => card.termId === term.id).map((card) => card.id));
      assert.ok(shown.flashcards.every((card) => !cards.has(card.id)));
      assert.ok(shown.sections.some((section) => section.visuals.some((visual) => visual.kind === 'stepper')));
    }
    expectProblem(await call('student', 'POST', `${base()}/study-pack/student/questions/${[...about][0]}/check`, { choice: 0 }), 404, 'NOT_FOUND');
    // Staff keep the term, marked; editing it is a decision, so students see it again.
    const draft = expectStatus(await call('instructor', 'POST', `${base()}/study-pack/build`), 201);
    assert.deepEqual(draft.working.weakTermIds, []);
    await database.db.update(studyPacks).set({ pack: weak }).where(eq(studyPacks.id, draft.working.id));
    const staff = expectStatus(await call('instructor', 'GET', `${base()}/study-pack`), 200);
    assert.deepEqual([staff.working.weakTermIds, staff.live.weakTermIds], [[term.id], []]);
    const edited = expectStatus(await call('instructor', 'PATCH', `${base()}/study-pack`, { revision: staff.working.revision, edits: [{ target: 'term', id: term.id, definition: 'Keepers write this plan before the night.' }] }), 200);
    assert.deepEqual(edited.working.weakTermIds, []);
    await database.db.update(studyPacks).set({ pack: original }).where(eq(studyPacks.id, row!.id));
  });

  it('starting attempts is rate limited per person', async () => {
    assert.deepEqual(STUDY_PACK_ATTEMPT_START_RATE_LIMIT, { max: 30, timeWindow: 600_000 });
    let limited = 0;
    for (let index = 0; index < STUDY_PACK_ATTEMPT_START_RATE_LIMIT.max + 2; index += 1) {
      if ((await call('classmate', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'practice', restart: true })).statusCode === 429) limited += 1;
    }
    assert.ok(limited >= 2, `limited ${limited}`);
  });
});
