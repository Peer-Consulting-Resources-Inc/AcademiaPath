/**
 * AP-STUDY-04 against a temporary PostgreSQL database: the caller's own summary of a course's study packs (home and
 * course home), the course team's insights per module, "My mistakes" fed by wrong practice answers, and the mock exam's
 * time limit and pass mark set through the reviewed draft. Skipped unless TEST_DATABASE_URL is set. Users and documents
 * are synthetic; passwords are random per run. Tests run in order.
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
import { activities, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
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
  ta: DEV_USERS[4]!.email,
  classmate: 'classmate4@academiapath.example',
  outsider: 'outsider4@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;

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

describe('study pack home, insights and mock settings API (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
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
  const summary = () => `/courses/${ids.course}/study-packs/me`;
  const insights = () => `${base()}/study-pack/insights`;
  const question = (questionId: string) => {
    for (const module of pack.modules) for (const entry of module.questions) if (entry.id === questionId) return entry;
    throw new Error(questionId);
  };
  const approvePack = async () => {
    expectStatus(await call('instructor', 'POST', `${base()}/study-pack/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/study-pack/review`, { decision: 'approve' }), 200);
    const [row] = await database.db.select().from(studyPacks).where(and(eq(studyPacks.activityId, ids.activity!), eq(studyPacks.status, 'approved')));
    // As students read it: one module, named after the course section.
    pack = studentPack(row!.pack!, 'Readings');
  };
  /** Starts a practice test and answers every question: right, or one option off. */
  const takePractice = async (who: Person, testId: string, right: boolean) => {
    const attempt = expectStatus(await call(who, 'POST', `${me()}/attempts`, { kind: 'practice', testId }), 201);
    for (const entry of attempt.questions as Array<{ id: string }>) {
      const correct = question(entry.id).correct;
      expectStatus(await call(who, 'PUT', `${me()}/attempts/${attempt.id}/answers/${entry.id}`, { choice: right ? correct : (correct + 1) % 4 }), 200);
    }
    return expectStatus(await call(who, 'POST', `${me()}/attempts/${attempt.id}/finish`), 200);
  };

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-home-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    for (const email of [EMAILS.classmate, EMAILS.outsider]) {
      const [user] = await database.db.insert(users).values({ email, givenName: 'Test', familyName: 'Person' }).returning();
      await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash: await hashPassword(PASSWORD) });
    }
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
    const program = expectStatus(await call('admin', 'POST', '/programs', { code: 'LH-HM', name: 'Lighthouse Home' }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { code: 'T-H', name: 'Term home', startsOn: '2026-08-17', endsOn: '2026-12-11' }), 201);
    const template = expectStatus(await call('admin', 'POST', '/course-templates', { code: 'LH-H1', programId: program.id, title: 'Lighthouse home', sections: [{ title: 'Readings' }] }), 201);
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: template.templateId, code: 'LH-H', status: 'published' }), 201).id;
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['reviewer', 'design_team'],
      ['ta', 'non_editing_instructor'],
      ['student', 'student'],
      ['classmate', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { email: EMAILS[person], role }), 201);
    }
    const section = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items[0].id;
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Home handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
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
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('course summary: approved packs the caller may read only, never cached', async () => {
    // The pack is still a draft: nobody gets a summary of it.
    assert.deepEqual(expectStatus(await call('student', 'GET', summary()), 200).items, []);
    assert.deepEqual(expectStatus(await call('instructor', 'GET', summary()), 200).items, []);
    expectProblem(await call('outsider', 'GET', summary()), 404, 'NOT_FOUND');
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1${summary()}` })).statusCode, 401);
    await approvePack();

    const res = await call('student', 'GET', summary());
    assert.equal(res.headers['cache-control'], 'no-store');
    const [item, ...rest] = expectStatus(res, 200).items;
    assert.deepEqual(rest, []);
    const visible = pack.modules.filter((module) => !module.excluded);
    const cards = visible.reduce((sum, module) => sum + module.flashcards.length, 0);
    assert.equal(item.activityId, ids.activity);
    assert.deepEqual(
      [item.moduleCount, item.masteredCount, item.readCount, item.cardCount, item.dueCards, item.started],
      [visible.length, 0, 0, cards, cards, false],
    );
    assert.deepEqual(item.continue, { moduleId: 'm1', sectionId: pack.modules[0]!.sections[0]!.id });
    assert.deepEqual(item.modules[0], {
      id: 'm1',
      number: pack.modules[0]!.number,
      title: pack.modules[0]!.title,
      readingMinutes: pack.modules[0]!.readingMinutes,
      state: 'not_started',
      readCount: 0,
      sectionCount: pack.modules[0]!.sections.length,
      bestPracticePercent: null,
      // AP-REBUILD-01 C1: what is left, where to go next and what can be practised.
      remainingMinutes: pack.modules[0]!.readingMinutes,
      nextSection: { id: pack.modules[0]!.sections[0]!.id, title: pack.modules[0]!.sections[0]!.title },
      questionCount: pack.modules[0]!.questions.length,
      practiceQuestionCount: 10,
    });
    // A hidden document drops out for students (staff still see it).
    await database.db.update(activities).set({ isVisible: false }).where(eq(activities.id, ids.activity!));
    assert.deepEqual(expectStatus(await call('student', 'GET', summary()), 200).items, []);
    assert.equal(expectStatus(await call('instructor', 'GET', summary()), 200).items.length, 1);
    assert.deepEqual(expectStatus(await call('instructor', 'GET', `${summary()}?view=student`), 200).items, [], 'a preview sees what students see');
    expectProblem(await call('instructor', 'GET', `${summary()}?view=staff`), 400, 'VALIDATION_ERROR');
    await database.db.update(activities).set({ isVisible: true }).where(eq(activities.id, ids.activity!));
  });

  it('progress: concurrent first writes keep every section read (the reader saving its position at the same time)', async () => {
    const sections = pack.modules[0]!.sections.slice(2, 5).map((section) => section.id);
    const writes = await Promise.all([
      call('classmate', 'PUT', `${me()}/position`, { sectionId: sections[0] }),
      ...sections.map((sectionId) => call('classmate', 'PUT', `${me()}/sections/${sectionId}`, { read: true })),
      call('classmate', 'PUT', `${me()}/position`, { sectionId: sections[1] }),
    ]);
    for (const res of writes) assert.ok(res.statusCode === 200 || res.statusCode === 204, res.body);
    const progress = expectStatus(await call('classmate', 'GET', me()), 200);
    assert.deepEqual(progress.readSectionIds, sections);
    // Leave the classmate as the later tests expect: nothing read.
    for (const sectionId of sections) expectStatus(await call('classmate', 'PUT', `${me()}/sections/${sectionId}`, { read: false }), 200);
  });

  it('course summary follows the caller reading, flashcards and practice; each classmate has their own', async () => {
    const sectionsM1 = pack.modules[0]!.sections.map((section) => section.id);
    expectStatus(await call('student', 'PUT', `${me()}/sections/${sectionsM1[0]}`, { read: true }), 200);
    expectStatus(await call('student', 'PUT', `${me()}/flashcards/${pack.modules[0]!.flashcards[0]!.id}`, { known: true }), 200);
    let item = expectStatus(await call('student', 'GET', summary()), 200).items[0];
    assert.deepEqual([item.readCount, item.dueCards, item.started, item.modules[0].state], [1, item.cardCount - 1, true, 'reading']);
    assert.deepEqual(item.continue, { moduleId: 'm1', sectionId: sectionsM1[0] });
    // The section last opened is read, so the next one is the first unread section.
    assert.equal(item.modules[0].nextSection.id, sectionsM1[1]);

    for (const sectionId of sectionsM1) expectStatus(await call('student', 'PUT', `${me()}/sections/${sectionId}`, { read: true }), 200);
    assert.equal((await takePractice('student', pack.modules[0]!.practiceTests[0]!.id, true)).percent, 100);
    item = expectStatus(await call('student', 'GET', summary()), 200).items[0];
    assert.deepEqual([item.masteredCount, item.modules[0].state, item.modules[0].bestPracticePercent, item.readCount], [1, 'mastered', 100, sectionsM1.length]);
    assert.deepEqual([item.modules[0].nextSection, item.modules[0].remainingMinutes], [null, 0]);

    // The classmate's own figures (they only opened sections in the previous test).
    const theirs = expectStatus(await call('classmate', 'GET', summary()), 200).items[0];
    assert.deepEqual([theirs.masteredCount, theirs.readCount, theirs.dueCards, theirs.modules[0].state], [0, 0, theirs.cardCount, 'not_started']);
  });

  it('insights: teaching staff and administrators only; aggregates of active students with the most-missed questions', async () => {
    expectProblem(await call('student', 'GET', insights()), 403, 'FORBIDDEN');
    expectProblem(await call('reviewer', 'GET', insights()), 403, 'FORBIDDEN');
    expectProblem(await call('outsider', 'GET', insights()), 404, 'NOT_FOUND');
    const testId = pack.modules[0]!.practiceTests[0]!.id;
    // A classmate gets every question wrong; the instructor's own practice never counts.
    assert.equal((await takePractice('classmate', testId, false)).percent, 0);
    await takePractice('instructor', testId, false);

    // The staff view says who may read them (so the page asks only then).
    assert.equal(expectStatus(await call('instructor', 'GET', `${base()}/study-pack`), 200).permissions.insights, true);
    assert.equal(expectStatus(await call('ta', 'GET', `${base()}/study-pack`), 200).permissions.insights, true);
    assert.equal(expectStatus(await call('reviewer', 'GET', `${base()}/study-pack`), 200).permissions.insights, false);
    for (const who of ['instructor', 'ta', 'admin'] as const) {
      const res = await call(who, 'GET', insights());
      assert.equal(res.headers['cache-control'], 'no-store');
      const body = expectStatus(res, 200);
      assert.equal(body.studentCount, 2);
      const m1 = body.modules[0];
      assert.deepEqual([m1.moduleId, m1.started, m1.mastered, m1.practiced, m1.averageBestPracticePercent], ['m1', 2, 1, 2, 50]);
      assert.ok(m1.mostMissed.length > 0 && m1.mostMissed.length <= 5);
      for (const missed of m1.mostMissed) {
        const source = question(missed.questionId);
        // Answered by the two students only: once right, once one option off.
        assert.deepEqual([missed.answered, missed.wrong, missed.correctIndex], [2, 1, source.correct]);
        assert.equal(missed.optionCounts[source.correct], 1);
        assert.equal(missed.optionCounts[(source.correct + 1) % 4], 1);
        assert.equal(missed.optionCounts.reduce((sum: number, value: number) => sum + value, 0), 2);
      }
      assert.deepEqual([body.modules.length, m1.title], [1, 'Readings']);
      // Aggregates only: no student is named or identified.
      const keys = keysOf(body);
      for (const personal of ['userId', 'email', 'givenName', 'familyName', 'student']) assert.ok(!keys.has(personal), personal);
    }
  });

  it('My mistakes: cards whose term was last answered wrong in practice, until marked as known', async () => {
    const testQuestions = pack.modules[0]!.practiceTests[0]!.questionIds;
    const wrongTerms = new Set(testQuestions.map((id) => question(id).termId));
    const expected = pack.modules[0]!.flashcards.filter((card) => !card.excluded && wrongTerms.has(card.termId)).map((card) => card.id);
    const list = async (who: Person) => expectStatus(await call(who, 'GET', `${me()}/flashcards?moduleId=m1`), 200).practiceMistakeCardIds as string[];
    assert.ok(expected.length > 1);
    assert.deepEqual((await list('classmate')).sort(), [...expected].sort());
    assert.deepEqual(await list('student'), [], 'the student answered everything right');
    // Knowing a card removes it; "Again" keeps it.
    expectStatus(await call('classmate', 'PUT', `${me()}/flashcards/${expected[0]}`, { known: true }), 200);
    expectStatus(await call('classmate', 'PUT', `${me()}/flashcards/${expected[1]}`, { known: false }), 200);
    const now = await list('classmate');
    assert.ok(!now.includes(expected[0]!) && now.includes(expected[1]!));

    // Exam-mode answers count only once the exam is finished.
    const exam = expectStatus(await call('classmate', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'exam' }), 201);
    // About a term not missed before.
    const known = new Set(await list('classmate'));
    const cardsOf = (id: string) => pack.modules[0]!.flashcards.filter((card) => !card.excluded && card.termId === question(id).termId).map((card) => card.id);
    const m2 = (exam.questions as Array<{ id: string }>).find((entry) => cardsOf(entry.id).length > 0 && cardsOf(entry.id).every((id) => !known.has(id)) && !wrongTerms.has(question(entry.id).termId))!;
    const wrong = (question(m2.id).correct + 1) % 4;
    expectStatus(await call('classmate', 'PUT', `${me()}/attempts/${exam.id}/answers/${m2.id}`, { choice: wrong }), 200);
    assert.deepEqual((await list('classmate')).sort(), [...known].sort());
    expectStatus(await call('classmate', 'POST', `${me()}/attempts/${exam.id}/finish`), 200);
    assert.deepEqual((await list('classmate')).sort(), [...known, ...cardsOf(m2.id)].sort());
  });

  it('staff set the mock exam time limit and pass mark through the reviewed draft', async () => {
    const draft = expectStatus(await call('instructor', 'POST', `${base()}/study-pack/build`), 201);
    const patch = (edit: object) => call('instructor', 'PATCH', `${base()}/study-pack`, { revision: draft.working.revision, edits: [{ target: 'mockExam', id: 'mockExam', ...edit }] });
    expectProblem(await patch({ timeLimitMinutes: 4 }), 400, 'VALIDATION_ERROR');
    expectProblem(await patch({ timeLimitMinutes: 241 }), 400, 'VALIDATION_ERROR');
    expectProblem(await patch({ passPercent: 0 }), 400, 'VALIDATION_ERROR');
    expectProblem(await patch({ passPercent: 101 }), 400, 'VALIDATION_ERROR');
    expectProblem(await patch({}), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await patch({ title: 'Mock' }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('ta', 'PATCH', `${base()}/study-pack`, { revision: draft.working.revision, edits: [{ target: 'mockExam', id: 'mockExam', passPercent: 50 }] }), 403, 'FORBIDDEN');
    const edited = expectStatus(await patch({ questionCount: 10, timeLimitMinutes: 30, passPercent: 70 }), 200);
    assert.deepEqual(
      [edited.working.pack.mockExam.questionCount, edited.working.pack.mockExam.timeLimitMinutes, edited.working.pack.mockExam.passPercent],
      [10, 30, 70],
    );
    // Students keep the approved settings until the draft is approved.
    assert.deepEqual(expectStatus(await call('student', 'GET', `${base()}/study-pack/student`), 200).mockExam, { questionCount: 40, timeLimitMinutes: 60, passPercent: 65, modules: ['Readings'] });
    await approvePack();
    assert.deepEqual(expectStatus(await call('student', 'GET', `${base()}/study-pack/student`), 200).mockExam, { questionCount: 10, timeLimitMinutes: 30, passPercent: 70, modules: ['Readings'] });
    const exam = expectStatus(await call('student', 'POST', `${me()}/attempts`, { kind: 'mock', mode: 'exam' }), 201);
    assert.deepEqual([exam.total, exam.timeLimitMinutes, exam.passPercent], [10, 30, 70]);
    assert.ok(Math.abs(Date.parse(exam.deadlineAt) - Date.parse(exam.startedAt) - 30 * 60_000) < 1000);
  });
});
