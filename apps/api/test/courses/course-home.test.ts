/**
 * AP-PROG-02 the course home by program type, against a temporary PostgreSQL database: the same content for a
 * certification and an academic course, exam facts (from the mock exam, else the course setting), advice, confused pairs
 * and cheat sheet from approved study packs only, next class and next due item, recordings linked to a section, the
 * closing activities, Previous and Next, and that nothing unapproved, hidden, locked or unpublished reaches a student
 * (or a staff preview). Skipped unless TEST_DATABASE_URL is set. Users and documents are synthetic; passwords are random
 * per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { isFinalTitle, isTackleHeading } from '../../src/course-home/exam-prep.js';
import { userCredentials, users } from '../../src/db/schema/index.js';
import { studentPack } from '../../src/study-packs/student-pack.js';
import type { StudyPack } from '../../src/study-packs/types.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

const PASSWORD = randomBytes(18).toString('base64url');
const ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  reviewer: DEV_USERS[3]!.email,
  ta: DEV_USERS[4]!.email,
  classmate: 'classmate-home@academiapath.example',
  outsider: 'outsider-home@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type HomeSection = {
  id: string;
  title: string;
  locked: boolean;
  status: string | null;
  activities: Array<{ id: string; title: string; type: string; review: unknown; liveVersion: unknown }>;
  folders: Array<{ id: string; title: string }>;
  completion: Array<{ activityId: string; completed: boolean }>;
  classes: Array<{ eventId: string; number: number; recordings: Array<{ title: string }> }>;
  studyPack: { activityId: string; started: boolean } | null;
};
type Home = {
  programType: string;
  preview: boolean;
  progress: { completedCount: number; totalCount: number } | null;
  nextClass: { id: string; session: { joinUrl: string | null } } | null;
  nextDue: { activityId: string; title: string; dueAt: string } | null;
  sections: HomeSection[];
  closingActivityIds: string[];
  study: {
    moduleCount: number;
    doneCount: number;
    readCount: number;
    current: { number: number; readCount: number; started: boolean; nextSection: { id: string } | null } | null;
    practice: { moduleCount: number };
    exam: { activityId: string } | null;
  } | null;
  examFacts: Record<string, unknown> | null;
  tackle: Array<{ activityId: string; sectionId: string; title: string; items: string[] }>;
  confusedPairs: Array<{ id: string; sectionId: string; items: Array<{ title: string; text: string }> }>;
};
type CourseIds = { course: string; readings: string; practice: string; closing: string; hidden: string; document: string; lesson: string; quiz: string; essay: string; final: string; draft: string; hiddenLesson: string; folder: string };

const FACTS = { questionCount: 60, timeLimitMinutes: 90, passPercent: 65, answersPerQuestion: 4 };
const SECRET = 'NOT-FOR-STUDENTS';
const inDays = (days: number, hours = 0) => new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();

describe('course home rules (unit)', () => {
  it('recognises exam advice headings and final assessments in Spanish and English, and nothing looser', () => {
    for (const title of ['How to tackle the questions', '3. How to answer multiple-choice exam questions', 'Exam tips', 'Test-taking strategies', 'Tips for the exam', 'Cómo abordar las preguntas', 'Consejos para el examen', 'Estrategias para responder el examen']) {
      assert.equal(isTackleHeading(title), true, title);
    }
    for (const title of ['Exam', 'Frequently asked questions', 'Questions', 'Examen', 'Strategy', 'How to light the burner', null]) assert.equal(isTackleHeading(title), false, String(title));
    for (const title of ['Final exam', 'Evaluación final', 'Trabajo final del curso', 'Final test', 'Examen Final']) assert.equal(isFinalTitle(title), true, title);
    for (const title of ['Finalize your profile', 'Lectura final', 'Quiz 1', 'Examen parcial', 'Semifinal test']) assert.equal(isFinalTitle(title), false, title);
  });
});

describe('course home API (AP-PROG-02, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const as = {} as Record<Person, { token: string; csrf: string; id: string }>;
  const cert = {} as CourseIds;
  const academic = {} as CourseIds;

  const request = (who: Person | null, method: Method, url: string, body?: unknown, options: { csrf?: boolean } = {}) => {
    const session = who ? as[who] : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      cookies: session ? { ap_session: session.token } : {},
      headers: { origin: ORIGIN, ...(session && method !== 'GET' && options.csrf !== false ? { 'x-csrf-token': session.csrf } : {}) },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
  };
  const ok = async <T = any>(who: Person, method: Method, url: string, body?: unknown, status = 200): Promise<T> => {
    const res = await request(who, method, url, body);
    assert.equal(res.statusCode, status, `${method} ${url} as ${who}: ${res.body}`);
    return (res.body ? res.json() : null) as T;
  };
  const problem = (res: LightMyRequestResponse, status: number, code: string) => {
    assert.equal(res.statusCode, status, res.body);
    assert.equal(res.json().code, code, res.body);
  };
  const query = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const home = (who: Person, course: CourseIds) => ok<Home>(who, 'GET', `/courses/${course.course}/home`);
  const sectionOf = (view: Home, id: string) => view.sections.find((section) => section.id === id)!;
  const titles = (section: HomeSection) => section.activities.map((activity) => activity.title);
  const approve = async (course: string, activity: string) => {
    await ok('instructor', 'POST', `/courses/${course}/activities/${activity}/submit`);
    await ok('reviewer', 'POST', `/courses/${course}/activities/${activity}/review`, { decision: 'approve' });
  };
  const approvePack = async (course: CourseIds) => {
    await ok('instructor', 'POST', `/courses/${course.course}/activities/${course.document}/study-pack/submit`);
    await ok('reviewer', 'POST', `/courses/${course.course}/activities/${course.document}/study-pack/review`, { decision: 'approve' });
    const [row] = await query<{ pack: StudyPack }>("SELECT pack FROM study_packs WHERE activity_id = $1 AND status = 'approved'", [course.document]);
    return row!.pack;
  };
  const session = (title: string, number: number, startDays: number, unitIds: string[], status = 'published') => ({
    title,
    allDay: false,
    startsAt: inDays(startDays),
    endsAt: inDays(startDays, 2),
    timeZone: 'America/Lima',
    status,
    session: { number, deliveryMode: 'live_online', joinUrl: `https://meet.example.edu/${number}`, unitIds },
  });

  /** The same course twice, once per program type: readings with a document, practice, a final evaluation, a hidden section. */
  async function buildCourse(target: CourseIds, type: 'certification' | 'academic', code: string, termId: string) {
    const program = await ok('admin', 'POST', '/programs', { code, name: `Program ${code}`, type }, 201);
    const sections = [{ title: 'Readings', summary: 'Start here.' }, { title: 'Practice' }, { title: 'Final evaluation' }, { title: SECRET, isVisible: false }];
    const template = await ok('admin', 'POST', '/course-templates', { code: `${code}-T`, programId: program.id, title: `Lighthouse ${code}`, sections }, 201);
    target.course = (await ok('admin', 'POST', '/courses', { programId: program.id, termId, templateId: template.templateId, code: `${code}-1`, status: 'published' }, 201)).id;
    for (const [person, role] of [['instructor', 'instructor'], ['reviewer', 'design_team'], ['ta', 'non_editing_instructor'], ['student', 'student'], ['classmate', 'student']] as const) {
      await ok('admin', 'POST', `/courses/${target.course}/enrollments`, { email: EMAILS[person], role }, 201);
    }
    const items = (await ok<{ items: Array<{ id: string }> }>('admin', 'GET', `/courses/${target.course}/sections`)).items;
    [target.readings, target.practice, target.closing, target.hidden] = items.map((item) => item.id) as [string, string, string, string];
    const add = async (section: string, body: object) => (await ok('instructor', 'POST', `/courses/${target.course}/sections/${section}/activities`, body, 201)).id as string;
    const rubric = [{ title: 'Content', maxPoints: 20 }];
    target.lesson = await add(target.readings, { type: 'page', title: 'Welcome aboard', body: 'Synthetic lesson.' });
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/v1/courses/${target.course}/sections/${target.readings}/documents`,
      payload,
      cookies: { ap_session: as.instructor.token },
      headers: { origin: ORIGIN, 'content-type': contentType, 'x-csrf-token': as.instructor.csrf },
    });
    assert.equal(upload.statusCode, 201, upload.body);
    target.document = upload.json().activityId;
    target.essay = await add(target.practice, { type: 'assignment', title: 'Harbour essay', instructions: 'Write.', dueAt: inDays(5), rubric });
    target.draft = await add(target.practice, { type: 'page', title: `${SECRET} draft`, body: SECRET });
    target.final = await add(target.closing, { type: 'assignment', title: 'Harbour project', instructions: 'Build.', dueAt: inDays(20), rubric });
    target.hiddenLesson = await add(target.hidden, { type: 'page', title: `${SECRET} hidden`, body: SECRET });
    for (const activity of [target.lesson, target.document, target.essay, target.final, target.hiddenLesson]) await approve(target.course, activity);
    target.folder = (await ok('instructor', 'POST', `/courses/${target.course}/sections/${target.readings}/resource-folders`, { title: 'Before class' }, 201)).id;
  }

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-course-home-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    const passwordHash = await hashPassword(PASSWORD);
    for (const person of ['classmate', 'outsider'] as const) {
      const [user] = await database.db.insert(users).values({ email: EMAILS[person], givenName: 'Test', familyName: 'Person' }).returning();
      await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash });
    }
    app = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5' }), database: database.db });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: ORIGIN } });
      assert.equal(res.statusCode, 200, res.body);
      as[person] = { token: res.cookies.find((cookie) => cookie.name === 'ap_session')!.value, csrf: res.json().csrfToken, id: res.json().user.id };
    }
    const term = await ok('admin', 'POST', '/terms', { code: 'T-HOME', name: 'Term home', startsOn: '2026-08-17', endsOn: '2027-12-11' }, 201);
    await buildCourse(cert, 'certification', 'LHC', term.id);
    await buildCourse(academic, 'academic', 'LHA', term.id);
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('access: the course’s members and administrators only, on every endpoint; never cached', async () => {
    const paths = [`/courses/${cert.course}/home`, `/courses/${cert.course}/cheat-sheet`, `/courses/${cert.course}/exam-facts`, `/courses/${cert.course}/activities/${cert.lesson}/position`];
    for (const path of paths) {
      assert.equal((await request(null, 'GET', path)).statusCode, 401, path);
      problem(await request('outsider', 'GET', path), 404, 'NOT_FOUND');
      for (const person of ['student', 'instructor', 'ta', 'reviewer', 'admin'] as const) {
        const res = await request(person, 'GET', path);
        assert.equal(res.statusCode, 200, `${path} as ${person}: ${res.body}`);
        assert.equal(res.headers['cache-control'], 'no-store');
      }
    }
    await query("UPDATE courses SET status = 'draft' WHERE id = $1", [academic.course]);
    problem(await request('student', 'GET', `/courses/${academic.course}/home`), 404, 'NOT_FOUND');
    assert.equal((await home('instructor', academic)).preview, true);
    await query("UPDATE courses SET status = 'published' WHERE id = $1", [academic.course]);
  });

  it('both types return the same approved, visible content to students and to a staff preview, and nothing else', async () => {
    for (const [course, type] of [[cert, 'certification'], [academic, 'academic']] as const) {
      for (const person of ['student', 'instructor', 'ta', 'reviewer', 'admin'] as const) {
        const res = await request(person, 'GET', `/courses/${course.course}/home`);
        const view = res.json() as Home;
        assert.ok(!res.body.includes(SECRET), `${person} gets no unapproved activity and no hidden section`);
        assert.deepEqual([view.programType, view.preview], [type, person !== 'student']);
        assert.deepEqual(view.sections.map((section) => section.title), ['Readings', 'Practice', 'Final evaluation']);
        assert.deepEqual(titles(sectionOf(view, course.practice)), ['Harbour essay']);
        assert.ok(view.sections.every((section) => section.activities.every((activity) => activity.review === null && activity.liveVersion === null)), 'the student shape, without review data');
        assert.deepEqual(sectionOf(view, course.readings).folders, [], 'an empty folder is not shown');
        // The draft study pack is nobody's yet.
        assert.ok(view.sections.every((section) => section.studyPack === null));
        assert.deepEqual([view.examFacts, view.tackle, view.confusedPairs], [null, [], []]);
        assert.deepEqual(await ok(person, 'GET', `/courses/${course.course}/cheat-sheet`), { items: [] });
        assert.deepEqual(view.closingActivityIds, [course.final], 'found by the section title');
        assert.deepEqual(view.nextDue && [view.nextDue.activityId, view.nextDue.title], [course.essay, 'Harbour essay']);
        if (person === 'student') assert.deepEqual([view.progress?.completedCount, view.progress?.totalCount], [0, 4]);
        else assert.equal(view.progress, null, 'a preview has nobody’s progress');
      }
    }
    // An edit to approved content stays with the team until it is approved again.
    await ok('instructor', 'PUT', `/courses/${cert.course}/activities/${cert.lesson}`, { title: `${SECRET} edit`, body: SECRET });
    for (const person of ['student', 'instructor'] as const) assert.ok(!(await request(person, 'GET', `/courses/${cert.course}/home`)).body.includes(SECRET));
    await ok('instructor', 'PUT', `/courses/${cert.course}/activities/${cert.lesson}`, { title: 'Welcome aboard', body: 'Synthetic lesson.' });
    await approve(cert.course, cert.lesson);
  });

  it('exam facts: content editors set them for a certification course without a mock exam; validated and audited', async () => {
    const url = `/courses/${cert.course}/exam-facts`;
    assert.deepEqual(await ok('student', 'GET', url), { examFacts: null });
    for (const person of ['student', 'ta'] as const) problem(await request(person, 'PUT', url, FACTS), 403, 'FORBIDDEN');
    problem(await request('outsider', 'PUT', url, FACTS), 404, 'NOT_FOUND');
    assert.equal((await request(null, 'PUT', url, FACTS)).statusCode, 401);
    assert.equal((await request('instructor', 'PUT', url, FACTS, { csrf: false })).statusCode, 403);
    for (const bad of [{ ...FACTS, questionCount: 0 }, { ...FACTS, passPercent: 101 }, { ...FACTS, answersPerQuestion: 1 }, { ...FACTS, timeLimitMinutes: 1.5 }, { questionCount: 10 }, { ...FACTS, extra: 1 }]) {
      problem(await request('instructor', 'PUT', url, bad), 400, 'VALIDATION_ERROR');
    }
    problem(await request('instructor', 'PUT', `/courses/${academic.course}/exam-facts`, FACTS), 409, 'EXAM_FACTS_NOT_AVAILABLE');
    const saved = { examFacts: { ...FACTS, source: 'course_setting', mockExam: null } };
    assert.deepEqual(await ok('instructor', 'PUT', url, FACTS), saved);
    assert.deepEqual(await ok('reviewer', 'PUT', url, { ...FACTS, questionCount: 50 }), { examFacts: { ...saved.examFacts, questionCount: 50 } });
    assert.deepEqual((await home('student', cert)).examFacts, { ...saved.examFacts, questionCount: 50 });
    const audit = await query<{ metadata: unknown }>("SELECT metadata FROM audit_log WHERE action = 'course_exam_facts.updated' AND entity_id = $1 ORDER BY created_at", [cert.course]);
    assert.equal(audit.length, 2);
    assert.ok(JSON.stringify(audit[1]!.metadata).includes('"questionCount":60'), 'the values before');
  });

  it('approved study packs fill the exam facts, the advice, the pairs and the cheat sheet of a certification course only', async () => {
    const packUrl = `/courses/${cert.course}/activities/${cert.document}/study-pack`;
    // The course team names the document's advice section, and leaves one key point out.
    const { revision, pack: draft } = (await ok<{ working: { revision: number; pack: StudyPack } }>('instructor', 'GET', packUrl)).working;
    const advice = draft.modules[1]!.sections[1]!;
    const excluded = draft.modules[0]!.sections.flatMap((section) => section.keyPoints)[0]!;
    await ok('instructor', 'PATCH', packUrl, {
      revision,
      edits: [
        { target: 'section', id: advice.id, title: 'How to tackle the questions' },
        { target: 'keyPoint', id: excluded.id, excluded: true },
        { target: 'mockExam', id: 'mockExam', questionCount: 10, timeLimitMinutes: 25, passPercent: 75 },
      ],
    });
    for (const person of ['student', 'instructor'] as const) assert.deepEqual(await ok(person, 'GET', `/courses/${cert.course}/cheat-sheet`), { items: [] }, 'still a draft');
    const pack = await approvePack(cert);
    await approvePack(academic);

    const view = await home('student', cert);
    assert.deepEqual(view.examFacts, { questionCount: 10, timeLimitMinutes: 25, passPercent: 75, answersPerQuestion: 4, source: 'mock_exam', mockExam: { activityId: cert.document, title: 'Handbook', modules: ['Readings'] } });
    problem(await request('instructor', 'PUT', `/courses/${cert.course}/exam-facts`, FACTS), 409, 'EXAM_FACTS_FROM_MOCK_EXAM');
    assert.equal(sectionOf(view, cert.readings).studyPack?.activityId, cert.document);
    assert.deepEqual(view.tackle.map((entry) => [entry.activityId, entry.sectionId, entry.title]), [[cert.document, advice.id, 'How to tackle the questions']]);
    assert.ok(view.tackle[0]!.items.some((item) => item.startsWith('Check the fuel level')), 'the document’s own words');
    const comparisons = pack.modules.flatMap((module) => module.sections.flatMap((section) => section.cards.flatMap((card) => card.blocks).filter((block) => block.kind === 'comparison').map((block) => ({ id: block.id, sectionId: section.id }))));
    assert.ok(comparisons.length > 0);
    assert.deepEqual(view.confusedPairs.map(({ id, sectionId }) => ({ id, sectionId })), comparisons);

    const sheet = await ok('student', 'GET', `/courses/${cert.course}/cheat-sheet`);
    assert.deepEqual(sheet, await ok('instructor', 'GET', `/courses/${cert.course}/cheat-sheet`), 'staff see the student’s cheat sheet');
    assert.equal(sheet.items.length, 1);
    assert.deepEqual([sheet.items[0].courseSectionId, sheet.items[0].courseSectionTitle, sheet.items[0].title], [cert.readings, 'Readings', 'Handbook']);
    const cards = sheet.items[0].cards as Array<{ sectionId: string; keyPoints: Array<{ id: string }>; terms: Array<{ id: string }> }>;
    const visible = pack.modules.filter((module) => !module.excluded);
    assert.deepEqual(cards.flatMap((card) => card.keyPoints.map((point) => point.id)), visible.flatMap((module) => module.sections.flatMap((section) => section.keyPoints.filter((point) => !point.excluded).map((point) => point.id))));
    assert.ok(!JSON.stringify(sheet).includes(`"${excluded.id}"`), 'an excluded key point never appears');
    assert.deepEqual(cards.flatMap((card) => card.terms.map((term) => term.id)).sort(), visible.flatMap((module) => module.keyTerms.filter((term) => !term.excluded).map((term) => term.id)).sort());
    assert.ok(!/"(correct|explanation|options|excluded)"/.test(JSON.stringify([view, sheet])), 'no answer keys or staff fields');
    assert.ok(!/"source"/.test(JSON.stringify([view.tackle, view.confusedPairs, sheet])), 'no source pages');

    // AP-REBUILD-01 C1: the study steps, the same for a student and a staff preview, on both types of course.
    const modules = studentPack(pack, 'Readings').modules;
    assert.deepEqual(view.study?.current, {
      activityId: cert.document,
      language: 'en',
      moduleId: modules[0]!.id,
      number: 1,
      title: modules[0]!.title,
      readCount: 0,
      sectionCount: modules[0]!.sections.length,
      remainingMinutes: modules[0]!.readingMinutes,
      nextSection: { id: modules[0]!.sections[0]!.id, title: modules[0]!.sections[0]!.title },
      started: false,
    });
    assert.deepEqual([modules.length, view.study?.moduleCount, view.study?.doneCount, view.study?.practice.moduleCount], [1, 1, 0, 1]);
    assert.deepEqual(view.study?.exam, { activityId: cert.document, title: 'Handbook', questionCount: 10, timeLimitMinutes: 25, passPercent: 75, modules: ['Readings'] });
    assert.deepEqual((await home('instructor', cert)).study, view.study);

    // The academic home has the same study pack and none of the exam prep.
    const other = await home('student', academic);
    assert.equal(other.study?.exam?.activityId, academic.document, 'the mock exam is a study step of every course');
    assert.equal(sectionOf(other, academic.readings).studyPack?.activityId, academic.document);
    assert.deepEqual([other.examFacts, other.tackle, other.confusedPairs], [null, [], []]);

    // A hidden document takes its study pack away, and the course setting shows again.
    await query('UPDATE activities SET is_visible = false WHERE id = $1', [cert.document]);
    for (const person of ['student', 'instructor'] as const) {
      const hidden = await home(person, cert);
      assert.equal(hidden.study, null);
      assert.deepEqual([hidden.examFacts?.source, hidden.tackle, hidden.confusedPairs, sectionOf(hidden, cert.readings).studyPack], ['course_setting', [], [], null]);
      assert.deepEqual(await ok(person, 'GET', `/courses/${cert.course}/cheat-sheet`), { items: [] });
    }
    await query('UPDATE activities SET is_visible = true WHERE id = $1', [cert.document]);
  });

  it('status, completion, study pack progress and the next due item follow the student alone', async () => {
    const sectionId = (await query<{ pack: StudyPack }>("SELECT pack FROM study_packs WHERE activity_id = $1 AND status = 'approved'", [academic.document]))[0]!.pack.modules[0]!.sections[0]!.id;
    assert.equal(sectionOf(await home('student', academic), academic.readings).status, 'not_started');
    await ok('student', 'PUT', `/courses/${academic.course}/activities/${academic.document}/study-pack/student/me/sections/${sectionId}`, { read: true });
    assert.equal(sectionOf(await home('student', academic), academic.readings).status, 'in_progress', 'reading the study pack starts the section');
    const reading = (await home('student', academic)).study!;
    assert.deepEqual([reading.readCount, reading.current?.readCount, reading.current?.started, reading.current?.nextSection?.id === sectionId], [1, 1, true, false]);
    assert.equal((await home('classmate', academic)).study!.readCount, 0);
    for (const activity of [academic.lesson, academic.document]) await ok('student', 'PUT', `/courses/${academic.course}/activities/${activity}/completion`, { completed: true });
    await ok('student', 'POST', `/courses/${academic.course}/activities/${academic.essay}/submissions`, { body: 'My essay.' }, 201);
    const mine = await home('student', academic);
    assert.deepEqual(mine.sections.map((section) => section.status), ['done', 'done', 'not_started']);
    assert.equal(mine.nextDue?.activityId, academic.final, 'the submitted essay is no longer due');
    assert.deepEqual(sectionOf(mine, academic.readings).completion.map((entry) => entry.completed), [true, true]);
    const classmate = await home('classmate', academic);
    assert.deepEqual(classmate.sections.map((section) => section.status), ['not_started', 'not_started', 'not_started']);
    assert.deepEqual((await home('instructor', academic)).sections.map((section) => section.status), [null, null, null]);
  });

  it('next class and recordings: published classes only, and only recordings staff linked to the section', async () => {
    const events = `/courses/${academic.course}/calendar/events`;
    const add = async (body: object, recording?: string) => {
      const id = (await ok('instructor', 'POST', events, body, 201)).id as string;
      if (recording) await ok('instructor', 'POST', `/calendar/events/${id}/recordings`, { title: recording, url: `https://video.example.edu/${encodeURIComponent(recording)}` }, 201);
      return id;
    };
    const past = await add(session('Class 1', 1, -7, [academic.readings]), 'Class 1 video');
    await add(session('Class 2', 2, -6, []), 'Unlinked video');
    await add(session(`${SECRET} class`, 3, 1, [academic.readings], 'hidden'), `${SECRET} video`);
    await add(session('Class 5', 5, 6, [academic.practice]));
    const next = await add(session('Class 4', 4, 3, [academic.practice, academic.hidden]));
    for (const person of ['student', 'instructor', 'admin'] as const) {
      const res = await request(person, 'GET', `/courses/${academic.course}/home`);
      const view = res.json() as Home;
      assert.ok(!res.body.includes(SECRET) && !res.body.includes('Unlinked video'), 'no hidden class or section, and no guessed link');
      assert.equal(view.nextClass?.id, next);
      assert.equal(view.nextClass?.session.joinUrl, 'https://meet.example.edu/4');
      assert.deepEqual(view.sections.map((section) => section.classes.map((entry) => [entry.eventId, entry.number, entry.recordings.map((recording) => recording.title)])), [[[past, 1, ['Class 1 video']]], [], []]);
    }
    assert.equal((await home('student', cert)).nextClass, null, 'another course’s classes never show');
  });

  it('a locked section keeps its title and status and nothing inside it', async () => {
    await ok('admin', 'PUT', `/courses/${cert.course}/sections/${cert.readings}/prerequisites`, { requiredSectionIds: [cert.practice] });
    const res = await request('student', 'GET', `/courses/${cert.course}/home`);
    const view = res.json() as Home;
    const readings = sectionOf(view, cert.readings);
    assert.deepEqual([readings.locked, readings.activities, readings.folders, readings.completion, readings.classes, readings.studyPack], [true, [], [], [], [], null]);
    assert.deepEqual([view.examFacts?.source, view.tackle, view.confusedPairs], ['course_setting', [], []], 'nothing of its study pack either');
    assert.deepEqual(await ok('student', 'GET', `/courses/${cert.course}/cheat-sheet`), { items: [] });
    problem(await request('student', 'GET', `/courses/${cert.course}/activities/${cert.lesson}/position`), 403, 'SECTION_LOCKED');
    const essay = await ok('student', 'GET', `/courses/${cert.course}/activities/${cert.essay}/position`);
    assert.deepEqual([essay.position, essay.total, essay.previous], [1, 2, null], 'Previous never leads into a locked section');
    assert.equal(sectionOf(await home('instructor', cert), cert.readings).locked, false, 'a preview is not locked');
    await ok('admin', 'PUT', `/courses/${cert.course}/sections/${cert.readings}/prerequisites`, { requiredSectionIds: [] });
  });

  it('Previous and Next follow the course home order; staff also move through drafts, unless previewing', async () => {
    const at = (who: Person, activity: string, view = '') => ok(who, 'GET', `/courses/${cert.course}/activities/${activity}/position${view}`);
    const walk = async (who: Person, view = '') => {
      const seen: string[] = [];
      let current: string | null = cert.lesson;
      while (current) {
        const position = await at(who, current, view);
        seen.push(current);
        assert.equal(position.position, seen.length);
        assert.equal(position.previous?.activityId ?? null, seen.at(-2) ?? null);
        current = position.next?.activityId ?? null;
      }
      return seen;
    };
    const students = [cert.lesson, cert.document, cert.essay, cert.final];
    assert.deepEqual(await walk('student'), students);
    assert.deepEqual(await walk('instructor', '?view=student'), students);
    assert.deepEqual(await walk('instructor'), [cert.lesson, cert.document, cert.essay, cert.draft, cert.final, cert.hiddenLesson]);
    // An activity in a folder comes after the section's own activities.
    await ok('instructor', 'PUT', `/courses/${cert.course}/activities/${cert.lesson}/organization`, { folderId: cert.folder });
    assert.equal((await at('student', cert.document)).next.activityId, cert.lesson);
    assert.deepEqual(sectionOf(await home('student', cert), cert.readings).folders.map((folder) => folder.title), ['Before class']);
    for (const hidden of [cert.draft, cert.hiddenLesson]) {
      problem(await request('student', 'GET', `/courses/${cert.course}/activities/${hidden}/position`), 404, 'NOT_FOUND');
      problem(await request('instructor', 'GET', `/courses/${cert.course}/activities/${hidden}/position?view=student`), 404, 'NOT_FOUND');
    }
    assert.deepEqual(await at('student', cert.essay, '?view=student'), await at('student', cert.essay));
    problem(await request('student', 'GET', `/courses/${cert.course}/activities/${cert.essay}/position?view=staff`), 400, 'VALIDATION_ERROR');
  });
});
