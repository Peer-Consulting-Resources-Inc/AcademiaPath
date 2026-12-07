/**
 * AP-RUBRIC-02 portability: a course's rubric templates travel in the course JSON package and the archive (with their
 * criteria and levels, as `course.rubricTemplates`) and are restored, as templates of the new course with new ids, on
 * import. Shared templates are never exported. Packages without `rubricTemplates` (all older ones) import unchanged;
 * templates that break the rubric rules are refused in the preview. Against a temporary PostgreSQL database (skipped
 * unless TEST_DATABASE_URL is set) with the archive import enabled for the test only. Synthetic content only.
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
const CRITERIA = [
  { title: 'Contenido', description: 'Ideas', maxPoints: 4, levels: [{ title: 'Alto', points: 4 }, { title: 'Bajo', description: 'Pocas ideas', points: 1 }] },
  { title: 'Formato', maxPoints: 2 },
];
type Template = { id: string; scope: string; title: string; description: string | null; criteria: Array<{ id: string; title: string; description: string | null; maxPoints: number; levels: Array<{ id: string; title: string; description: string | null; points: number }> }> };
const shape = (templates: Template[]) =>
  templates
    .filter((t) => t.scope === 'course')
    .map((t) => [t.title, t.description, t.criteria.map((c) => [c.title, c.description, c.maxPoints, c.levels.map((l) => [l.title, l.description, l.points])])])
    .sort();
const EXPECTED = [
  ['Ensayo', 'Para ensayos', [['Contenido', 'Ideas', 4, [['Alto', null, 4], ['Bajo', 'Pocas ideas', 1]]], ['Formato', null, 2, []]]],
  ['Exposición', null, [['Formato', null, 2, []]]],
];

describe('rubric templates in course packages and archives (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  let admin: { token: string; csrf: string };
  const ids: Record<string, string> = {};
  let source: CoursePackage;
  let sourceTemplates: Template[] = [];
  let codes = 0;

  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, ...(payload !== undefined ? { payload: payload as object } : {}), cookies: { [COOKIE]: admin.token }, headers: method === 'GET' ? {} : { 'x-csrf-token': admin.csrf, origin: ORIGIN } });
  const ok = <T = any>(res: LightMyRequestResponse, status = 200): T => {
    assert.equal(res.statusCode, status, res.body);
    return res.json() as T;
  };
  const templatesOf = async (courseId: string | undefined) => ok<{ items: Template[] }>(await call('GET', `/courses/${courseId}/rubric-templates`)).items;
  const resealed = (pkg: CoursePackage, change: (copy: CoursePackage & { course: { rubricTemplates?: unknown[] } }) => void) => {
    const copy = structuredClone(pkg) as CoursePackage & { course: { rubricTemplates?: unknown[] } };
    change(copy);
    copy.contentHash = packageContentHash(copy.course, copy.assets);
    return copy;
  };
  const importJson = async (pkg: CoursePackage) =>
    ok<{ course: { id: string } }>(await call('POST', '/course-imports', { package: pkg, programId: ids.program, termId: ids.term, code: `TPL-${++codes}`, acknowledgeSkipped: true, assignmentDueAt: DUE }), 201).course.id;

  before(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'ap-rubric-templates-'));
    database = await createTestDatabase();
    await seedDevUsers(database.db, PASSWORD);
    app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000', DOCUMENT_STORAGE_DIR: storageDir, ARCHIVE_IMPORT_ENABLED: 'true' }),
      database: database.db,
    });
    await app.ready();
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: ADMIN, password: PASSWORD }, headers: { origin: ORIGIN } });
    admin = { token: login.cookies.find((c) => c.name === COOKIE)!.value, csrf: ok(login).csrfToken };
    ids.program = ok(await call('POST', '/programs', { code: 'TPL', name: 'Plantillas' }), 201).id;
    ids.term = ok(await call('POST', '/terms', { code: '2027-1', name: '2027-I', startsOn: '2027-03-08', endsOn: '2027-07-09' }), 201).id;
    const template = ok(await call('POST', '/course-templates', { code: 'TPL-T', programId: ids.program, title: 'Plantillas', sections: [{ title: 'Unidad 1' }] }), 201).templateId;
    ids.course = ok(await call('POST', '/courses', { programId: ids.program, termId: ids.term, templateId: template, code: 'TPL-SRC', status: 'published' }), 201).id;
    ok(await call('POST', `/courses/${ids.course}/rubric-templates`, { title: 'Ensayo', description: 'Para ensayos', criteria: CRITERIA }), 201);
    ok(await call('POST', `/courses/${ids.course}/rubric-templates`, { title: 'Exposición', criteria: [CRITERIA[1]] }), 201);
    ok(await call('POST', '/rubric-templates', { title: 'Compartida', criteria: CRITERIA }), 201);
    sourceTemplates = await templatesOf(ids.course);
    source = ok<CoursePackage>(await call('GET', `/courses/${ids.course}/export`));
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('the export holds the course templates (keys, criteria and levels) and never a shared template or a database id', () => {
    const exported = (source.course as { rubricTemplates?: Array<{ key: string; title: string; description: string | null; criteria: unknown[] }> }).rubricTemplates;
    assert.ok(exported);
    assert.deepEqual(exported!.map((t) => [t.key, t.title, t.description]), [['t1', 'Ensayo', 'Para ensayos'], ['t2', 'Exposición', null]]);
    assert.deepEqual(exported![0]!.criteria, [
      { key: 'c1', title: 'Contenido', description: 'Ideas', maxPoints: 4, levels: [{ key: 'l1', title: 'Alto', description: null, points: 4 }, { key: 'l2', title: 'Bajo', description: 'Pocas ideas', points: 1 }] },
      { key: 'c2', title: 'Formato', description: null, maxPoints: 2 },
    ]);
    const text = JSON.stringify(source);
    assert.ok(!text.includes('Compartida'), 'shared templates are not exported');
    for (const template of sourceTemplates) assert.ok(!text.includes(template.id) && !text.includes(template.criteria[0]!.id), 'no database ids');
  });

  it('a JSON import restores the course templates as templates of the new course, with new ids', async () => {
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', source));
    assert.equal(preview.valid, true, JSON.stringify(preview.errors));
    const courseId = await importJson(source);
    const restored = await templatesOf(courseId);
    assert.deepEqual(shape(restored), EXPECTED);
    const sourceIds = new Set(sourceTemplates.flatMap((t) => [t.id, ...t.criteria.map((c) => c.id)]));
    assert.ok(restored.filter((t) => t.scope === 'course').every((t) => !sourceIds.has(t.id) && t.criteria.every((c) => !sourceIds.has(c.id))));
    assert.ok(restored.some((t) => t.scope === 'shared'), 'shared templates stay available to the new course');
  });

  it('an archive import restores them too', async () => {
    const archive = await call('GET', `/courses/${ids.course}/export/archive`);
    assert.equal(archive.statusCode, 200, archive.body);
    const fields = { programId: ids.program!, termId: ids.term!, code: `TPL-${++codes}`, assignmentDueAt: DUE, acknowledgeSkipped: 'true' };
    const { payload, contentType } = multipartBody([
      ...Object.entries(fields).map(([name, value]) => ({ name, value })),
      { name: 'file', filename: 'course.zip', contentType: 'application/zip', data: archive.rawPayload },
    ]);
    const res = await app.inject({ method: 'POST', url: '/api/v1/course-imports/archive', payload, cookies: { [COOKIE]: admin.token }, headers: { 'content-type': contentType, 'x-csrf-token': admin.csrf, origin: ORIGIN } });
    assert.deepEqual(shape(await templatesOf(ok<{ course: { id: string } }>(res, 201).course.id)), EXPECTED);
  });

  it('a package without templates (every older package) imports unchanged, with none', async () => {
    const older = resealed(source, (copy) => void delete copy.course.rubricTemplates);
    assert.ok(!('rubricTemplates' in older.course));
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', older));
    assert.deepEqual([preview.valid, preview.hashVerified], [true, true], JSON.stringify(preview.errors));
    assert.deepEqual(shape(await templatesOf(await importJson(older))), []);
  });

  it('a template that breaks the rubric rules is refused in the preview, at the template', async () => {
    const broken = resealed(source, (copy) => {
      const first = copy.course.rubricTemplates![0] as { criteria: Array<{ levels?: Array<{ points: number }> }> };
      first.criteria[0]!.levels![1]!.points = 4;
    });
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', broken));
    assert.equal(preview.valid, false);
    assert.ok(preview.errors.some((e) => e.path === '$.course.rubricTemplates[0].criteria[0].levels[1].points' && e.code === 'INVALID_RUBRIC_LEVELS'), JSON.stringify(preview.errors));
    const untitled = resealed(source, (copy) => void ((copy.course.rubricTemplates![1] as { title: string }).title = ' '));
    assert.ok(ok<ImportPreview>(await call('POST', '/course-imports/preview', untitled)).errors.some((e) => e.path === '$.course.rubricTemplates[1].title'));
  });
});
