/**
 * AP-QA-07: shared fixture for the authorization suites in test/authz. One temporary PostgreSQL database, synthetic
 * users signed in, and two published courses with every role assigned:
 *
 *   course A: instructor, designer (design_team), assistant (non_editing_instructor), student and classmate (students)
 *   course B: instructorB, designerB, assistantB, studentB
 *   admin:    the system administrator, enrolled in no course
 *   outsider: signed in, enrolled in no course
 *
 * All users are synthetic (reserved .example domain); the password is random per run and never printed.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { userCredentials, users } from '../../src/db/schema/index.js';
import { setContentReview } from './content-review.js';
import { createTestDatabase } from './database.js';
import { multipartBody } from './documents.js';

export const COOKIE = 'ap_session';
export const WEB_ORIGIN = 'http://localhost:3000';

/** The five roles: administrator is system-level; the other four are course roles (enrollments). */
export const ROLES = ['administrator', 'design_team', 'instructor', 'non_editing_instructor', 'student'] as const;
export type Role = (typeof ROLES)[number];

export const PEOPLE = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  designer: DEV_USERS[3]!.email,
  assistant: DEV_USERS[4]!.email,
  classmate: 'classmate@academiapath.example',
  outsider: 'outsider@academiapath.example',
  instructorB: 'instructor-b@academiapath.example',
  designerB: 'designer-b@academiapath.example',
  assistantB: 'assistant-b@academiapath.example',
  studentB: 'student-b@academiapath.example',
} as const;
export type Person = keyof typeof PEOPLE;

/** Who holds each role in course A (the administrator through the system role) and in course B. */
export const IN_A: Record<Role, Person> = { administrator: 'admin', design_team: 'designer', instructor: 'instructor', non_editing_instructor: 'assistant', student: 'student' };
export const IN_B: Record<Role, Person> = { administrator: 'admin', design_team: 'designerB', instructor: 'instructorB', non_editing_instructor: 'assistantB', student: 'studentB' };

const ENROLLMENTS: Array<['A' | 'B', Person, Exclude<Role, 'administrator'>]> = [
  ['A', 'instructor', 'instructor'],
  ['A', 'designer', 'design_team'],
  ['A', 'assistant', 'non_editing_instructor'],
  ['A', 'student', 'student'],
  ['A', 'classmate', 'student'],
  ['B', 'instructorB', 'instructor'],
  ['B', 'designerB', 'design_team'],
  ['B', 'assistantB', 'non_editing_instructor'],
  ['B', 'studentB', 'student'],
];

export type CourseKey = 'A' | 'B';
export type Session = { token: string; csrfToken: string; userId: string };
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type CallOptions = { payload?: object; csrf?: string | null };
export type StaffQuestion = { id: string; type: string; prompt: string; points: number; options: Array<{ id: string; text: string; isCorrect: boolean }> };

export function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, `${res.statusCode} ${res.body}`);
  return res.body ? res.json() : null;
}

export function expectProblem(res: LightMyRequestResponse, status: number, code?: string) {
  assert.equal(res.statusCode, status, `${res.statusCode} ${res.body}`);
  assert.match(String(res.headers['content-type']), /^application\/problem\+json/);
  const problem = res.json();
  assert.equal(problem.title, STATUS_CODES[status]);
  if (code) assert.equal(problem.code, code, res.body);
  return problem as { code: string; detail: string };
}

/** Not signed in: 401 UNAUTHENTICATED (the requireAuth guard runs before anything else). */
export const expectUnauthenticated = (res: LightMyRequestResponse) => expectProblem(res, 401, 'UNAUTHENTICATED');

/**
 * `clock` (AP-ANALYTICS-01): the API server clock, for rules that depend on the current time. AP-MEET-02: `env` adds
 * settings to the test configuration, `configure` adjusts the loaded configuration and `logger` captures log lines.
 * AP-REBUILD-01: `contentReview` turns the content review setting on (off by default, as in the application).
 */
