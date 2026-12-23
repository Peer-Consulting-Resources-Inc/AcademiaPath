/**
 * AP-P1-CLOSE upgrade check: a database at 0038 holding a graded assignment submission, a resource folder and course
 * notifications is upgraded with 0039 (three foreign-key indexes and the shared auth rate-limit counters). Existing
 * rows are untouched, the planner can use each new index, the new table accepts only hashed keys, and running the
 * migrations again, or the 0039 SQL itself again, is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0039_p1_closeout';
const NEW_INDEXES = {
  grades_submission_id_idx: { table: 'grades', column: 'submission_id' },
  resource_folders_course_id_idx: { table: 'resource_folders', column: 'course_id' },
  notifications_course_id_idx: { table: 'notifications', column: 'course_id' },
  auth_rate_limits_expires_at_idx: { table: 'auth_rate_limits', column: 'expires_at' },
} as const;

describe('AP-P1-CLOSE upgrade from 0038 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'teacher' | 'student' | 'course' | 'section' | 'submission' | 'grade', string>;
  let before0039: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    // 0059 (AP-SCORM-02) added an empty column to grades.
    grades: (await raw('SELECT * FROM grades ORDER BY id')).map(({ scorm_attempt_id: _attempt, ...row }) => row),
    submissions: await raw('SELECT * FROM assignment_submissions ORDER BY id'),
    folders: await raw('SELECT * FROM resource_folders ORDER BY id'),
    notifications: await raw('SELECT * FROM notifications ORDER BY id'),
  });
  const indexes = () =>
    raw<{ name: string; table: string; definition: string }>(
      `SELECT indexname AS name, tablename AS "table", indexdef AS definition FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = ANY($1) ORDER BY indexname`,
      [Object.keys(NEW_INDEXES)],
    );

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name) VALUES ('p1.teacher@academiapath.example', 'Rosa', 'Mamani'), ('p1.student@academiapath.example', 'Iván', 'Condori') RETURNING id, email",
    );
    ids.teacher = people.find((p) => p.email.startsWith('p1.teacher'))!.id;
    ids.student = people.find((p) => p.email.startsWith('p1.student'))!.id;
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2026-2', '2026-II', '2026-08-17', '2026-12-11', 2026) RETURNING id");
    const [course] = await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'P1-A', 'Curso', 'published') RETURNING id", [term!.id]);
    ids.course = course!.id;
    const [section] = await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]);
    ids.section = section!.id;
    const [activity] = await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'assignment', 'Ensayo', 0, '{}') RETURNING id", [ids.section]);
    const enrolled = await raw<{ id: string; user_id: string }>(
      "INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'instructor'), ($1, $3, 'student') RETURNING id, user_id",
      [ids.course, ids.teacher, ids.student],
    );
    const studentEnrollment = enrolled.find((e) => e.user_id === ids.student)!.id;
    const [submission] = await raw<{ id: string }>(
      `INSERT INTO assignment_submissions (activity_id, course_id, enrollment_id, user_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late)
       VALUES ($1, $2, $3, $4, 'Mi ensayo', '[{"id":"c1","title":"Contenido","maxPoints":20}]', 20, now() - interval '1 day', now() + interval '7 days', false) RETURNING id`,
      [activity!.id, ids.course, studentEnrollment, ids.student],
    );
    ids.submission = submission!.id;
    const [grade] = await raw<{ id: string }>(
      `INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, submission_id, points, max_points, graded_by_user_id, graded_at)
       VALUES ($1, $2, $3, $4, 'assignment', $5, 17, 20, $6, now()) RETURNING id`,
      [ids.course, activity!.id, ids.student, studentEnrollment, ids.submission, ids.teacher],
    );
    ids.grade = grade!.id;
    await raw("INSERT INTO resource_folders (course_id, section_id, title, position) VALUES ($1, $2, 'Lecturas', 0)", [ids.course, ids.section]);
    await raw(
      `INSERT INTO notifications (user_id, type, course_id, entity_id, dedupe_key, data) VALUES
       ($1, 'announcement', $2, gen_random_uuid(), 'announcement:p1', '{"title":"Bienvenida","courseCode":"P1-A"}'),
       ($1, 'direct_message', NULL, gen_random_uuid(), 'conversation:p1', '{"senderName":"Docente"}')`,
      [ids.student, ids.course],
    );
    assert.deepEqual(await indexes(), [], 'none of the new indexes exists at 0038');
    before0039 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0039 on top of existing data, which stays unchanged', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60, 'migrations 0000–0059');
    assert.deepEqual(await snapshot(), before0039);
  });

  it('adds a btree index on grades.submission_id, resource_folders.course_id, notifications.course_id and auth_rate_limits.expires_at', async () => {
    const found = await indexes();
    assert.deepEqual(found.map((i) => i.name), Object.keys(NEW_INDEXES).sort());
    for (const index of found) {
      const expected = NEW_INDEXES[index.name as keyof typeof NEW_INDEXES];
      assert.equal(index.table, expected.table);
      assert.match(index.definition, new RegExp(`USING btree \\(${expected.column}\\)$`), index.definition);
    }
  });

  it('the planner can use each new index for the lookups it exists for', async () => {
    const lookups: Array<[keyof typeof NEW_INDEXES, string, unknown[]]> = [
      ['grades_submission_id_idx', 'SELECT id FROM grades WHERE submission_id = $1', [ids.submission]],
      ['resource_folders_course_id_idx', 'SELECT id FROM resource_folders WHERE course_id = $1', [ids.course]],
      ['notifications_course_id_idx', 'SELECT id FROM notifications WHERE course_id = $1', [ids.course]],
      ['auth_rate_limits_expires_at_idx', 'SELECT key FROM auth_rate_limits WHERE expires_at <= $1', [new Date()]],
    ];
    const client = await database.pool.connect();
    try {
      // The tables hold a handful of rows, where a sequential scan is always cheapest; disabling it (for this
      // transaction only) shows whether an index exists that can answer the query.
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      for (const [name, query, params] of lookups) {
        const plan = JSON.stringify((await client.query(`EXPLAIN (FORMAT JSON) ${query}`, params)).rows[0]);
        assert.ok(plan.includes(`"Index Name":"${name}"`), `${name} is used by: ${query}\n${plan}`);
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('stores only well-formed hashed keys with a positive count', async () => {
    const key = 'a'.repeat(64);
    await raw("INSERT INTO auth_rate_limits (key, hits, expires_at) VALUES ($1, 1, now() + interval '15 minutes')", [key]);
    await assert.rejects(raw("INSERT INTO auth_rate_limits (key, hits, expires_at) VALUES ($1, 1, now())", [key]), { code: '23505' });
    await assert.rejects(raw("INSERT INTO auth_rate_limits (key, hits, expires_at) VALUES ('login:127.0.0.1:ana@academiapath.example', 1, now())"), { code: '23514' });
    await assert.rejects(raw("INSERT INTO auth_rate_limits (key, hits, expires_at) VALUES ($1, 0, now())", ['b'.repeat(64)]), { code: '23514' });
    await assert.rejects(raw("INSERT INTO auth_rate_limits (key, hits) VALUES ($1, 1)", ['c'.repeat(64)]), { code: '23502' });
    await raw('DELETE FROM auth_rate_limits');
  });

  it('running the migrations again, or the 0039 SQL itself again, changes nothing', async () => {
    const definitions = await indexes();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60);
    const statements = (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint');
    for (const statement of statements) await raw(statement);
    assert.deepEqual(await indexes(), definitions);
    assert.deepEqual(await snapshot(), before0039);
  });
});
