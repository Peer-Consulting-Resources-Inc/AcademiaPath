/**
 * AP-PROG-01 program types against a temporary PostgreSQL database: a program is academic (the default) or certification,
 * set by administrators (create, edit) and by the program's managers (its type only); courses take the type of their
 * subject's program and show it; academic courses refuse to switch certificates on and to issue certificates (409
 * CERTIFICATES_NOT_AVAILABLE) while certificates already issued keep verifying; and the course copy only brings a
 * certificate policy into a certification course. Skipped unless TEST_DATABASE_URL is set. Synthetic users; passwords
 * are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { auditLog, courseCertificatePolicies, courseCertificates } from '../../src/db/schema/index.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = { admin: DEV_USERS[0]!.email, instructor: DEV_USERS[1]!.email, student: DEV_USERS[2]!.email, reviewer: DEV_USERS[3]!.email, manager: DEV_USERS[4]!.email } as const;
type Person = keyof typeof EMAILS;

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  assert.equal(res.json().title, STATUS_CODES[status]);
  assert.equal(res.json().code, code);
}
function expectStatus(res: LightMyRequestResponse, status = 200) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}

describe('AP-PROG-01 program type: certificates only for certification courses', { skip: !testServerUrl }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  const sessions = new Map<Person, { token: string; csrfToken: string }>();
  const ids: Record<string, string> = {};

  const call = (who: Person | null, method: 'GET' | 'POST' | 'PUT', url: string, options: { payload?: object; csrf?: boolean } = {}) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method !== 'GET' && current && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const ok = async (who: Person, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, status = 200) => expectStatus(await call(who, method, url, payload ? { payload } : {}), status);
  const policy = (enabled: boolean, expectedVersion: number) => ({ expectedVersion, enabled, requireCompletion: true, requireFinalGrade: false, minimumGradePercent: null, issuerName: 'Synthetic Institute' });
  const policyVersion = async (courseId: string) => (await ok('admin', 'GET', `/courses/${courseId}/certificate-policy`)).version as number;
  const studentId = async () => (await ok('student', 'GET', '/me')).user.id as string;

  before(async () => {
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    app = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000' }), database: database.db });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken });
    }
    ids.term = (await ok('admin', 'POST', '/terms', { code: 'PT-1', name: 'Term one', startsOn: '2026-08-17', endsOn: '2026-12-11' }, 201)).id;
  });

  after(async () => {
    await app?.close();
    await database?.drop();
  });

  /** A published course in a program, with one approved lesson, its instructor and a student. */
  const course = async (programId: string, code: string) => {
    const template = (await ok('admin', 'POST', '/course-templates', { code: `${code}-T`, programId, title: `Subject ${code}`, sections: [{ title: 'Unit 1' }] }, 201)).templateId;
    const courseId = (await ok('admin', 'POST', '/courses', { programId, termId: ids.term, templateId: template, code, status: 'published' }, 201)).id as string;
    for (const [person, role] of [['instructor', 'instructor'], ['reviewer', 'design_team'], ['student', 'student']] as const) await ok('admin', 'POST', `/courses/${courseId}/enrollments`, { email: EMAILS[person], role }, 201);
    const [section] = (await ok('admin', 'GET', `/courses/${courseId}/sections`)).items;
    const lesson = (await ok('instructor', 'POST', `/courses/${courseId}/sections/${section.id}/activities`, { type: 'page', title: 'Welcome', body: 'Welcome text.' }, 201)).id;
    await ok('instructor', 'POST', `/courses/${courseId}/activities/${lesson}/submit`);
    await ok('reviewer', 'POST', `/courses/${courseId}/activities/${lesson}/review`, { decision: 'approve' });
    await ok('student', 'PUT', `/courses/${courseId}/activities/${lesson}/completion`);
    return courseId;
  };

  it('programs are academic by default or certification; administrators set the type on create and edit', async () => {
    const academic = await ok('admin', 'POST', '/programs', { code: 'ACAD', name: 'Academic program' }, 201);
    assert.equal(academic.type, 'academic');
    const certification = await ok('admin', 'POST', '/programs', { code: 'CERT', name: 'Certification program', type: 'certification' }, 201);
    assert.equal(certification.type, 'certification');
    Object.assign(ids, { academic: academic.id, certification: certification.id });
    expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'BAD', name: 'Bad', type: 'diploma' } }), 400);
    // A full edit keeps the type when it is left out, and changes it when given.
    assert.equal((await ok('admin', 'PUT', `/programs/${academic.id}`, { name: 'Academic program', isActive: true })).type, 'academic');
    assert.equal((await ok('admin', 'PUT', `/programs/${academic.id}`, { name: 'Academic program', isActive: true, type: 'certification' })).type, 'certification');
    assert.equal((await ok('admin', 'PUT', `/programs/${academic.id}/type`, { type: 'academic' })).type, 'academic');
    const listed = (await ok('admin', 'GET', '/programs')).items.map((row: { code: string; type: string }) => [row.code, row.type]);
    assert.deepEqual(listed, [
      ['ACAD', 'academic'],
      ['CERT', 'certification'],
    ]);
  });

  it("program managers set their programs' type (only that); others may not", async () => {
    await ok('admin', 'POST', `/programs/${ids.certification}/managers`, { email: EMAILS.manager }, 201);
    expectProblem(await call(null, 'PUT', `/programs/${ids.certification}/type`, { payload: { type: 'academic' } }), 401, 'UNAUTHENTICATED');
    expectProblem(await call('manager', 'PUT', `/programs/${ids.certification}/type`, { payload: { type: 'academic' }, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    for (const who of ['instructor', 'student', 'reviewer'] as const) expectProblem(await call(who, 'PUT', `/programs/${ids.certification}/type`, { payload: { type: 'academic' } }), 403, 'FORBIDDEN');
    expectProblem(await call('manager', 'PUT', `/programs/${ids.academic}/type`, { payload: { type: 'certification' } }), 403, 'FORBIDDEN');
    // The manager still cannot edit the program itself.
    expectProblem(await call('manager', 'PUT', `/programs/${ids.certification}`, { payload: { name: 'Renamed', isActive: true } }), 403, 'FORBIDDEN');
    assert.equal((await ok('manager', 'PUT', `/programs/${ids.certification}/type`, { type: 'academic' })).type, 'academic');
    assert.deepEqual(
      (await ok('manager', 'GET', '/me/managed-programs')).items.map((row: { code: string; type: string }) => [row.code, row.type]),
      [['CERT', 'academic']],
    );
    assert.equal((await ok('manager', 'PUT', `/programs/${ids.certification}/type`, { type: 'certification' })).type, 'certification');
    const audits = await database.db.select().from(auditLog).where(and(eq(auditLog.action, 'program.updated'), eq(auditLog.entityId, ids.certification!)));
    assert.deepEqual(
      audits.map((row) => (row.metadata as { after: { type: string } }).after.type),
      ['academic', 'certification'],
    );
  });

  it('courses take their program type and show it in lists and on the course', async () => {
    ids.academicCourse = await course(ids.academic!, 'PT-ACAD');
    ids.certCourse = await course(ids.certification!, 'PT-CERT');
    for (const who of ['admin', 'student'] as const) {
      const types = Object.fromEntries((await ok(who, 'GET', '/courses')).items.map((row: { code: string; programType: string }) => [row.code, row.programType]));
      assert.deepEqual(types, { 'PT-ACAD': 'academic', 'PT-CERT': 'certification' });
    }
    assert.equal((await ok('student', 'GET', `/courses/${ids.academicCourse}`)).programType, 'academic');
    assert.equal((await ok('admin', 'GET', `/courses/${ids.certCourse}/lifecycle`)).course.programType, 'certification');
  });

  it('academic courses refuse to switch certificates on and to issue them (409); certification courses do both', async () => {
    expectProblem(await call('instructor', 'PUT', `/courses/${ids.academicCourse}/certificate-policy`, { payload: policy(true, 0) }), 409, 'CERTIFICATES_NOT_AVAILABLE');
    expectProblem(await call('admin', 'PUT', `/courses/${ids.academicCourse}/certificate-policy`, { payload: policy(true, 0) }), 409, 'CERTIFICATES_NOT_AVAILABLE');
    // Saving a policy with certificates off is allowed.
    assert.equal((await ok('instructor', 'PUT', `/courses/${ids.academicCourse}/certificate-policy`, policy(false, 0))).enabled, false);
    expectProblem(await call('instructor', 'POST', `/courses/${ids.academicCourse}/certificates`, { payload: { userId: await studentId() } }), 409, 'CERTIFICATES_NOT_AVAILABLE');
    assert.equal((await database.db.select().from(courseCertificates).where(eq(courseCertificates.courseId, ids.academicCourse!))).length, 0);

    assert.equal((await ok('instructor', 'PUT', `/courses/${ids.certCourse}/certificate-policy`, policy(true, 0))).enabled, true);
    const issued = await ok('instructor', 'POST', `/courses/${ids.certCourse}/certificates`, { userId: await studentId() }, 201);
    ids.certificate = issued.id;
    const mine = await ok('student', 'GET', '/me/certificates');
    assert.deepEqual(
      Object.fromEntries(mine.courses.map((row: { code: string; certificatesEnabled: boolean }) => [row.code, row.certificatesEnabled])),
      { 'PT-ACAD': false, 'PT-CERT': true },
    );
  });

  it('a program switched to academic stops new certificates, but certificates already issued still verify', async () => {
    await ok('admin', 'PUT', `/programs/${ids.certification}/type`, { type: 'academic' });
    const [stored] = await database.db.select().from(courseCertificates).where(eq(courseCertificates.id, ids.certificate!));
    const verification = await app.inject({ method: 'GET', url: `/api/v1/certificates/verify/${stored!.verificationToken}` });
    assert.equal(expectStatus(verification).status, 'valid');
    assert.equal((await ok('student', 'GET', '/me/certificates')).certificates.length, 1);
    expectProblem(await call('instructor', 'POST', `/courses/${ids.certCourse}/certificates`, { payload: { userId: await studentId() } }), 409, 'CERTIFICATES_NOT_AVAILABLE');
    expectProblem(await call('instructor', 'PUT', `/courses/${ids.certCourse}/certificate-policy`, { payload: policy(true, await policyVersion(ids.certCourse!)) }), 409, 'CERTIFICATES_NOT_AVAILABLE');
    // The saved policy no longer applies: the student's eligibility says so.
    const own = await ok('student', 'GET', `/courses/${ids.certCourse}/certificates/mine`);
    assert.equal(own.eligibility, null);
    assert.equal(own.certificates.length, 1);
    assert.equal((await ok('student', 'GET', '/me/certificates')).courses.find((row: { code: string }) => row.code === 'PT-CERT').certificatesEnabled, false);
    await ok('admin', 'PUT', `/programs/${ids.certification}/type`, { type: 'certification' });
  });

  it('a course copy brings the certificate policy and the exam facts only into a certification course', async () => {
    // The certification course (source) has an enabled policy; copy it into a new academic and a new certification offering.
    await ok('admin', 'PUT', `/courses/${ids.certCourse}/exam-facts`, { questionCount: 40, timeLimitMinutes: 60, passPercent: 65, answersPerQuestion: 4 });
    for (const [programId, code, expected] of [
      [ids.academic!, 'PT-ACAD-2', 0],
      [ids.certification!, 'PT-CERT-2', 1],
    ] as const) {
      const template = (await ok('admin', 'POST', '/course-templates', { code: `${code}-T`, programId, title: `Subject ${code}`, sections: [{ title: 'Unit 1' }] }, 201)).templateId;
      const target = (await ok('admin', 'POST', '/courses', { programId, termId: ids.term, templateId: template, code, status: 'draft' }, 201)).id as string;
      const preview = await ok('admin', 'GET', `/courses/${target}/content-copy/preview?sourceCourseId=${ids.certCourse}`);
      assert.deepEqual([preview.counts.certificatePolicy, preview.counts.examFacts], [expected, expected], code);
      let copy = await ok('admin', 'POST', `/courses/${target}/content-copy`, { sourceCourseId: ids.certCourse }, 201);
      while (copy.status === 'running') copy = await ok('admin', 'POST', `/courses/${target}/content-copy/batches`, { copyId: copy.id });
      assert.deepEqual([copy.counts.certificatePolicy, copy.counts.examFacts], [expected, expected], code);
      assert.equal((await database.db.select().from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, target))).length, expected, code);
    }
  });
});
