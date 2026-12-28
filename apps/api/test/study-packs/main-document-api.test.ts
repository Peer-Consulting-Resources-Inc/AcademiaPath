/**
 * AP-STUDY-07A main study documents and Administration › Study packs against a temporary PostgreSQL database: the
 * upload's main-document choice (materials get no pack), switching the main document (the old pack stays stored but is
 * no longer shown; the new one gets a draft), students never receiving extracted text or the old summary on the
 * document page, and the administrator page: listing, small batches that stop and resume, Retry, outdated rebuilds
 * that keep the approved pack live, and authorization (administrators only). Skipped unless TEST_DATABASE_URL is set.
 * Users and documents are synthetic; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, it } from 'node:test';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { activities, auditLog, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
import { buildInWorker, type BuildOutcome } from '../../src/study-packs/build.js';
import { assignMainDocuments, CURRENT_GENERATOR_VERSION } from '../../src/study-packs/main-document.js';
import { STUDY_PACK_BATCH_MAX } from '../../src/routes/study-pack-admin.js';
import type { StudyPackInput } from '../../src/study-packs/types.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { makePdf, multipartBody } from '../helpers/documents.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  student: DEV_USERS[2]!.email,
  reviewer: DEV_USERS[3]!.email,
  assistant: DEV_USERS[4]!.email,
  outsider: 'outsider.main@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  const problem = res.json();
  assert.equal(problem.title, STATUS_CODES[status]);
  assert.equal(problem.code, code);
}
function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}

describe('AP-STUDY-07A main study documents and Administration › Study packs (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const sessions = new Map<Person, { token: string; csrfToken: string; userId: string }>();
  const ids: Record<string, string> = {};
  const sectionsOf: Record<string, string[]> = {};
  /** Replaces the next builds (null: the real worker). */
  let forced: ((input: StudyPackInput) => Promise<BuildOutcome | null>) | null = null;
  const timeouts: number[] = [];
  /** A real pack built once, reused by the quick fake builds of the batch tests. */
  let quickOk: BuildOutcome | null = null;

  const call = (who: Person | null, method: 'GET' | 'POST', url: string, options: { payload?: object; csrf?: boolean } = {}) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method !== 'GET' && current && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const upload = (who: Person, courseId: string, sectionId: string, filename: string, main?: string, seed = 1, data?: Buffer) => {
    const current = sessions.get(who)!;
    const parts = [
      ...(main === undefined ? [] : [{ name: 'mainStudyDocument', value: main }]),
      { name: 'file', filename, data: data ?? syntheticHandbook({ pageCount: 8, seed }).pdf },
    ];
    const { payload, contentType } = multipartBody(parts);
    return app.inject({
      method: 'POST',
      url: `/api/v1/courses/${courseId}/sections/${sectionId}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
  };
  const activityUrl = (activityId: string, courseId = ids.courseA!) => `/courses/${courseId}/activities/${activityId}`;
  const approveDocument = async (activityId: string, courseId = ids.courseA!) => {
    expectStatus(await call('instructor', 'POST', `${activityUrl(activityId, courseId)}/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${activityUrl(activityId, courseId)}/review`, { payload: { decision: 'approve' } }), 200);
  };
  const approvePack = async (activityId: string, courseId = ids.courseA!) => {
    expectStatus(await call('instructor', 'POST', `${activityUrl(activityId, courseId)}/study-pack/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${activityUrl(activityId, courseId)}/study-pack/review`, { payload: { decision: 'approve' } }), 200);
  };
  const revisions = (activityId: string) =>
    database.db.select({ revision: studyPacks.revision, status: studyPacks.status, generatorVersion: studyPacks.generatorVersion }).from(studyPacks).where(eq(studyPacks.activityId, activityId)).orderBy(asc(studyPacks.revision));
  const audits = (action: string, entityId: string) => database.db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.entityId, entityId))).orderBy(asc(auditLog.createdAt));
  const mainOf = async (sectionId: string) =>
    (await database.db.select({ id: activities.id }).from(activities).where(and(eq(activities.sectionId, sectionId), eq(activities.studyMain, true)))).map((row) => row.id);

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-main-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    const [outsider] = await database.db.insert(users).values({ email: EMAILS.outsider, givenName: 'Test', familyName: 'Outsider' }).returning();
    await database.db.insert(userCredentials).values({ userId: outsider!.id, passwordHash: await hashPassword(PASSWORD) });
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5' }),
      database: database.db,
      documents: {
        buildPack: async (input, timeoutMs, signal) => {
          timeouts.push(timeoutMs);
          return (forced ? await forced(input) : null) ?? buildInWorker(input, timeoutMs, signal);
        },
      },
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken, userId: body.user.id });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'MD-OPS', name: 'Main documents' } }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { payload: { code: 'MD-1', name: 'Term one', startsOn: '2026-08-17', endsOn: '2026-12-11' } }), 201);
    const units = (count: number) => Array.from({ length: count }, (_, index) => ({ title: `Unit ${index + 1}` }));
    const templateA = expectStatus(await call('admin', 'POST', '/course-templates', { payload: { code: 'MD-101', programId: program.id, title: 'Main documents A', sections: units(3) } }), 201);
    const templateB = expectStatus(await call('admin', 'POST', '/course-templates', { payload: { code: 'MD-102', programId: program.id, title: 'Main documents B', sections: units(9) } }), 201);
    ids.courseA = expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: templateA.templateId, code: 'MD-A', status: 'published' } }), 201).id;
    ids.courseB = expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: templateB.templateId, code: 'MD-B', status: 'published' } }), 201).id;
    for (const courseId of [ids.courseA, ids.courseB]) {
      for (const [person, role] of [
        ['instructor', 'instructor'],
        ['reviewer', 'design_team'],
        ['assistant', 'non_editing_instructor'],
        ['student', 'student'],
      ] as const) {
        expectStatus(await call('admin', 'POST', `/courses/${courseId}/enrollments`, { payload: { email: EMAILS[person], role } }), 201);
      }
      sectionsOf[courseId!] = expectStatus(await call('admin', 'GET', `/courses/${courseId}/sections`), 200).items.map((section: { id: string }) => section.id);
    }
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('the first document of a section becomes its main study document with a draft pack; later ones are materials without a pack', async () => {
    const [unit1, unit2] = sectionsOf[ids.courseA!]!;
    const first = expectStatus(await upload('instructor', ids.courseA!, unit1!, 'Unit one handbook.pdf'), 201);
    ids.main = first.activityId;
    assert.equal(first.mainStudyDocument, true);
    const mainView = expectStatus(await call('instructor', 'GET', `${activityUrl(ids.main!)}/study-pack`), 200);
    assert.deepEqual([mainView.mainStudyDocument, mainView.working.status, mainView.working.revision], [true, 'draft', 1]);
    quickOk = { ok: true, pack: mainView.working.pack, bytes: mainView.working.packBytes, buildMs: 1, generator: 'rules-v1', generatorVersion: CURRENT_GENERATOR_VERSION };

    const material = expectStatus(await upload('instructor', ids.courseA!, unit1!, 'Unit one slides.pdf', undefined, 2), 201);
    ids.material = material.activityId;
    assert.equal(material.mainStudyDocument, false);
    assert.equal(material.studyPack, null);
    assert.deepEqual(await revisions(ids.material!), [], 'no pack is built for a material');
    const materialView = expectStatus(await call('instructor', 'GET', `${activityUrl(ids.material!)}/study-pack`), 200);
    assert.deepEqual([materialView.mainStudyDocument, materialView.working, materialView.live], [false, null, null]);
    expectProblem(await call('instructor', 'POST', `${activityUrl(ids.material!)}/study-pack/build`), 409, 'STUDY_PACK_NOT_MAIN_DOCUMENT');
    assert.deepEqual(await mainOf(unit1!), [ids.main]);

    // An explicit "no" keeps a material even in a section without a main document; anything but true/false is refused.
    const explicit = expectStatus(await upload('instructor', ids.courseA!, unit2!, 'Glossary.pdf', 'false', 3), 201);
    assert.equal(explicit.mainStudyDocument, false);
    assert.deepEqual(await mainOf(unit2!), []);
    expectProblem(await upload('instructor', ids.courseA!, unit2!, 'Other.pdf', 'maybe', 4), 400, 'VALIDATION_ERROR');

    // Listings say which document is the main one (file activities only).
    const listed = expectStatus(await call('instructor', 'GET', `/courses/${ids.courseA}/sections/${unit1}/activities`), 200).items;
    assert.deepEqual(
      listed.map((activity: { id: string; mainStudyDocument?: boolean }) => [activity.id, activity.mainStudyDocument]),
      [
        [ids.main, true],
        [ids.material, false],
      ],
    );
  });

  it('students never receive the extracted text or the old summary on the document page; only a main document’s approved pack is shown', async () => {
    await approveDocument(ids.main!);
    await approveDocument(ids.material!);
    const staff = expectStatus(await call('instructor', 'GET', `${activityUrl(ids.main!)}/document`), 200);
    assert.ok(staff.document.segments.length > 0 && staff.summary, 'staff keep the text (to check the pack against it)');
    const sample = staff.document.segments[0].text.slice(0, 40);
    for (const activityId of [ids.main!, ids.material!]) {
      const res = await call('student', 'GET', `${activityUrl(activityId)}/document`);
      const detail = expectStatus(res, 200);
      assert.deepEqual([detail.document.segments, detail.summary, detail.liveSummary, detail.studyPack], [[], null, null, null]);
      assert.ok(!res.body.includes(sample), 'no extracted text anywhere in the response');
      assert.equal((await call('student', 'GET', `${activityUrl(activityId)}/document/file`)).statusCode, 200, 'the file stays available');
    }
    await approvePack(ids.main!);
    const withPack = expectStatus(await call('student', 'GET', `${activityUrl(ids.main!)}/document`), 200);
    assert.deepEqual([withPack.mainStudyDocument, withPack.studyPack, withPack.document.segments, withPack.summary], [true, { revision: 1 }, [], null]);
    const own = expectStatus(await call('student', 'GET', `/courses/${ids.courseA}/study-packs/me?activityId=${ids.main}`), 200);
    assert.deepEqual(own.items.map((item: { activityId: string }) => item.activityId), [ids.main]);
    assert.deepEqual(expectStatus(await call('student', 'GET', `/courses/${ids.courseA}/study-packs/me?activityId=${ids.material}`), 200).items, []);
  });

  it('switching the main document: the old pack stays stored but is no longer shown; the new main document gets a draft for review', async () => {
    const [unit1] = sectionsOf[ids.courseA!]!;
    const before = await revisions(ids.main!);
    const switched = expectStatus(await call('instructor', 'POST', `${activityUrl(ids.material!)}/document/main`), 200);
    assert.deepEqual([switched.mainStudyDocument, switched.working.status, switched.working.revision, switched.live], [true, 'draft', 1, null]);
    assert.deepEqual(await mainOf(unit1!), [ids.material]);
    assert.deepEqual(await revisions(ids.main!), before, 'the former main document’s pack stays stored');
    const [set] = await audits('study_pack.main_document_set', ids.material!);
    assert.deepEqual((set!.metadata as { before: unknown; after: unknown }).before, { sectionId: unit1, mainActivityId: ids.main });
    assert.equal((await audits('study_pack.built', ids.material!)).length, 1);

    // Students no longer see the old pack anywhere; staff still see it, marked as not the main document.
    expectProblem(await call('student', 'GET', `${activityUrl(ids.main!)}/study-pack/student`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    expectProblem(await call('student', 'GET', `${activityUrl(ids.main!)}/study-pack/student/me`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    assert.equal(expectStatus(await call('student', 'GET', `${activityUrl(ids.main!)}/document`), 200).studyPack, null);
    assert.deepEqual(expectStatus(await call('student', 'GET', `/courses/${ids.courseA}/study-packs/me`), 200).items, []);
    const former = expectStatus(await call('instructor', 'GET', `${activityUrl(ids.main!)}/study-pack`), 200);
    assert.deepEqual([former.mainStudyDocument, former.live.revision], [false, 1]);
    expectProblem(await call('instructor', 'POST', `${activityUrl(ids.main!)}/study-pack/build`), 409, 'STUDY_PACK_NOT_MAIN_DOCUMENT');

    // The new main document's pack goes through review as usual, then students see it.
    await approvePack(ids.material!);
    assert.deepEqual(
      expectStatus(await call('student', 'GET', `/courses/${ids.courseA}/study-packs/me`), 200).items.map((item: { activityId: string }) => item.activityId),
      [ids.material],
    );
    // Making the main document main again changes nothing.
    expectStatus(await call('instructor', 'POST', `${activityUrl(ids.material!)}/document/main`), 200);
    assert.equal((await audits('study_pack.main_document_set', ids.material!)).length, 1);
    assert.equal((await revisions(ids.material!)).length, 1);

    // An upload marked as the main study document replaces the current one.
    const replacing = expectStatus(await upload('instructor', ids.courseA!, unit1!, 'Unit one new edition.pdf', 'true', 5), 201);
    assert.equal(replacing.mainStudyDocument, true);
    assert.deepEqual(await mainOf(unit1!), [replacing.activityId]);
    const [viaUpload] = await audits('study_pack.main_document_set', replacing.activityId);
    assert.deepEqual((viaUpload!.metadata as { after: { via: string } }).after.via, 'upload');
    assert.equal((await revisions(replacing.activityId))[0]!.status, 'draft');
    ids.replacing = replacing.activityId;
  });

  it('only content editors choose the main document', async () => {
    const url = `${activityUrl(ids.main!)}/document/main`;
    expectProblem(await call(null, 'POST', url), 401, 'UNAUTHENTICATED');
    expectProblem(await call('student', 'POST', url), 403, 'FORBIDDEN');
    expectProblem(await call('assistant', 'POST', url), 403, 'FORBIDDEN');
    expectProblem(await call('outsider', 'POST', url), 404, 'NOT_FOUND');
    expectProblem(await call('instructor', 'POST', url, { csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    // The design team and administrators may (back to the first document: its approved pack is live again, no new build).
    const byDesign = expectStatus(await call('reviewer', 'POST', url), 200);
    assert.deepEqual([byDesign.mainStudyDocument, byDesign.live.revision, byDesign.working], [true, 1, null]);
    expectStatus(await call('admin', 'POST', `${activityUrl(ids.replacing!)}/document/main`), 200);
  });

  it('Administration › Study packs lists every main document with its pack status; administrators only', async () => {
    for (const who of ['instructor', 'reviewer', 'assistant', 'student'] as const) {
      expectProblem(await call(who, 'GET', '/study-packs'), 403, 'FORBIDDEN');
      expectProblem(await call(who, 'POST', '/study-packs/batches', { payload: { mode: 'missing' } }), 403, 'FORBIDDEN');
      expectProblem(await call(who, 'POST', `/study-packs/${ids.main}/retry`), 403, 'FORBIDDEN');
    }
    expectProblem(await call(null, 'GET', '/study-packs'), 401, 'UNAUTHENTICATED');
    expectProblem(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'missing' }, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'everything' } }), 400, 'VALIDATION_ERROR');

    const page = expectStatus(await call('admin', 'GET', '/study-packs'), 200);
    assert.equal(page.generatorVersion, CURRENT_GENERATOR_VERSION);
    assert.deepEqual(
      page.items.map((row: { activityId: string; status: string; course: { code: string } }) => [row.course.code, row.activityId, row.status]),
      [['MD-A', ids.replacing, 'draft']],
      'one main document per section (the explicit material section has none)',
    );
    const [row] = page.items;
    assert.equal(row.generatorVersion, CURRENT_GENERATOR_VERSION);
    assert.deepEqual([row.live, row.failure, row.outdated, row.section.id], [null, null, false, sectionsOf[ids.courseA!]![0]]);
    assert.deepEqual(page.courses.map((course: { code: string }) => course.code), ['MD-A']);
  });

  it('“Build missing packs” works in small batches that can stop and resume; failures are listed with Retry', async () => {
    // Course B: documents from before AP-STUDY-01 (no pack yet), one main document per section. (Document rows are
    // immutable, so their layout hints stay; the builder's text-only fallback is covered by the rules tests.)
    const legacy: string[] = [];
    for (const [index, sectionId] of sectionsOf[ids.courseB!]!.slice(0, 7).entries()) {
      const detail = expectStatus(await upload('instructor', ids.courseB!, sectionId, `Legacy ${index + 1}.pdf`, undefined, 10 + index), 201);
      legacy.push(detail.activityId);
    }
    await database.db.delete(studyPacks).where(inArray(studyPacks.activityId, legacy));
    ids.failing = legacy[2]!;
    const missing = expectStatus(await call('admin', 'GET', `/study-packs?status=none`), 200);
    assert.deepEqual(missing.items.map((entry: { activityId: string }) => entry.activityId), legacy);
    assert.equal(expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.courseB}`), 200).counts.none, 7);

    forced = async (input) => (input.title === 'Legacy 3' ? { ok: false, code: 'no_content', message: 'No study content was found.', buildMs: 5, generator: 'rules-v1', generatorVersion: CURRENT_GENERATOR_VERSION } : quickOk);
    timeouts.length = 0;
    const first = expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'missing', courseId: ids.courseB } }), 200);
    assert.equal(first.processed.length, STUDY_PACK_BATCH_MAX);
    assert.equal(first.remaining, 7 - STUDY_PACK_BATCH_MAX);
    assert.deepEqual(timeouts, Array(STUDY_PACK_BATCH_MAX).fill(20_000), 'every build gets the usual build time limit');
    assert.deepEqual(
      first.processed.map((entry: { activityId: string; outcome: string }) => [entry.activityId, entry.outcome]),
      legacy.slice(0, 5).map((id) => [id, id === ids.failing ? 'failed' : 'draft']),
    );
    assert.deepEqual(first.processed[2].failure, { code: 'no_content', message: 'No study content was found.' });
    // Stopped here; resuming later builds the rest, and a batch never tries a failed build again.
    const second = expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'missing', courseId: ids.courseB } }), 200);
    assert.deepEqual([second.processed.length, second.remaining], [2, 0]);
    const third = expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'missing' } }), 200);
    assert.deepEqual([third.processed, third.remaining], [[], 0]);
    // The latest build audit (the upload's own stays in the append-only log) names the batch.
    const built = (await audits('study_pack.built', legacy[0]!)).at(-1);
    assert.deepEqual((built!.metadata as { after: { via: string; mode: string } }).after, { ...(built!.metadata as { after: object }).after, via: 'batch', mode: 'missing' });

    const failed = expectStatus(await call('admin', 'GET', '/study-packs?status=failed'), 200);
    assert.deepEqual(failed.items.map((entry: { activityId: string; failure: { code: string } }) => [entry.activityId, entry.failure.code]), [[ids.failing, 'no_content']]);
    forced = async () => quickOk;
    const retried = expectStatus(await call('admin', 'POST', `/study-packs/${ids.failing}/retry`), 201);
    assert.deepEqual([retried.status, retried.revision, retried.failure], ['draft', 2, null]);
    expectProblem(await call('admin', 'POST', `/study-packs/${ids.material}/retry`), 404, 'NOT_FOUND');
    forced = null;
    const counts = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.courseB}`), 200).counts;
    assert.deepEqual(counts, { none: 0, draft: 7, submitted: 0, approved: 0, failed: 0, outdated: 0 });
  });

  it('“Rebuild outdated packs” keeps the approved pack live until the new draft is approved, skips packs in review, and respects the time budget', async () => {
    // Batches go in the page's order (course, then section order).
    const order = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.courseB}`), 200).items.map((entry: { activityId: string }) => entry.activityId);
    const [first, second, third] = order as [string, string, string];
    await approveDocument(first, ids.courseB);
    await approvePack(first, ids.courseB);
    expectStatus(await call('instructor', 'POST', `${activityUrl(third, ids.courseB)}/study-pack/submit`), 200);
    await database.db.update(studyPacks).set({ generatorVersion: '1.0.0' }).where(inArray(studyPacks.activityId, [first, second, third]));
    const counts = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.courseB}`), 200).counts;
    assert.equal(counts.outdated, 3);

    // A build that takes long leaves no room for another full build in this request: one per request.
    forced = async () => (await sleep(4000), quickOk);
    const slow = expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'outdated', courseId: ids.courseB } }), 200);
    assert.deepEqual([slow.processed.map((entry: { activityId: string }) => entry.activityId), slow.remaining], [[first], 1]);
    forced = async () => quickOk;
    const rest = expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode: 'outdated', courseId: ids.courseB } }), 200);
    assert.deepEqual([rest.processed.map((entry: { activityId: string }) => entry.activityId), rest.remaining], [[second], 0]);
    forced = null;

    // The approved (outdated) pack stays live for students until the new draft is approved.
    assert.deepEqual(await revisions(first), [
      { revision: 1, status: 'approved', generatorVersion: '1.0.0' },
      { revision: 2, status: 'draft', generatorVersion: CURRENT_GENERATOR_VERSION },
    ]);
    assert.equal(expectStatus(await call('student', 'GET', `${activityUrl(first, ids.courseB)}/study-pack/student`), 200).revision, 1);
    const rows = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.courseB}`), 200).items as Array<{ activityId: string; status: string; outdated: boolean; live: { revision: number } | null }>;
    const byId = new Map(rows.map((entry) => [entry.activityId, entry]));
    assert.deepEqual([byId.get(first)!.status, byId.get(first)!.outdated, byId.get(first)!.live], ['draft', false, { revision: 1, generatorVersion: '1.0.0' }]);
    assert.deepEqual([byId.get(third)!.status, byId.get(third)!.outdated], ['submitted', true], 'a pack in review is not rebuilt');
    const [regenerated] = await audits('study_pack.regenerated', first);
    assert.deepEqual((regenerated!.metadata as { after: { mode: string } }).after.mode, 'outdated');
  });

  it('a section without a main document gets the one with an approved pack, else any pack, else the newest with text', async () => {
    const [, unit2] = sectionsOf[ids.courseA!]!;
    // Unit 2 holds the explicit material "Glossary" only; add an older document with text and a newer one without.
    const withText = expectStatus(await upload('instructor', ids.courseA!, unit2!, 'Notes.pdf', 'false', 21), 201).activityId;
    expectStatus(await upload('instructor', ids.courseA!, unit2!, 'Scan.pdf', 'false', 22, makePdf([[]])), 201);
    await assignMainDocuments(database.db, ids.courseA!);
    assert.deepEqual(await mainOf(unit2!), [withText], 'the newest document with text');
    // Sections that already have a main document are not touched.
    assert.deepEqual(await mainOf(sectionsOf[ids.courseA!]![0]!), [ids.replacing]);
  });
});
