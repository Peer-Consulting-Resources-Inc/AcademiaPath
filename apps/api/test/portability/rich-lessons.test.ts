/**
 * AP-CONTENT-01 portability: a lesson's format survives the course JSON export and import and the archive export and
 * import; a package written before formats existed (no `format`) imports as plain; a package with an unknown format or
 * an unsafe Markdown link is refused in the preview. Against a temporary PostgreSQL database (skipped unless
 * TEST_DATABASE_URL is set) with the archive import enabled for the test only. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { seedDevUsers } from '../../scripts/seed-dev-users.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import type { ImportPreview } from '../../src/portability/course-import.js';
import { packageContentHash, type CoursePackage } from '../../src/portability/course-package.js';
import { futureDate } from '../helpers/dates.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';

const PASSWORD = randomBytes(18).toString('base64url');
const COOKIE = 'ap_session';
const ORIGIN = 'http://localhost:3000';
const DUE = futureDate(120); // AP-QA-10: relative, so the suite never expires.
const ADMIN = 'admin@academiapath.example';
const REVIEWER = 'reviewer@academiapath.example';
const MARKDOWN = '## Principios\n\nEl **valor** es lo primero. Lee [la guía](https://example.edu/guia).\n\n- Uno\n- Dos';
const PLAIN = 'Texto plano con **asteriscos** que no son negrita.';
type Lesson = { title: string; content: { body: string; format: string } };

describe('lesson formats in course packages and archives (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  let admin: { token: string; csrf: string };
  let reviewer: { token: string; csrf: string };
  const ids: Record<string, string> = {};
  let source: CoursePackage;
  let codes = 0;

  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, as = admin) =>
    app.inject({ method, url: `/api/v1${url}`, ...(payload !== undefined ? { payload: payload as object } : {}), cookies: { [COOKIE]: as.token }, headers: method === 'GET' ? {} : { 'x-csrf-token': as.csrf, origin: ORIGIN } });
  const ok = <T = any>(res: LightMyRequestResponse, status = 200): T => {
    assert.equal(res.statusCode, status, res.body);
    return res.json() as T;
  };
  const pages = (pkg: CoursePackage) => pkg.course.units.flatMap((u) => u.activities).filter((a) => a.type === 'page');
  const pageContentOf = (pkg: CoursePackage, title: string, version: 'working' | 'approved' = 'approved') =>
    pages(pkg).find((a) => a.working.title === title)![version]!.content as { body: string; format?: string };
  const resealed = (pkg: CoursePackage, change: (copy: CoursePackage) => void) => {
    const copy = structuredClone(pkg);
    change(copy);
    copy.contentHash = packageContentHash(copy.course, copy.assets);
    return copy;
  };
  const lessonsOf = async (courseId: string) => {
    const units = ok<{ items: Array<{ id: string }> }>(await call('GET', `/courses/${courseId}/sections`));
    const lessons: Lesson[] = [];
    for (const unit of units.items) {
      const items = ok<{ items: Array<Lesson & { type: string }> }>(await call('GET', `/courses/${courseId}/sections/${unit.id}/activities?limit=100`)).items;
      lessons.push(...items.filter((a) => a.type === 'page'));
    }
    return lessons.map((l) => [l.title, l.content.format, l.content.body]).sort();
  };
  const importJson = async (pkg: CoursePackage) =>
    ok<{ course: { id: string } }>(await call('POST', '/course-imports', { package: pkg, programId: ids.program, termId: ids.term, code: `FMT-${++codes}`, acknowledgeSkipped: true, assignmentDueAt: DUE }), 201).course.id;
  const EXPECTED = [
    ['Lección con formato', 'markdown', MARKDOWN],
    ['Lección simple', 'plain', PLAIN],
  ];

  before(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'ap-rich-lessons-'));
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, ARCHIVE_IMPORT_ENABLED: 'true' }),
      database: database.db,
    });
    await app.ready();
    const signIn = async (email: string) => {
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: PASSWORD }, headers: { origin: ORIGIN } });
      return { token: login.cookies.find((c) => c.name === COOKIE)!.value, csrf: ok(login).csrfToken as string };
    };
    admin = await signIn(ADMIN);
    reviewer = await signIn(REVIEWER);
    ids.program = ok(await call('POST', '/programs', { code: 'FMT', name: 'Formatos' }), 201).id;
    ids.term = ok(await call('POST', '/terms', { code: '2027-1', name: '2027-I', startsOn: '2027-03-08', endsOn: '2027-07-09' }), 201).id;
    const template = ok(await call('POST', '/course-templates', { code: 'FMT-T', programId: ids.program, title: 'Formatos', sections: [{ title: 'Unidad 1' }] }), 201).templateId;
    ids.course = ok(await call('POST', '/courses', { programId: ids.program, termId: ids.term, templateId: template, code: 'FMT-SRC', status: 'published' }), 201).id;
    ok(await call('POST', `/courses/${ids.course}/enrollments`, { email: REVIEWER, role: 'design_team' }), 201);
    const section = ok(await call('GET', `/courses/${ids.course}/sections`)).items[0].id;
    for (const [title, body, format] of [['Lección con formato', MARKDOWN, 'markdown'], ['Lección simple', PLAIN, undefined]] as const) {
      const created = ok(await call('POST', `/courses/${ids.course}/sections/${section}/activities`, { type: 'page', title, body, ...(format ? { format } : {}) }), 201);
      ok(await call('POST', `/courses/${ids.course}/activities/${created.id}/submit`));
      ok(await call('POST', `/courses/${ids.course}/activities/${created.id}/review`, { decision: 'approve' }, reviewer));
    }
    source = ok<CoursePackage>(await call('GET', `/courses/${ids.course}/export`));
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('the export carries the format of Markdown lessons; plain lessons keep the old shape (no format, no plain-text copy)', () => {
    for (const version of ['working', 'approved'] as const) {
      assert.deepEqual(pageContentOf(source, 'Lección con formato', version), { body: MARKDOWN, format: 'markdown' });
      assert.deepEqual(pageContentOf(source, 'Lección simple', version), { body: PLAIN });
    }
    assert.ok(!JSON.stringify(source).includes('plainText'), 'the derived plain text is not exported');
  });

  it('a JSON export imports with the same formats', async () => {
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', source));
    assert.equal(preview.valid, true, JSON.stringify(preview.errors));
    assert.deepEqual(await lessonsOf(await importJson(source)), EXPECTED);
  });

  it('an archive export imports with the same formats', async () => {
    const archive = await call('GET', `/courses/${ids.course}/export/archive`);
    assert.equal(archive.statusCode, 200, archive.body);
    const fields = { programId: ids.program!, termId: ids.term!, code: `FMT-${++codes}`, assignmentDueAt: DUE, acknowledgeSkipped: 'true' };
    const { payload, contentType } = multipartBody([
      ...Object.entries(fields).map(([name, value]) => ({ name, value })),
      { name: 'file', filename: 'course.zip', contentType: 'application/zip', data: archive.rawPayload },
    ]);
    const res = await app.inject({ method: 'POST', url: '/api/v1/course-imports/archive', payload, cookies: { [COOKIE]: admin.token }, headers: { 'content-type': contentType, 'x-csrf-token': admin.csrf, origin: ORIGIN } });
    assert.deepEqual(await lessonsOf(ok<{ course: { id: string } }>(res, 201).course.id), EXPECTED);
  });

  it('a package written before formats existed imports every lesson as plain', async () => {
    const older = resealed(source, (copy) => {
      for (const activity of pages(copy)) for (const version of [activity.working, activity.approved]) if (version?.content) delete (version.content as { format?: string }).format;
    });
    assert.ok(pages(older).every((a) => [a.working, a.approved].every((v) => !v?.content || !('format' in v.content))), 'no lesson has a format');
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', older));
    assert.deepEqual([preview.valid, preview.hashVerified], [true, true], JSON.stringify(preview.errors));
    assert.deepEqual(await lessonsOf(await importJson(older)), [
      ['Lección con formato', 'plain', MARKDOWN],
      ['Lección simple', 'plain', PLAIN],
    ]);
  });

  it('an unknown format or an unsafe Markdown link is refused in the preview, at the lesson', async () => {
    const changed = (change: (content: { body: string; format?: string }) => void) =>
      resealed(source, (copy) => {
        const lesson = pages(copy).find((a) => a.working.title === 'Lección con formato')!;
        for (const version of [lesson.working, lesson.approved]) change(version!.content as { body: string; format?: string });
      });
    for (const [why, pkg, suffix, code] of [
      ['unknown format', changed((c) => void (c.format = 'html')), '.format', 'INVALID_VALUE'],
      ['javascript: link', changed((c) => void (c.body = '[x](javascript:alert(1))')), '.body', 'INVALID_LESSON_MARKDOWN'],
      ['image', changed((c) => void (c.body = '![x](https://example.edu/x.png)')), '.body', 'INVALID_LESSON_MARKDOWN'],
    ] as const) {
      const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', pkg));
      assert.equal(preview.valid, false, why);
      assert.ok(preview.errors.some((e) => e.path.endsWith(suffix) && e.code === code), `${why}: ${JSON.stringify(preview.errors)}`);
    }
    // The same unsafe text in a plain lesson is only text, and imports.
    const plain = changed((c) => {
      c.body = '[x](javascript:alert(1))';
      delete c.format;
    });
    assert.equal(ok<ImportPreview>(await call('POST', '/course-imports/preview', plain)).valid, true);
  });
});
