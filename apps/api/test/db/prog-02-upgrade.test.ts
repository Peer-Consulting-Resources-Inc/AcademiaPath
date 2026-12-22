/**
 * AP-PROG-02 upgrade check: a database at 0057 with a course is upgraded with 0058. It only adds one empty table (the
 * exam facts a course team can set); the course is unchanged. The database refuses impossible values, and running the
 * migrations, or the 0058 SQL itself, again is safe and keeps the facts. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0058_prog_02_exam_facts';

describe('AP-PROG-02 upgrade from 0057 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = { user: randomUUID(), course: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const insert = 'INSERT INTO course_exam_facts (course_id, question_count, time_limit_minutes, pass_percent, answers_per_question, updated_by_user_id) VALUES ($1, $2, $3, $4, $5, $6)';
  let courses: unknown[];

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'teacher@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $2, 'UPG-058', 'Curso de prueba', 'published')", [ids.course, term!.id]);
    courses = await raw('SELECT * FROM courses');
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds one empty table and changes nothing else', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 59);
    assert.deepEqual(await raw('SELECT * FROM courses'), courses);
    assert.deepEqual(await raw('SELECT * FROM course_exam_facts'), []);
  });

  it('refuses impossible values and a second row for a course', async () => {
    for (const bad of [[0, 60, 70, 4], [40, 0, 70, 4], [40, 60, 101, 4], [40, 60, 70, 1]]) await assert.rejects(raw(insert, [ids.course, ...bad, ids.user]), { code: '23514' }, String(bad));
    await raw(insert, [ids.course, 40, 60, 70, 4, ids.user]);
    await assert.rejects(raw(insert, [ids.course, 50, 60, 70, 4, ids.user]), { code: '23505' });
  });

  it('running the migrations or the 0058 SQL again keeps the facts; deleting the course removes them', async () => {
    const facts = await raw('SELECT * FROM course_exam_facts');
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await raw('SELECT * FROM course_exam_facts'), facts);
    await raw('DELETE FROM courses WHERE id = $1', [ids.course]);
    assert.deepEqual(await raw('SELECT * FROM course_exam_facts'), []);
  });
});
