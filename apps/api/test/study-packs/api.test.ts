/**
 * AP-STUDY-01 study pack endpoints against a temporary PostgreSQL database: the build at upload, the staff view, edits,
 * the review flow (another person approves), regeneration keeping the approved pack live, and the student views
 * (approved packs only, never an answer key before answering). Skipped unless TEST_DATABASE_URL is set. Users and
 * documents are synthetic; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, asc, eq, like } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { auditLog, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
import { buildInWorker, type BuildOutcome } from '../../src/study-packs/build.js';
import { STUDY_PACK_BUILD_RATE_LIMIT, STUDY_PACK_CHECK_RATE_LIMIT } from '../../src/routes/study-packs.js';
import type { StudyPack, StudyPackInput } from '../../src/study-packs/types.js';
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
  outsider: 'outsider@academiapath.example',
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
/** Every key at any depth of a JSON value. */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, out);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) (out.add(key), keysOf(item, out));
  return out;
}

describe('study packs API (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const sessions = new Map<Person, { token: string; csrfToken: string; userId: string }>();
  const ids: Record<string, string> = {};
  /** Lets a test replace the next builds (forced failure or an oversized pack); null uses the real worker. */
  let forced: ((input: StudyPackInput) => BuildOutcome) | null = null;
  const timeouts: number[] = [];

  const call = (who: Person | null, method: 'GET' | 'POST' | 'PATCH', url: string, options: { payload?: object; csrf?: boolean } = {}) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: method !== 'GET' && current && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  // AP-STUDY-07A: every upload here is made its section's main study document (the only kind with a study pack).
  const upload = (who: Person, data: Buffer, filename: string) => {
    const current = sessions.get(who)!;
    const { payload, contentType } = multipartBody([{ name: 'mainStudyDocument', value: 'true' }, { name: 'file', filename, data }]);
    return app.inject({
      method: 'POST',
      url: `/api/v1/courses/${ids.course}/sections/${ids.section}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
  };
  const pack = (activityId = ids.activity) => `/courses/${ids.course}/activities/${activityId}/study-pack`;
  const audits = async (action: string) =>
    database.db.select().from(auditLog).where(and(like(auditLog.action, action), eq(auditLog.entityId, ids.activity!))).orderBy(asc(auditLog.createdAt));

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-packs-test-')), 'store');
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
          return forced ? forced(input) : buildInWorker(input, timeoutMs, signal);
        },
      },
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken, userId: body.user.id });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'LH-OPS', name: 'Lighthouse Operations' } }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { payload: { code: 'T-1', name: 'Term one', startsOn: '2026-08-17', endsOn: '2026-12-11' } }), 201);
    const template = expectStatus(
      await call('admin', 'POST', '/course-templates', { payload: { code: 'LH-101', programId: program.id, title: 'Lighthouse basics', sections: [{ title: 'Readings' }] } }),
      201,
    );
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code: 'LH-A', status: 'published' } }), 201).id;
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['reviewer', 'design_team'],
      ['assistant', 'non_editing_instructor'],
      ['student', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { payload: { email: EMAILS[person], role } }), 201);
    }
    ids.section = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items[0].id;
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('builds a draft study pack automatically after the upload, within the upload budget, and audits it', async () => {
    const { pdf } = syntheticHandbook({ pageCount: 40 });
    const detail = expectStatus(await upload('instructor', pdf, 'Lighthouse handbook.pdf'), 201);
    ids.activity = detail.activityId;
    const view = expectStatus(await call('instructor', 'GET', pack()), 200);
    assert.equal(view.working.status, 'draft');
    assert.equal(view.working.revision, 1);
    assert.equal(view.working.generator, 'rules-v1');
    assert.equal(view.working.pack.generator, 'rules-v1');
    assert.equal(view.working.pack.modules.length, 4);
    assert.equal(view.working.stats.modules, 4);
    assert.ok(view.working.buildMs >= 0 && view.working.packBytes > 0);
    assert.equal(view.live, null);
    assert.deepEqual(view.permissions, { edit: true, submit: true, review: false, insights: false });
    // The upload gave the build at most its configured time, less than the upload budget.
    assert.ok(timeouts[0]! > 0 && timeouts[0]! <= 20_000, String(timeouts[0]));
    const [built] = await audits('study_pack.built');
    const builtAfter = (built!.metadata as { after: { status: string } }).after;
    assert.equal(builtAfter.status, 'draft');
    assert.ok(!JSON.stringify(builtAfter).includes('lighthouse'), 'no document text in the audit log');
  });

  it('staff view: authorization for every role', async () => {
    expectProblem(await call(null, 'GET', pack()), 401, 'UNAUTHENTICATED');
    expectProblem(await call('student', 'GET', pack()), 403, 'FORBIDDEN');
    expectProblem(await call('outsider', 'GET', pack()), 404, 'NOT_FOUND');
    const assistant = expectStatus(await call('assistant', 'GET', pack()), 200);
    assert.deepEqual(assistant.permissions, { edit: false, submit: false, review: false, insights: false });
    assert.ok(assistant.working.pack.modules[0].questions[0].explanations, 'staff see answers and explanations');
    assert.ok(expectStatus(await call('reviewer', 'GET', pack()), 200).working);
    assert.ok(expectStatus(await call('admin', 'GET', pack()), 200).working);
  });

  it('drafts are invisible to students; staff can preview the working revision', async () => {
    // The document itself is not yet approved: students cannot see the activity at all.
    expectProblem(await call('student', 'GET', `${pack()}/student`), 404, 'NOT_FOUND');
    expectStatus(await call('instructor', 'POST', `/courses/${ids.course}/activities/${ids.activity}/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `/courses/${ids.course}/activities/${ids.activity}/review`, { payload: { decision: 'approve' } }), 200);
    // The document is approved, the pack is still a draft.
    expectProblem(await call('student', 'GET', `${pack()}/student`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    expectProblem(await call('student', 'GET', `${pack()}/student?version=working`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    expectProblem(await call('student', 'GET', `${pack()}/student/modules/m1`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    expectProblem(await call('student', 'POST', `${pack()}/student/questions/m1-q1/check`, { payload: { choice: 0 } }), 404, 'STUDY_PACK_NOT_AVAILABLE');
    const preview = expectStatus(await call('instructor', 'GET', `${pack()}/student?version=working`), 200);
    assert.equal(preview.version, 'working');
    // AP-REBUILD-01 C1: one document is one module, named after its course section; its four chapters group the sections.
    assert.deepEqual(preview.modules.map((module: { id: string; title: string }) => [module.id, module.title]), [['m1', 'Readings']]);
    assert.equal(new Set(preview.modules[0].sections.map((section: { chapter: string }) => section.chapter)).size, 4);
    expectProblem(await call('instructor', 'GET', `${pack()}/student`), 404, 'STUDY_PACK_NOT_AVAILABLE');
  });

  it('edits: only content editors, only the current draft, validated, marked edited, audited without text', async () => {
    const view = expectStatus(await call('instructor', 'GET', pack()), 200);
    const module = view.working.pack.modules[0];
    ids.excludedQuestion = module.questions[1].id;
    ids.keptQuestion = module.questions[0].id;
    const edits = [
      { target: 'module', id: 'm1', title: 'Module 1 — Foundations' },
      { target: 'term', id: module.keyTerms[0].id, definition: 'The plan that says when each light is lit.' },
      { target: 'question', id: ids.excludedQuestion, excluded: true },
      { target: 'flashcard', id: module.flashcards[0].id, excluded: true },
    ];
    expectProblem(await call('assistant', 'PATCH', pack(), { payload: { revision: 1, edits } }), 403, 'FORBIDDEN');
    expectProblem(await call('student', 'PATCH', pack(), { payload: { revision: 1, edits } }), 403, 'FORBIDDEN');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits }, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 2, edits } }), 409, 'STUDY_PACK_STALE');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits: [{ target: 'term', id: 'm9-term1', term: 'X' }] } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits: [{ target: 'module', id: 'm1', definition: 'Nope' }] } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits: [{ target: 'question', id: ids.keptQuestion, options: ['A', 'a', 'B', 'C'] }] } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits: [{ target: 'module', id: 'm1', title: '   ' }] } }), 422, 'STUDY_PACK_EDIT_INVALID');
    const edited = expectStatus(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits } }), 200);
    const after = edited.working.pack.modules[0];
    assert.equal(after.title, 'Module 1 — Foundations');
    assert.equal(after.edited, true);
    assert.equal(after.keyTerms[0].definition, 'The plan that says when each light is lit.');
    assert.equal(after.keyTerms[0].edited, true);
    assert.equal(after.questions[1].excluded, true);
    assert.equal(after.questions[1].edited, false, 'excluding is not rewriting');
    const [audit] = await audits('study_pack.edited');
    const editedAfter = (audit!.metadata as { after: { edits: unknown[] } }).after;
    assert.deepEqual(editedAfter.edits[0], { target: 'module', id: 'm1', fields: ['title'] });
    assert.ok(!JSON.stringify(editedAfter).includes('Foundations'), 'no edited text in the audit log');
  });

  it('review flow: submit, return with a comment, approve by another person', async () => {
    const submitUrl = `${pack()}/submit`;
    const reviewUrl = `${pack()}/review`;
    expectProblem(await call('assistant', 'POST', submitUrl), 403, 'FORBIDDEN');
    expectProblem(await call('student', 'POST', submitUrl), 403, 'FORBIDDEN');
    expectProblem(await call('reviewer', 'POST', reviewUrl, { payload: { decision: 'approve' } }), 409, 'INVALID_REVIEW_STATE');
    const submitted = expectStatus(await call('instructor', 'POST', submitUrl), 200);
    assert.equal(submitted.working.status, 'submitted');
    assert.equal(submitted.working.submittedByUserId, sessions.get('instructor')!.userId);
    expectProblem(await call('instructor', 'POST', submitUrl), 409, 'INVALID_REVIEW_STATE');
    expectProblem(await call('instructor', 'PATCH', pack(), { payload: { revision: 1, edits: [{ target: 'module', id: 'm1', title: 'Again' }] } }), 409, 'STUDY_PACK_NOT_EDITABLE');
    expectProblem(await call('instructor', 'POST', `${pack()}/build`), 409, 'INVALID_REVIEW_STATE');
    // Instructors author but never approve.
    expectProblem(await call('instructor', 'POST', reviewUrl, { payload: { decision: 'approve' } }), 403, 'FORBIDDEN');
    expectProblem(await call('reviewer', 'POST', reviewUrl, { payload: { decision: 'return' } }), 422, 'REVIEW_COMMENT_REQUIRED');
    assert.equal(expectStatus(await call('reviewer', 'GET', pack()), 200).permissions.review, true);
    const returned = expectStatus(await call('reviewer', 'POST', reviewUrl, { payload: { decision: 'return', comment: 'Check module 2 terms.' } }), 200);
    assert.equal(returned.working.status, 'draft');
    assert.equal(returned.working.reviewComment, 'Check module 2 terms.');
    // The reviewer submits it and cannot approve their own submission; someone else does.
    expectStatus(await call('reviewer', 'POST', submitUrl), 200);
    assert.equal(expectStatus(await call('reviewer', 'GET', pack()), 200).permissions.review, false);
    expectProblem(await call('reviewer', 'POST', reviewUrl, { payload: { decision: 'approve' } }), 403, 'SELF_REVIEW_NOT_ALLOWED');
    const approved = expectStatus(await call('admin', 'POST', reviewUrl, { payload: { decision: 'approve' } }), 200);
    assert.equal(approved.working, null);
    assert.equal(approved.live.status, 'approved');
    assert.equal(approved.live.revision, 1);
    assert.equal(approved.live.pack, null, 'the live pack is previewed through the student view');
    assert.deepEqual((await audits('study_pack.%')).map((row) => row.action), ['study_pack.built', 'study_pack.edited', 'study_pack.submitted', 'study_pack.returned', 'study_pack.submitted', 'study_pack.approved']);
  });

  it('students see the approved pack without answer keys, with edits applied and excluded items left out', async () => {
    const outline = expectStatus(await call('student', 'GET', `${pack()}/student`), 200);
    assert.equal(outline.version, 'approved');
    assert.equal(outline.revision, 1);
    assert.equal(outline.generator, 'rules-v1');
    assert.equal(outline.modules[0].title, 'Readings');
    assert.equal(outline.modules[0].sections[0].chapter, 'Module 1 — Foundations', 'the edited chapter name');
    assert.equal(outline.modules[0].edited, true);
    assert.equal(outline.mockExam.timeLimitMinutes, 60);
    assert.equal(outline.mockExam.passPercent, 65);
    // After approval there is no working revision left to preview.
    expectProblem(await call('instructor', 'GET', `${pack()}/student?version=working`), 404, 'STUDY_PACK_NOT_AVAILABLE');
    for (const module of outline.modules) {
      const body = expectStatus(await call('student', 'GET', `${pack()}/student/modules/${module.id}`), 200);
      const keys = keysOf(body);
      for (const secret of ['correct', 'explanations', 'termId', 'quote', 'excluded', 'removed', 'stats', 'bankIds']) assert.ok(!keys.has(secret), `${secret} must not reach students`);
      if (module.id === 'm1') {
        assert.ok(!body.module.questions.some((question: { id: string }) => question.id === ids.excludedQuestion));
        assert.ok(body.module.practiceTests.every((test: { questionIds: string[] }) => !test.questionIds.includes(ids.excludedQuestion!)));
        assert.equal(body.module.keyTerms[0].edited, true);
        assert.ok(body.module.sections.some((section: { quickCheck: unknown }) => section.quickCheck));
      }
    }
    expectProblem(await call('student', 'GET', `${pack()}/student/modules/m9`), 404, 'NOT_FOUND');
    expectProblem(await call('outsider', 'GET', `${pack()}/student`), 404, 'NOT_FOUND');
    expectProblem(await call(null, 'GET', `${pack()}/student`), 401, 'UNAUTHENTICATED');
  });

  it('checks an answer on the server and returns correctness with every explanation; nothing before answering', async () => {
    const live = (await database.db.select().from(studyPacks).where(and(eq(studyPacks.activityId, ids.activity!), eq(studyPacks.status, 'approved'))))[0]!.pack as StudyPack;
    const question = live.modules[0]!.questions.find((entry) => entry.id === ids.keptQuestion)!;
    const wrong = (question.correct + 1) % 4;
    const url = `${pack()}/student/questions/${question.id}/check`;
    expectProblem(await call('student', 'POST', url, { payload: { choice: wrong }, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    const miss = expectStatus(await call('student', 'POST', url, { payload: { choice: wrong } }), 200);
    assert.deepEqual(miss, { questionId: question.id, correct: false, correctIndex: question.correct, explanations: question.explanations });
    assert.equal(miss.explanations.length, 4);
    assert.ok(miss.explanations.every((explanation: { quote: string; source: { page: number | null } | null }) => explanation.quote.length > 0 && (explanation.source?.page ?? 0) > 0));
    assert.equal(expectStatus(await call('student', 'POST', url, { payload: { choice: question.correct } }), 200).correct, true);
    expectProblem(await call('student', 'POST', `${pack()}/student/questions/${ids.excludedQuestion}/check`, { payload: { choice: 0 } }), 404, 'NOT_FOUND');
    expectProblem(await call('student', 'POST', url, { payload: { choice: 4 } }), 400, 'VALIDATION_ERROR');
  });

  it('regenerating creates a new draft; the approved pack stays live until the new one is approved; pages can be restored', async () => {
    expectProblem(await call('assistant', 'POST', `${pack()}/build`), 403, 'FORBIDDEN');
    const view = expectStatus(await call('instructor', 'POST', `${pack()}/build`, { payload: { restoredPages: [3] } }), 201);
    assert.equal(view.working.status, 'draft');
    assert.equal(view.working.revision, 2);
    assert.deepEqual(view.working.restoredPages, [3]);
    assert.ok(!view.working.pack.removed.some((entry: { scope: string; source: { page: number } }) => entry.scope === 'page' && entry.source.page === 3));
    // The restored front page comes before the first chapter: it becomes an opening module named after the document.
    assert.deepEqual(view.working.pack.modules.slice(0, 2).map((module: { title: string }) => module.title), ['Lighthouse handbook', 'Module 1: Foundations of lighthouse operations']);
    assert.ok(JSON.stringify(view.working.pack.modules[0]).includes('This edition was written for new keepers'));
    assert.ok(!JSON.stringify(view.working.pack).includes('Module 1 — Foundations'), 'staff edits are not carried over');
    assert.equal(view.live.revision, 1);
    // Students still get revision 1 with its edits.
    const outline = expectStatus(await call('student', 'GET', `${pack()}/student`), 200);
    assert.equal(outline.revision, 1);
    assert.equal(outline.modules[0].sections[0].chapter, 'Module 1 — Foundations');
    // Rebuilding a draft replaces it (restored pages kept when not given).
    const again = expectStatus(await call('instructor', 'POST', `${pack()}/build`), 201);
    assert.equal(again.working.revision, 3);
    assert.deepEqual(again.working.restoredPages, [3]);
    const statuses = await database.db.select({ revision: studyPacks.revision, status: studyPacks.status }).from(studyPacks).where(eq(studyPacks.activityId, ids.activity!)).orderBy(asc(studyPacks.revision));
    assert.deepEqual(statuses, [
      { revision: 1, status: 'approved' },
      { revision: 2, status: 'superseded' },
      { revision: 3, status: 'draft' },
    ]);
    // Approving the new draft supersedes the old live one.
    expectStatus(await call('instructor', 'POST', `${pack()}/submit`), 200);
    const approved = expectStatus(await call('reviewer', 'POST', `${pack()}/review`, { payload: { decision: 'approve' } }), 200);
    assert.equal(approved.live.revision, 3);
    assert.equal(expectStatus(await call('student', 'GET', `${pack()}/student`), 200).revision, 3);
    assert.deepEqual((await audits('study_pack.regenerated')).length, 2);
  });

  it('a failed build never breaks the upload: the document stays usable and staff can retry', async () => {
    forced = () => ({ ok: false, code: 'timeout', message: 'Building the study pack took longer than 1 seconds.', buildMs: null, generator: 'rules-v1', generatorVersion: '1.0.0' });
    const detail = expectStatus(await upload('instructor', syntheticHandbook({ pageCount: 24, seed: 7 }).pdf, 'Second handbook.pdf'), 201);
    forced = null;
    const failed = expectStatus(await call('instructor', 'GET', pack(detail.activityId)), 200);
    assert.equal(failed.working.status, 'failed');
    assert.deepEqual(failed.working.failure, { code: 'timeout', message: 'Building the study pack took longer than 1 seconds.' });
    assert.equal(failed.working.pack, null);
    expectStatus(await call('instructor', 'GET', `/courses/${ids.course}/activities/${detail.activityId}/document`), 200);
    expectProblem(await call('instructor', 'POST', `${pack(detail.activityId)}/submit`), 409, 'INVALID_REVIEW_STATE');
    const retried = expectStatus(await call('instructor', 'POST', `${pack(detail.activityId)}/build`), 201);
    assert.equal(retried.working.status, 'draft');
    assert.equal(retried.working.revision, 2);
    // A scanned PDF (no text) is a failed revision with its reason, the upload still succeeds.
    const scanned = expectStatus(await upload('instructor', makePdf([[]]), 'Scanned.pdf'), 201);
    const none = expectStatus(await call('instructor', 'GET', pack(scanned.activityId)), 200);
    assert.equal(none.working.failure.code, 'no_text');
  });

  it('size caps hold: an edit that would take the pack over 2 MB is refused', async () => {
    const { pdf } = syntheticHandbook({ pageCount: 24, seed: 9 });
    const detail = expectStatus(await upload('instructor', pdf, 'Third handbook.pdf'), 201);
    const [row] = await database.db.select().from(studyPacks).where(eq(studyPacks.activityId, detail.activityId));
    // The real pack, padded close to the 2 MB cap with removal entries.
    const padded = structuredClone(row!.pack!) as StudyPack;
    const filler = { scope: 'line' as const, reason: 'marketing' as const, source: { segmentIndex: 0, label: 'Page 1', page: 1 }, sample: 'x'.repeat(100), count: 1 };
    while (Buffer.byteLength(JSON.stringify(padded)) < 2 * 1024 * 1024 - 60_000) padded.removed.push(filler);
    await database.db.update(studyPacks).set({ pack: padded }).where(eq(studyPacks.id, row!.id));
    const cards = padded.modules.flatMap((module) => module.flashcards).slice(0, 60);
    const edits = cards.map((card) => ({ target: 'flashcard', id: card.id, front: 'y'.repeat(1000), back: 'z'.repeat(1000) }));
    expectProblem(await call('instructor', 'PATCH', pack(detail.activityId), { payload: { revision: row!.revision, edits } }), 422, 'STUDY_PACK_TOO_LARGE');
    const unchanged = (await database.db.select().from(studyPacks).where(eq(studyPacks.id, row!.id)))[0]!;
    assert.equal((unchanged.pack as StudyPack).modules[0]!.flashcards[0]!.edited, false);
  });

  it('rate limits match the existing practice endpoints (checks) and bound rebuilds per person', async (t) => {
    assert.deepEqual(STUDY_PACK_CHECK_RATE_LIMIT, { max: 120, timeWindow: 60_000 });
    // AP-STUDY-07A: the uploads above became the section's main document; making the first one main again brings its
    // approved pack back for students (no new build).
    const back = expectStatus(await call('instructor', 'POST', `/courses/${ids.course}/activities/${ids.activity}/document/main`), 200);
    assert.deepEqual([back.mainStudyDocument, back.live.revision], [true, 3]);
    const url = `${pack()}/student/questions/${ids.keptQuestion}/check`;
    // The limiter counts in fixed one-minute windows of the real clock, and earlier tests checked answers as this student:
    // on a slow machine their window could end during the loop and split the count. A still clock, in a window of its own.
    const now = Date.now() + STUDY_PACK_CHECK_RATE_LIMIT.timeWindow;
    t.mock.method(Date, 'now', () => now);
    let limited = 0;
    for (let index = 0; index < STUDY_PACK_CHECK_RATE_LIMIT.max + 5; index += 1) if ((await call('student', 'POST', url, { payload: { choice: 0 } })).statusCode === 429) limited += 1;
    assert.equal(limited, 5);
    forced = () => ({ ok: false, code: 'error', message: 'The study pack could not be built.', buildMs: null, generator: 'rules-v1', generatorVersion: '1.0.0' });
    const statuses: number[] = [];
    for (let index = 0; index < STUDY_PACK_BUILD_RATE_LIMIT.max + 1; index += 1) statuses.push((await call('admin', 'POST', `${pack()}/build`)).statusCode);
    forced = null;
    assert.equal(statuses.filter((status) => status === 201).length, STUDY_PACK_BUILD_RATE_LIMIT.max);
    assert.equal(statuses.at(-1), 429);
  });
});
