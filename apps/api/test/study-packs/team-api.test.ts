/**
 * AP-STUDY-07B course-team terms and questions against a temporary PostgreSQL database: adding a key term (with its
 * flashcards) and questions (to a module or the mock-exam bank) to a draft, importing Aiken and CSV questions (preview,
 * then all-or-nothing apply), team items marked for students and never filtered by the generated-question gates,
 * practice tests from 5 questions, a rebuild that keeps team items (module number, then title, else unplaced) and moving
 * an unplaced item, the course home's study packs in review, and authorization for every new endpoint and role. Skipped
 * unless TEST_DATABASE_URL is set. Synthetic users and documents; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, desc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { auditLog, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
import type { Module, StudyPack } from '../../src/study-packs/types.js';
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
  assistant: DEV_USERS[4]!.email,
  outsider: 'outsider.team@academiapath.example',
} as const;
type Person = keyof typeof EMAILS;
type StaffView = { mainStudyDocument: boolean; working: { revision: number; status: string; pack: StudyPack } | null; live: { revision: number } | null };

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

const AIKEN = `Which instrument keeps the night watch on time?
A. The ship's clock
B. The beacon schedule
C. The harbour bell
D. The tide table
ANSWER: A

The lamp room is lit at dusk.
A. True
B. False
ANSWER: A

Which colour marks a safe channel?
A. Green
B. Red
C. Yellow
ANSWER: A
`;
const AIKEN_VALID = `Which instrument keeps the night watch on time?
A. The ship's clock
B. The beacon schedule
C. The harbour bell
D. The tide table
ANSWER: A

Who signs the station log at the end of a shift?
A. The keeper on duty
B. The harbour master
C. The pilot
D. The inspector
ANSWER: A
`;
const CSV = `type,question,option_a,option_b,option_c,option_d,correct
single_choice,What does the fog signal warn about?,Low visibility,High tide,Strong wind,A storm,A
multiple_choice,Which tasks belong to the night shift?,Lighting the lamp,Writing the log,Selling tickets,Painting the hull,"A,B"
`;
const CSV_VALID = `type,question,option_a,option_b,option_c,option_d,correct
single_choice,What does the fog signal warn about?,Low visibility,High tide,Strong wind,A storm,A
`;

describe('AP-STUDY-07B course-team terms and questions (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  const sessions = new Map<Person, { token: string; csrfToken: string }>();
  const ids: Record<string, string> = {};

  const call = (who: Person | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, options: { payload?: object; csrf?: boolean } = {}) => {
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
  const pack = () => `${base()}/study-pack`;
  const view = async (who: Person = 'instructor') => expectStatus(await call(who, 'GET', pack()), 200) as StaffView;
  const draft = async () => (await view()).working!;
  const moduleOf = (packJson: StudyPack, id: string) => packJson.modules.find((module) => module.id === id)!;
  const storedDraft = async () => (await database.db.select().from(studyPacks).where(eq(studyPacks.activityId, ids.activity!)).orderBy(desc(studyPacks.revision)).limit(1))[0]!;

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-team-test-')), 'store');
    database = await createTestDatabase();
    await setContentReview(database.db, true);
    await seedDevUsers(database.db, PASSWORD);
    const [outsider] = await database.db.insert(users).values({ email: EMAILS.outsider, givenName: 'Test', familyName: 'Outsider' }).returning();
    await database.db.insert(userCredentials).values({ userId: outsider!.id, passwordHash: await hashPassword(PASSWORD) });
    app = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5' }), database: database.db });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'TM-OPS', name: 'Team items' } }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { payload: { code: 'TM-1', name: 'Term one', startsOn: '2026-08-17', endsOn: '2026-12-11' } }), 201);
    const template = expectStatus(await call('admin', 'POST', '/course-templates', { payload: { code: 'TM-101', programId: program.id, title: 'Team items', sections: [{ title: 'Readings' }] } }), 201);
    ids.course = expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code: 'TM-A', status: 'published' } }), 201).id;
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['reviewer', 'design_team'],
      ['assistant', 'non_editing_instructor'],
      ['student', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { payload: { email: EMAILS[person], role } }), 201);
    }
    const section = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items[0].id;
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'Lighthouse handbook.pdf', data: syntheticHandbook({ pageCount: 30 }).pdf }]);
    const upload = await app.inject({ method: 'POST', url: `/api/v1/courses/${ids.course}/sections/${section}/documents`, payload, cookies: { [COOKIE]: current.token }, headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken } });
    ids.activity = expectStatus(upload, 201).activityId;
    expectStatus(await call('instructor', 'POST', `${base()}/submit`), 200);
    expectStatus(await call('reviewer', 'POST', `${base()}/review`, { payload: { decision: 'approve' } }), 200);
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('every new endpoint: content editors only (design team and administrators too); 401 without a session, 403 without CSRF', async () => {
    const { revision } = await draft();
    const endpoints: Array<[string, object]> = [
      [`${pack()}/terms`, { revision, moduleId: 'm1', term: 'Beacon log', definition: 'The book where each keeper records every lamp lighting and fault.' }],
      [`${pack()}/questions`, { revision, target: 'm1', prompt: 'Which log records lamp faults?', options: ['The beacon log', 'The tide table', 'The supply list', 'The visitor book'], correct: 0 }],
      [`${pack()}/questions/import`, { mode: 'preview', format: 'aiken', text: AIKEN_VALID, target: 'm1' }],
      [`${pack()}/unplaced/team-term-99/move`, { revision, target: 'm1' }],
    ];
    for (const [url, payload] of endpoints) {
      expectProblem(await call(null, 'POST', url, { payload }), 401, 'UNAUTHENTICATED');
      expectProblem(await call('student', 'POST', url, { payload }), 403, 'FORBIDDEN');
      expectProblem(await call('assistant', 'POST', url, { payload }), 403, 'FORBIDDEN');
      expectProblem(await call('outsider', 'POST', url, { payload }), 404, 'NOT_FOUND');
      expectProblem(await call('instructor', 'POST', url, { payload, csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    }
    // Content editors may: the import preview changes nothing.
    for (const who of ['instructor', 'reviewer', 'admin'] as const) {
      const preview = expectStatus(await call(who, 'POST', `${pack()}/questions/import`, { payload: { mode: 'preview', format: 'aiken', text: AIKEN_VALID, target: 'm1' } }), 200);
      assert.deepEqual([preview.applied, preview.summary], [false, { total: 2, valid: 2, withErrors: 0 }]);
    }
    assert.equal((await draft()).revision, revision);
    // The course home's study packs in review: reviewers (design team, administrators) only.
    expectProblem(await call(null, 'GET', `/courses/${ids.course}/study-packs/in-review`), 401, 'UNAUTHENTICATED');
    for (const who of ['instructor', 'assistant', 'student'] as const) expectProblem(await call(who, 'GET', `/courses/${ids.course}/study-packs/in-review`), 403, 'FORBIDDEN');
    expectProblem(await call('outsider', 'GET', `/courses/${ids.course}/study-packs/in-review`), 404, 'NOT_FOUND');
    for (const who of ['reviewer', 'admin'] as const) assert.deepEqual(expectStatus(await call(who, 'GET', `/courses/${ids.course}/study-packs/in-review`), 200).items, []);
  });

  it('adds a key term with its flashcards and a page source, to drafts only, audited without text', async () => {
    const before = await draft();
    const added = expectStatus(await call('instructor', 'POST', `${pack()}/terms`, { payload: { revision: before.revision, moduleId: 'm2', term: 'Beacon log', definition: 'The book where each keeper records every lamp lighting and fault.', page: 3 } }), 201) as StaffView;
    const m2 = moduleOf(added.working!.pack, 'm2');
    const term = m2.keyTerms.find((entry) => entry.origin === 'team')!;
    assert.deepEqual([term.id, term.term, term.source], ['team-term-1', 'Beacon log', { segmentIndex: 2, label: 'Page 3', page: 3 }]);
    assert.deepEqual(
      m2.flashcards.filter((card) => card.termId === term.id).map((card) => [card.id, card.kind, card.origin]),
      [
        ['team-card-1', 'term', 'team'],
        ['team-card-2', 'definition', 'team'],
      ],
    );
    expectProblem(await call('instructor', 'POST', `${pack()}/terms`, { payload: { revision: before.revision, moduleId: 'm2', term: 'beacon LOG', definition: 'The same term again, in another case and spelling.' } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'POST', `${pack()}/terms`, { payload: { revision: before.revision, moduleId: 'm2', term: 'Pier', definition: 'A platform that runs out into the water from the shore.', page: 999 } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'POST', `${pack()}/terms`, { payload: { revision: before.revision, moduleId: 'm77', term: 'Pier', definition: 'A platform that runs out into the water from the shore.' } }), 422, 'STUDY_PACK_EDIT_INVALID');
    expectProblem(await call('instructor', 'POST', `${pack()}/terms`, { payload: { revision: before.revision + 5, moduleId: 'm2', term: 'Pier', definition: 'A platform that runs out into the water from the shore.' } }), 409, 'STUDY_PACK_STALE');
    const [audit] = await database.db.select().from(auditLog).where(and(eq(auditLog.action, 'study_pack.edited'), eq(auditLog.entityId, ids.activity!))).orderBy(desc(auditLog.createdAt)).limit(1);
    assert.deepEqual((audit!.metadata as { after: unknown }).after, { revision: before.revision, added: { kind: 'term', id: 'team-term-1', moduleId: 'm2' } });
    assert.ok(!JSON.stringify(audit!.metadata).includes('keeper'), 'no text in the audit log');
  });

  it('adds questions to a module (never filtered by the generated-question gates) and to the mock-exam bank; 5 questions make a practice test', async () => {
    // Module 3 without its generated questions (excluded), so the team questions decide its practice tests.
    const current = await draft();
    const m3 = moduleOf(current.pack, 'm3');
    expectStatus(await call('instructor', 'PATCH', pack(), { payload: { revision: current.revision, edits: m3.questions.map((question) => ({ target: 'question', id: question.id, excluded: true })) } }), 200);
    const options = (n: number) => [`The beacon ${n}`, `The harbour ${n}`, `The pier ${n}`, `The channel ${n}`];
    for (let n = 1; n <= 5; n += 1) {
      // The answer appears in the prompt: a generated question would be rejected (answer_in_prompt); a team one is kept.
      const added = expectStatus(await call('reviewer', 'POST', `${pack()}/questions`, { payload: { revision: current.revision, target: 'm3', prompt: `Which one, the beacon ${n} or another, lights the bay?`, options: options(n), correct: 0, explanations: [`The beacon ${n} is lit at dusk.`, null, '', null], page: 2 } }), 201) as StaffView;
      const module = moduleOf(added.working!.pack, 'm3');
      const team = module.questions.filter((question) => question.origin === 'team');
      assert.equal(team.length, n);
      assert.equal(module.practiceTests.length, n >= 5 ? 1 : 0, `${n} questions`);
    }
    const after = (await draft()).pack;
    const m3After = moduleOf(after, 'm3');
    assert.deepEqual(m3After.practiceTests[0]!.questionIds, ['team-q-1', 'team-q-2', 'team-q-3', 'team-q-4', 'team-q-5']);
    const question = m3After.questions.find((entry) => entry.id === 'team-q-1')!;
    assert.deepEqual([question.kind, question.termId, question.origin, question.explanations[0].quote, question.explanations[1].quote], ['custom', null, 'team', 'The beacon 1 is lit at dusk.', '']);
    // The mock-exam bank.
    const exam = expectStatus(await call('instructor', 'POST', `${pack()}/questions`, { payload: { revision: current.revision, target: 'exam', prompt: 'Which signal warns ships about fog?', options: ['The fog horn', 'The flag', 'The lamp', 'The bell'], correct: 0 } }), 201) as StaffView;
    assert.deepEqual(exam.working!.pack.examBank!.map((entry) => [entry.id, entry.origin]), [['team-q-6', 'team']]);
    expectProblem(await call('instructor', 'POST', `${pack()}/questions`, { payload: { revision: current.revision, target: 'm3', prompt: 'Same options?', options: ['A', 'a', 'B', 'C'], correct: 0 } }), 422, 'STUDY_PACK_EDIT_INVALID');
  });

  it('imports Aiken and CSV questions: preview with pack-specific errors, all-or-nothing apply, into a module or the mock-exam bank', async () => {
    const { revision } = await draft();
    const aiken = expectStatus(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'preview', format: 'aiken', text: AIKEN, target: 'm1' } }), 200);
    assert.deepEqual(aiken.summary, { total: 3, valid: 1, withErrors: 2 });
    assert.deepEqual(aiken.questions.map((entry: { errors: Array<{ code: string }> }) => entry.errors.map((error) => error.code)), [[], ['NEEDS_FOUR_OPTIONS'], ['NEEDS_FOUR_OPTIONS']]);
    expectProblem(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'apply', format: 'aiken', text: AIKEN, target: 'm1', revision } }), 422, 'QUESTION_IMPORT_HAS_ERRORS');
    expectProblem(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'apply', format: 'aiken', text: AIKEN_VALID, target: 'm1' } }), 400, 'VALIDATION_ERROR');
    const m1Before = moduleOf((await draft()).pack, 'm1').questions.length;
    const applied = expectStatus(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'apply', format: 'aiken', text: AIKEN_VALID, target: 'm1', revision } }), 200);
    assert.deepEqual([applied.applied, applied.summary.valid, applied.existingQuestions], [true, 2, m1Before]);
    const m1 = moduleOf((await draft()).pack, 'm1');
    assert.deepEqual(
      m1.questions.filter((question) => question.origin === 'team').map((question) => [question.prompt, question.options[question.correct]]),
      [
        ['Which instrument keeps the night watch on time?', "The ship's clock"],
        ['Who signs the station log at the end of a shift?', 'The keeper on duty'],
      ],
    );
    assert.ok(m1.practiceTests.some((test) => test.questionIds.includes(m1.questions.find((question) => question.origin === 'team')!.id)), 'team questions count towards practice tests');

    const csv = expectStatus(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'preview', format: 'csv', text: CSV, target: 'exam' } }), 200);
    assert.deepEqual(csv.questions.map((entry: { errors: Array<{ code: string }> }) => entry.errors.map((error) => error.code)), [[], ['NEEDS_ONE_ANSWER']]);
    expectStatus(await call('instructor', 'POST', `${pack()}/questions/import`, { payload: { mode: 'apply', format: 'csv', text: CSV_VALID, target: 'exam', revision } }), 200);
    assert.deepEqual((await draft()).pack.examBank!.map((entry) => entry.prompt), ['Which signal warns ships about fog?', 'What does the fog signal warn about?']);
    const [audit] = await database.db.select().from(auditLog).where(and(eq(auditLog.action, 'study_pack.edited'), eq(auditLog.entityId, ids.activity!))).orderBy(desc(auditLog.createdAt)).limit(1);
    assert.deepEqual((audit!.metadata as { after: { imported: unknown } }).after.imported, { source: 'csv', target: 'exam', questions: 1 });
  });

  it('students see team items marked "added by the course team" once the pack is approved; answers are checked on the server', async () => {
    expectStatus(await call('instructor', 'POST', `${pack()}/submit`), 200);
    const inReview = expectStatus(await call('reviewer', 'GET', `/courses/${ids.course}/study-packs/in-review`), 200).items;
    assert.deepEqual(inReview.map((item: { activityId: string; title: string }) => [item.activityId, item.title]), [[ids.activity, 'Lighthouse handbook']]);
    expectStatus(await call('reviewer', 'POST', `${pack()}/review`, { payload: { decision: 'approve' } }), 200);
    assert.deepEqual(expectStatus(await call('reviewer', 'GET', `/courses/${ids.course}/study-packs/in-review`), 200).items, []);
    const m2 = expectStatus(await call('student', 'GET', `${pack()}/student/modules/m1`), 200).module;
    const term = m2.keyTerms.find((entry: { id: string }) => entry.id === 'team-term-1');
    assert.deepEqual([term.team, term.source.label], [true, 'Page 3']);
    assert.ok(m2.flashcards.some((card: { id: string; team: boolean }) => card.id === 'team-card-1' && card.team));
    const team = m2.questions.filter((question: { id: string; team: boolean }) => question.team && ['team-q-1', 'team-q-2'].includes(question.id));
    assert.deepEqual(team.map((question: { id: string; kind: string; team: boolean }) => [question.id, question.kind, question.team]).slice(0, 2), [
      ['team-q-1', 'custom', true],
      ['team-q-2', 'custom', true],
    ]);
    assert.ok(!('correct' in team[0]) && !('explanations' in team[0]), 'no answer key');
    assert.ok(m2.practiceTests.some((test: { id: string; questionIds: string[] }) => test.id === 'm3-pt1' && test.questionIds.length === 5));
    const checked = expectStatus(await call('student', 'POST', `${pack()}/student/questions/team-q-1/check`, { payload: { choice: 0 } }), 200);
    assert.deepEqual([checked.correct, checked.explanations[0].quote, checked.explanations[0].source.label], [true, 'The beacon 1 is lit at dusk.', 'Page 2']);
    // The mock-exam bank's questions count for the mock exam and are checked like the others.
    assert.equal(expectStatus(await call('student', 'POST', `${pack()}/student/questions/team-q-6/check`, { payload: { choice: 1 } }), 200).correct, false);
    // A team flashcard is reviewed like any other (its id passes the card id rule).
    const card = expectStatus(await call('student', 'PUT', `${pack()}/student/me/flashcards/team-card-1`, { payload: { known: true } }), 200);
    assert.equal(card.box, 2);
  });

  it('a rebuild keeps team items: same module number, else same title, else unplaced; staff move unplaced items', async () => {
    // A draft from the approved pack, holding team items in two modules the rebuild will not have.
    expectStatus(await call('instructor', 'POST', `${pack()}/build`), 201);
    const row = await storedDraft();
    const working = structuredClone(row.pack!) as StudyPack;
    const m1 = moduleOf(working, 'm1');
    const fake = (number: number, title: string, questionId: string): Module => ({
      ...structuredClone(m1),
      id: `m${number}`,
      number,
      title,
      keyTerms: [],
      flashcards: [],
      questions: [{ ...structuredClone(m1.questions.find((question) => question.origin === 'team')!), id: questionId }],
    });
    working.modules.push(fake(17, moduleOf(working, 'm2').title, 'team-q-50'), fake(18, 'Old appendix', 'team-q-51'));
    await database.db.update(studyPacks).set({ pack: working }).where(eq(studyPacks.id, row.id));

    const rebuilt = expectStatus(await call('instructor', 'POST', `${pack()}/build`), 201) as StaffView;
    const next = rebuilt.working!.pack;
    assert.equal(next.modules.length, working.modules.length - 2, 'the fake modules are not in the rebuilt pack');
    assert.ok(moduleOf(next, 'm2').keyTerms.some((term) => term.id === 'team-term-1'), 'module number');
    assert.deepEqual(moduleOf(next, 'm3').questions.filter((question) => question.origin === 'team').map((question) => question.id), ['team-q-1', 'team-q-2', 'team-q-3', 'team-q-4', 'team-q-5']);
    assert.ok(moduleOf(next, 'm2').questions.some((question) => question.id === 'team-q-50'), 'module title');
    assert.deepEqual(next.examBank!.map((question) => question.id), ['team-q-6', 'team-q-9']);
    assert.deepEqual(next.unplaced!.map((item) => [item.id, item.kind, item.from]), [['team-q-51', 'question', { number: 18, title: 'Old appendix' }]]);

    // Moving: a question to the mock-exam bank; a term never.
    const { revision } = rebuilt.working!;
    expectProblem(await call('instructor', 'POST', `${pack()}/unplaced/team-q-51/move`, { payload: { revision, target: 'm99' } }), 422, 'STUDY_PACK_EDIT_INVALID');
    const moved = expectStatus(await call('reviewer', 'POST', `${pack()}/unplaced/team-q-51/move`, { payload: { revision, target: 'exam' } }), 200) as StaffView;
    assert.deepEqual([moved.working!.pack.unplaced, moved.working!.pack.examBank!.map((question) => question.id)], [[], ['team-q-6', 'team-q-9', 'team-q-51']]);
    expectProblem(await call('instructor', 'POST', `${pack()}/unplaced/team-q-51/move`, { payload: { revision, target: 'm1' } }), 422, 'STUDY_PACK_EDIT_INVALID');
    // A term in unplaced goes to a module, not to the exam.
    const stored = await storedDraft();
    const withTerm = structuredClone(stored.pack!) as StudyPack;
    const term = moduleOf(withTerm, 'm2').keyTerms.find((entry) => entry.id === 'team-term-1')!;
    withTerm.unplaced = [{ id: term.id, kind: 'term', term, flashcards: moduleOf(withTerm, 'm2').flashcards.filter((card) => card.termId === term.id), from: { number: 9, title: 'Gone' } }];
    moduleOf(withTerm, 'm2').keyTerms = moduleOf(withTerm, 'm2').keyTerms.filter((entry) => entry.id !== term.id);
    moduleOf(withTerm, 'm2').flashcards = moduleOf(withTerm, 'm2').flashcards.filter((card) => card.termId !== term.id);
    await database.db.update(studyPacks).set({ pack: withTerm }).where(eq(studyPacks.id, stored.id));
    expectProblem(await call('instructor', 'POST', `${pack()}/unplaced/team-term-1/move`, { payload: { revision, target: 'exam' } }), 422, 'STUDY_PACK_EDIT_INVALID');
    const placed = expectStatus(await call('instructor', 'POST', `${pack()}/unplaced/team-term-1/move`, { payload: { revision, target: 'm4' } }), 200) as StaffView;
    const m4 = moduleOf(placed.working!.pack, 'm4');
    assert.ok(m4.keyTerms.some((entry) => entry.id === 'team-term-1') && m4.flashcards.filter((card) => card.termId === 'team-term-1').length === 2);
  });
});
