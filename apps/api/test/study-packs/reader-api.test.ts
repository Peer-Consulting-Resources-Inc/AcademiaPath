/**
 * AP-STUDY-02 study pack reader endpoints against a temporary PostgreSQL database: each reader's own progress (Mark
 * read, resume position) and private notes, which nobody else can read (staff included); and the document view, which
 * no longer gives students the raw extracted text or the old summary once an approved study pack exists. Skipped
 * unless TEST_DATABASE_URL is set. Users and documents are synthetic; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { auditLog, studyPackNotes, userCredentials, users } from '../../src/db/schema/index.js';
import { NOTE_MAX_CHARS, STUDY_PACK_READER_RATE_LIMIT } from '../../src/routes/study-packs.js';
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
  classmate: 'classmate@academiapath.example',
  outsider: 'outsider@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
const NOTE = 'Remember: the lamp room note is mine only.';

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  assert.equal(res.json().title, STATUS_CODES[status]);
  assert.equal(res.json().code, code);
}
function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, res.body);
  return status === 204 ? null : res.json();
}
/** Progress without the module states (AP-STUDY-03 adds them; they are tested with practice). */
function reading(res: LightMyRequestResponse) {
  const { modules, ...rest } = expectStatus(res, 200);
  assert.ok(Array.isArray(modules));
  return rest;
}

