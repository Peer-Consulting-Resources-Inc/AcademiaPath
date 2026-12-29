/**
 * AP-REBUILD-01 C1 (PostgreSQL): a course with one PDF per module. Every document is one module, the mock exam draws on
 * the whole course whichever module it is opened from, staff rebuild a whole course in one go, and students never see a
 * section without content. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { activities, auditLog, sections, studyPackAttempts, studyPacks, userCredentials, users } from '../../src/db/schema/index.js';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildInWorker, type BuildOutcome } from '../../src/study-packs/build.js';
import { rulesV1Generator } from '../../src/study-packs/generator.js';
import type { StudyPack, StudyPackInput } from '../../src/study-packs/types.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { makeStructuredPdf, syntheticHandbook, type StyledLine } from '../helpers/study-pack-fixtures.js';

const PASSWORD = randomBytes(18).toString('base64url');
const WEB_ORIGIN = 'http://localhost:3000';
const COOKIE = 'ap_session';
const EMAILS = {
  admin: DEV_USERS[0]!.email,
  instructor: DEV_USERS[1]!.email,
  assistant: DEV_USERS[4]!.email,
  student: DEV_USERS[2]!.email,
  outsider: 'course-outsider@example.test',
} as const;
type Person = keyof typeof EMAILS;
type Json = ReturnType<typeof JSON.parse>;
type Attempt = {
  id: string;
  activityId: string;
  total: number;
  status: string;
  questions: Array<{ id: string; activityId: string; moduleId: string; moduleTitle: string }>;
  result: { modules: Array<{ activityId: string; title: string; correct: number; total: number }> } | null;
};

describe('AP-REBUILD-01 C1: a course of one PDF per module (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let app: FastifyInstance;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let storageDir: string;
  const sessions = new Map<Person, { token: string; csrfToken: string }>();
  let course = '';
  let sectionIds: string[] = [];
  let documents: string[] = [];
  const inputs: StudyPackInput[] = [];
  let forced: (() => BuildOutcome) | null = null;

  const call = (who: Person | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, csrf = true) => {
    const current = who ? sessions.get(who)! : null;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      ...(payload ? { payload } : {}),
      cookies: current ? { [COOKIE]: current.token } : {},
      headers: current && csrf && method !== 'GET' ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const ok = async <T = Json>(who: Person, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, status = 200): Promise<T> => {
    const res = await call(who, method, url, payload);
    assert.equal(res.statusCode, status, res.body);
    return res.json() as T;
  };
  const problem = async (res: ReturnType<typeof call>, status: number, code: string) => {
    const answer = await res;
    assert.deepEqual([answer.statusCode, answer.json().code], [status, code], answer.body);
  };
  const upload = async (sectionId: string, filename: string, seed: number) => {
    const { token, csrfToken } = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename, data: syntheticHandbook({ pageCount: 16, seed }).pdf }]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/courses/${course}/sections/${sectionId}/documents`,
      payload,
      cookies: { [COOKIE]: token },
      headers: { 'content-type': contentType, 'x-csrf-token': csrfToken },
    });
    assert.equal(res.statusCode, 201, res.body);
    return res.json().activityId as string;
  };
  const student = (document: string) => `/courses/${course}/activities/${document}/study-pack/student`;
  const attempts = (document: string) => `${student(document)}/me/attempts`;
  const live = async (document: string) => (await database.db.select().from(studyPacks).where(and(eq(studyPacks.activityId, document), eq(studyPacks.status, 'approved'))))[0]!;

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-study-course-test-')), 'store');
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    const [outsider] = await database.db.insert(users).values({ email: EMAILS.outsider, givenName: 'Test', familyName: 'Outsider' }).returning();
    await database.db.insert(userCredentials).values({ userId: outsider!.id, passwordHash: await hashPassword(PASSWORD) });
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, DOCUMENT_MAX_UPLOAD_MB: '5' }),
      database: database.db,
      documents: {
        buildPack: async (input, timeoutMs, signal) => {
          inputs.push(input);
          return forced ? forced() : buildInWorker(input, timeoutMs, signal);
        },
      },
    });
    await app.ready();
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      assert.equal(res.statusCode, 200, res.body);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: res.json().csrfToken });
    }
    const program = await ok('admin', 'POST', '/programs', { code: 'ONE-PDF', name: 'One PDF per module' }, 201);
    const term = await ok('admin', 'POST', '/terms', { code: 'T-ONE', name: 'Term one', startsOn: '2026-08-17', endsOn: '2026-12-11' }, 201);
    const template = await ok('admin', 'POST', '/course-templates', { code: 'ONE-1', programId: program.id, title: 'Stations', sections: ['Signals', 'Supplies', 'Not ready yet', 'Links'].map((title) => ({ title })) }, 201);
    course = (await ok('admin', 'POST', '/courses', { programId: program.id, termId: term.id, templateId: template.templateId, code: 'ONE-A', status: 'published' }, 201)).id;
    for (const [person, role] of [['instructor', 'instructor'], ['assistant', 'non_editing_instructor'], ['student', 'student']] as const) {
      await ok('admin', 'POST', `/courses/${course}/enrollments`, { email: EMAILS[person], role }, 201);
    }
    sectionIds = (await ok('admin', 'GET', `/courses/${course}/sections`)).items.map((section: { id: string }) => section.id);
    documents = [await upload(sectionIds[0]!, 'signals.pdf', 1), await upload(sectionIds[1]!, 'supplies.pdf', 2)];
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('students see one module per document, named after its section, and no section without content', async () => {
    for (const who of ['student', 'instructor'] as const) {
      const home = await ok(who, 'GET', `/courses/${course}/home`);
      assert.deepEqual(home.sections.map((section: { title: string }) => section.title), ['Signals', 'Supplies'], `${who} sees no empty section`);
      assert.deepEqual([home.study.moduleCount, home.study.current.title, home.study.current.number, home.study.practice.moduleCount, home.study.exam.modules], [2, 'Signals', 1, 2, ['Signals', 'Supplies']]);
    }
    const { items } = await ok('student', 'GET', `/courses/${course}/study-packs/me`);
    assert.deepEqual(items.map((item: { modules: Array<{ title: string }> }) => item.modules.map((module) => module.title)), [['Signals'], ['Supplies']]);
    // Staff still see (and fill) the empty ones.
    assert.equal((await ok('instructor', 'GET', `/courses/${course}/sections`)).items.length, 4);
  });

  it('offers the terms of the other modules to a build, never those of its own section', async () => {
    assert.equal(inputs.length, 2);
    assert.deepEqual(inputs[0]!.courseTerms, []);
    const first = (await live(documents[0]!)).pack!;
    const terms = new Set(first.modules.flatMap((module) => module.keyTerms.map((term) => term.term)));
    assert.ok(inputs[1]!.courseTerms!.length > 0 && inputs[1]!.courseTerms!.every((term) => terms.has(term.term) && term.language === 'en'));
  });

  it('the study assistant answers "What is X?" about a key term with its definition and page first', async () => {
    type Quote = { kind: string; text: string; ref: number };
    const ask = (question: string, language: 'en' | 'es', activityId?: string) => ok('student', 'POST', `/courses/${course}/tutor/guide`, { action: 'ask', language, question, ...(activityId ? { activityId } : {}) });
    const terms = async (document: string) => (await ok('student', 'GET', `${student(document)}/modules/m1`)).module.keyTerms as Array<{ term: string; definition: string; source: { segmentIndex: number } }>;
    // Both handbooks define these terms: the one being studied answers, else the first of the course.
    for (const [document, studying] of [[documents[1]!, true], [documents[0]!, false]] as const) {
      const own = await terms(document);
      assert.ok(own.length > 3);
      for (const { term, definition, source } of own.slice(0, 4)) {
        for (const [question, language] of [[`What is ${term}?`, 'en'], [`¿Qué significa ${term.toUpperCase()}?`, 'es']] as const) {
          const answer = await ask(question, language, studying ? document : undefined);
          assert.deepEqual([answer.intent, answer.grounding, answer.focus.activityId], ['explain', 'grounded', document]);
          const quotes: Quote[] = answer.blocks.filter((block: Quote) => block.kind === 'quote');
          assert.equal(quotes[0]!.text, definition, 'the definition comes first');
          const reference = answer.references.find((entry: { ref: number }) => entry.ref === quotes[0]!.ref);
          assert.deepEqual([reference.activityId, reference.location.segmentIndex], [document, source.segmentIndex], 'with its page');
          assert.ok(quotes.length <= 2 && (quotes[1]?.text.length ?? 0) <= 300, 'then at most one short passage');
          assert.ok(!quotes[1] || (quotes[1].text !== definition && quotes[1].text.toLowerCase().includes(term.toLowerCase())));
        }
      }
    }
    // A module students cannot open is never quoted.
    const { term } = (await terms(documents[0]!))[0]!;
    await database.db.update(sections).set({ isVisible: false }).where(eq(sections.id, sectionIds[0]!));
    const elsewhere = await ask(`What is ${term}?`, 'en');
    await database.db.update(sections).set({ isVisible: true }).where(eq(sections.id, sectionIds[0]!));
    assert.ok(elsewhere.references.length > 0 && elsewhere.references.every((reference: { activityId: string }) => reference.activityId !== documents[0]));
  });

  it('the mock exam draws on every module from any of them, and scores each', async () => {
    const outline = await ok('student', 'GET', student(documents[1]!));
    assert.deepEqual([outline.mockExam.modules, outline.mockExam.questionCount], [['Signals', 'Supplies'], 40]);
    const exam: Attempt = await ok('student', 'POST', attempts(documents[0]!), { kind: 'mock', mode: 'exam' }, 201);
    assert.equal(exam.total, 40);
    assert.deepEqual([...new Set(exam.questions.map((question) => `${question.activityId} ${question.moduleTitle}`))].sort(), [`${documents[0]} Signals`, `${documents[1]} Supplies`].sort());
    assert.ok(!/"(correct|correctIndex|explanations)"/.test(JSON.stringify(exam)), 'no answer key');
    // Opened from the other module, it is the same exam.
    assert.equal((await ok<Attempt>('student', 'POST', attempts(documents[1]!), { kind: 'mock', mode: 'exam' })).id, exam.id);
    assert.deepEqual((await ok('student', 'GET', `${attempts(documents[1]!)}?kind=mock`)).items.map((item: { id: string }) => item.id), [exam.id]);

    // One right answer from each module.
    const packs: Record<string, StudyPack> = Object.fromEntries(await Promise.all(documents.map(async (document) => [document, (await live(document)).pack!] as const)));
    for (const document of documents) {
      const asked = exam.questions.find((question) => question.activityId === document)!;
      const own = packs[document]!.modules.flatMap((module) => module.questions).find((question) => question.id === asked.id.split(':').at(-1))!;
      assert.equal(asked.id.includes(':'), document !== documents[0]);
      const saved = await ok('student', 'PUT', `${attempts(documents[1]!)}/${exam.id}/answers/${asked.id}`, { choice: own.correct });
      assert.deepEqual(saved, { questionId: asked.id, choice: own.correct, flagged: false, feedback: null });
    }
    // A question the exam does not ask, another pack's id and other people's attempts do not exist.
    await problem(call('student', 'PUT', `${attempts(documents[0]!)}/${exam.id}/answers/${exam.id}:m1-q1`, { choice: 0 }), 404, 'NOT_FOUND');
    await problem(call('instructor', 'GET', `${attempts(documents[0]!)}/${exam.id}`), 404, 'NOT_FOUND');
    const finished: Attempt = await ok('student', 'POST', `${attempts(documents[1]!)}/${exam.id}/finish`);
    assert.deepEqual(finished.result!.modules.map(({ title, correct }) => [title, correct]).sort(), [['Signals', 1], ['Supplies', 1]]);
    assert.equal(finished.result!.modules.reduce((sum, module) => sum + module.total, 0), 40);
  });

  it('a practice belongs to its own document, not to the course', async () => {
    const practice: Attempt = await ok('student', 'POST', attempts(documents[0]!), { kind: 'practice', moduleId: 'm1' }, 201);
    assert.ok(practice.questions.every((question) => question.activityId === documents[0]));
    await problem(call('student', 'GET', `${attempts(documents[1]!)}/${practice.id}`), 404, 'NOT_FOUND');
  });

  const setVisible = (isVisible: boolean) => database.db.update(sections).set({ isVisible }).where(eq(sections.id, sectionIds[1]!));
  it('the exam leaves out a module students cannot open; a module hidden later keeps the attempt readable', async () => {
    const open: Attempt = await ok('student', 'POST', attempts(documents[0]!), { kind: 'mock', mode: 'practice' }, 201);
    await setVisible(false);
    assert.deepEqual((await ok('student', 'GET', student(documents[0]!))).mockExam.modules, ['Signals'], 'a single module is named');
    assert.equal((await ok<Attempt>('student', 'GET', `${attempts(documents[0]!)}/${open.id}`)).questions.length, open.total);
    const fresh: Attempt = await ok('student', 'POST', attempts(documents[0]!), { kind: 'mock', mode: 'practice', restart: true }, 201);
    assert.deepEqual([...new Set(fresh.questions.map((question) => question.activityId))], [documents[0]]);
    await setVisible(true);
  });

  it('rebuilds every module of a course in one go: editors only, a few per request, published at once', async () => {
    const url = `/courses/${course}/study-packs/rebuild`;
    await problem(call(null, 'POST', url), 401, 'UNAUTHENTICATED');
    await problem(call('student', 'POST', url), 403, 'FORBIDDEN');
    await problem(call('assistant', 'POST', url), 403, 'FORBIDDEN');
    await problem(call('outsider', 'POST', url), 404, 'NOT_FOUND');
    await problem(call('instructor', 'POST', url, undefined, false), 403, 'CSRF_TOKEN_INVALID');
    await problem(call('instructor', 'POST', url, { after: course }), 404, 'NOT_FOUND');
    await problem(call('instructor', 'POST', url, { mode: 'all' }), 400, 'VALIDATION_ERROR');
    // Built by older rules: outdated.
    await database.db.update(studyPacks).set({ generatorVersion: '1.3.0' }).where(eq(studyPacks.status, 'approved'));
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const answer: { processed: Array<{ activityId: string; outcome: string }>; total: number; remaining: number; next: string | null } = await ok('instructor', 'POST', url, after ? { after } : undefined);
      assert.equal(answer.total, 2);
      assert.ok(answer.processed.length >= 1 && answer.processed.every((item) => item.outcome === 'published'), JSON.stringify(answer));
      seen.push(...answer.processed.map((item) => item.activityId));
      assert.equal(answer.remaining, 2 - seen.length);
      after = answer.next;
    } while (after);
    assert.deepEqual(seen, documents);
    for (const document of documents) assert.deepEqual([(await live(document)).generatorVersion, (await live(document)).revision], [rulesV1Generator.version, 2]);
    const rows = await database.db.select({ metadata: auditLog.metadata }).from(auditLog).where(and(eq(auditLog.action, 'study_pack.regenerated'), sql`${auditLog.metadata}->'after'->>'via' = 'course'`));
    assert.equal(rows.length, 2);
    // The student's reading place and answers stay.
    assert.ok((await database.db.select().from(studyPackAttempts)).length > 0);
  });

  it('a rebuild reads the tables of a PDF uploaded before tables were looked for, from its stored file', async () => {
    const X = [72, 220, 420];
    const cells = (texts: string[], bold = false): StyledLine => ({ cells: texts.map((text, index) => ({ x: X[index]!, text })), bold });
    const page = (title: string, text: string): StyledLine[] => [{ text: title, size: 20, bold: true }, text];
    const pdf = makeStructuredPdf([
      [...page('Lamp Types', 'A signal lamp is a portable light that keepers use to answer the calls of a vessel at night.'), cells(['Lamp', 'Fuel', 'Hours'], true), cells(['Oil lamp', 'Whale oil', '12']), cells(['Gas lamp', 'Coal gas', '20'])],
      page('The Watch', 'A night watch is the period in which one keeper looks after the lamp and writes down every call.'),
    ]);
    const { token, csrfToken } = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([{ name: 'file', filename: 'lamps.pdf', data: pdf }]);
    const res = await app.inject({ method: 'POST', url: `/api/v1/courses/${course}/sections/${sectionIds[2]}/documents`, payload, cookies: { [COOKIE]: token }, headers: { 'content-type': contentType, 'x-csrf-token': csrfToken } });
    assert.equal(res.statusCode, 201, res.body);
    const lamps = res.json().activityId as string;
    const tables = async () => (await live(lamps)).pack!.modules.flatMap((module) => module.sections.flatMap((section) => section.cards.flatMap((card) => card.blocks.flatMap((block) => (block.kind === 'table' ? [block.rows] : [])))));
    const wanted = [[['Oil lamp', 'Whale oil', '12'], ['Gas lamp', 'Coal gas', '20']]];
    assert.deepEqual(await tables(), wanted);
    // As stored before: no tables in its structure, and a pack that shows them as text (documents are immutable to the API).
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`UPDATE course_documents SET structure = structure - 'tables' WHERE activity_id = ${lamps}`);
      await tx.execute(sql`UPDATE study_packs SET pack = jsonb_set(pack, '{modules}', '[]'::jsonb), generator_version = '1.5.0' WHERE activity_id = ${lamps}`);
    });
    assert.deepEqual(await tables(), []);
    await ok('instructor', 'POST', `/courses/${course}/study-packs/rebuild`, { after: documents[1] });
    assert.deepEqual([await tables(), (await live(lamps)).generatorVersion], [wanted, rulesV1Generator.version]);
    const { rows } = await database.db.execute(sql`SELECT structure ? 'tables' AS stored FROM course_documents WHERE activity_id = ${lamps}`);
    assert.deepEqual(rows, [{ stored: false }], 'the document record is not changed');
    // One document's own build reads them too.
    await ok('instructor', 'POST', `/courses/${course}/activities/${lamps}/study-pack/build`, undefined, 201);
    assert.deepEqual(await tables(), wanted);
    await database.db.delete(activities).where(eq(activities.id, lamps));
  });

  it('a failed build keeps the live study content; one waiting for review is left alone', async () => {
    forced = () => ({ ok: false, code: 'error', message: 'The study pack could not be built.', buildMs: null, generator: 'rules-v1', generatorVersion: rulesV1Generator.version });
    const url = `/courses/${course}/study-packs/rebuild`;
    const failed = await ok('instructor', 'POST', url);
    assert.deepEqual([failed.processed.map((item: { outcome: string }) => item.outcome), failed.next], [['failed', 'failed'], null]);
    assert.equal((await live(documents[0]!)).revision, 2);
    forced = null;
    await setContentReview(database.db, true);
    await ok('instructor', 'POST', `/courses/${course}/activities/${documents[0]}/study-pack/build`, undefined, 201);
    await ok('instructor', 'POST', `/courses/${course}/activities/${documents[0]}/study-pack/submit`);
    const outcomes: string[] = [];
    for (let after: string | null = null, first = true; first || after; first = false) {
      const answer: { processed: Array<{ outcome: string }>; next: string | null } = await ok('instructor', 'POST', url, after ? { after } : undefined);
      outcomes.push(...answer.processed.map((item) => item.outcome));
      after = answer.next;
    }
    assert.deepEqual(outcomes, ['skipped', 'draft']);
  });
});