export async function createWorld(
  options: { contentReview?: boolean; clock?: () => Date; env?: Record<string, string>; configure?: (config: AppConfig) => void; logger?: { level: string; stream: { write(line: string): void } } } = {},
) {
  const password = randomBytes(18).toString('base64url');
  const database = await createTestDatabase();
  if (options.contentReview) await setContentReview(database.db, true);
  const storageRoot = await mkdtemp(join(tmpdir(), 'ap-authz-'));
  await seedDevUsers(database.db, password);
  const passwordHash = await hashPassword(password);
  for (const person of ['classmate', 'outsider', 'instructorB', 'designerB', 'assistantB', 'studentB'] as const) {
    const [user] = await database.db.insert(users).values({ email: PEOPLE[person], givenName: 'Test', familyName: person }).returning();
    assert.ok(user);
    await database.db.insert(userCredentials).values({ userId: user.id, passwordHash });
  }
  const config = loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: join(storageRoot, 'store'), ...options.env });
  options.configure?.(config);
  const app = buildApp({
    config,
    database: database.db,
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  await app.ready();

  const sessions = new Map<Person, Session>();
  const session = (person: Person) => {
    const value = sessions.get(person);
    assert.ok(value, `${person} is not signed in`);
    return value;
  };
  /** One API request as `who` (null: no session). Writes carry the caller's CSRF token unless `csrf` overrides it. */
  const call = (who: Person | null, method: Method, url: string, options: CallOptions = {}) => {
    const current = who ? session(who) : null;
    const csrf = options.csrf === undefined ? current?.csrfToken : options.csrf;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method !== 'GET' && csrf ? { 'x-csrf-token': csrf } : {},
    });
  };
  const ok = async <T = any>(who: Person, method: Method, url: string, status: number, options: CallOptions = {}): Promise<T> =>
    expectStatus(await call(who, method, url, options), status) as T;

  for (const person of Object.keys(PEOPLE) as Person[]) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: PEOPLE[person], password }, headers: { origin: WEB_ORIGIN } });
    const body = expectStatus(res, 200);
    const token = res.cookies.find((cookie) => cookie.name === COOKIE)?.value;
    assert.ok(token);
    sessions.set(person, { token, csrfToken: body.csrfToken, userId: body.user.id });
  }

  const program = await ok('admin', 'POST', '/programs', 201, { payload: { code: 'QA-07', name: 'Authorization QA', type: 'certification' } });
  const term = await ok('admin', 'POST', '/terms', 201, { payload: { code: '2026-2', name: '2026-II', startsOn: '2026-08-17', endsOn: '2026-12-11' } });
  const template = await ok('admin', 'POST', '/course-templates', 201, {
    payload: { code: 'AUTHZ', programId: program.id, title: 'Authorization', sections: [{ title: 'Unit 1' }] },
  });
  /** A published course with the template's single visible section. */
  const createCourse = async (code: string) => {
    const course = await ok('admin', 'POST', '/courses', 201, { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code, status: 'published' } });
    const sections = await ok('admin', 'GET', `/courses/${course.id}/sections`, 200);
    return { id: course.id as string, sectionId: sections.items[0].id as string };
  };
  const enroll = (courseId: string, person: Person, role: string) => ok('admin', 'POST', `/courses/${courseId}/enrollments`, 201, { payload: { email: PEOPLE[person], role } });

  const courses: Record<CourseKey, { id: string; sectionId: string }> = { A: await createCourse('AUTHZ-A'), B: await createCourse('AUTHZ-B') };
  for (const [course, person, role] of ENROLLMENTS) await enroll(courses[course].id, person, role);

  const staff = (course: CourseKey) => (course === 'A' ? IN_A : IN_B);
  const activityUrl = (course: CourseKey, activityId: string) => `/courses/${courses[course].id}/activities/${activityId}`;
  const createActivity = (course: CourseKey, payload: object, author: Person = staff(course).instructor) =>
    ok<{ id: string }>(author, 'POST', `/courses/${courses[course].id}/sections/${courses[course].sectionId}/activities`, 201, { payload });
  /** The course's instructor submits the activity; its design team approves it. */
  const approve = async (course: CourseKey, activityId: string) => {
    await ok(staff(course).instructor, 'POST', `${activityUrl(course, activityId)}/submit`, 200);
    await ok(staff(course).design_team, 'POST', `${activityUrl(course, activityId)}/review`, 200, { payload: { decision: 'approve' } });
  };
  const page = async (course: CourseKey, title: string, body: string, options: { approved?: boolean } = {}) => {
    const { id } = await createActivity(course, { type: 'page', title, body });
    if (options.approved) await approve(course, id);
    return id;
  };
  const addQuestion = (course: CourseKey, quizId: string, payload: object, who: Person = staff(course).instructor) =>
    ok<StaffQuestion>(who, 'POST', `${activityUrl(course, quizId)}/questions`, 201, { payload });
  /** A quiz with a single-choice, a multiple-choice and a true/false question, optionally approved. */
  const quiz = async (course: CourseKey, title: string, options: { approved?: boolean; settings?: object } = {}) => {
    const { id } = await createActivity(course, { type: 'quiz', title, attemptLimit: 3, ...options.settings });
    const questions = [
      await addQuestion(course, id, {
        type: 'single_choice',
        prompt: `${title}: which option is right?`,
        points: 2,
        options: [{ text: 'Right answer', isCorrect: true }, { text: 'Wrong answer', isCorrect: false }, { text: 'Another wrong answer', isCorrect: false }],
      }),
      await addQuestion(course, id, {
        type: 'multiple_choice',
        prompt: `${title}: which two are right?`,
        points: 3,
        options: [{ text: 'First right', isCorrect: true }, { text: 'Second right', isCorrect: true }, { text: 'Not right', isCorrect: false }],
      }),
      await addQuestion(course, id, { type: 'true_false', prompt: `${title}: this statement is true.`, points: 1, correctAnswer: true }),
    ];
    if (options.approved) await approve(course, id);
    return { id, questions };
  };
  /** An approved assignment with a two-criterion points rubric, due in a week. */
  const assignment = async (course: CourseKey, title: string) => {
    const created = await createActivity(course, {
      type: 'assignment',
      title,
      instructions: `${title}: write a short answer.`,
      dueAt: new Date(app.now().getTime() + 7 * 86_400_000).toISOString(),
      rubric: [{ title: 'Content', maxPoints: 5 }, { title: 'Style', maxPoints: 4 }],
    });
    await approve(course, created.id);
    const detail = await ok<{ content: { rubric: Array<{ id: string }> } }>(staff(course).instructor, 'GET', activityUrl(course, created.id), 200);
    return { id: created.id, rubric: detail.content.rubric.map((criterion) => criterion.id) };
  };
  /** A document (file activity) uploaded by `who` to the course's section. */
  const upload = (who: Person, course: CourseKey, file: { filename: string; data: Buffer }, title = 'Reading') => {
    const current = session(who);
    const { payload, contentType } = multipartBody([{ name: 'title', value: title }, { name: 'file', ...file }]);
    return app.inject({
      method: 'POST',
      url: `/api/v1/courses/${courses[course].id}/sections/${courses[course].sectionId}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
  };
  /** Starts (or resumes) the student's attempt at a quiz; returns the attempt id. */
  const startAttempt = async (who: Person, course: CourseKey, quizId: string) => {
    const res = await call(who, 'POST', `${activityUrl(course, quizId)}/attempts`);
    assert.ok([200, 201].includes(res.statusCode), res.body);
    return res.json().id as string;
  };
  const submitAttempt = (who: Person, course: CourseKey, attemptId: string, answers: Array<{ questionId: string; selectedOptionIds: string[] }> = []) =>
    ok(who, 'POST', `/courses/${courses[course].id}/attempts/${attemptId}/submit`, 200, { payload: { answers } });
  const userId = (person: Person) => session(person).userId;

  const close = async () => {
    await app.close();
    await database.drop();
    await rm(storageRoot, { recursive: true, force: true });
  };

  return {
    app,
    database,
    courses,
    call,
    ok,
    sessionOf: session,
    userId,
    activityUrl,
    createActivity,
    approve,
    page,
    quiz,
    addQuestion,
    assignment,
    upload,
    startAttempt,
    submitAttempt,
    close,
    newId: randomUUID,
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
