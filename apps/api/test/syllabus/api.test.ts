/**
 * AP-SETUP-01 course structure from a syllabus, against a temporary PostgreSQL database: preview (read like a document
 * upload, never stored), apply on a course (sections added after the existing ones) and on a subject (a new version),
 * authorization, refusals and audit. Skipped unless TEST_DATABASE_URL is set. Synthetic users and syllabi only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, count, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { auditLog, courseDocuments, userCredentials, users } from '../../src/db/schema/index.js';
import { noMalwareScanner, type MalwareScanner } from '../../src/documents/scanner.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { makeDocx, makePdf, multipartBody } from '../helpers/documents.js';
import { SYLLABUS_EXPECTED, syllabusPdf } from '../helpers/syllabus-fixtures.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  designer: DEV_USERS[3]!.email,
  assistant: 'assistant-syllabus@academiapath.example',
  otherInstructor: 'other-syllabus@academiapath.example',
  manager: 'manager-syllabus@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
type Session = { token: string; csrfToken: string };

const testScanner: MalwareScanner = {
  async scan(bytes, file) {
    return Buffer.from(bytes).includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? { status: 'infected', scanner: 'test' } : noMalwareScanner.scan(bytes, file);
  },
};

function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}
const expectProblem = (res: LightMyRequestResponse, status: number, code: string) => assert.equal(expectStatus(res, status).code, code);

describe('course structure from a syllabus (AP-SETUP-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const sessions = new Map<Person, Session>();
  const ids = {} as { program: string; template: string; course: string; other: string };

  const call = (who: Person | null, method: 'GET' | 'POST', url: string, payload?: object) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(payload ? { payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method === 'POST' && current ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const preview = (who: Person | null, url: string, file: { filename: string; data: Buffer }, options: { csrf?: boolean } = {}) => {
    const current = who ? sessions.get(who)! : null;
    const { payload, contentType } = multipartBody([{ name: 'file', ...file }]);
    return app.inject({
      method: 'POST',
      url: `/api/v1${url}/syllabus/preview`,
      payload,
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: { 'content-type': contentType, ...(current && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {}) },
    });
  };
  const sectionsOf = async (courseId: string) =>
    expectStatus(await call('admin', 'GET', `/courses/${courseId}/sections`), 200).items as Array<{ id: string; title: string; summary: string | null; position: number }>;
  const audits = async (action: string) => database.db.select().from(auditLog).where(eq(auditLog.action, action));
  const noDocumentsStored = async () => {
    assert.equal((await database.db.select({ n: count() }).from(courseDocuments))[0]!.n, 0);
    assert.deepEqual(await readdir(storageDir).catch(() => []), []);
  };
  const MODULES = SYLLABUS_EXPECTED.en.modules.map(({ title, topics }) => ({ title, topics }));

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-syllabus-test-')), 'store');
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    const passwordHash = await hashPassword(PASSWORD);
    for (const person of ['assistant', 'otherInstructor', 'manager'] as const) {
      const [user] = await database.db.insert(users).values({ email: EMAILS[person], givenName: 'Test', familyName: person }).returning();
      await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash });
    }
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '1' }),
      database: database.db,
      documents: { scanner: testScanner },
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { code: 'DATA', name: 'Data Skills' }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { code: '2026-2', name: '2026-II', startsOn: '2026-08-17', endsOn: '2026-12-11' }), 201);
    const template = expectStatus(
      await call('admin', 'POST', '/course-templates', {
        code: 'DATA-101',
        programId: program.id,
        title: 'Practical Data Skills',
        sections: [{ title: 'Welcome', summary: 'How the course works' }, { title: 'Staff notes', isVisible: false }],
      }),
      201,
    );
    ids.program = program.id;
    ids.template = template.templateId;
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: template.templateId, code: 'DATA-101-A', status: 'published' }), 201).id;
    ids.other = expectStatus(await call('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: template.templateId, code: 'DATA-101-B', status: 'published' }), 201).id;
    const enroll = async (courseId: string, person: Person, role: string) => expectStatus(await call('admin', 'POST', `/courses/${courseId}/enrollments`, { email: EMAILS[person], role }), 201);
    await enroll(ids.course, 'instructor', 'instructor');
    await enroll(ids.course, 'designer', 'design_team');
    await enroll(ids.course, 'assistant', 'non_editing_instructor');
    await enroll(ids.course, 'student', 'student');
    await enroll(ids.other, 'otherInstructor', 'instructor');
    expectStatus(await call('admin', 'POST', `/programs/${program.id}/managers`, { email: EMAILS.manager }), 201);
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('previews a PDF syllabus for a course: modules, topics, the parts not used and the existing sections; nothing is stored', async () => {
    const body = expectStatus(await preview('instructor', `/courses/${ids.course}`, { filename: 'syllabus.pdf', data: syllabusPdf('en') }), 200);
    assert.equal(body.fileName, 'syllabus.pdf');
    assert.equal(body.language, 'en');
    assert.equal(body.existingSections, 2);
    assert.deepEqual(body.modules.map((module: { number: number; title: string; topics: string[] }) => ({ number: module.number, title: module.title, topics: module.topics })), SYLLABUS_EXPECTED.en.modules);
    assert.deepEqual(body.modules.map((module: { kind: string; page: number }) => [module.kind, module.page]), [['module', 2], ['module', 3], ['module', 4]]);
    assert.deepEqual(body.unused.map((part: { title: string }) => part.title), SYLLABUS_EXPECTED.en.unused);
    await noDocumentsStored();
  });

  it('reads a Spanish syllabus from a DOCX the same way', async () => {
    const paragraphs = ['Unidad 1: Fundamentos', '• Qué es el análisis de datos', 'Unidad 2: Preparación', '• Limpieza de registros', 'Certificación', 'Certificado digital al aprobar.'];
    const body = expectStatus(await preview('designer', `/courses/${ids.course}`, { filename: 'silabo.docx', data: makeDocx(paragraphs) }), 200);
    assert.equal(body.language, 'es');
    assert.deepEqual(body.modules.map((module: { title: string; topics: string[]; page: number | null }) => [module.title, module.topics, module.page]), [
      ['Fundamentos', ['Qué es el análisis de datos'], null],
      ['Preparación', ['Limpieza de registros'], null],
    ]);
    assert.deepEqual(body.unused.map((part: { title: string }) => part.title), ['Certificación']);
  });

  it('only content editors of the course may preview (administrators via the override)', async () => {
    const file = { filename: 'syllabus.pdf', data: syllabusPdf('en') };
    expectStatus(await preview('admin', `/courses/${ids.course}`, file), 200);
    expectProblem(await preview('student', `/courses/${ids.course}`, file), 403, 'FORBIDDEN');
    expectProblem(await preview('assistant', `/courses/${ids.course}`, file), 403, 'FORBIDDEN');
    expectProblem(await preview('otherInstructor', `/courses/${ids.course}`, file), 404, 'NOT_FOUND');
    assert.equal((await preview(null, `/courses/${ids.course}`, file)).statusCode, 401);
    assert.equal((await preview('instructor', `/courses/${ids.course}`, file, { csrf: false })).statusCode, 403);
  });

  it('refuses unsupported and infected files like a document upload, audits the refusal and stores nothing', async () => {
    expectProblem(await preview('instructor', `/courses/${ids.course}`, { filename: 'syllabus.txt', data: Buffer.from('Module 1: Basics') }), 415, 'UNSUPPORTED_FILE_TYPE');
    const infected = makePdf([['Module 1: Basics', 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!']]);
    expectProblem(await preview('instructor', `/courses/${ids.course}`, { filename: 'syllabus.pdf', data: infected }), 422, 'MALWARE_DETECTED');
    const after = (row: { metadata: unknown }) => (row.metadata as { after: { purpose: string; code: string } }).after;
    const refusals = (await audits('document.upload_rejected')).map((row) => [row.entityType, row.entityId, after(row).purpose, after(row).code]);
    assert.deepEqual(refusals, [
      ['course', ids.course, 'syllabus', 'UNSUPPORTED_FILE_TYPE'],
      ['course', ids.course, 'syllabus', 'MALWARE_DETECTED'],
    ]);
    await noDocumentsStored();
  });

  it('applies the edited modules after the existing sections, "Module N: Title" with the topics as the description, and audits it', async () => {
    const before = await sectionsOf(ids.course);
    // Edited in the preview: the last module renamed, the first two merged, one module added.
    const modules = [
      { title: 'Foundations and Preparation', topics: [...MODULES[0]!.topics, ...MODULES[1]!.topics] },
      { title: 'Presenting Results', topics: MODULES[2]!.topics },
      { title: 'Course Project', topics: [] },
    ];
    const body = expectStatus(await call('instructor', 'POST', `/courses/${ids.course}/syllabus/apply`, { language: 'en', modules }), 201);
    assert.equal(body.existingCount, 2);
    assert.deepEqual(
      body.sections.map((section: { title: string; summary: string | null; position: number; isVisible: boolean }) => [section.title, section.summary, section.position, section.isVisible]),
      [
        ['Module 1: Foundations and Preparation', modules[0]!.topics.join('\n'), 2, true],
        ['Module 2: Presenting Results', modules[1]!.topics.join('\n'), 3, true],
        ['Module 3: Course Project', null, 4, true],
      ],
    );
    const afterApply = await sectionsOf(ids.course);
    // The existing sections are never deleted or changed.
    assert.deepEqual(afterApply.slice(0, 2), before);
    assert.equal(afterApply.length, 5);
    const [audit] = await audits('syllabus.applied');
    assert.equal(audit?.entityType, 'course');
    assert.equal(audit?.entityId, ids.course);
    const metadata = audit?.metadata as { before: unknown; after: { sectionCount: number } };
    assert.deepEqual(metadata.before, { sectionCount: 2 });
    assert.equal(metadata.after.sectionCount, 5);
  });

  it('titles Spanish modules "Módulo N" and lets the design team apply; others may not', async () => {
    const body = expectStatus(await call('designer', 'POST', `/courses/${ids.course}/syllabus/apply`, { language: 'es', modules: [{ title: 'Repaso final', topics: ['Preguntas de práctica'] }] }), 201);
    assert.deepEqual([body.existingCount, body.sections[0].title, body.sections[0].position], [5, 'Módulo 1: Repaso final', 5]);
    const payload = { language: 'en', modules: MODULES };
    expectProblem(await call('student', 'POST', `/courses/${ids.course}/syllabus/apply`, payload), 403, 'FORBIDDEN');
    expectProblem(await call('assistant', 'POST', `/courses/${ids.course}/syllabus/apply`, payload), 403, 'FORBIDDEN');
    expectProblem(await call('otherInstructor', 'POST', `/courses/${ids.course}/syllabus/apply`, payload), 404, 'NOT_FOUND');
    assert.equal((await sectionsOf(ids.course)).length, 6);
  });

  it('validates the modules: at least one, at most 20 topics, and descriptions within 2000 characters', async () => {
    expectProblem(await call('instructor', 'POST', `/courses/${ids.course}/syllabus/apply`, { language: 'en', modules: [] }), 400, 'VALIDATION_ERROR');
    const many = Array.from({ length: 21 }, (_, index) => `Topic ${index + 1}`);
    expectProblem(await call('instructor', 'POST', `/courses/${ids.course}/syllabus/apply`, { language: 'en', modules: [{ title: 'Long', topics: many }] }), 400, 'VALIDATION_ERROR');
    const long = Array.from({ length: 8 }, () => 'x'.repeat(290));
    expectProblem(await call('instructor', 'POST', `/courses/${ids.course}/syllabus/apply`, { language: 'en', modules: [{ title: 'Long', topics: long }] }), 422, 'SYLLABUS_TOPICS_TOO_LONG');
    assert.equal((await sectionsOf(ids.course)).length, 6);
  });

  it('on a subject: administrators and program managers preview and save a new version with the modules after its sections', async () => {
    const body = expectStatus(await preview('manager', `/course-templates/${ids.template}`, { filename: 'silabo.pdf', data: syllabusPdf('es') }), 200);
    assert.equal(body.language, 'es');
    assert.equal(body.existingSections, 2);
    assert.deepEqual(body.modules.map((module: { title: string }) => module.title), SYLLABUS_EXPECTED.es.modules.map((module) => module.title));
    const modules = SYLLABUS_EXPECTED.es.modules.map(({ title, topics }) => ({ title, topics }));
    const applied = expectStatus(await call('manager', 'POST', `/course-templates/${ids.template}/syllabus/apply`, { baseVersion: 1, language: 'es', modules }), 201);
    assert.deepEqual([applied.existingCount, applied.addedCount, applied.version.version], [2, 3, 2]);
    assert.deepEqual(
      applied.version.sections.map((section: { title: string; summary: string | null; isVisible: boolean }) => [section.title, section.summary, section.isVisible]),
      [
        ['Welcome', 'How the course works', true],
        ['Staff notes', null, false],
        ...modules.map((module, index) => [`Módulo ${index + 1}: ${module.title}`, module.topics.join('\n'), true]),
      ],
    );
    const detail = expectStatus(await call('manager', 'GET', `/course-templates/${ids.template}`), 200);
    assert.equal(detail.latestVersion.version, 2);
    const [audit] = await database.db.select().from(auditLog).where(and(eq(auditLog.action, 'syllabus.applied'), eq(auditLog.entityType, 'course_template_version')));
    assert.equal(audit?.entityId, applied.version.id);
    // A stale version is refused, and the 100-section limit holds.
    expectProblem(await call('admin', 'POST', `/course-templates/${ids.template}/syllabus/apply`, { baseVersion: 1, language: 'en', modules: MODULES }), 409, 'TEMPLATE_VERSION_CONFLICT');
    const fifty = Array.from({ length: 50 }, (_, index) => ({ title: `Part ${index + 1}`, topics: [] }));
    expectStatus(await call('admin', 'POST', `/course-templates/${ids.template}/syllabus/apply`, { baseVersion: 2, language: 'en', modules: fifty }), 201);
    expectProblem(await call('admin', 'POST', `/course-templates/${ids.template}/syllabus/apply`, { baseVersion: 3, language: 'en', modules: fifty }), 422, 'TOO_MANY_SECTIONS');
  });

  it('on a subject: course roles who do not manage the program may not preview or apply', async () => {
    const file = { filename: 'syllabus.pdf', data: syllabusPdf('en') };
    for (const person of ['instructor', 'designer', 'student'] as const) {
      expectProblem(await preview(person, `/course-templates/${ids.template}`, file), 403, 'FORBIDDEN');
      expectProblem(await call(person, 'POST', `/course-templates/${ids.template}/syllabus/apply`, { baseVersion: 3, language: 'en', modules: MODULES }), 403, 'FORBIDDEN');
    }
    expectProblem(await preview('admin', `/course-templates/00000000-0000-4000-8000-000000000000`, file), 404, 'NOT_FOUND');
  });
});