describe('study pack reader API (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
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
  const base = () => `/courses/${ids.course}/activities/${ids.activity}`;
  const me = () => `${base()}/study-pack/student/me`;
  const approvePack = async () => {
    expectStatus(await call('instructor', 'POST', `${base()}/study-pack/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/study-pack/review`, { payload: { decision: 'approve' } }), 200);
  };

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-reader-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    for (const person of ['classmate', 'outsider'] as const) {
      const [user] = await database.db.insert(users).values({ email: EMAILS[person], givenName: 'Test', familyName: person }).returning();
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
    const program = expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'LH-RD', name: 'Lighthouse Reading' } }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { payload: { code: 'T-R', name: 'Term reader', startsOn: '2026-08-17', endsOn: '2026-12-11' } }), 201);
    const template = expectStatus(await call('admin', 'POST', '/course-templates', { payload: { code: 'LH-R1', programId: program.id, title: 'Lighthouse reading', sections: [{ title: 'Readings' }] } }), 201);
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code: 'LH-R', status: 'published' } }), 201).id;
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['reviewer', 'design_team'],
      ['student', 'student'],
      ['classmate', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { payload: { email: EMAILS[person], role } }), 201);
    }
    const section = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items[0].id;
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Reader handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/v1/courses/${ids.course}/sections/${section}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
    ids.activity = expectStatus(upload, 201).activityId;
    // The document itself is approved; the study pack stays a draft for now.
    expectStatus(await call('instructor', 'POST', `${base()}/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/review`, { payload: { decision: 'approve' } }), 200);
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('students never get the extracted text or summary (AP-STUDY-07A); once the pack is approved they read it; staff keep both', async () => {
    const before = expectStatus(await call('student', 'GET', `${base()}/document`), 200);
    assert.equal(before.studyPack, null);
    // AP-STUDY-07A: the only document of its section is its main study document; students get the file, never the text.
    assert.equal(before.mainStudyDocument, true);
    assert.deepEqual(before.document.segments, []);
    assert.equal(before.summary, null);
    expectProblem(await call('student', 'GET', me()), 404, 'STUDY_PACK_NOT_AVAILABLE');
    await approvePack();
    const after = expectStatus(await call('student', 'GET', `${base()}/document`), 200);
    assert.deepEqual(after.studyPack, { revision: 1 });
    assert.deepEqual(after.document.segments, []);
    assert.equal(after.summary, null);
    assert.equal(after.document.extraction.segmentCount, before.document.extraction.segmentCount, 'the file details stay');
    const staff = expectStatus(await call('instructor', 'GET', `${base()}/document`), 200);
    assert.deepEqual(staff.studyPack, { revision: 1 });
    assert.ok(staff.document.segments.length > 0 && staff.summary);
    // The original file stays downloadable for students.
    assert.equal((await call('student', 'GET', `${base()}/document/file`)).statusCode, 200);
  });

  it('Mark read and the resume position are the reader’s own, for sections of the approved pack only', async () => {
    assert.deepEqual(reading(await call('student', 'GET', me())), { revision: 1, readSectionIds: [], lastSectionId: null, noteSectionIds: [] });
    const marked = reading(await call('student', 'PUT', `${me()}/sections/m1s1`, { payload: { read: true } }));
    assert.deepEqual(marked, { revision: 1, readSectionIds: ['m1s1'], lastSectionId: 'm1s1', noteSectionIds: [] });
    expectStatus(await call('student', 'PUT', `${me()}/sections/m2s1`, { payload: { read: true } }), 200);
    expectStatus(await call('student', 'PUT', `${me()}/position`, { payload: { sectionId: 'm1s2' } }), 204);
    assert.deepEqual(reading(await call('student', 'GET', me())), { revision: 1, readSectionIds: ['m1s1', 'm2s1'], lastSectionId: 'm1s2', noteSectionIds: [] });
    assert.deepEqual(expectStatus(await call('student', 'PUT', `${me()}/sections/m2s1`, { payload: { read: false } }), 200).readSectionIds, ['m1s1']);
    expectProblem(await call('student', 'PUT', `${me()}/sections/m9s9`, { payload: { read: true } }), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'PUT', `${me()}/position`, { payload: { sectionId: 'm9s1' } }), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'PUT', `${me()}/sections/nope`, { payload: { read: true } }), 400, 'VALIDATION_ERROR');
    expectProblem(await call('student', 'PUT', `${me()}/sections/m1s1`, { payload: { read: true }, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await call(null, 'GET', me()), 401, 'UNAUTHENTICATED');
    expectProblem(await call('outsider', 'GET', me()), 404, 'NOT_FOUND');
    // Another student starts from nothing: progress is per person.
    assert.deepEqual(reading(await call('classmate', 'GET', me())), { revision: 1, readSectionIds: [], lastSectionId: null, noteSectionIds: [] });
  });

  it('private notes: autosaved per section, removed when emptied, never visible to anyone else (staff included)', async () => {
    const notes = `${me()}/notes`;
    const saved = expectStatus(await call('student', 'PUT', `${notes}/m1s1`, { payload: { body: NOTE } }), 200);
    assert.equal(saved.sectionId, 'm1s1');
    assert.equal(saved.body, NOTE);
    assert.ok(saved.updatedAt);
    expectStatus(await call('student', 'PUT', `${notes}/m1s2`, { payload: { body: 'Second thought.' } }), 200);
    assert.deepEqual(
      expectStatus(await call('student', 'GET', `${notes}?moduleId=m1`), 200).items.map((item: { sectionId: string; body: string }) => [item.sectionId, item.body]),
      [
        ['m1s1', NOTE],
        ['m1s2', 'Second thought.'],
      ],
    );
    // One document is one module (AP-REBUILD-01 C1): its chapters are not modules of their own.
    expectProblem(await call('student', 'GET', `${notes}?moduleId=m2`), 404, 'NOT_FOUND');
    assert.deepEqual(expectStatus(await call('student', 'GET', me()), 200).noteSectionIds, ['m1s1', 'm1s2']);
    // Nobody else reads them: a classmate, the instructor, the reviewer and an administrator each get only their own.
    for (const person of ['classmate', 'instructor', 'reviewer', 'admin'] as const) {
      assert.deepEqual(expectStatus(await call(person, 'GET', `${notes}?moduleId=m1`), 200).items, [], person);
      assert.deepEqual(expectStatus(await call(person, 'GET', me()), 200).noteSectionIds, [], person);
    }
    // Emptying a note removes it; limits and validation.
    assert.deepEqual(expectStatus(await call('student', 'PUT', `${notes}/m1s2`, { payload: { body: '   ' } }), 200), { sectionId: 'm1s2', body: '', updatedAt: null });
    assert.deepEqual(expectStatus(await call('student', 'GET', me()), 200).noteSectionIds, ['m1s1']);
    expectProblem(await call('student', 'PUT', `${notes}/m1s1`, { payload: { body: 'x'.repeat(NOTE_MAX_CHARS + 1) } }), 400, 'VALIDATION_ERROR');
    assert.equal(expectStatus(await call('student', 'PUT', `${notes}/m1s3`, { payload: { body: 'é'.repeat(NOTE_MAX_CHARS) } }), 200).body.length, NOTE_MAX_CHARS);
    expectProblem(await call('student', 'PUT', `${notes}/m9s1`, { payload: { body: 'x' } }), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'GET', `${notes}?moduleId=m9`), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'GET', notes), 400, 'VALIDATION_ERROR');
    // Never in the audit log.
    const [{ n } = { n: 0 }] = await database.db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(sql`${auditLog.metadata}::text LIKE ${'%lamp room note%'}`);
    assert.equal(n, 0);
    assert.equal((await database.db.select().from(studyPackNotes).where(eq(studyPackNotes.sectionId, 'm1s1'))).length, 1);
  });

  it('after a new revision is approved, sections no longer in the pack drop out of progress and cannot be marked', async () => {
    expectStatus(await call('student', 'PUT', `${me()}/sections/m1s2`, { payload: { read: true } }), 200);
    const draft = expectStatus(await call('instructor', 'POST', `${base()}/study-pack/build`), 201);
    expectStatus(await call('instructor', 'PATCH', `${base()}/study-pack`, { payload: { revision: draft.working.revision, edits: [{ target: 'section', id: 'm1s2', excluded: true }] } }), 200);
    // Until the new revision is approved, students keep revision 1.
    assert.deepEqual(expectStatus(await call('student', 'GET', me()), 200).readSectionIds, ['m1s1', 'm1s2']);
    await approvePack();
    const progress = expectStatus(await call('student', 'GET', me()), 200);
    assert.equal(progress.revision, 2);
    assert.deepEqual(progress.readSectionIds, ['m1s1']);
    assert.deepEqual(progress.noteSectionIds, ['m1s1', 'm1s3']);
    expectProblem(await call('student', 'PUT', `${me()}/sections/m1s2`, { payload: { read: true } }), 404, 'NOT_FOUND');
  });

  it('reader writes are rate limited per person like the practice check', async () => {
    assert.deepEqual(STUDY_PACK_READER_RATE_LIMIT, { max: 120, timeWindow: 60_000 });
    let limited = 0;
    for (let index = 0; index < STUDY_PACK_READER_RATE_LIMIT.max + 5; index += 1) {
      if ((await call('classmate', 'PUT', `${me()}/notes/m1s1`, { payload: { body: `draft ${index}` } })).statusCode === 429) limited += 1;
    }
    assert.ok(limited >= 5, `limited ${limited}`);
    // Another person is not affected.
    expectStatus(await call('student', 'PUT', `${me()}/position`, { payload: { sectionId: 'm1s1' } }), 204);
  });
});
