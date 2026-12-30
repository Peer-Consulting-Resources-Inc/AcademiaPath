/**
 * AP-REBUILD-01B: a module's PDF read in steps through the API, against a temporary PostgreSQL database and with the real
 * PDF reader (on PDFs made up here): an upload that finishes at once, a long one that goes on over several requests, a
 * replacement that takes over only once it is read, files that are not usable, pages left out, leases, readings given up
 * and started again, existing documents read when they are rebuilt, batches, the search index and course copies.
 * Skipped unless TEST_DATABASE_URL is set. Users are synthetic; passwords are random per run. Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { DEV_USERS, seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { activities, auditLog, documentExtractionPages, documentExtractions, documentSearchPages, studyPacks } from '../../src/db/schema/index.js';
import { createPdfReader, type ReadPages, type ReadPagesResult } from '../../src/documents/pdf-reader.js';
import { setContentReview } from '../helpers/content-review.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { flowPage, layoutPdf, scanned, type Part } from '../helpers/pdf-layout.js';
import { readerDirectory, readerPython } from '../helpers/pdf-reader.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const WEB_ORIGIN = 'http://localhost:3000';
const EMAILS = { admin: DEV_USERS[0]!.email, instructor: DEV_USERS[1]!.email, student: DEV_USERS[2]!.email, assistant: DEV_USERS[4]!.email } as const;
type Person = keyof typeof EMAILS;

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  assert.equal(res.statusCode, status, res.body);
  assert.equal(res.json().code, code);
}
function expectStatus(res: LightMyRequestResponse, status: number) {
  assert.equal(res.statusCode, status, res.body);
  return res.json();
}

const topics = ['shelves', 'forklifts', 'pallets', 'labels', 'returns', 'counting', 'packing', 'loading', 'safety', 'keys'];
/** One page of a made-up lesson; `word` makes its text its own. */
const lesson = (word: string): Part[] => [
  { h1: `Unit about ${word}` },
  { p: `Work with ${word} starts with a plan that everybody on the shift can read. The plan says who is responsible for ${word}, when the work begins and what has to be ready before it does.` },
  { h2: `Rules for ${word}` },
  { bullets: [`Daily check: the person on duty looks at the ${word} before the first truck arrives and writes down what is missing.`, `Clear path: nobody leaves boxes near the ${word}, because the way out must stay free.`] },
  { p: `A mistake with ${word} is reported on the same day. The report names the place and the time, and the team talks about it in the next meeting so that it does not happen again.` },
];
const pagesAbout = (from: number, count: number) => topics.slice(from, from + count).map((word) => flowPage(lesson(word)));
const typed = (from: number, count: number) => layoutPdf(pagesAbout(from, count));

