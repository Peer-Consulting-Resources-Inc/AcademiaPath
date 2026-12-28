/**
 * AP-TERM-01 copying a course's content into a new term's offering, against a temporary PostgreSQL database: who may copy
 * (administrators and the target's design team; sources the caller can edit), the preview (counts, documents, every
 * date with its new value), what is and is not copied, dates moved by the difference between the terms' start dates,
 * approved items staying approved and everything else becoming a draft, document files really duplicated, the study pack
 * (team items included) opened by a student once the offering is published, appending, and resuming after an
 * interruption without duplicating anything. Skipped unless TEST_DATABASE_URL is set (the date helpers always run).
 * Synthetic users and content; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { shiftDate, shiftWallClock, startOfDay } from '../../src/calendar/time.js';
import { loadConfig } from '../../src/config.js';
import { daysBetween, matchSections } from '../../src/course-copy/preview.js';
import {
  activities,
  activityCompletions,
  announcements,
  auditLog,
  calendarEventUnits,
  calendarEvents,
  courseCertificatePolicies,
  courseExamFacts,
  courseCopies,
  courseCopyItems,
  courseDocuments,
  documentSearchPages,
  documentStorageIntents,
  enrollments,
  quizAttempts,
  quizQuestions,
  resourceFolders,
  rubricTemplates,
  sectionPrerequisites,
  sections,
  studyPackNotes,
  studyPacks,
  userCredentials,
  users,
} from '../../src/db/schema/index.js';
import { LocalDocumentStorage } from '../../src/documents/storage.js';
import type { StudyPack } from '../../src/study-packs/types.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

describe('content copy date helpers', () => {
  it('moves instants by whole days at the same wall-clock time, across daylight-saving changes', () => {
    // 09:00 in New York before and after the March change (UTC-5, then UTC-4).
    assert.equal(shiftWallClock(new Date('2026-03-02T14:00:00Z'), 14, 'America/New_York').toISOString(), '2026-03-16T13:00:00.000Z');
    assert.equal(shiftWallClock(new Date('2026-03-16T13:00:00Z'), -14, 'America/New_York').toISOString(), '2026-03-02T14:00:00.000Z');
    // Lima has no daylight-saving time: exactly 168 days of 24 hours.
    assert.equal(shiftWallClock(new Date('2026-03-20T15:00:00Z'), 168, 'America/Lima').toISOString(), '2026-09-04T15:00:00.000Z');
    assert.equal(shiftWallClock(new Date('2026-03-20T15:00:00Z'), 0, 'America/Lima').toISOString(), '2026-03-20T15:00:00.000Z');
    assert.equal(shiftDate('2026-12-30', 3), '2027-01-02');
    assert.equal(shiftDate('2026-03-01', -1), '2026-02-28');
    assert.equal(daysBetween('2026-03-02', '2026-08-17'), 168);
    assert.equal(daysBetween('2026-08-17', '2026-03-02'), -168);
  });

  it('places a source section in an empty section of the same title, each used once, in order', () => {
    const source = [
      { id: 's1', title: 'Unit 1' },
      { id: 's2', title: ' unit  2 ' },
      { id: 's3', title: 'Unit 1' },
      { id: 's4', title: 'Unit 3' },
    ];
    const target = [
      { id: 't1', title: 'UNIT 1', empty: true },
      { id: 't2', title: 'Unit 2', empty: true },
      { id: 't3', title: 'Unit 3', empty: false },
    ];
    assert.deepEqual([...matchSections(source, target)], [
      ['s1', 't1'],
      ['s2', 't2'],
    ]);
  });
});

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  reviewer: DEV_USERS[3]!.email,
  assistant: DEV_USERS[4]!.email,
  outsider: 'outsider.copy@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
type Copy = { id: string; status: 'running' | 'completed'; done: number; total: number; counts: Record<'lessons' | 'links' | 'documents' | 'quizzes' | 'assignments', number> & Record<string, number>; skipped: Array<{ title: string; reason: string }>; shiftDays: number };

const EXAM_FACTS = { questionCount: 60, timeLimitMinutes: 75, passPercent: 70, answersPerQuestion: 4 };
/** 2026-03-02 → 2026-08-17. */
const SHIFT = 168;
const SOURCE_DUE = '2026-03-20T15:00:00.000Z';
const SOURCE_LATE = '2026-03-22T15:00:00.000Z';

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  const problem = res.json();
  assert.equal(problem.title, STATUS_CODES[status]);
  assert.equal(problem.code, code);
}
function expectStatus(res: LightMyRequestResponse, status = 200) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}

