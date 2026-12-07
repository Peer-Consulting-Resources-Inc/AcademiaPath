/**
 * AP-RUBRIC-01 portability: rubric levels survive the course JSON export and import and the course archive export and
 * import (new ids, same titles, descriptions and points); packages written before levels existed still import; a
 * package with inconsistent levels is refused in the preview. Against a temporary PostgreSQL database (skipped unless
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
type Level = { id: string; title: string; description: string | null; points: number };
type Criterion = { id: string; title: string; description: string | null; maxPoints: number; levels: Level[] };
type PackageCriterion = { key: string; title: string; description: string | null; maxPoints: number; levels?: Array<{ key: string; title: string; description: string | null; points: number }> };

const RUBRIC = [
  {
    title: 'Contenido',
    maxPoints: 6,
    levels: [
      { title: 'Destacado', description: 'Supera lo esperado.', points: 6 },
      { title: 'Logrado', points: 4 },
      { title: 'En inicio', description: 'Falta desarrollo.', points: 1 },
    ],
  },
  { title: 'Formato', maxPoints: 2 },
];
const shape = (rubric: Criterion[]) => rubric.map((c) => [c.title, c.maxPoints, c.levels.map((l) => [l.title, l.description, l.points])]);
const EXPECTED = [
  ['Contenido', 6, [['Destacado', 'Supera lo esperado.', 6], ['Logrado', null, 4], ['En inicio', 'Falta desarrollo.', 1]]],
  ['Formato', 2, []],
];

describe('rubric levels in course packages and archives (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let storageDir: string;
  let admin: { token: string; csrf: string };
  let reviewer: { token: string; csrf: string };
  const ids: Record<string, string> = {};
  let source: CoursePackage;
  let sourceRubric: Criterion[] = [];
  let codes = 0;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, as = admin) =>
    app.inject({ method, url: `/api/v1${url}`, ...(payload !== undefined ? { payload: payload as object } : {}), cookies: { [COOKIE]: as.token }, headers: method === 'GET' ? {} : { 'x-csrf-token': as.csrf, origin: ORIGIN } });
  const ok = <T = any>(res: LightMyRequestResponse, status = 200): T => {
    assert.equal(res.statusCode, status, res.body);
    return res.json() as T;
  };
  const assignmentOf = (pkg: CoursePackage) => pkg.course.units.flatMap((u) => u.activities).find((a) => a.type === 'assignment')!;
  const rubricOfPackage = (pkg: CoursePackage, version: 'working' | 'approved' = 'approved') => (assignmentOf(pkg)[version]!.content as { rubric: PackageCriterion[] }).rubric;
  /** A package with `change` applied and its hash recomputed, as a well-formed export would be. */
  const resealed = (pkg: CoursePackage, change: (copy: CoursePackage) => void) => {
    const copy = structuredClone(pkg);
    change(copy);
    copy.contentHash = packageContentHash(copy.course, copy.assets);
    return copy;
  };
  const importedRubric = async (courseId: string) => {
    const units = ok<{ items: Array<{ id: string }> }>(await call('GET', `/courses/${courseId}/sections`));
    for (const unit of units.items) {
      const items = ok<{ items: Array<{ id: string; type: string; content: { rubric?: Criterion[] } }> }>(await call('GET', `/courses/${courseId}/sections/${unit.id}/activities?limit=100`)).items;
      const found = items.find((a) => a.type === 'assignment');
      if (found) return found.content.rubric!;
    }
    assert.fail('no assignment in the imported course');
  };
  const importJson = async (pkg: CoursePackage) =>
    ok<{ course: { id: string } }>(
      await call('POST', '/course-imports', { package: pkg, programId: ids.program, termId: ids.term, code: `LVL-${++codes}`, acknowledgeSkipped: true, assignmentDueAt: DUE }),
      201,
    ).course.id;

  before(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'ap-rubric-levels-'));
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
    ids.program = ok(await call('POST', '/programs', { code: 'LVL', name: 'Niveles' }), 201).id;
    ids.term = ok(await call('POST', '/terms', { code: '2027-1', name: '2027-I', startsOn: '2027-03-08', endsOn: '2027-07-09' }), 201).id;
    const template = ok(await call('POST', '/course-templates', { code: 'LVL-T', programId: ids.program, title: 'Niveles', sections: [{ title: 'Unidad 1' }] }), 201).templateId;
    ids.course = ok(await call('POST', '/courses', { programId: ids.program, termId: ids.term, templateId: template, code: 'LVL-SRC', status: 'published' }), 201).id;
    const section = ok(await call('GET', `/courses/${ids.course}/sections`)).items[0].id;
    const created = ok(await call('POST', `/courses/${ids.course}/sections/${section}/activities`, { type: 'assignment', title: 'Ensayo', instructions: 'Escribe.', dueAt: DUE, rubric: RUBRIC }), 201);
    ids.assignment = created.id;
    // Submitted by the administrator and approved by the course's design team, so the package has both versions.
    ok(await call('POST', `/courses/${ids.course}/enrollments`, { email: REVIEWER, role: 'design_team' }), 201);
    ok(await call('POST', `/courses/${ids.course}/activities/${created.id}/submit`));
    ok(await call('POST', `/courses/${ids.course}/activities/${created.id}/review`, { decision: 'approve' }, reviewer));
    sourceRubric = created.content.rubric;
    source = ok<CoursePackage>(await call('GET', `/courses/${ids.course}/export`));
  });

  after(async () => {
    await app?.close();
    await database?.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('the export carries each level (key, title, description, points); criteria without levels keep the old shape', () => {
    for (const version of ['working', 'approved'] as const) {
      const rubric = rubricOfPackage(source, version);
      assert.deepEqual(rubric[0]!.levels, [
        { key: 'l1', title: 'Destacado', description: 'Supera lo esperado.', points: 6 },
        { key: 'l2', title: 'Logrado', description: null, points: 4 },
        { key: 'l3', title: 'En inicio', description: 'Falta desarrollo.', points: 1 },
      ]);
      assert.deepEqual(Object.keys(rubric[1]!), ['key', 'title', 'description', 'maxPoints'], 'no levels key on a points-only criterion');
    }
    assert.ok(!JSON.stringify(source).includes(sourceRubric[0]!.levels[0]!.id), 'no database ids in the package');
  });

  it('a JSON export imports with the same levels and new ids', async () => {
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', source));
    assert.equal(preview.valid, true, JSON.stringify(preview.errors));
    const rubric = await importedRubric(await importJson(source));
    assert.deepEqual(shape(rubric), EXPECTED);
    assert.notEqual(rubric[0]!.levels[0]!.id, sourceRubric[0]!.levels[0]!.id);
  });

  it('an archive export imports with the same levels', async () => {
    const archive = await call('GET', `/courses/${ids.course}/export/archive`);
    assert.equal(archive.statusCode, 200, archive.body);
    const fields = { programId: ids.program!, termId: ids.term!, code: `LVL-${++codes}`, assignmentDueAt: DUE, acknowledgeSkipped: 'true' };
    const { payload, contentType } = multipartBody([
      ...Object.entries(fields).map(([name, value]) => ({ name, value })),
      { name: 'file', filename: 'course.zip', contentType: 'application/zip', data: archive.rawPayload },
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/course-imports/archive',
      payload,
      cookies: { [COOKIE]: admin.token },
      headers: { 'content-type': contentType, 'x-csrf-token': admin.csrf, origin: ORIGIN },
    });
    const courseId = ok<{ course: { id: string } }>(res, 201).course.id;
    assert.deepEqual(shape(await importedRubric(courseId)), EXPECTED);
  });

  it('a package written before levels existed still imports (criteria without levels)', async () => {
    const older = resealed(source, (copy) => {
      for (const version of ['working', 'approved'] as const) for (const criterion of rubricOfPackage(copy, version)) delete criterion.levels;
    });
    assert.ok(!JSON.stringify(older).includes('"levels"'));
    const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', older));
    assert.deepEqual([preview.valid, preview.hashVerified], [true, true], JSON.stringify(preview.errors));
    assert.deepEqual(shape(await importedRubric(await importJson(older))), [['Contenido', 6, []], ['Formato', 2, []]]);
  });

  it('a package whose levels break the rules is refused in the preview, at the level', async () => {
    const bad = (change: (levels: NonNullable<PackageCriterion['levels']>) => void) =>
      resealed(source, (copy) => {
        for (const version of ['working', 'approved'] as const) change(rubricOfPackage(copy, version)[0]!.levels!);
      });
    const cases: Array<[string, CoursePackage, string]> = [
      ['ascending points', bad((levels) => void (levels[2]!.points = 5)), 'levels[2].points'],
      ['top level below the maximum', bad((levels) => void (levels[0]!.points = 5)), 'levels[0].points'],
      ['a single level', bad((levels) => void levels.splice(1)), 'levels'],
      ['a missing level key', bad((levels) => void delete (levels[1] as { key?: string }).key), 'levels[1].key'],
    ];
    for (const [why, pkg, path] of cases) {
      const preview = ok<ImportPreview>(await call('POST', '/course-imports/preview', pkg));
      assert.equal(preview.valid, false, why);
      assert.ok(preview.errors.some((e) => e.path.includes('rubric[0].') && e.path.endsWith(path)), `${why}: ${JSON.stringify(preview.errors)}`);
      const res = await call('POST', '/course-imports', { package: pkg, programId: ids.program, termId: ids.term, code: `LVL-${++codes}`, acknowledgeSkipped: true, assignmentDueAt: DUE });
      assert.equal(res.statusCode, 422, `${why}: ${res.body}`);
    }
    // Like any unknown field in a package, an unknown level field is listed and never imported.
    const unknown = ok<ImportPreview>(await call('POST', '/course-imports/preview', bad((levels) => void Object.assign(levels[1]!, { color: 'green' }))));
    assert.ok(unknown.unsupportedFields.some((field) => field.endsWith('rubric[0].levels[1].color')), JSON.stringify(unknown.unsupportedFields));
    assert.equal(unknown.valid, false);
  });
});