describe('AP-REBUILD-01B reading a module PDF in steps (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let storageDir: string;
  let app: ReturnType<typeof buildApp>;
  /** The same API without the PDF reader, as documents were read before. */
  let earlier: ReturnType<typeof buildApp>;
  const sessions = new Map<Person, { token: string; csrfToken: string; userId: string }>();
  const ids: Record<string, string> = {};
  let units: string[] = [];
  /** Pages one run of the reader may read (null: as many as it likes), and answers that replace the reader's. */
  let pagesPerRun: number | null = null;
  let answers: Array<ReadPagesResult | (() => Promise<void>)> = [];
  const runs: Array<[number, number]> = [];

  const call = (who: Person, method: 'GET' | 'POST', url: string, options: { payload?: object; csrf?: boolean; on?: typeof app } = {}) => {
    const current = sessions.get(who)!;
    return (options.on ?? app).inject({
      method,
      url: `/api/v1${url}`,
      ...(options.payload ? { payload: options.payload } : {}),
      cookies: { [COOKIE]: current.token },
      headers: method !== 'GET' && options.csrf !== false ? { 'x-csrf-token': current.csrfToken } : {},
    });
  };
  const upload = (unit: number, filename: string, data: Buffer, fields: Record<string, string> = {}, on = app) => {
    const current = sessions.get('instructor')!;
    const { payload, contentType } = multipartBody([...Object.entries(fields).map(([name, value]) => ({ name, value })), { name: 'file', filename, data }]);
    return on.inject({
      method: 'POST',
      url: `/api/v1/courses/${ids.course}/sections/${units[unit]}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
  };
  const at = (activityId: string, rest = '') => `/courses/${ids.course}/activities/${activityId}${rest}`;
  const readOn = async (activityId: string) => expectStatus(await call('instructor', 'POST', at(activityId, '/document/reading')), 200);
  /** Goes on as the open page does, on a computer too slow to read every page during the upload. */
  const readToTheEnd = async (detail: { activityId: string; reading: { status: string } }) => {
    let { reading } = detail as { reading: Awaited<ReturnType<typeof readOn>> };
    for (let step = 0; reading.status === 'reading' && step < 10; step += 1) reading = await readOn(detail.activityId);
    assert.equal(reading.status, 'complete');
    return reading;
  };
  const card = async (unit: number) => expectStatus(await call('instructor', 'GET', `/courses/${ids.course}/module-documents`), 200).items.find((item: { sectionId: string }) => item.sectionId === units[unit]);
  const staffPack = async (activityId: string) => expectStatus(await call('instructor', 'GET', at(activityId, '/study-pack')), 200);
  const studentsRead = async (unit: number) => {
    const rows = await database.db
      .select({ id: activities.id })
      .from(activities)
      .innerJoin(studyPacks, and(eq(studyPacks.activityId, activities.id), eq(studyPacks.status, 'approved')))
      .where(and(eq(activities.sectionId, units[unit]!), eq(activities.studyMain, true)));
    const opened = [];
    for (const { id } of rows) if ((await call('student', 'GET', at(id, '/study-pack/student'))).statusCode === 200) opened.push(id);
    return opened;
  };
  const extraction = async (documentId: string) => (await database.db.select().from(documentExtractions).where(eq(documentExtractions.documentId, documentId)))[0];
  const audits = (action: string, entityId: string) => database.db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.entityId, entityId))).orderBy(asc(auditLog.createdAt));
  const searchText = async (activityId: string) => (await database.db.select({ text: documentSearchPages.text }).from(documentSearchPages).where(eq(documentSearchPages.activityId, activityId)).orderBy(asc(documentSearchPages.segmentIndex))).map((row) => row.text).join('\n');

  before(async () => {
    storageDir = join(await mkdtemp(join(tmpdir(), 'ap-reading-test-')), 'store');
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    const config = loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, PDF_READER_DIR: readerDirectory, PDF_READER_PYTHON: readerPython });
    const real = createPdfReader(config.documents.pdfReader!);
    const readPages: ReadPages = async (bytes, options) => {
      const answer = answers.shift();
      if (typeof answer === 'function') await answer();
      else if (answer) return answer;
      const last = pagesPerRun ? Math.min(options.last, options.first + pagesPerRun - 1) : options.last;
      const result = await real(bytes, { ...options, last });
      if (result.ok && result.pages.length) runs.push([result.pages[0]!.page, result.pages.at(-1)!.page]);
      return result;
    };
    app = buildApp({ config, database: database.db, documents: { readPages } });
    earlier = buildApp({ config, database: database.db, documents: { readPages: null } });
    await Promise.all([app.ready(), earlier.ready()]);
    for (const person of Object.keys(EMAILS) as Person[]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAILS[person], password: PASSWORD }, headers: { origin: WEB_ORIGIN } });
      const body = expectStatus(res, 200);
      sessions.set(person, { token: res.cookies.find((cookie) => cookie.name === COOKIE)!.value, csrfToken: body.csrfToken, userId: body.user.id });
    }
    const program = expectStatus(await call('admin', 'POST', '/programs', { payload: { code: 'RD-OPS', name: 'Reading PDFs' } }), 201);
    const term = expectStatus(await call('admin', 'POST', '/terms', { payload: { code: 'RD-1', name: 'Term one', startsOn: '2026-08-17', endsOn: '2027-12-11' } }), 201);
    const template = expectStatus(
      await call('admin', 'POST', '/course-templates', { payload: { code: 'RD-101', programId: program.id, title: 'Warehouse work', sections: Array.from({ length: 15 }, (_, index) => ({ title: `Unit ${index + 1}` })) } }),
      201,
    );
    const create = async (code: string) => expectStatus(await call('admin', 'POST', '/courses', { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code, status: 'published' } }), 201).id as string;
    ids.course = await create('RD-A');
    ids.copy = await create('RD-B');
    for (const [person, role] of [
      ['instructor', 'instructor'],
      ['assistant', 'non_editing_instructor'],
      ['student', 'student'],
    ] as const) {
      expectStatus(await call('admin', 'POST', `/courses/${ids.course}/enrollments`, { payload: { email: EMAILS[person], role } }), 201);
    }
    units = expectStatus(await call('admin', 'GET', `/courses/${ids.course}/sections`), 200).items.map((section: { id: string }) => section.id);
  });

  after(async () => {
    await app?.close();
    await earlier?.close();
    await database?.drop();
    if (storageDir) await rm(join(storageDir, '..'), { recursive: true, force: true });
  });

  it('a short PDF is read, checked and published by its upload', async () => {
    const detail = expectStatus(await upload(0, 'Unit one.pdf', typed(0, 2)), 201);
    ids.first = detail.activityId;
    assert.equal(detail.mainStudyDocument, true);
    assert.deepEqual(detail.studyPack, { revision: 1 }, 'published with its study content');
    assert.deepEqual([detail.reading.status, detail.reading.pagesRead, detail.reading.pageCount], ['complete', 2, 2]);
    const { quality } = detail.reading;
    assert.deepEqual([quality.verdict, quality.reasons, quality.pages, quality.ocr, quality.leftOut], ['good', [], { total: 2, read: 2, blank: 0, readablePercent: 100 }, { pages: [], confidence: null }, []]);
    assert.ok(quality.headings >= 4 && quality.words > 150, JSON.stringify(quality));

    const { main, incomingUpload, refusedUpload } = await card(0);
    assert.deepEqual([main.state, main.visibleToStudents, main.reading, incomingUpload, refusedUpload], ['published', true, detail.reading, null, null]);
    assert.deepEqual(await studentsRead(0), [ids.first]);
    const pack = (await staffPack(ids.first!)).live;
    assert.equal(pack.generatorVersion, '1.7.0');

    // Staff read the text the study content comes from; the tutor searches the same text; students see neither it nor the report.
    assert.match(detail.document.segments[0].text, /Work with shelves starts with a plan that everybody on the shift can read\. The plan/);
    assert.equal(await searchText(ids.first!), detail.document.segments.map((segment: { text: string }) => segment.text).join('\n'));
    const student = expectStatus(await call('student', 'GET', at(ids.first!, '/document')), 200);
    assert.deepEqual([student.reading, student.document.segments], [null, []]);
    const [audit] = await audits('document.read', detail.document.id);
    assert.deepEqual(audit!.metadata.after, { activityId: ids.first, documentId: detail.document.id, verdict: 'good', reasons: [], pages: 2, pagesRead: 2, pagesByOcr: 0, pagesLeftOut: 0 });
    assert.equal(audit!.actorUserId, sessions.get('instructor')!.userId);

    // Nothing is left to do: asking again changes nothing.
    const before = runs.length;
    assert.deepEqual(await readOn(ids.first!), detail.reading);
    assert.equal(runs.length, before);
  });

  it('a long PDF goes on being read by the requests that follow, and is published when it is finished', async () => {
    pagesPerRun = 2;
    runs.length = 0;
    const detail = expectStatus(await upload(1, 'Unit two.pdf', typed(2, 5)), 201);
    ids.long = detail.activityId;
    ids.longDocument = detail.document.id;
    assert.deepEqual([detail.mainStudyDocument, detail.studyPack, detail.reading], [true, null, { status: 'reading', pagesRead: 2, pageCount: 5, quality: null }]);
    const waiting = await card(1);
    assert.deepEqual([waiting.main.state, waiting.main.visibleToStudents, waiting.main.reading, waiting.incomingUpload], ['none', false, detail.reading, null]);
    assert.deepEqual(await studentsRead(1), []);
    assert.deepEqual((await staffPack(ids.long!)).reading, detail.reading);

    assert.deepEqual(await readOn(ids.long!), { status: 'reading', pagesRead: 4, pageCount: 5, quality: null });
    assert.equal((await database.db.select().from(documentExtractionPages).where(eq(documentExtractionPages.documentId, ids.longDocument!))).length, 4);
    const done = await readOn(ids.long!);
    assert.deepEqual([done.status, done.pagesRead, done.quality.verdict, done.quality.pages.read], ['complete', 5, 'good', 5]);
    assert.deepEqual(runs, [[1, 2], [3, 4], [5, 5]], 'no page is read twice');
    assert.equal((await database.db.select().from(documentExtractionPages).where(eq(documentExtractionPages.documentId, ids.longDocument!))).length, 0, 'the pages are not kept twice');
    assert.deepEqual([(await card(1)).main.state, await studentsRead(1)], ['published', [ids.long]]);
    const content = expectStatus(await call('student', 'GET', at(ids.long!, '/study-pack/student')), 200);
    assert.match(JSON.stringify(content), /packing/, 'content from the last pages');
  });

  it('only one request at a time reads a document, and one whose request died goes on', async () => {
    runs.length = 0;
    const detail = expectStatus(await upload(2, 'Unit three.pdf', typed(1, 5)), 201);
    const documentId = detail.document.id;
    // The second request arrives while the first one is reading.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => (entered = resolve));
    answers = [
      async () => {
        entered();
        await held;
      },
    ];
    const first = readOn(detail.activityId);
    await reading;
    assert.deepEqual(await readOn(detail.activityId), { status: 'reading', pagesRead: 2, pageCount: 5, quality: null }, 'the other request only sees how far it is');
    release();
    assert.equal((await first).pagesRead, 4);
    // An instance that stopped in the middle leaves its lease behind; it runs out by itself.
    await database.db.execute(sql`UPDATE document_extractions SET lease_token = gen_random_uuid(), lease_until = now() + interval '1 minute' WHERE document_id = ${documentId}`);
    assert.equal((await readOn(detail.activityId)).pagesRead, 4);
    await database.db.execute(sql`UPDATE document_extractions SET lease_until = now() - interval '1 second' WHERE document_id = ${documentId}`);
    assert.equal((await readOn(detail.activityId)).status, 'complete');
    assert.deepEqual(runs, [[1, 2], [3, 4], [5, 5]]);
    ids.third = detail.activityId;
  });

  it('a new PDF takes the module over only once it is read; until then students keep the current one', async () => {
    const detail = expectStatus(await upload(0, 'Unit one, new.pdf', typed(5, 3), { mainStudyDocument: 'true' }), 201);
    assert.deepEqual([detail.mainStudyDocument, detail.reading.status], [false, 'reading']);
    const during = await card(0);
    assert.deepEqual([during.main.activityId, during.main.state], [ids.first, 'published']);
    assert.deepEqual([during.incomingUpload.activityId, during.incomingUpload.fileName, during.incomingUpload.reading.pagesRead, during.refusedUpload], [detail.activityId, 'Unit one, new.pdf', 2, null]);
    assert.deepEqual(await studentsRead(0), [ids.first]);
    assert.equal((await readOn(detail.activityId)).status, 'complete');
    const after = await card(0);
    assert.deepEqual([after.main.activityId, after.main.state, after.incomingUpload, after.refusedUpload], [detail.activityId, 'published', null, null]);
    assert.deepEqual(await studentsRead(0), [detail.activityId]);
    const [set] = await audits('study_pack.main_document_set', detail.activityId);
    assert.deepEqual([set!.metadata.before, set!.metadata.after], [{ sectionId: units[0], mainActivityId: ids.first }, { sectionId: units[0], mainActivityId: detail.activityId, via: 'reading' }]);
    ids.first = detail.activityId;
  });

  it('a PDF that cannot be read well enough publishes nothing, and says why', async () => {
    pagesPerRun = null;
    const poor = scanned(typed(0, 1), { blur: 2.2, noise: 10, dpi: 100 });
    // In an empty module: it is the module's document, without study content.
    const alone = expectStatus(await upload(3, 'Bad scan.pdf', poor), 201);
    assert.deepEqual([alone.studyPack, alone.reading.status, alone.reading.quality.verdict, alone.reading.quality.reasons[0]], [null, 'complete', 'not_usable', 'no_readable_text']);
    assert.deepEqual(alone.reading.quality.leftOut.map((entry: { page: number; reason: string }) => [entry.page, entry.reason]), [[1, 'low_confidence']]);
    const failed = await card(3);
    assert.deepEqual([failed.main.state, failed.main.failure.code, failed.main.visibleToStudents], ['failed', 'not_usable', false]);
    assert.deepEqual(await studentsRead(3), []);

    // In a module students already use: the module keeps its document, in one request or over several.
    for (const [name, slow] of [['Bad scan 1.pdf', false], ['Bad scan 2.pdf', true]] as const) {
      if (slow) answers = [{ ok: false, reason: 'busy' }];
      const refused = expectStatus(await upload(1, name, poor, { mainStudyDocument: 'true' }), 201);
      assert.deepEqual([refused.mainStudyDocument, refused.reading.status], [false, slow ? 'reading' : 'complete']);
      if (slow) assert.equal((await readOn(refused.activityId)).quality.verdict, 'not_usable');
      const module = await card(1);
      assert.deepEqual([module.main.activityId, module.main.state], [ids.long, 'published']);
      assert.deepEqual([module.refusedUpload.activityId, module.refusedUpload.failure.code, module.refusedUpload.reading.quality.verdict], [refused.activityId, 'not_usable', 'not_usable']);
      assert.deepEqual(await studentsRead(1), [ids.long]);
      expectProblem(await call('instructor', 'POST', at(refused.activityId, '/document/main')), 422, 'STUDY_PACK_NOT_USABLE');
    }

    // A file the reader refuses to open.
    answers = [{ ok: false, reason: 'malformed' }];
    const broken = expectStatus(await upload(4, 'Broken.pdf', typed(0, 1)), 201);
    assert.deepEqual([broken.reading.quality.verdict, broken.reading.quality.reasons], ['not_usable', ['unreadable_file']]);
  });

  it('a PDF with some unreadable pages is published without them, and staff see which', async () => {
    const pages = [0, 1, 2, 3].map((index) => flowPage(lesson(topics[index]!)));
    const detail = expectStatus(await upload(5, 'One bad page.pdf', scanned(layoutPdf(pages), { only: 3, blur: 2.2, noise: 10, dpi: 100 })), 201);
    const { quality } = await readToTheEnd(detail);
    assert.deepEqual([quality.verdict, quality.reasons, quality.pages.readablePercent, quality.leftOut.map((entry: { page: number }) => entry.page)], ['needs_attention', ['pages_left_out'], 75, [3]]);
    assert.deepEqual((await card(5)).main.state, 'published');
    assert.deepEqual(await studentsRead(5), [detail.activityId]);
    assert.doesNotMatch(await searchText(detail.activityId), /pallets/);
    // A scanned page that can be read is part of the content, and no quality finding says the document has no text.
    const scan = expectStatus(await upload(6, 'Scan.pdf', scanned(typed(6, 1))), 201);
    assert.deepEqual([scan.reading.quality.ocr.pages, scan.reading.quality.pages.read, scan.studyPack], [[1], 1, { revision: 1 }]);
    assert.ok(scan.reading.quality.ocr.confidence > 70);
    assert.equal(scan.document.extraction.status, 'extracted');
    assert.match(await searchText(scan.activityId), /Work with packing starts/);
    const findings = expectStatus(await call('instructor', 'GET', `/courses/${ids.course}/quality`), 200);
    assert.ok(!JSON.stringify(findings).includes('Scan.pdf'), 'no finding about a scan that was read');
  });

  it('a reading that makes no progress is given up after three attempts and can be started again', async () => {
    const timeout: ReadPagesResult = { ok: false, reason: 'timeout' };
    answers = [timeout];
    const detail = expectStatus(await upload(7, 'Slow.pdf', typed(3, 2)), 201);
    assert.deepEqual(detail.reading, { status: 'reading', pagesRead: 0, pageCount: null, quality: null });
    answers = [timeout, { ok: false, reason: 'busy' }, timeout, { ok: false, reason: 'busy' }];
    for (let index = 0; index < 4; index += 1) assert.equal((await readOn(detail.activityId)).status, 'reading', 'waiting behind other documents does not count');
    answers = [timeout];
    assert.equal((await readOn(detail.activityId)).status, 'failed');
    const failed = await card(7);
    assert.deepEqual([failed.main.state, failed.main.failure.code, failed.main.reading.status], ['failed', 'reading_failed', 'failed']);
    assert.equal((await readOn(detail.activityId)).status, 'failed', 'a reading given up is not started by the page');
    const rebuilt = expectStatus(await call('instructor', 'POST', at(detail.activityId, '/study-pack/build')), 201);
    assert.deepEqual([rebuilt.reading.status, rebuilt.reading.quality.verdict, rebuilt.live.revision], ['complete', 'good', 2]);
    // "Upload" asked for it to be published; the rebuild after the failure only builds, so the file itself is still a draft.
    assert.equal((await card(7)).main.state, 'draft');
  });

  it('a document stored before is read when its study content is rebuilt, and searched again', async () => {
    const twoColumnText = expectStatus(await upload(8, 'Earlier.pdf', typed(4, 3), {}, earlier), 201);
    assert.deepEqual([twoColumnText.reading, twoColumnText.studyPack], [null, { revision: 1 }]);
    const before = await searchText(twoColumnText.activityId);
    pagesPerRun = 2;
    const started = expectStatus(await call('instructor', 'POST', at(twoColumnText.activityId, '/study-pack/build')), 201);
    assert.deepEqual([started.reading.status, started.reading.pagesRead, started.live.revision, started.working], ['reading', 2, 1, null]);
    assert.deepEqual(await studentsRead(8), [twoColumnText.activityId], 'students keep the published revision meanwhile');
    assert.equal(await searchText(twoColumnText.activityId), before);
    // Asking again while it is being read adds to it (here: a page to keep) instead of starting over.
    pagesPerRun = null;
    const finished = expectStatus(await call('instructor', 'POST', at(twoColumnText.activityId, '/study-pack/build'), { payload: { restoredPages: [2] } }), 201);
    if (finished.reading.status === 'reading') await readOn(twoColumnText.activityId);
    const view = await staffPack(twoColumnText.activityId);
    assert.deepEqual([view.reading.status, view.live.revision, view.live.restoredPages], ['complete', 2, [2]]);
    const text = await searchText(twoColumnText.activityId);
    assert.notEqual(text, before);
    assert.match(text, /Work with returns starts with a plan that everybody on the shift can read\. The plan/);
    // The next rebuild uses what was read.
    const runsBefore = runs.length;
    assert.equal(expectStatus(await call('instructor', 'POST', at(twoColumnText.activityId, '/study-pack/build')), 201).live.revision, 3);
    assert.equal(runs.length, runsBefore);
    ids.earlier = twoColumnText.activityId;
  });

  it('a material becomes the main document through a reading too', async () => {
    const material = expectStatus(await upload(5, 'Second choice.pdf', scanned(typed(8, 1)), { mainStudyDocument: 'false' }), 201);
    assert.equal(material.reading, null, 'materials are not read');
    assert.equal(material.document.extraction.status, 'no_text');
    const view = expectStatus(await call('instructor', 'POST', at(material.activityId, '/document/main')), 200);
    assert.deepEqual([view.mainStudyDocument, view.reading.status, view.reading.quality.ocr.pages], [true, 'complete', [1]]);
    assert.deepEqual(await studentsRead(5), [material.activityId]);
  });

  it('keeps a draft when asked to, and waits for the review where it is required', async () => {
    const draft = expectStatus(await upload(9, 'Draft.pdf', typed(1, 1), { publish: 'false' }), 201);
    assert.deepEqual([draft.studyPack, draft.reading.status, (await card(9)).main.state], [null, 'complete', 'draft']);
    await setContentReview(database.db, true);
    pagesPerRun = 1;
    const reviewed = expectStatus(await upload(10, 'Reviewed.pdf', typed(2, 2)), 201);
    assert.equal((await readOn(reviewed.activityId)).status, 'complete');
    const view = await staffPack(reviewed.activityId);
    assert.deepEqual([view.working.status, view.live], ['draft', null]);
    assert.deepEqual(await studentsRead(10), []);
    await setContentReview(database.db, false);
    pagesPerRun = null;
  });

  it('batches read documents in steps and always end', async () => {
    const old = expectStatus(await upload(11, 'Old one.pdf', typed(6, 3), {}, earlier), 201);
    await database.db.execute(sql`UPDATE study_packs SET generator_version = '1.3.0' WHERE activity_id = ${old.activityId}`);
    const scan = expectStatus(await upload(12, 'Old scan.pdf', scanned(typed(7, 1), { blur: 2.2, noise: 10, dpi: 100 }), {}, earlier), 201);
    await database.db.delete(studyPacks).where(eq(studyPacks.activityId, scan.activityId));
    const batch = async (mode: string) => expectStatus(await call('admin', 'POST', '/study-packs/batches', { payload: { mode, courseId: ids.course } }), 200);
    pagesPerRun = 2;
    const first = await batch('outdated');
    assert.deepEqual([first.processed.map((row: { activityId: string; outcome: string }) => [row.activityId, row.outcome]), first.remaining], [[[old.activityId, 'reading']], 1]);
    const listed = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.course}`), 200).items.find((row: { activityId: string }) => row.activityId === old.activityId);
    assert.deepEqual([listed.reading, listed.outdated], [{ pagesRead: 2, pageCount: 3 }, true]);
    const second = await batch('outdated');
    assert.deepEqual([second.processed.map((row: { outcome: string; revision: number }) => [row.outcome, row.revision]), second.remaining], [[['published', 2]], 0]);
    const missing = await batch('missing');
    assert.deepEqual([missing.processed.map((row: { outcome: string; failure: { code: string } }) => [row.outcome, row.failure.code]), missing.remaining], [[['failed', 'not_usable']], 0]);
    const retried = expectStatus(await call('admin', 'POST', `/study-packs/${scan.activityId}/retry`), 201);
    assert.deepEqual([retried.status, retried.failure.code, retried.reading], ['failed', 'not_usable', null]);

    // "Rebuild study content" of the whole course goes through its modules in order, and stays on one until it is read.
    const older = expectStatus(await upload(11, 'Old one, again.pdf', typed(5, 3), {}, earlier), 201);
    expectStatus(await call('instructor', 'POST', at(older.activityId, '/document/main'), { on: earlier }), 200);
    const position = expectStatus(await call('admin', 'GET', `/study-packs?courseId=${ids.course}`), 200).items.map((row: { activityId: string }) => row.activityId);
    const previous = position[position.indexOf(older.activityId) - 1];
    const rebuild = async (after: string) => expectStatus(await call('instructor', 'POST', `/courses/${ids.course}/study-packs/rebuild`, { payload: { after } }), 200);
    const part = await rebuild(previous);
    assert.deepEqual([part.processed.map((row: { activityId: string; outcome: string }) => [row.activityId, row.outcome]), part.next], [[[older.activityId, 'reading']], previous]);
    const rest = await rebuild(part.next);
    assert.deepEqual([rest.processed[0].activityId, rest.processed[0].outcome], [older.activityId, 'published']);
    assert.equal(rest.remaining, part.remaining - rest.processed.length);
    pagesPerRun = null;
  });

  it('a copied course keeps what was read; a reading still going on starts again in the copy', async () => {
    pagesPerRun = 1;
    const half = expectStatus(await upload(14, 'Half read.pdf', typed(3, 3)), 201);
    assert.deepEqual([half.reading.status, half.reading.pagesRead], ['reading', 1]);
    let copy = expectStatus(await call('admin', 'POST', `/courses/${ids.copy}/content-copy`, { payload: { sourceCourseId: ids.course } }), 201);
    while (copy.status === 'running') copy = expectStatus(await call('admin', 'POST', `/courses/${ids.copy}/content-copy/batches`, { payload: { copyId: copy.id } }), 200);
    const copied = expectStatus(await call('admin', 'GET', `/courses/${ids.copy}/module-documents`), 200).items as Array<{ main: { title: string; activityId: string; reading: unknown } | null }>;
    const find = (title: string) => copied.find((item) => item.main?.title === title)!.main!;
    const read = (await card(0)).main;
    assert.equal(read.reading.status, 'complete');
    assert.deepEqual(find(read.title).reading, read.reading, 'with its report, and without reading the file again');
    assert.equal(find('Half read').reading, null);
    pagesPerRun = null;
    const own = `/courses/${ids.copy}/activities/${find('Half read').activityId}`;
    const built = expectStatus(await call('admin', 'POST', `${own}/study-pack/build`), 201);
    assert.deepEqual([built.reading.status, built.reading.quality.verdict, built.working, built.live.revision], ['complete', 'good', null, 1]);
  });

  it('only people who may edit the course content read on, and only documents that are read', async () => {
    expectProblem(await call('student', 'POST', at(ids.first!, '/document/reading')), 403, 'FORBIDDEN');
    expectProblem(await call('assistant', 'POST', at(ids.first!, '/document/reading')), 403, 'FORBIDDEN');
    expectProblem(await call('instructor', 'POST', at(ids.first!, '/document/reading'), { csrf: false }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await call('instructor', 'POST', `/courses/${ids.copy}/activities/${ids.first}/document/reading`), 404, 'NOT_FOUND');
    const material = expectStatus(await upload(0, 'Material.pdf', typed(9, 1)), 201);
    assert.deepEqual([material.mainStudyDocument, material.reading], [false, null]);
    expectProblem(await call('instructor', 'POST', at(material.activityId, '/document/reading')), 404, 'NOT_FOUND');
  });

  it('a stored file that is gone stops the reading without giving it up', async () => {
    pagesPerRun = 1;
    const detail = expectStatus(await upload(13, 'Gone.pdf', typed(0, 3)), 201);
    await rm(storageDir, { recursive: true, force: true });
    expectProblem(await call('instructor', 'POST', at(detail.activityId, '/document/reading')), 500, 'DOCUMENT_FILE_MISSING');
    const row = await extraction(detail.document.id);
    assert.deepEqual([row!.status, row!.pagesRead, row!.leaseToken, row!.attempts], ['reading', 1, null, 0]);
    pagesPerRun = null;
  });
});