describe('AP-TERM-01 copy a course into a new term', { skip: !testServerUrl }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  /** Document storage that can be told to fail writes (an interrupted copy). */
  const failing = { puts: false };
  const sessions = new Map<Person, { token: string; csrfToken: string }>();
  const ids: Record<string, string> = {};

  const call = (who: Person | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, options: { payload?: object; csrf?: boolean } = {}) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method !== 'GET' && current && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const ok = async (who: Person, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, status = 200) => expectStatus(await call(who, method, url, payload ? { payload } : {}), status);
  const create = async (courseId: string, sectionId: string, body: object) => (await ok('instructor', 'POST', `/courses/${courseId}/sections/${sectionId}/activities`, body, 201)).id as string;
  const approve = async (courseId: string, activityId: string) => {
    await ok('instructor', 'POST', `/courses/${courseId}/activities/${activityId}/submit`);
    await ok('reviewer', 'POST', `/courses/${courseId}/activities/${activityId}/review`, { decision: 'approve' });
  };
  const copyUrl = (course = ids.target!) => `/courses/${course}/content-copy`;
  const runToEnd = async (who: Person, copyId: string, course = ids.target!) => {
    let copy: Copy;
    let requests = 0;
    do {
      copy = await ok(who, 'POST', `${copyUrl(course)}/batches`, { copyId });
      requests += 1;
      assert.ok(requests < 100, 'the copy finishes');
    } while (copy.status === 'running');
    return { copy, requests };
  };
  const targetActivities = (courseId: string) =>
    database.db
      .select({ activity: activities, sectionTitle: sections.title })
      .from(activities)
      .innerJoin(sections, eq(sections.id, activities.sectionId))
      .where(eq(sections.courseId, courseId))
      .orderBy(asc(sections.position), asc(activities.position));
  const storedFiles = async () => (await readdir(storageDir)).filter((name) => !name.startsWith('.'));

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-course-copy-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    const [outsider] = await database.db.insert(users).values({ email: EMAILS.outsider, givenName: 'Test', familyName: 'Outsider' }).returning();
    await database.db.insert(userCredentials).values({ userId: outsider!.id, passwordHash: await hashPassword(PASSWORD) });
    const local = new LocalDocumentStorage(storageDir, { createRoot: true });
    const storage = {
      put: (bytes: Uint8Array, key?: string) => (failing.puts ? Promise.reject(new Error('simulated storage failure')) : local.put(bytes, key)),
      read: (key: string) => local.read(key),
      remove: (key: string) => local.remove(key),
      exists: (key: string) => local.exists(key),
    };
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5', INSTITUTION_TIME_ZONE: 'America/Lima' }),
      database: database.db,
      documents: { storage },
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken });
    }
    const program = await ok('admin', 'POST', '/programs', { code: 'CP-OPS', name: 'Copy program', type: 'certification' }, 201);
    const spring = await ok('admin', 'POST', '/terms', { code: 'CP-2026-1', name: '2026-I', startsOn: '2026-03-02', endsOn: '2026-07-10' }, 201);
    const fall = await ok('admin', 'POST', '/terms', { code: 'CP-2026-2', name: '2026-II', startsOn: '2026-08-17', endsOn: '2026-12-11' }, 201);
    const subject = (await ok('admin', 'POST', '/course-templates', { code: 'CP-101', programId: program.id, title: 'Harbour operations', sections: [{ title: 'Unit 1' }, { title: 'Unit 2' }] }, 201)).templateId;
    const otherSubject = (await ok('admin', 'POST', '/course-templates', { code: 'CP-900', programId: program.id, title: 'Other subject', sections: [{ title: 'Week 1' }] }, 201)).templateId;
    const course = async (termId: string, templateId: string, code: string, status: string) => (await ok('admin', 'POST', '/courses', { programId: program.id, termId, templateId, code, status }, 201)).id as string;
    Object.assign(ids, { program: program.id, fall: fall.id, subject });
    ids.source = await course(spring.id, subject, 'CP-101-A', 'published');
    ids.target = await course(fall.id, subject, 'CP-101-B', 'draft');
    ids.other = await course(fall.id, otherSubject, 'CP-900-A', 'draft');
    const enroll = (courseId: string, person: Person, role: string) => ok('admin', 'POST', `/courses/${courseId}/enrollments`, { email: EMAILS[person], role }, 201);
    for (const [person, role] of [['instructor', 'instructor'], ['reviewer', 'design_team'], ['assistant', 'non_editing_instructor'], ['student', 'student']] as const) await enroll(ids.source, person, role);
    for (const [person, role] of [['reviewer', 'design_team'], ['instructor', 'instructor'], ['student', 'student']] as const) await enroll(ids.target, person, role);
    await enroll(ids.other, 'instructor', 'instructor');

    // The source offering: every kind of content, in every review state.
    [ids.unit1, ids.unit2] = (await ok('admin', 'GET', `/courses/${ids.source}/sections`)).items.map((section: { id: string }) => section.id);
    await database.db.update(sections).set({ summary: 'Foundations of harbour work.' }).where(eq(sections.id, ids.unit1!));
    ids.unit3 = (await ok('admin', 'POST', `/courses/${ids.source}/sections`, { title: 'Unit 3 · Extra', summary: 'Optional practice.', isVisible: true }, 201)).id;
    ids.folder = (await ok('instructor', 'POST', `/courses/${ids.source}/sections/${ids.unit1}/resource-folders`, { title: 'Readings' }, 201)).id;
    ids.welcome = await create(ids.source, ids.unit1!, { type: 'page', title: 'Welcome', body: 'Approved welcome text.' });
    await approve(ids.source, ids.welcome);
    await ok('instructor', 'PUT', `/courses/${ids.source}/activities/${ids.welcome}`, { title: 'Welcome (revised)', body: 'Revised welcome text, not reviewed yet.' });
    ids.link = await create(ids.source, ids.unit1!, { type: 'link', title: 'Tide tables', url: 'https://www.example.org/tides', description: 'Reference.', kind: 'website', folderId: ids.folder });
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Harbour handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
    const upload = await app.inject({ method: 'POST', url: `/api/v1/courses/${ids.source}/sections/${ids.unit1}/documents`, payload, cookies: { [COOKIE]: current.token }, headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken } });
    ids.document = expectStatus(upload, 201).activityId;
    const pack = `/courses/${ids.source}/activities/${ids.document}/study-pack`;
    const draft = (await ok('instructor', 'GET', pack)).working;
    await ok('instructor', 'POST', `${pack}/terms`, { revision: draft.revision, moduleId: 'm1', term: 'Beacon log', definition: 'The book where each keeper records every lamp lighting and fault.' }, 201);
    await ok('instructor', 'POST', `${pack}/submit`);
    await ok('reviewer', 'POST', `${pack}/review`, { decision: 'approve' });
    await approve(ids.source!, ids.document!);
    ids.quiz = await create(ids.source, ids.unit2!, { type: 'quiz', title: 'Checkpoint quiz', attemptLimit: 2 });
    for (const prompt of ['Which log records lamp faults?', 'Which table gives the tides?']) {
      await ok('instructor', 'POST', `/courses/${ids.source}/activities/${ids.quiz}/questions`, { type: 'single_choice', prompt, points: 2, options: [{ text: 'The right one', isCorrect: true }, { text: 'Another one', isCorrect: false }] }, 201);
    }
    await approve(ids.source, ids.quiz);
    ids.assignment = await create(ids.source, ids.unit2!, { type: 'assignment', title: 'Harbour map', instructions: 'Map the harbour services.', dueAt: SOURCE_DUE, lateUntil: SOURCE_LATE, rubric: [{ title: 'Accuracy', maxPoints: 10 }] });
    await ok('instructor', 'POST', `/courses/${ids.source}/activities/${ids.assignment}/submit`);
    ids.returned = await create(ids.source, ids.unit3!, { type: 'page', title: 'Facilitator notes', body: 'Notes for the team.' });
    await ok('instructor', 'POST', `/courses/${ids.source}/activities/${ids.returned}/submit`);
    await ok('reviewer', 'POST', `/courses/${ids.source}/activities/${ids.returned}/review`, { decision: 'return', comment: 'Add the timing.' });
    await ok('instructor', 'POST', `/courses/${ids.source}/rubric-templates`, { title: 'Essay rubric', criteria: [{ title: 'Content', description: 'Correct ideas', maxPoints: 10 }] }, 201);
    const policy = await ok('admin', 'GET', `/courses/${ids.source}/certificate-policy`);
    const [editor] = await database.db.select({ id: users.id }).from(users).where(eq(users.email, EMAILS.instructor));
    // AP-SCORM-02: exam facts typed before the document's mock exam was approved (which has its own settings).
    await database.db.insert(courseExamFacts).values({ courseId: ids.source!, ...EXAM_FACTS, updatedByUserId: editor!.id });
    await ok('instructor', 'PUT', `/courses/${ids.source}/certificate-policy`, { expectedVersion: policy.version, enabled: true, requireCompletion: true, requireFinalGrade: false, minimumGradePercent: null, issuerName: 'Synthetic University' });
    const author = (await database.db.select({ id: users.id }).from(users).where(eq(users.email, EMAILS.instructor)))[0]!.id;
    await database.db.insert(announcements).values([
      { scope: 'course', courseId: ids.source, title: 'Welcome aboard', body: 'The term starts today.', status: 'published', publishAt: new Date('2026-03-02T13:00:00Z'), createdByUserId: author, updatedByUserId: author },
      { scope: 'course', courseId: ids.source, title: 'Midterm reminder', body: 'Draft for later.', status: 'draft', createdByUserId: author, updatedByUserId: author },
      { scope: 'course', courseId: ids.source, title: 'Old news', body: 'Archived.', status: 'archived', publishAt: new Date('2026-03-03T13:00:00Z'), archivedAt: new Date('2026-04-01T13:00:00Z'), createdByUserId: author, updatedByUserId: author },
    ]);
    const [session] = await database.db
      .insert(calendarEvents)
      .values({
        scope: 'course',
        courseId: ids.source,
        title: 'Session 1',
        allDay: false,
        startsAt: new Date('2026-03-09T14:00:00Z'),
        endsAt: new Date('2026-03-09T16:00:00Z'),
        timeZone: 'America/Lima',
        status: 'published',
        publishedAt: new Date('2026-03-01T12:00:00Z'),
        sessionNumber: 1,
        sessionMode: 'live_online',
        joinUrl: 'https://classroom.example.org/session-1',
        sessionActivityId: ids.welcome,
        createdByUserId: author,
        updatedByUserId: author,
      })
      .returning();
    await database.db.insert(calendarEventUnits).values({ eventId: session!.id, courseId: ids.source, sectionId: ids.unit1! });
    await database.db.insert(calendarEvents).values([
      { scope: 'course', courseId: ids.source, title: 'Field day', allDay: true, startDate: '2026-03-16', endDate: '2026-03-17', startsAt: startOfDay('2026-03-16', 'America/Lima'), endsAt: startOfDay('2026-03-18', 'America/Lima'), timeZone: 'America/Lima', status: 'hidden', createdByUserId: author, updatedByUserId: author },
      { scope: 'course', courseId: ids.source, title: 'Cancelled visit', allDay: false, startsAt: new Date('2026-03-11T14:00:00Z'), endsAt: new Date('2026-03-11T15:00:00Z'), timeZone: 'America/Lima', status: 'cancelled', cancelledAt: new Date('2026-03-05T12:00:00Z'), createdByUserId: author, updatedByUserId: author },
    ]);
    // A student's own work in the source, which is never copied.
    await ok('student', 'PUT', `/courses/${ids.source}/activities/${ids.welcome}/completion`);
    await ok('student', 'POST', `/courses/${ids.source}/activities/${ids.quiz}/attempts`, undefined, 201);
    await ok('student', 'PUT', `/courses/${ids.source}/activities/${ids.document}/study-pack/student/me/notes/m1s1`, { body: 'My private note.' });
    // Unit 2 opens once unit 1 is complete (set after the student's work).
    await ok('admin', 'PUT', `/courses/${ids.source}/sections/${ids.unit2}/prerequisites`, { requiredSectionIds: [ids.unit1] });
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('administrators and the target course design team only; sources are courses the caller can edit, same subject first', async () => {
    const start = { sourceCourseId: ids.source };
    const urls: Array<['GET' | 'POST', string, object | undefined]> = [
      ['GET', `${copyUrl()}/sources`, undefined],
      ['GET', `${copyUrl()}/preview?sourceCourseId=${ids.source}`, undefined],
      ['GET', copyUrl(), undefined],
      ['POST', copyUrl(), start],
      ['POST', `${copyUrl()}/batches`, { copyId: randomUUID() }],
    ];
    for (const [method, url, payload] of urls) {
      expectProblem(await call(null, method, url, payload ? { payload } : {}), 401, 'UNAUTHENTICATED');
      // The target's instructor may not copy; its student, and people without a role, do not see the draft course.
      expectProblem(await call('instructor', method, url, payload ? { payload } : {}), 403, 'FORBIDDEN');
      expectProblem(await call('student', method, url, payload ? { payload } : {}), 404, 'NOT_FOUND');
      expectProblem(await call('assistant', method, url, payload ? { payload } : {}), 404, 'NOT_FOUND');
      expectProblem(await call('outsider', method, url, payload ? { payload } : {}), 404, 'NOT_FOUND');
      if (method === 'POST') expectProblem(await call('reviewer', method, url, { payload: payload!, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    }
    // The design team sees the courses it can edit (not the other subject's course, where it has no role).
    const forReviewer = (await ok('reviewer', 'GET', `${copyUrl()}/sources`)).items;
    assert.deepEqual(
      forReviewer.map((row: { code: string; sameSubject: boolean }) => [row.code, row.sameSubject]),
      [['CP-101-A', true]],
    );
    assert.equal(forReviewer[0].activityCount, 6);
    assert.deepEqual(forReviewer[0].term, { id: forReviewer[0].term.id, code: 'CP-2026-1', name: '2026-I', startsOn: '2026-03-02' });
    // Administrators may copy from any course: same subject first.
    assert.deepEqual(
      (await ok('admin', 'GET', `${copyUrl()}/sources`)).items.map((row: { code: string; sameSubject: boolean }) => [row.code, row.sameSubject]),
      [
        ['CP-101-A', true],
        ['CP-900-A', false],
      ],
    );
    // Sources the caller cannot edit (or see), and the course itself.
    expectProblem(await call('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${ids.other}`), 422, 'COPY_SOURCE_UNAVAILABLE');
    expectProblem(await call('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${randomUUID()}`), 422, 'COPY_SOURCE_UNAVAILABLE');
    expectProblem(await call('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${ids.target}`), 422, 'COPY_SOURCE_INVALID');
    expectProblem(await call('reviewer', 'POST', copyUrl(), { payload: { sourceCourseId: ids.other } }), 422, 'COPY_SOURCE_UNAVAILABLE');
    assert.deepEqual(await ok('reviewer', 'GET', copyUrl()), { copy: null });
  });

  it('previews counts per type, the documents and every date with its new value, writing nothing', async () => {
    const before = (await database.db.select({ n: count() }).from(courseCopies))[0]!.n;
    const plain = await ok('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${ids.source}`);
    assert.equal(plain.shiftDays, SHIFT);
    assert.deepEqual([plain.appendRequired, plain.targetActivityCount], [false, 0]);
    assert.deepEqual(plain.available, { announcements: 2, calendarEvents: 2 });
    assert.deepEqual(plain.counts, {
      sections: 3,
      sectionsReused: 2,
      prerequisites: 1,
      folders: 1,
      lessons: 2,
      links: 1,
      documents: 1,
      quizzes: 1,
      questions: 2,
      assignments: 1,
      rubricTemplates: 1,
      studyPacks: 1,
      certificatePolicy: 1,
      examFacts: 1,
      scormPackages: 0,
      announcements: 0,
      calendarEvents: 0,
    });
    assert.equal(plain.documents.length, 1);
    assert.deepEqual(
      { ...plain.documents[0], byteSize: plain.documents[0].byteSize > 0 },
      { activityId: ids.document, sectionTitle: 'Unit 1', title: plain.documents[0].title, fileName: 'Harbour handbook.pdf', format: 'pdf', byteSize: true, mainStudyDocument: true, approved: true, studyPack: 'approved' },
    );
    assert.deepEqual(plain.dates, [
      { kind: 'assignment_due', title: 'Harbour map', from: SOURCE_DUE, to: '2026-09-04T15:00:00.000Z' },
      { kind: 'assignment_late_until', title: 'Harbour map', from: SOURCE_LATE, to: '2026-09-06T15:00:00.000Z' },
    ]);
    const full = await ok('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${ids.source}&announcements=true&calendarEvents=true`);
    assert.deepEqual([full.counts.announcements, full.counts.calendarEvents], [2, 2]);
    assert.deepEqual(
      full.dates.filter((date: { kind: string }) => !date.kind.startsWith('assignment')),
      [
        { kind: 'announcement_publish', title: 'Welcome aboard', from: '2026-03-02T13:00:00.000Z', to: '2026-08-17T13:00:00.000Z' },
        { kind: 'event_start', title: 'Session 1', from: '2026-03-09T14:00:00.000Z', to: '2026-08-24T14:00:00.000Z' },
        { kind: 'event_end', title: 'Session 1', from: '2026-03-09T16:00:00.000Z', to: '2026-08-24T16:00:00.000Z' },
        { kind: 'event_start', title: 'Field day', from: '2026-03-16', to: '2026-08-31' },
        { kind: 'event_end', title: 'Field day', from: '2026-03-17', to: '2026-09-01' },
      ],
    );
    assert.equal((await database.db.select({ n: count() }).from(courseCopies))[0]!.n, before, 'nothing written');
  });

  it('copies everything listed, in batches, keeping approved items approved and making everything else a draft; one audit record', async () => {
    const started = await ok('reviewer', 'POST', copyUrl(), { sourceCourseId: ids.source, announcements: true, calendarEvents: true }, 201);
    assert.deepEqual([started.status, started.done, started.total, started.shiftDays], ['running', 0, 10, SHIFT]);
    expectProblem(await call('reviewer', 'POST', copyUrl(), { payload: { sourceCourseId: ids.source } }), 409, 'COPY_IN_PROGRESS');
    assert.equal((await ok('reviewer', 'GET', copyUrl())).copy.id, started.id);
    const { copy } = await runToEnd('reviewer', started.id);
    ids.copy = copy.id;
    assert.deepEqual([copy.done, copy.total, copy.skipped], [10, 10, []]);
    assert.deepEqual(copy.counts, { sections: 3, sectionsReused: 2, prerequisites: 1, folders: 1, lessons: 2, links: 1, documents: 1, quizzes: 1, questions: 2, assignments: 1, rubricTemplates: 1, studyPacks: 1, certificatePolicy: 1, examFacts: 1, scormPackages: 0, announcements: 2, calendarEvents: 2 });
    // Calling again for a completed copy changes nothing.
    assert.deepEqual(await ok('reviewer', 'POST', `${copyUrl()}/batches`, { copyId: copy.id }), copy);

    // Sections: the subject's two empty sections are reused (one gets the source's summary), the third is added.
    const targetSections = await database.db.select().from(sections).where(eq(sections.courseId, ids.target!)).orderBy(asc(sections.position));
    assert.deepEqual(
      targetSections.map((section) => [section.title, section.summary]),
      [
        ['Unit 1', 'Foundations of harbour work.'],
        ['Unit 2', null],
        ['Unit 3 · Extra', 'Optional practice.'],
      ],
    );
    const [tUnit1, tUnit2, tUnit3] = targetSections.map((section) => section.id);
    assert.deepEqual(
      (await database.db.select().from(sectionPrerequisites).where(eq(sectionPrerequisites.courseId, ids.target!))).map((row) => [row.sectionId, row.requiredSectionId]),
      [[tUnit2, tUnit1]],
    );
    const [folder] = await database.db.select().from(resourceFolders).where(eq(resourceFolders.courseId, ids.target!));
    assert.deepEqual([folder!.title, folder!.sectionId], ['Readings', tUnit1]);

    const rows = await targetActivities(ids.target!);
    const byTitle = new Map(rows.map((row) => [row.activity.approvedTitle ?? row.activity.title, row.activity]));
    assert.deepEqual(
      rows.map((row) => [row.sectionTitle, row.activity.type, row.activity.title, row.activity.reviewStatus, row.activity.approvedTitle]),
      [
        ['Unit 1', 'page', 'Welcome (revised)', 'draft', 'Welcome'],
        ['Unit 1', 'link', 'Tide tables', 'draft', null],
        ['Unit 1', 'file', rows[2]!.activity.title, 'approved', rows[2]!.activity.title],
        ['Unit 2', 'quiz', 'Checkpoint quiz', 'approved', 'Checkpoint quiz'],
        ['Unit 2', 'assignment', 'Harbour map', 'draft', null],
        ['Unit 3 · Extra', 'page', 'Facilitator notes', 'draft', null],
      ],
    );
    assert.equal(rows[1]!.activity.folderId, folder!.id);
    assert.ok(rows.every((row) => row.activity.reviewComment === null && row.activity.submittedAt === null), 'no review history');
    // The approved version is the source's: students will see "Welcome", staff edit "Welcome (revised)".
    const welcome = byTitle.get('Welcome')!;
    assert.deepEqual([welcome.approvedConfig?.body, welcome.config.body], ['Approved welcome text.', 'Revised welcome text, not reviewed yet.']);
    // The main document flag, and the document's own copy (new id, new storage key, same bytes).
    const document = rows[2]!.activity;
    assert.equal(document.studyMain, true);
    ids.copiedDocument = document.id;
    const [sourceFile] = await database.db.select().from(courseDocuments).where(eq(courseDocuments.activityId, ids.document!));
    const [copiedFile] = await database.db.select().from(courseDocuments).where(eq(courseDocuments.activityId, document.id));
    assert.notEqual(copiedFile!.id, sourceFile!.id);
    assert.notEqual(copiedFile!.storageKey, sourceFile!.storageKey);
    assert.deepEqual([copiedFile!.sha256, copiedFile!.byteSize, copiedFile!.segments.length], [sourceFile!.sha256, sourceFile!.byteSize, sourceFile!.segments.length]);
    assert.equal(document.config.documentId, copiedFile!.id);
    assert.equal(document.approvedConfig!.documentId, copiedFile!.id);
    assert.ok((await database.db.select({ n: count() }).from(documentSearchPages).where(eq(documentSearchPages.activityId, document.id)))[0]!.n > 0, 'the approved document is searchable');
    // The study pack keeps its approved revision, with the course team's term.
    const packs = await database.db.select().from(studyPacks).where(eq(studyPacks.activityId, document.id));
    assert.deepEqual(
      packs.map((pack) => [pack.status, pack.documentId]),
      [['approved', copiedFile!.id]],
    );
    assert.ok((packs[0]!.pack as StudyPack).modules[0]!.keyTerms.some((term) => term.origin === 'team' && term.term === 'Beacon log'));
    // The quiz: new question rows, and the approved snapshot points at them.
    const quiz = rows[3]!.activity;
    const questions = await database.db.select().from(quizQuestions).where(eq(quizQuestions.activityId, quiz.id)).orderBy(asc(quizQuestions.position));
    const sourceQuestions = await database.db.select({ id: quizQuestions.id }).from(quizQuestions).where(eq(quizQuestions.activityId, ids.quiz!));
    assert.equal(questions.length, 2);
    assert.ok(questions.every((question) => !sourceQuestions.some((row) => row.id === question.id)));
    assert.deepEqual(
      (quiz.approvedConfig!.questions as Array<{ id: string }>).map((question) => question.id),
      questions.map((question) => question.id),
    );
    // The assignment: dates moved by the difference between the terms' start dates; rubric kept.
    const assignment = rows[4]!.activity;
    assert.deepEqual([assignment.config.dueAt, assignment.config.lateUntil], ['2026-09-04T15:00:00.000Z', '2026-09-06T15:00:00.000Z']);
    assert.equal((assignment.config.rubric as unknown[]).length, 1);
    // Rubric templates and the certificate policy.
    assert.deepEqual(
      (await database.db.select().from(rubricTemplates).where(eq(rubricTemplates.courseId, ids.target!))).map((row) => row.title),
      ['Essay rubric'],
    );
    const [policy] = await database.db.select().from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, ids.target!));
    assert.deepEqual([policy!.enabled, policy!.requireCompletion, policy!.issuerName, policy!.version], [true, true, 'Synthetic University', 1]);
    // AP-SCORM-02: the certification course's exam facts, as the target course's own.
    const [facts] = await database.db.select().from(courseExamFacts).where(eq(courseExamFacts.courseId, ids.target!));
    assert.deepEqual({ questionCount: facts!.questionCount, timeLimitMinutes: facts!.timeLimitMinutes, passPercent: facts!.passPercent, answersPerQuestion: facts!.answersPerQuestion }, EXAM_FACTS);
    // Announcements (not the archived one) and events (not the cancelled one), dates moved.
    assert.deepEqual(
      (await database.db.select().from(announcements).where(eq(announcements.courseId, ids.target!)).orderBy(asc(announcements.title))).map((row) => [row.title, row.status, row.publishAt?.toISOString() ?? null]),
      [
        ['Midterm reminder', 'draft', null],
        ['Welcome aboard', 'published', '2026-08-17T13:00:00.000Z'],
      ],
    );
    const events = await database.db.select().from(calendarEvents).where(eq(calendarEvents.courseId, ids.target!)).orderBy(asc(calendarEvents.startsAt));
    assert.deepEqual(
      events.map((event) => [event.title, event.status, event.startsAt.toISOString(), event.endsAt.toISOString(), event.startDate, event.endDate, event.sessionNumber, event.joinUrl]),
      [
        ['Session 1', 'published', '2026-08-24T14:00:00.000Z', '2026-08-24T16:00:00.000Z', null, null, 1, 'https://classroom.example.org/session-1'],
        ['Field day', 'hidden', startOfDay('2026-08-31', 'America/Lima').toISOString(), startOfDay('2026-09-02', 'America/Lima').toISOString(), '2026-08-31', '2026-09-01', null, null],
      ],
    );
    assert.equal(events[0]!.sessionActivityId, welcome.id);
    assert.deepEqual(
      (await database.db.select().from(calendarEventUnits).where(eq(calendarEventUnits.eventId, events[0]!.id))).map((row) => row.sectionId),
      [tUnit1],
    );
    assert.ok(tUnit3);

    // Every copied item records where it came from.
    const items = await database.db.select().from(courseCopyItems).where(eq(courseCopyItems.copyId, copy.id));
    const origin = (kind: string, targetId: string) => items.find((item) => item.kind === kind && item.targetId === targetId)?.sourceId;
    assert.equal(origin('activity', welcome.id), ids.welcome);
    assert.equal(origin('activity', document.id), ids.document);
    assert.equal(origin('document', copiedFile!.id), sourceFile!.id);
    assert.equal(origin('section', tUnit3!), ids.unit3);
    assert.equal(origin('study_pack', packs[0]!.id), (await database.db.select({ id: studyPacks.id }).from(studyPacks).where(and(eq(studyPacks.activityId, ids.document!), eq(studyPacks.status, 'approved'))))[0]!.id);
    assert.deepEqual(
      [...new Set(items.map((item) => item.kind))].sort(),
      ['activity', 'announcement', 'calendar_event', 'certificate_policy', 'document', 'exam_facts', 'folder', 'prerequisite', 'question', 'rubric_template', 'section', 'study_pack', 'summary'],
    );

    // One audit record, with the counts.
    const audits = await database.db.select().from(auditLog).where(and(eq(auditLog.action, 'course.content_copied'), eq(auditLog.entityId, ids.target!)));
    assert.equal(audits.length, 1);
    const after = (audits[0]!.metadata as { after: Record<string, unknown> }).after;
    assert.deepEqual([after.copyId, after.sourceCourseId, after.shiftDays, after.counts, after.skipped], [copy.id, ids.source, SHIFT, copy.counts, 0]);
  });

  it('never copies people or their work', async () => {
    const targetIds = (await targetActivities(ids.target!)).map((row) => row.activity.id);
    assert.deepEqual(
      (await database.db.select({ role: enrollments.role }).from(enrollments).where(eq(enrollments.courseId, ids.target!))).map((row) => row.role).sort(),
      ['design_team', 'instructor', 'student'],
    );
    assert.equal((await database.db.select({ n: count() }).from(activityCompletions).where(inArray(activityCompletions.activityId, targetIds)))[0]!.n, 0);
    assert.equal((await database.db.select({ n: count() }).from(quizAttempts).where(inArray(quizAttempts.activityId, targetIds)))[0]!.n, 0);
    assert.equal((await database.db.select({ n: count() }).from(studyPackNotes).where(inArray(studyPackNotes.activityId, targetIds)))[0]!.n, 0);
    // Source-side student work is still there (nothing moved).
    assert.equal((await database.db.select({ n: count() }).from(studyPackNotes).where(eq(studyPackNotes.activityId, ids.document!)))[0]!.n, 1);
    for (const table of ['assignment_submissions', 'grades', 'forum_topics', 'course_certificates', 'session_recordings', 'announcement_reads', 'study_pack_card_states', 'study_pack_attempts', 'study_pack_progress']) {
      const column = ['grades', 'assignment_submissions', 'study_pack_card_states', 'study_pack_attempts', 'study_pack_progress'].includes(table) ? 'activity_id' : table === 'announcement_reads' ? 'announcement_id' : 'course_id';
      const values = column === 'activity_id' ? targetIds : column === 'course_id' ? [ids.target!] : (await database.db.select({ id: announcements.id }).from(announcements).where(eq(announcements.courseId, ids.target!))).map((row) => row.id);
      const { rows } = await database.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} WHERE ${column} = ANY($1::uuid[])`, [values]);
      assert.equal(rows[0]!.n, '0', table);
    }
  });

  it('duplicates the files: deleting the source file leaves the copy intact', async () => {
    const [sourceFile] = await database.db.select().from(courseDocuments).where(eq(courseDocuments.activityId, ids.document!));
    await rm(join(storageDir, sourceFile!.storageKey));
    const copied = await call('reviewer', 'GET', `/courses/${ids.target}/activities/${ids.copiedDocument}/document/file`);
    assert.equal(copied.statusCode, 200);
    assert.equal(copied.rawPayload.length, sourceFile!.byteSize);
    assert.notEqual((await call('reviewer', 'GET', `/courses/${ids.source}/activities/${ids.document}/document/file`)).statusCode, 200);
  });

  it('edits after copying follow the draft → review flow; a student opens the copied study pack once the offering is published', async () => {
    const quiz = (await targetActivities(ids.target!)).find((row) => row.activity.type === 'quiz')!.activity;
    await ok('instructor', 'PUT', `/courses/${ids.target}/activities/${quiz.id}`, { title: 'Checkpoint quiz (new term)', attemptLimit: 2 });
    const [edited] = await database.db.select().from(activities).where(eq(activities.id, quiz.id));
    assert.deepEqual([edited!.reviewStatus, edited!.title, edited!.approvedTitle], ['draft', 'Checkpoint quiz (new term)', 'Checkpoint quiz']);

    const studentPack = `/courses/${ids.target}/activities/${ids.copiedDocument}/study-pack/student`;
    expectProblem(await call('student', 'GET', studentPack), 404, 'NOT_FOUND');
    const course = await ok('admin', 'GET', `/courses/${ids.target}/lifecycle`);
    await ok('admin', 'POST', `/courses/${ids.target}/publish`, { version: course.course.version });
    const outline = await ok('student', 'GET', studentPack);
    assert.ok(outline.modules.length > 0);
    const m1 = (await ok('student', 'GET', `${studentPack}/modules/m1`)).module;
    assert.ok(m1.keyTerms.some((term: { term: string; team: boolean }) => term.term === 'Beacon log' && term.team), 'the course team term is there');
  });

  it('appends after existing content only when asked, and resumes an interrupted copy without duplicating anything', async () => {
    const before = await targetActivities(ids.target!);
    expectProblem(await call('reviewer', 'POST', copyUrl(), { payload: { sourceCourseId: ids.source } }), 409, 'COPY_APPEND_REQUIRED');
    assert.equal((await ok('reviewer', 'GET', `${copyUrl()}/preview?sourceCourseId=${ids.source}`)).appendRequired, true);
    const started = await ok('reviewer', 'POST', copyUrl(), { sourceCourseId: ids.source, append: true }, 201);
    assert.deepEqual([started.total, started.options], [8, { append: true, announcements: false, calendarEvents: false }]);

    const filesBefore = (await storedFiles()).length;
    // Overlapping requests (a second tab, a retried request) work through the same steps: each is still done once.
    const overlapping = await Promise.all([1, 2, 3].map(() => call('reviewer', 'POST', `${copyUrl()}/batches`, { payload: { copyId: started.id } })));
    for (const response of overlapping) assert.equal(response.statusCode, 200, response.body);
    const { copy } = await runToEnd('reviewer', started.id);
    assert.deepEqual(copy.skipped, [{ title: before.find((row) => row.activity.type === 'file')!.activity.title, reason: 'FILE_MISSING' }]);
    assert.equal(copy.counts.documents, 0);
    assert.equal(copy.counts.examFacts, 0, 'the course already has its own');
    assert.equal(copy.counts.lessons + copy.counts.links + copy.counts.quizzes + copy.counts.assignments, 5);

    // Appended: the target's sections are no longer empty, so the copy's sections come after them.
    const sectionTitles = (await database.db.select({ title: sections.title }).from(sections).where(eq(sections.courseId, ids.target!)).orderBy(asc(sections.position))).map((row) => row.title);
    assert.deepEqual(sectionTitles, ['Unit 1', 'Unit 2', 'Unit 3 · Extra', 'Unit 1', 'Unit 2', 'Unit 3 · Extra']);
    const after = await targetActivities(ids.target!);
    assert.equal(after.length, before.length + 5, 'every activity once (the document without its file skipped)');
    const items = await database.db.select().from(courseCopyItems).where(and(eq(courseCopyItems.copyId, started.id), eq(courseCopyItems.kind, 'activity')));
    assert.equal(items.length, 5);
    assert.equal(new Set(items.map((item) => item.sourceId)).size, 5);
    // The document's source file was deleted above, so no file was written, and no journal entry is left.
    assert.equal((await storedFiles()).length, filesBefore);
    assert.equal((await database.db.select({ n: count() }).from(documentStorageIntents))[0]!.n, 0);
    assert.equal((await database.db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.action, 'course.content_copied'), eq(auditLog.entityId, ids.target!))))[0]!.n, 2);
  });

  it('an interrupted document copy is retried from the start: no duplicate, no leftover file', async () => {
    // A fresh offering, and a source whose document file exists: the write fails once, then succeeds.
    const fresh = (await ok('admin', 'POST', '/courses', { programId: ids.program, termId: ids.fall, templateId: ids.subject, code: 'CP-101-C', status: 'draft' }, 201)).id as string;
    const [unit] = (await ok('admin', 'GET', `/courses/${ids.source}/sections`)).items.map((section: { id: string }) => section.id);
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Second handbook.pdf', data: syntheticHandbook({ pageCount: 24, seed: 7 }).pdf }]);
    const upload = await app.inject({ method: 'POST', url: `/api/v1/courses/${ids.source}/sections/${unit}/documents`, payload, cookies: { [COOKIE]: current.token }, headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken } });
    expectStatus(upload, 201);
    const started = await ok('admin', 'POST', copyUrl(fresh), { sourceCourseId: ids.source }, 201);
    const filesBefore = (await storedFiles()).length;
    failing.puts = true;
    let response;
    do {
      response = await call('admin', 'POST', `${copyUrl(fresh)}/batches`, { payload: { copyId: started.id } });
    } while (response.statusCode === 200 && response.json().status === 'running');
    expectProblem(response, 503, 'DOCUMENT_STORAGE_UNAVAILABLE');
    const stuck = (await ok('admin', 'GET', copyUrl(fresh))).copy;
    assert.equal(stuck.status, 'running');
    assert.equal((await storedFiles()).length, filesBefore, 'the failed write left no file');
    assert.equal((await database.db.select({ n: count() }).from(documentStorageIntents))[0]!.n, 0, 'and no journal entry');
    failing.puts = false;
    const { copy } = await runToEnd('admin', started.id, fresh);
    assert.equal(copy.counts.documents, 1);
    assert.equal((await storedFiles()).length, filesBefore + 1, 'exactly one new file');
    const copied = (await targetActivities(fresh)).filter((row) => row.activity.type === 'file');
    assert.equal(copied.length, 1);
    assert.equal((await database.db.select({ n: count() }).from(courseDocuments).where(eq(courseDocuments.activityId, copied[0]!.activity.id)))[0]!.n, 1);
  });
});
