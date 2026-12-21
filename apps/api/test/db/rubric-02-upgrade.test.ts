/**
 * AP-RUBRIC-02 upgrade check: a database at 0041 holding a course with an assignment, a submission and criterion scores
 * is upgraded with 0042 (rubric_templates). Existing rows are untouched; the table enforces, directly in SQL, that
 * course_id is set exactly for course templates, the title, description and criteria limits, and that deleting the
 * course removes its templates; running the migrations again, or the 0042 SQL itself again, is safe. Skipped unless
 * TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0042_rubric_02_templates';
const CHECK = '23514';
const CRITERIA = JSON.stringify([{ id: randomUUID(), title: 'Contenido', description: null, maxPoints: 5 }]);

describe('AP-RUBRIC-02 upgrade from 0041 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'teacher' | 'student' | 'term' | 'course' | 'emptyCourse' | 'submission', string>;
  let before0042: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    // The columns of this migration's time (AP-STUDY-07A later adds study_main, false for existing rows).
    activities: (await raw('SELECT * FROM activities ORDER BY id')).map(({ study_main: _main, ...row }) => row),
    submissions: await raw('SELECT * FROM assignment_submissions ORDER BY id'),
    scores: await raw('SELECT * FROM assignment_criterion_scores ORDER BY id'),
  });
  const template = (scope: string, courseId: string | null, overrides: { title?: string; description?: string | null; criteria?: string } = {}) =>
    raw<{ id: string }>(
      'INSERT INTO rubric_templates (scope, course_id, title, description, criteria, created_by_user_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id',
      [scope, courseId, overrides.title ?? 'Plantilla', overrides.description === undefined ? null : overrides.description, overrides.criteria ?? CRITERIA, ids.teacher],
    );

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name) VALUES ('tpl.teacher@academiapath.example', 'Rosa', 'Mamani'), ('tpl.student@academiapath.example', 'Iván', 'Condori') RETURNING id, email",
    );
    ids.teacher = people.find((p) => p.email.startsWith('tpl.teacher'))!.id;
    ids.student = people.find((p) => p.email.startsWith('tpl.student'))!.id;
    ids.term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const courses = await raw<{ id: string; code: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'TPL-A', 'Curso', 'published'), ($1, 'TPL-E', 'Vacío', 'draft') RETURNING id, code", [ids.term]);
    ids.course = courses.find((c) => c.code === 'TPL-A')!.id;
    ids.emptyCourse = courses.find((c) => c.code === 'TPL-E')!.id;
    const [section] = await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]);
    const [activity] = await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'assignment', 'Ensayo', 0, '{}') RETURNING id", [section!.id]);
    const [enrollment] = await raw<{ id: string }>("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'student') RETURNING id", [ids.course, ids.student]);
    const criterion = randomUUID();
    ids.submission = (
      await raw<{ id: string }>(
        `INSERT INTO assignment_submissions (activity_id, course_id, enrollment_id, user_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late)
         VALUES ($1, $2, $3, $4, 'Mi ensayo', $5, 5, now() - interval '1 day', now() + interval '7 days', false) RETURNING id`,
        [activity!.id, ids.course, enrollment!.id, ids.student, JSON.stringify([{ id: criterion, title: 'Contenido', description: null, maxPoints: 5 }])],
      )
    )[0]!.id;
    await raw('INSERT INTO assignment_criterion_scores (submission_id, criterion_id, points, max_points) VALUES ($1, $2, 4, 5)', [ids.submission, criterion]);
    assert.equal((await raw("SELECT 1 FROM pg_tables WHERE tablename = 'rubric_templates'")).length, 0, 'no templates table at 0041');
    before0042 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0042 on top of existing data, which stays unchanged', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 56, 'migrations 0000–0055');
    assert.deepEqual(await snapshot(), before0042);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM rubric_templates'), [{ n: 0 }]);
  });

  it('course_id is set exactly for course templates, and the limits hold, in SQL', async () => {
    await template('course', ids.course);
    await template('shared', null);
    await assert.rejects(template('course', null), { code: CHECK }, 'a course template without a course');
    await assert.rejects(template('shared', ids.course), { code: CHECK }, 'a shared template with a course');
    await assert.rejects(template('global', null), { code: '22P02' }, 'an unknown scope');
    await assert.rejects(template('course', randomUUID()), { code: '23503' }, 'a course that does not exist');
    await assert.rejects(template('shared', null, { title: '' }), { code: CHECK });
    await assert.rejects(template('shared', null, { title: 'x'.repeat(201) }), { code: CHECK });
    await assert.rejects(template('shared', null, { description: '' }), { code: CHECK });
    await assert.rejects(template('shared', null, { description: 'x'.repeat(1001) }), { code: CHECK });
    await assert.rejects(template('shared', null, { criteria: '[]' }), { code: CHECK }, 'no criteria');
    await assert.rejects(template('shared', null, { criteria: '{}' }), { code: CHECK }, 'not a list');
    await assert.rejects(template('shared', null, { criteria: JSON.stringify(Array.from({ length: 21 }, () => JSON.parse(CRITERIA)[0])) }), { code: CHECK }, 'more than 20');
  });

  it('deleting a course removes its templates (and only its templates)', async () => {
    const [own] = await template('course', ids.emptyCourse);
    const shared = await raw<{ n: number }>("SELECT count(*)::int AS n FROM rubric_templates WHERE scope = 'shared'");
    await raw('DELETE FROM courses WHERE id = $1', [ids.emptyCourse]);
    assert.deepEqual(await raw('SELECT id FROM rubric_templates WHERE id = $1', [own!.id]), []);
    assert.deepEqual(await raw<{ n: number }>("SELECT count(*)::int AS n FROM rubric_templates WHERE scope = 'shared'"), shared);
    assert.equal((await raw<{ n: number }>("SELECT count(*)::int AS n FROM rubric_templates WHERE course_id = $1", [ids.course]))[0]!.n, 1);
  });

  it('running the migrations again, or the 0042 SQL itself again, changes nothing', async () => {
    const columns = () => raw("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'rubric_templates' ORDER BY column_name");
    const constraints = () => raw("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'rubric_templates'::regclass ORDER BY conname");
    const indexes = () => raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'rubric_templates' ORDER BY indexname");
    const scopes = () => raw("SELECT unnest(enum_range(NULL::rubric_template_scope))::text AS v");
    const shape = { columns: await columns(), constraints: await constraints(), indexes: await indexes(), scopes: await scopes() };
    const rows = await raw('SELECT * FROM rubric_templates ORDER BY id');
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 56);
    const statements = (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint');
    for (const statement of statements) await raw(statement);
    assert.deepEqual({ columns: await columns(), constraints: await constraints(), indexes: await indexes(), scopes: await scopes() }, shape);
    assert.deepEqual(await raw('SELECT * FROM rubric_templates ORDER BY id'), rows);
    assert.deepEqual(await snapshot(), before0042);
  });
});
