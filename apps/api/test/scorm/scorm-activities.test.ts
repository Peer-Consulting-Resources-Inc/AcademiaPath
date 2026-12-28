/**
 * AP-SCORM-02 SCORM packages as activities, through the API: the switch, adding and reviewing a package, launch tokens,
 * serving the files, what a package reports (SCORM 1.2 and 2004), attempts, grades, the staff report, resets, and course
 * copies. Synthetic packages built here; skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { recoverAbandonedStorageWrites } from '../../src/documents/storage-recovery.js';
import { LocalDocumentStorage } from '../../src/documents/storage.js';
import { COOKIE, createWorld, expectProblem, expectStatus, IN_A, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';
import { buildZip, manifest12, manifest2004, SCORM_FIXTURES } from '../helpers/scorm.js';

const HOUR = 3_600_000;
const VIDEO = randomBytes(5000);
const page = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body>${title}</body></html>`;

/** Two SCOs and an asset (SCORM 1.2), with a stored and a compressed file, a name with a space and mixed letter case. */
const course12 = () =>
  buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest12({
        title: 'Harbour safety',
        items: [
          { id: 'ITEM-1', title: 'Lesson one', ref: 'SCO-1', parameters: '?start=1' },
          { id: 'ITEM-2', title: 'Lesson two', ref: 'SCO-2' },
          { id: 'ITEM-3', title: 'Reference card', ref: 'CARD' },
        ],
        resources: [
          { id: 'SCO-1', title: '', href: 'Lessons/lesson one.html' },
          { id: 'SCO-2', title: '', href: 'Lessons/two.html' },
          { id: 'CARD', title: '', href: 'card.html', scormType: 'asset' },
        ],
      }),
    },
    { name: 'Lessons/lesson one.html', data: page('Lesson one') },
    { name: 'Lessons/two.html', data: page('Lesson two') },
    { name: 'card.html', data: page('Card') },
    { name: 'media/clip.mp4', data: VIDEO, method: 'store' },
    { name: 'shared/app.js', data: `// ${'x'.repeat(500)}\nvar ready = true;` },
    { name: 'empty.txt', data: '' },
  ]);
/** One SCO each. */
const single12 = (title = 'Single lesson', body = title) =>
  buildZip([
    { name: 'imsmanifest.xml', data: manifest12({ title, items: [{ id: 'ONLY', title, ref: 'RES' }], resources: [{ id: 'RES', title: '', href: 'index.html' }] }) },
    { name: 'index.html', data: page(body) },
  ]);
const single2004 = () =>
  buildZip([
    { name: 'imsmanifest.xml', data: manifest2004({ title: 'Data care', sequencing: true, items: [{ id: 'ONLY', title: 'Data care', ref: 'RES' }], resources: [{ id: 'RES', title: '', href: 'index.html' }] }) },
    { name: 'index.html', data: page('Data care') },
  ]);

type Launch = { launchId: string; token: string; contentUrl: string; mode: string; item: { id: string }; attemptNumber: number | null; expiresAt: string; elements: Record<string, string> };
type Overview = { viewer: string; standard: string; sequencing: boolean; gradingMethod: string; items: Array<{ id: string; title: string | null; status: string | null }>; attempt: { number: number; status: string } | null; canStartNewAttempt: boolean };
type ReportRow = { student: { id: string; email: string }; status: string; scorePercent: number | null; grade20: number | null; totalSeconds: number; attempts: number; lastOpenedAt: string | null };

describe('SCORM activities (AP-SCORM-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let storageDir: string;
  let offset = 0;
  const clock = () => new Date(Date.now() + offset);
  const logs: string[] = [];
  const tokens: string[] = [];
  const raw = async <T = Record<string, unknown>>(query: string, params: unknown[] = []) => (await w.database.pool.query(query, params)).rows as T[];
  const setSwitch = (enabled: boolean) => w.ok('admin', 'PUT', '/integrations/scorm', 200, { payload: { enabled } });
  const files = async () => (await readdir(storageDir).catch(() => [] as string[])).filter((name) => !name.startsWith('.')).length;

  const send = (who: Person | null, method: 'POST' | 'PUT', url: string, file: { filename: string; data: Buffer } | null, fields: Record<string, string> = {}, csrf = true) => {
    const session = who ? w.sessionOf(who) : null;
    const { payload, contentType } = multipartBody([...Object.entries(fields).map(([name, value]) => ({ name, value })), ...(file ? [{ name: 'file', ...file }] : [])]);
    return w.app.inject({
      method,
      url: `/api/v1${url}`,
      payload,
      cookies: session ? { [COOKIE]: session.token } : {},
      headers: { 'content-type': contentType, ...(session && csrf ? { 'x-csrf-token': session.csrfToken } : {}) },
    });
  };
  const addUrl = (course: 'A' | 'B' = 'A') => `/courses/${w.courses[course].id}/sections/${w.courses[course].sectionId}/scorm-packages`;
  const add = async (data: Buffer, fields: Record<string, string> = {}, course: 'A' | 'B' = 'A') =>
    expectStatus(await send(course === 'A' ? 'instructor' : 'instructorB', 'POST', addUrl(course), { filename: 'package.zip', data }, fields), 201) as { id: string; title: string; type: string; review: { status: string }; content: Record<string, unknown> };
  const published = async (data: Buffer, fields: Record<string, string> = {}, course: 'A' | 'B' = 'A') => {
    const activity = await add(data, fields, course);
    await w.approve(course, activity.id);
    return activity.id;
  };
  const scormUrl = (id: string, course: 'A' | 'B' = 'A') => `${w.activityUrl(course, id)}/scorm`;
  const overview = (who: Person, id: string) => w.ok<Overview>(who, 'GET', scormUrl(id), 200);
  const launch = async (who: Person, id: string, options: { itemId?: string; newAttempt?: boolean } = {}, course: 'A' | 'B' = 'A') => {
    const opened = await w.ok<Launch>(who, 'POST', `${scormUrl(id, course)}/launches`, 201, { payload: options });
    tokens.push(opened.token);
    return opened;
  };
  const saveRaw = (who: Person, id: string, launchId: string, values: Record<string, string>, finish = false) =>
    w.call(who, 'PUT', `${scormUrl(id)}/launches/${launchId}`, { payload: { values: Object.entries(values).map(([element, value]) => ({ element, value })), finish } });
  const save = async (who: Person, id: string, launchId: string, values: Record<string, string>, finish = false) =>
    expectStatus(await saveRaw(who, id, launchId, values, finish), 200) as { rejected: Array<{ element: string; errorCode: string }>; itemStatus: string; attemptStatus: string };
  /** A content request as the sandboxed package makes it: no cookie, no origin. */
  const get = (url: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET') => w.app.inject({ method, url, headers: { origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe', ...headers } });
  const report = async (who: Person, id: string) => (await w.ok<{ items: ReportRow[] }>(who, 'GET', `${scormUrl(id)}/report`, 200)).items;
  const rowOf = async (person: Person, id: string) => (await report('instructor', id)).find((row) => row.student.id === w.userId(person))!;
  const gradeOf = async (person: Person, id: string) =>
    (await raw<{ points: number; max_points: number; revision: number; released_points: number | null }>('SELECT points, max_points, revision, released_points FROM grades WHERE activity_id = $1 AND user_id = $2', [id, w.userId(person)]))[0] ?? null;
  const mine = async (person: Person, id: string) => (await w.ok<{ items: Array<{ activityId: string }> }>(person, 'GET', `/courses/${w.courses.A.id}/grades/mine`, 200)).items.find((row) => row.activityId === id);

  before(async () => {
    w = await createWorld({ contentReview: true, clock, configure: (config) => void (storageDir = config.documents.storageDir), logger: { level: 'info', stream: { write: (line) => void logs.push(line) } } });
  });
  after(async () => {
    await w?.close();
  });

  it('is off until an administrator turns it on: the switch is administrator-only, needs CSRF, and is audited', async () => {
    assert.deepEqual(await w.ok('admin', 'GET', '/integrations/scorm', 200), { enabled: false, updatedAt: null });
    for (const who of ['instructor', 'designer', 'assistant', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', '/integrations/scorm'), 403);
      expectStatus(await w.call(who, 'PUT', '/integrations/scorm', { payload: { enabled: true } }), 403);
      assert.deepEqual(await w.ok(who, 'GET', '/integrations/scorm/availability', 200), { available: false });
    }
    expectStatus(await w.call(null, 'GET', '/integrations/scorm/availability'), 401);
    expectProblem(await w.call('admin', 'PUT', '/integrations/scorm', { payload: { enabled: true }, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    // Off: adding a package is not there, and the inspection does not offer it.
    expectProblem(await send('instructor', 'POST', addUrl(), { filename: 'package.zip', data: single12() }), 404, 'NOT_FOUND');
    const inspect = async () => (expectStatus(await send('instructor', 'POST', `/courses/${w.courses.A.id}/scorm-inspections`, { filename: 'package.zip', data: single12() }), 200) as { runtime: { playbackAvailable: boolean } }).runtime.playbackAvailable;
    assert.equal(await inspect(), false);

    assert.equal((await setSwitch(true)).enabled, true);
    await setSwitch(true);
    assert.deepEqual(await w.ok('student', 'GET', '/integrations/scorm/availability', 200), { available: true });
    assert.equal(await inspect(), true);
    const audits = await raw<{ actor_user_id: string; metadata: { before: unknown; after: unknown } }>("SELECT actor_user_id, metadata FROM audit_log WHERE action = 'scorm.enabled'");
    assert.equal(audits.length, 1, 'only a change is audited');
    assert.deepEqual([audits[0]!.actor_user_id, audits[0]!.metadata.before, audits[0]!.metadata.after], [w.userId('admin'), { enabled: false }, { enabled: true }]);
  });

  it('adding: the content roles only; the package is stored once as a draft and goes through the normal review', async () => {
    for (const who of [IN_A.non_editing_instructor, IN_A.student] as const) expectProblem(await send(who, 'POST', addUrl(), { filename: 'package.zip', data: single12() }), 403, 'FORBIDDEN');
    expectStatus(await send(null, 'POST', addUrl(), { filename: 'package.zip', data: single12() }), 401);
    expectProblem(await send('instructor', 'POST', addUrl(), { filename: 'package.zip', data: single12() }, {}, false), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await send('instructorB', 'POST', addUrl(), { filename: 'package.zip', data: single12() }), 404, 'NOT_FOUND');
    const before = await files();
    const created = await add(course12(), { gradingMethod: 'last' });
    assert.equal(await files(), before + 1, 'the zip once, nothing extracted');
    assert.deepEqual([created.type, created.title, created.review.status], ['scorm', 'Harbour safety', 'draft']);
    assert.deepEqual(created.content, { fileName: 'package.zip', standard: 'scorm_1_2', itemCount: 3, sequencing: false, gradingMethod: 'last' });
    const [row] = await raw<{ file_count: number; malware_scan_status: string }>('SELECT file_count, malware_scan_status FROM scorm_packages WHERE activity_id = $1', [created.id]);
    assert.equal(row!.file_count, 7);
    // A draft is staff-only; the student cannot open it either.
    expectStatus(await w.call('student', 'GET', w.activityUrl('A', created.id)), 404);
    expectStatus(await w.call('student', 'POST', `${scormUrl(created.id)}/launches`, { payload: {} }), 404);
    assert.equal((await overview('designer', created.id)).viewer, 'staff');
    await w.ok('instructor', 'POST', `${w.activityUrl('A', created.id)}/submit`, 200);
    expectProblem(await send('instructor', 'PUT', `${w.activityUrl('A', created.id)}/scorm-package`, { filename: 'package.zip', data: single12() }), 409, 'ACTIVITY_UNDER_REVIEW');
    await w.ok('designer', 'POST', `${w.activityUrl('A', created.id)}/review`, 200, { payload: { decision: 'approve' } });
    const seen = await w.ok<{ content: { gradingMethod: string } }>('student', 'GET', w.activityUrl('A', created.id), 200);
    assert.equal(seen.content.gradingMethod, 'last');
    const student = await overview('student', created.id);
    assert.deepEqual([student.viewer, student.attempt, student.canStartNewAttempt], ['student', null, false]);
    assert.deepEqual(student.items.map((item) => [item.id, item.title, item.status]), [['ITEM-1', 'Lesson one', 'not_started'], ['ITEM-2', 'Lesson two', 'not_started'], ['ITEM-3', 'Reference card', 'not_started']]);
    const [audit] = await raw<{ metadata: { after: Record<string, unknown> } }>("SELECT metadata FROM audit_log WHERE action = 'scorm.package_uploaded' AND entity_id = $1", [created.id]);
    assert.deepEqual([audit!.metadata.after.itemCount, audit!.metadata.after.fileCount], [3, 7]);
  });

  it('unsafe, invalid and unplayable packages are refused with their problems, audited, and leave no file behind', async () => {
    const before = await files();
    const expectRefused = async (data: Buffer, code: string) => {
      const res = await send('designer', 'POST', addUrl(), { filename: 'package.zip', data });
      expectProblem(res, 422, 'SCORM_PACKAGE_INVALID');
      assert.ok((res.json().errors as Array<{ code: string }>).some((error) => error.code === code), `${code}: ${res.body}`);
    };
    await expectRefused(SCORM_FIXTURES.pathTraversal(), 'SCORM_PATH_TRAVERSAL');
    await expectRefused(SCORM_FIXTURES.absolutePath(), 'SCORM_PATH_ABSOLUTE');
    await expectRefused(SCORM_FIXTURES.symlink(), 'SCORM_ENTRY_SYMLINK');
    await expectRefused(SCORM_FIXTURES.zipBombTotal(), 'SCORM_ARCHIVE_TOO_LARGE');
    await expectRefused(SCORM_FIXTURES.missingManifest(), 'SCORM_MANIFEST_MISSING');
    // Valid SCORM, but one of its pages is too large to add the runtime script to; the inspection says so too.
    const manifest = manifest12({ title: 'Long', items: [{ id: 'ONLY', title: 'Long', ref: 'RES' }], resources: [{ id: 'RES', title: '', href: 'index.html' }] });
    const longPage = buildZip([{ name: 'imsmanifest.xml', data: manifest }, { name: 'index.html', data: Buffer.alloc(10 * 1024 * 1024 + 1, ' '), method: 'store' }]);
    await expectRefused(longPage, 'SCORM_HTML_TOO_LARGE');
    const inspected = expectStatus(await send('designer', 'POST', `/courses/${w.courses.A.id}/scorm-inspections`, { filename: 'package.zip', data: longPage }), 200) as { status: string; runtime: { playbackAvailable: boolean } };
    assert.deepEqual([inspected.status, inspected.runtime.playbackAvailable], ['valid', false]);
    expectProblem(await send('designer', 'POST', addUrl(), { filename: 'notes.pdf', data: Buffer.from('%PDF-1.4') }), 415, 'UNSUPPORTED_FILE_TYPE');
    expectProblem(await send('designer', 'POST', addUrl(), null), 400, 'VALIDATION_ERROR');
    expectProblem(await send('designer', 'POST', addUrl(), { filename: 'package.zip', data: single12() }, { gradingMethod: 'average' }), 400, 'VALIDATION_ERROR');
    expectProblem(await send('designer', 'POST', addUrl(), { filename: 'package.zip', data: Buffer.alloc(25 * 1024 * 1024 + 1) }), 413, 'PAYLOAD_TOO_LARGE');
    assert.equal(await files(), before);
    assert.equal((await raw('SELECT 1 FROM document_storage_intents')).length, 0);
    const rejected = await raw<{ metadata: { after: { code: string } } }>("SELECT metadata FROM audit_log WHERE action = 'scorm.package_rejected'");
    assert.equal(rejected.length, 8);
  });

  it('content: only with a launch token, read-only, sandboxed, without cookies, and only this package\'s files', async () => {
    const activity = await published(course12());
    const other = await published(single12('Another package', 'Other page'));
    const opened = await launch('student', activity);
    assert.match(opened.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(opened.contentUrl, `/api/v1/scorm-content/${opened.token}/Lessons/lesson%20one.html?start=1`);
    assert.equal(Date.parse(opened.expiresAt) > clock().getTime() + 3.9 * HOUR && Date.parse(opened.expiresAt) < clock().getTime() + 4.1 * HOUR, true);
    const stored = JSON.stringify(await raw('SELECT * FROM scorm_launches'));
    assert.ok(!stored.includes(opened.token), 'only a hash is stored');
    const base = `/api/v1/scorm-content/${opened.token}`;

    const html = await get(opened.contentUrl);
    assert.equal(html.statusCode, 200);
    assert.equal(html.headers['content-security-policy'], 'sandbox allow-scripts allow-forms allow-popups');
    assert.equal(html.headers['x-content-type-options'], 'nosniff');
    assert.equal(html.headers['content-type'], 'text/html');
    assert.equal(html.headers['access-control-allow-origin'], 'null');
    assert.equal(html.headers['access-control-allow-credentials'], undefined);
    assert.equal(html.headers['referrer-policy'], 'no-referrer');
    assert.match(String(html.headers['cache-control']), /^private, max-age=31536000, immutable$/);
    assert.equal(html.headers['set-cookie'], undefined);
    assert.ok(html.body.includes(`<script src="${base}/~academiapath/runtime.js">`) && html.body.includes('Lesson one'));
    const runtime = await get(`${base}/~academiapath/runtime.js`);
    assert.equal(runtime.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.ok(runtime.body.includes('LMSInitialize') && !runtime.body.includes(opened.token));

    // Any letter case, a compressed and an uncompressed file, an empty one, parts of both, and a repeated request.
    const script = await get(`${base}/SHARED/app.js`);
    assert.ok(script.body.endsWith('var ready = true;'));
    assert.equal(script.headers['content-type'], 'text/javascript');
    assert.equal((await get(`${base}/shared/app.js`, { range: 'bytes=0-2' })).body, '// ');
    const clip = await get(`${base}/media/clip.mp4`);
    assert.ok(clip.rawPayload.equals(VIDEO));
    const part = await get(`${base}/media/clip.mp4`, { range: 'bytes=1000-1999' });
    assert.deepEqual([part.statusCode, part.headers['content-range'], part.headers['content-length']], [206, 'bytes 1000-1999/5000', '1000']);
    assert.ok(part.rawPayload.equals(VIDEO.subarray(1000, 2000)));
    assert.ok((await get(`${base}/media/clip.mp4`, { range: 'bytes=-10' })).rawPayload.equals(VIDEO.subarray(-10)));
    const beyond = await get(`${base}/media/clip.mp4`, { range: 'bytes=9000-' });
    assert.deepEqual([beyond.statusCode, beyond.headers['content-range']], [416, 'bytes */5000']);
    assert.deepEqual([(await get(`${base}/empty.txt`)).statusCode, (await get(`${base}/empty.txt`)).body], [200, '']);
    const again = await get(`${base}/media/clip.mp4`, { 'if-none-match': String(clip.headers.etag) });
    assert.deepEqual([again.statusCode, again.body, again.headers['content-security-policy']], [304, '', html.headers['content-security-policy']]);
    const head = await get(`${base}/media/clip.mp4`, {}, 'HEAD');
    assert.deepEqual([head.statusCode, head.body], [200, '']);

    // Nothing else: other methods, other files, names that point outside, another package's files, a wrong token.
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'] as const) assert.ok([403, 404, 405].includes((await get(opened.contentUrl, {}, method)).statusCode), method);
    const refused = async (url: string) => {
      const res = await get(url);
      assert.equal(res.statusCode, 404, url);
      assert.equal(res.headers['content-security-policy'], 'sandbox allow-scripts allow-forms allow-popups');
      assert.equal(res.headers['cache-control'], 'no-store');
    };
    for (const path of ['missing.html', '..%2f..%2fetc%2fpasswd', '%2fetc%2fpasswd', 'Lessons%5ctwo.html', 'Lessons/', '', 'index.html', 'Lessons/../card.html%00']) await refused(`${base}/${path}`);
    for (const token of [`${opened.token.slice(0, -1)}${opened.token.endsWith('A') ? 'B' : 'A'}`, 'x', w.sessionOf('student').token]) await refused(`/api/v1/scorm-content/${token}/card.html`);
    const elsewhere = await launch('student', other);
    await refused(`/api/v1/scorm-content/${elsewhere.token}/card.html`);
    assert.ok((await get(elsewhere.contentUrl)).body.includes('Other page'));
    // The session alone opens nothing.
    const cookieOnly = await w.app.inject({ method: 'GET', url: `/api/v1/scorm-content/${'A'.repeat(43)}/card.html`, cookies: { [COOKIE]: w.sessionOf('student').token } });
    assert.equal(cookieOnly.statusCode, 404);
  });

  it('a token stops working when it expires, when its student loses access, and while SCORM is off', async () => {
    const activity = await published(single12());
    const opened = await launch('student', activity);
    const status = async () => (await get(opened.contentUrl)).statusCode;
    assert.equal(await status(), 200);
    const during = async (change: string, params: unknown[], undo: string) => {
      await raw(change, params);
      assert.equal(await status(), 404, change);
      await raw(undo, params);
      assert.equal(await status(), 200);
    };
    await during('UPDATE activities SET is_visible = false WHERE id = $1', [activity], 'UPDATE activities SET is_visible = true WHERE id = $1');
    await during('UPDATE sections SET is_visible = false WHERE id = $1', [w.courses.A.sectionId], 'UPDATE sections SET is_visible = true WHERE id = $1');
    await during("UPDATE courses SET status = 'archived' WHERE id = $1", [w.courses.A.id], "UPDATE courses SET status = 'published' WHERE id = $1");
    const enrollment = [w.userId('student'), w.courses.A.id];
    await during("UPDATE enrollments SET status = 'inactive' WHERE user_id = $1 AND course_id = $2", enrollment, "UPDATE enrollments SET status = 'active' WHERE user_id = $1 AND course_id = $2");
    await during('UPDATE users SET is_active = false WHERE id = $1', [w.userId('student')], 'UPDATE users SET is_active = true WHERE id = $1');
    await setSwitch(false);
    assert.equal(await status(), 404);
    await setSwitch(true);
    assert.equal(await status(), 200);
    offset = 4 * HOUR + 60_000;
    try {
      assert.equal(await status(), 404);
      expectProblem(await saveRaw('student', activity, opened.launchId, { 'cmi.core.lesson_status': 'completed' }), 409, 'SCORM_SESSION_EXPIRED');
    } finally {
      offset = 0;
    }
  });

  it('a package reaches nothing but its files: the API refuses requests without an origin or from its embedded pages', async () => {
    const cookies = { [COOKIE]: w.sessionOf('student').token };
    const request = (headers: Record<string, string>, url = '/api/v1/auth/csrf') => w.app.inject({ method: 'GET', url, cookies, headers });
    assert.equal((await request({})).statusCode, 200);
    expectProblem(await request({ origin: 'null' }), 403, 'ORIGIN_NOT_ALLOWED');
    expectProblem(await request({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'image' }), 403, 'ORIGIN_NOT_ALLOWED');
    expectProblem(await request({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' }), 403, 'ORIGIN_NOT_ALLOWED');
    // Following a link from another site (an email) still works.
    assert.equal((await request({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' })).statusCode, 200);
    assert.equal((await request({ 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' })).statusCode, 200);
  });

  it('SCORM 1.2: keeps what the package reports, refuses the rest with its error codes, and resumes', async () => {
    const activity = await published(course12());
    const first = await launch('student', activity);
    assert.deepEqual([first.mode, first.item.id, first.attemptNumber], ['normal', 'ITEM-1', 1]);
    assert.deepEqual([first.elements['cmi.core.entry'], first.elements['cmi.core.lesson_status'], first.elements['cmi.core.student_name']], ['ab-initio', 'not attempted', '']);
    assert.ok(!JSON.stringify(first.elements).includes(w.userId('student')), 'the package gets no user id');
    const saved = await save('student', activity, first.launchId, {
      'cmi.core.lesson_location': 'page-3',
      'cmi.suspend_data': 'secret-suspend-data',
      'cmi.core.score.raw': '150',
      'cmi.core.total_time': '0001:00:00',
      'cmi.core.lesson_status': 'finished',
      'cmi.unknown': 'x',
      'cmi.interactions.0.id': 'q1',
      'cmi.interactions.0.result': 'correct',
      'cmi.core.session_time': '0000:10:00',
      'cmi.core.exit': 'suspend',
    });
    assert.deepEqual(saved.rejected.map((entry) => [entry.element, entry.errorCode]), [
      ['cmi.core.score.raw', '405'],
      ['cmi.core.total_time', '403'],
      ['cmi.core.lesson_status', '405'],
      ['cmi.unknown', '201'],
    ]);
    assert.deepEqual([saved.itemStatus, saved.attemptStatus], ['in_progress', 'in_progress']);
    assert.equal((await save('student', activity, first.launchId, {}, true)).itemStatus, 'in_progress', 'suspended');

    const resumed = await launch('student', activity);
    assert.deepEqual([resumed.attemptNumber, resumed.item.id, resumed.elements['cmi.core.entry'], resumed.elements['cmi.core.lesson_location'], resumed.elements['cmi.suspend_data'], resumed.elements['cmi.core.total_time']], [1, 'ITEM-1', 'resume', 'page-3', 'secret-suspend-data', '0000:10:00.00']);
    // The window opened first no longer saves; another student's session never could.
    expectProblem(await saveRaw('student', activity, first.launchId, { 'cmi.core.lesson_location': 'old' }), 409, 'SCORM_SESSION_REPLACED');
    expectProblem(await saveRaw('classmate', activity, resumed.launchId, { 'cmi.core.lesson_location': 'x' }), 404, 'NOT_FOUND');
    const otherActivity = await published(single12());
    expectProblem(await saveRaw('student', otherActivity, resumed.launchId, { 'cmi.core.lesson_location': 'x' }), 404, 'NOT_FOUND');
    expectProblem(await saveRaw('instructor', activity, resumed.launchId, {}), 403, 'FORBIDDEN');
    expectProblem(await w.call('student', 'PUT', `${scormUrl(activity)}/launches/${resumed.launchId}`, { payload: { values: [], finish: false }, csrf: null }), 403, 'CSRF_TOKEN_INVALID');

    // Finishing the item for good: it opens for review, and the next opening goes to the next item.
    const done = await save('student', activity, resumed.launchId, { 'cmi.core.lesson_status': 'passed', 'cmi.core.score.raw': '80', 'cmi.core.score.max': '100', 'cmi.core.session_time': '0000:05:00' }, true);
    assert.deepEqual([done.itemStatus, done.attemptStatus], ['completed', 'in_progress']);
    const review = await launch('student', activity, { itemId: 'ITEM-1' });
    assert.deepEqual([review.mode, review.elements['cmi.core.lesson_mode'], review.elements['cmi.core.credit']], ['review', 'review', 'no-credit']);
    expectProblem(await saveRaw('student', activity, review.launchId, { 'cmi.core.score.raw': '1' }), 404, 'NOT_FOUND');
    const next = await launch('student', activity);
    assert.equal(next.item.id, 'ITEM-2');
    assert.equal(await gradeOf('student', activity), null, 'no grade before every item is finished');
    expectProblem(await w.call('student', 'POST', `${scormUrl(activity)}/launches`, { payload: { newAttempt: true } }), 409, 'SCORM_ATTEMPT_OPEN');
    expectProblem(await w.call('student', 'POST', `${scormUrl(activity)}/launches`, { payload: { itemId: 'NOPE' } }), 404, 'NOT_FOUND');
    await save('student', activity, next.launchId, { 'cmi.core.lesson_status': 'completed', 'cmi.core.score.raw': '60', 'cmi.core.score.max': '100' }, true);
    // The last item is a page without SCORM calls: opening it completes it, and the attempt.
    assert.equal((await overview('student', activity)).attempt!.status, 'in_progress');
    assert.equal((await launch('student', activity)).item.id, 'ITEM-3');
    const after = await overview('student', activity);
    assert.deepEqual([after.attempt!.status, after.canStartNewAttempt, after.items.map((item) => item.status)], ['completed', true, ['completed', 'completed', 'completed']]);
    assert.ok(!JSON.stringify(after).includes('passed'), 'students do not see pass or fail before the grade is released');
    assert.deepEqual(await gradeOf('student', activity), { points: 70, max_points: 100, revision: 1, released_points: null });
    const row = await rowOf('student', activity);
    assert.deepEqual([row.status, row.scorePercent, row.grade20, row.totalSeconds, row.attempts], ['passed', 70, 14, 900, 1]);
  });

  it('SCORM 2004: scaled scores, its own error codes, and completion with success', async () => {
    const activity = await published(single2004());
    const overviewOf = await overview('student', activity);
    assert.deepEqual([overviewOf.standard, overviewOf.sequencing], ['scorm_2004', true]);
    const opened = await launch('student', activity);
    assert.equal(opened.elements['cmi.completion_status'], 'unknown');
    const saved = await save('student', activity, opened.launchId, {
      'cmi.score.scaled': '1.5',
      'cmi.learner_id': 'me',
      'cmi.session_time': '10 minutes',
      'cmi.location': 'slide-9',
      'cmi.progress_measure': '0.5',
      'cmi.objectives.0.id': 'obj-1',
      'cmi.exit': 'suspend',
    });
    assert.deepEqual(saved.rejected.map((entry) => [entry.element, entry.errorCode]), [['cmi.score.scaled', '407'], ['cmi.learner_id', '404'], ['cmi.session_time', '406']]);
    await save('student', activity, opened.launchId, {}, true);
    const resumed = await launch('student', activity);
    assert.deepEqual([resumed.elements['cmi.entry'], resumed.elements['cmi.location'], resumed.elements['cmi.objectives.0.id']], ['resume', 'slide-9', 'obj-1']);
    const done = await save('student', activity, resumed.launchId, { 'cmi.score.scaled': '0.85', 'cmi.completion_status': 'completed', 'cmi.success_status': 'failed', 'cmi.session_time': 'PT1M30S', 'cmi.exit': 'normal' }, true);
    assert.deepEqual([done.itemStatus, done.attemptStatus], ['completed', 'completed']);
    const row = await rowOf('student', activity);
    assert.deepEqual([row.status, row.scorePercent, row.grade20, row.totalSeconds], ['failed', 85, 17, 90]);
  });

  it('grades: best or last attempt as the activity says, on the 0–20 scale, hidden until released; completion feeds progress', async () => {
    const activity = await published(single12('Graded lesson'));
    const completed = async () => (await w.ok<{ activities: Array<{ activityId: string; completed: boolean }> }>('student', 'GET', `/courses/${w.courses.A.id}/sections/${w.courses.A.sectionId}/progress`, 200)).activities.find((row) => row.activityId === activity)!.completed;
    const play = async (score: string, options: { newAttempt?: boolean } = {}) => {
      const opened = await launch('student', activity, options);
      await save('student', activity, opened.launchId, { 'cmi.core.score.raw': score, 'cmi.core.score.max': '100', 'cmi.core.lesson_status': 'completed' }, true);
      return opened.attemptNumber;
    };
    assert.equal(await completed(), false);
    expectProblem(await w.call('student', 'PUT', `${w.activityUrl('A', activity)}/completion`), 422, 'COMPLETION_AUTOMATIC');
    assert.equal(await play('90'), 1);
    assert.equal(await completed(), true);
    assert.equal(await play('50', { newAttempt: true }), 2);
    assert.deepEqual(await gradeOf('student', activity), { points: 90, max_points: 100, revision: 1, released_points: null }, 'the best attempt');
    const { activityId: _id, ...unreleased } = (await mine('student', activity))!;
    assert.deepEqual(unreleased, { title: 'Graded lesson', type: 'scorm', categoryId: null, status: 'pending', workStatus: 'submitted', grade: null, passed: null }, 'not released yet');
    await w.ok('instructor', 'POST', `${w.activityUrl('A', activity)}/grades/release`, 200);
    const released = JSON.stringify(await mine('student', activity));
    assert.ok(released.includes('"grade20":18'), released);
    // The approved setting changes to the last attempt: the grade follows, the released one stays until released again.
    await w.ok('instructor', 'PUT', w.activityUrl('A', activity), 200, { payload: { title: 'Graded lesson', gradingMethod: 'last' } });
    assert.equal((await gradeOf('student', activity))!.points, 90, 'nothing changes before the approval');
    await w.approve('A', activity);
    assert.deepEqual(await gradeOf('student', activity), { points: 50, max_points: 100, revision: 2, released_points: 90 });
    assert.deepEqual([(await rowOf('student', activity)).scorePercent, (await rowOf('student', activity)).attempts], [50, 2]);
    assert.ok(JSON.stringify(await mine('student', activity)).includes('"grade20":18'));
    const book = JSON.stringify(await w.ok('instructor', 'GET', `/courses/${w.courses.A.id}/gradebook`, 200));
    assert.ok(book.includes(activity));
    // Not graded: no column in the gradebook.
    await w.ok('instructor', 'PUT', w.activityUrl('A', activity), 200, { payload: { title: 'Graded lesson', gradingMethod: 'none' } });
    await w.approve('A', activity);
    assert.ok(!JSON.stringify(await w.ok('instructor', 'GET', `/courses/${w.courses.A.id}/gradebook`, 200)).includes(activity));
  });

  it('the staff report and resets: teaching staff read it, only instructors of the course reset, audited', async () => {
    const activity = await published(single12('Reported lesson'));
    for (const who of ['designer', 'student'] as const) expectProblem(await w.call(who, 'GET', `${scormUrl(activity)}/report`), 403, 'FORBIDDEN');
    expectStatus(await w.call('instructorB', 'GET', `${scormUrl(activity)}/report`), 404);
    for (const who of ['instructor', 'assistant', 'admin'] as const) assert.deepEqual((await report(who, activity)).map((row) => [row.status, row.attempts, row.lastOpenedAt]), [['not_started', 0, null], ['not_started', 0, null]]);
    const first = await launch('student', activity);
    await save('student', activity, first.launchId, { 'cmi.core.score.raw': '70', 'cmi.core.score.max': '100', 'cmi.core.lesson_status': 'completed', 'cmi.core.session_time': '0000:01:00' }, true);
    await w.ok('instructor', 'POST', `${w.activityUrl('A', activity)}/grades/release`, 200);
    const second = await launch('student', activity, { newAttempt: true });
    const row = await rowOf('student', activity);
    assert.deepEqual([row.status, row.scorePercent, row.attempts, row.totalSeconds], ['in_progress', 70, 2, 60]);
    assert.ok(Math.abs(Date.parse(row.lastOpenedAt!) - clock().getTime()) < 60_000);

    const reset = (who: Person, person: Person = 'student') => w.call(who, 'POST', `${scormUrl(activity)}/report/${w.userId(person)}/reset`);
    for (const who of ['admin', 'assistant', 'designer', 'student'] as const) expectProblem(await reset(who), 403, 'FORBIDDEN');
    expectProblem(await reset('instructor', 'classmate'), 409, 'SCORM_NO_ATTEMPT');
    expectProblem(await reset('instructor', 'studentB'), 404, 'NOT_FOUND');
    assert.equal(expectStatus(await reset('instructor'), 200).attemptNumber, 2);
    assert.equal((await get(second.contentUrl)).statusCode, 404, 'the open window stops working');
    expectProblem(await saveRaw('student', activity, second.launchId, { 'cmi.core.lesson_status': 'completed' }), 404, 'NOT_FOUND');
    assert.deepEqual([(await rowOf('student', activity)).attempts, (await gradeOf('student', activity))!.points], [1, 70]);
    assert.equal(expectStatus(await reset('instructor'), 200).attemptNumber, 1);
    assert.equal(await gradeOf('student', activity), null, 'no attempt counts any more');
    assert.deepEqual([(await rowOf('student', activity)).status, (await rowOf('student', activity)).scorePercent], ['not_started', null]);
    assert.equal((await launch('student', activity)).attemptNumber, 3, 'numbers are never used twice');
    const audits = await raw<{ actor_user_id: string; metadata: { before: Record<string, unknown>; after: Record<string, unknown> } }>("SELECT actor_user_id, metadata FROM audit_log WHERE action = 'scorm.attempt_reset' ORDER BY created_at, (metadata->'after'->>'attemptNumber')::int DESC");
    assert.deepEqual(audits.map((entry) => [entry.actor_user_id, entry.metadata.after.attemptNumber]), [[w.userId('instructor'), 2], [w.userId('instructor'), 1]]);
    assert.deepEqual(audits[1]!.metadata.before.score, 7000);
  });

  it('a new version of the package: students keep the approved one until it is approved, then start another attempt', async () => {
    const activity = await published(single12('Versioned', 'Version one'));
    const first = await launch('student', activity);
    await save('student', activity, first.launchId, { 'cmi.core.score.raw': '40', 'cmi.core.score.max': '100', 'cmi.core.lesson_status': 'completed' }, true);
    expectProblem(await send('assistant', 'PUT', `${w.activityUrl('A', activity)}/scorm-package`, { filename: 'two.zip', data: single12('Versioned', 'Version two') }), 403, 'FORBIDDEN');
    const updated = expectStatus(await send('instructor', 'PUT', `${w.activityUrl('A', activity)}/scorm-package`, { filename: 'two.zip', data: single12('Versioned', 'Version two') }), 200) as { review: { status: string }; content: { fileName: string } };
    assert.deepEqual([updated.review.status, updated.content.fileName], ['draft', 'two.zip']);
    assert.ok((await get((await launch('student', activity)).contentUrl)).body.includes('Version one'));
    const preview = await launch('designer', activity);
    assert.deepEqual([preview.mode, preview.attemptNumber], ['browse', null]);
    assert.ok((await get(preview.contentUrl)).body.includes('Version two'));
    expectProblem(await saveRaw('designer', activity, preview.launchId, {}), 403, 'FORBIDDEN');
    await w.approve('A', activity);
    assert.equal((await overview('student', activity)).attempt, null);
    const next = await launch('student', activity);
    assert.equal(next.attemptNumber, 2);
    assert.ok((await get(next.contentUrl)).body.includes('Version two'));
    assert.equal((await gradeOf('student', activity))!.points, 40, 'earlier attempts still count');
  });

  it('two saves at once and two openings at once never lose or double anything', async () => {
    const activity = await published(single12('Busy lesson'));
    const opened = await Promise.all([launch('classmate', activity), launch('classmate', activity), launch('classmate', activity)]);
    assert.deepEqual(opened.map((entry) => entry.attemptNumber), [1, 1, 1]);
    const results = await Promise.all(opened.map((entry) => saveRaw('classmate', activity, entry.launchId, { 'cmi.core.lesson_location': entry.launchId })));
    assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 409, 409]);
    const current = opened[results.findIndex((res) => res.statusCode === 200)]!;
    await Promise.all([
      save('classmate', activity, current.launchId, { 'cmi.core.score.raw': '75' }),
      save('classmate', activity, current.launchId, { 'cmi.core.score.max': '100' }),
      save('classmate', activity, current.launchId, { 'cmi.core.lesson_status': 'completed' }),
    ]);
    assert.equal((await gradeOf('classmate', activity))!.points, 75);
  });

  it('copying the course brings the packages along (approved and playable), without attempts', async () => {
    const source = w.courses.A.id;
    const { items } = await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', '/terms', 200);
    const [course] = await raw<{ program_id: string; template_id: string }>('SELECT program_id, template_id FROM courses WHERE id = $1', [source]);
    const target = await w.ok<{ id: string }>('admin', 'POST', '/courses', 201, { payload: { programId: course!.program_id, termId: items[0]!.id, templateId: course!.template_id, code: 'AUTHZ-COPY', status: 'published' } });
    const [{ n: packages }] = (await raw<{ n: number }>("SELECT count(*)::int AS n FROM activities a JOIN sections s ON s.id = a.section_id WHERE s.course_id = $1 AND a.type = 'scorm'", [source])) as [{ n: number }];
    const preview = await w.ok<{ counts: { scormPackages: number } }>('admin', 'GET', `/courses/${target.id}/content-copy/preview?sourceCourseId=${source}`, 200);
    assert.equal(preview.counts.scormPackages, packages);
    let copy = (await w.ok<{ copy?: { id: string; status: string } } & { id: string; status: string }>('admin', 'POST', `/courses/${target.id}/content-copy`, 201, { payload: { sourceCourseId: source } })) as { id: string; status: string; counts?: { scormPackages: number } };
    for (let n = 0; copy.status === 'running' && n < 50; n += 1) copy = await w.ok('admin', 'POST', `/courses/${target.id}/content-copy/batches`, 200, { payload: { copyId: copy.id } });
    assert.deepEqual([copy.status, copy.counts!.scormPackages], ['completed', packages]);
    const [copied] = await raw<{ id: string; storage_key: string }>("SELECT a.id, p.storage_key FROM activities a JOIN sections s ON s.id = a.section_id JOIN scorm_packages p ON p.activity_id = a.id WHERE s.course_id = $1 AND a.approved_title = 'Harbour safety' LIMIT 1", [target.id]);
    assert.equal((await raw('SELECT 1 FROM scorm_packages WHERE storage_key = $1', [copied!.storage_key])).length, 1, 'its own stored file');
    await w.ok('admin', 'POST', `/courses/${target.id}/enrollments`, 201, { payload: { email: 'outsider@academiapath.example', role: 'student' } });
    const opened = await w.ok<Launch>('outsider', 'POST', `/courses/${target.id}/activities/${copied!.id}/scorm/launches`, 201, { payload: {} });
    tokens.push(opened.token);
    assert.equal(opened.attemptNumber, 1);
    assert.ok((await get(opened.contentUrl)).body.includes('Lesson one'));
    assert.ok((await get(`/api/v1/scorm-content/${opened.token}/media/clip.mp4`)).rawPayload.equals(VIDEO));
  });

  it('turning SCORM off hides every trace and keeps the work; storage recovery never removes a package', async () => {
    const [activity] = await raw<{ id: string }>("SELECT activity_id AS id FROM grades WHERE scorm_attempt_id IS NOT NULL AND course_id = $1 LIMIT 1", [w.courses.A.id]);
    const id = activity!.id;
    const course = `/courses/${w.courses.A.id}`;
    const section = `${course}/sections/${w.courses.A.sectionId}`;
    await setSwitch(false);
    const places = [`${section}/activities`, `${course}/home`, `${course}/gradebook`, `${course}/grading-policy`, `${course}/progress`, `${section}/progress`];
    for (const url of places) {
      for (const who of ['instructor', 'student'] as const) {
        const res = await w.call(who, 'GET', url);
        if (res.statusCode === 403) continue;
        assert.equal(res.statusCode, 200, url);
        assert.ok(!res.body.includes(id) && !res.body.includes('"scorm"'), `${who} ${url}`);
      }
    }
    expectStatus(await w.call('student', 'GET', w.activityUrl('A', id)), 404);
    for (const who of ['instructor', 'student'] as const) {
      expectStatus(await w.call(who, 'GET', scormUrl(id)), 404);
      expectStatus(await w.call(who, 'POST', `${scormUrl(id)}/launches`, { payload: {} }), 404);
    }
    expectStatus(await w.call('instructor', 'GET', `${scormUrl(id)}/report`), 404);
    expectStatus(await w.call('instructor', 'POST', `${w.activityUrl('A', id)}/grades/release`), 404);
    assert.equal((await raw("SELECT 1 FROM audit_log WHERE action = 'scorm.disabled'")).length, 2);
    await setSwitch(true);
    expectStatus(await w.call('student', 'GET', w.activityUrl('A', id)), 200);

    const [pkg] = await raw<{ storage_key: string }>('SELECT storage_key FROM scorm_packages LIMIT 1');
    const storage = new LocalDocumentStorage(storageDir);
    await raw("INSERT INTO document_storage_intents (storage_key, operation, operation_id, actor_user_id, lease_expires_at) VALUES ($1, 'document_upload', gen_random_uuid(), $2, now() - interval '1 hour')", [pkg!.storage_key, w.userId('instructor')]);
    const recovery = await recoverAbandonedStorageWrites({ db: w.database.db, storage });
    assert.equal(recovery.counts.abandoned, 1);
    assert.equal(await storage.exists(pkg!.storage_key), true);
  });

  it('logs and audit records never hold a launch token, suspend data or package content', async () => {
    const kept = [logs.join('\n'), JSON.stringify(await raw('SELECT metadata FROM audit_log'))];
    for (const text of kept) {
      for (const token of tokens) assert.ok(!text.includes(token), 'a launch token');
      assert.ok(!text.includes('secret-suspend-data') && !text.includes('Version one'));
    }
    assert.ok(logs.some((line) => line.includes('/scorm-content/[REDACTED]')), 'content requests are logged without their address');
  });
});
