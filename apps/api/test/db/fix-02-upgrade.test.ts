/**
 * AP-FIX-02 upgrade check: a database at 0046 holding enrollments (active and inactive, enrolled on different days) is
 * upgraded with 0047, which adds enrollments.activated_at (when the enrollment last became active): every existing row
 * gets its created_at (no earlier reactivation is reconstructed), new rows get now(), and the column is NOT NULL.
 * Nothing else changes, and running the migrations, or the 0047 SQL itself, again is safe. Skipped unless
 * TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0047_fix_02_enrollment_activated_at';

describe('AP-FIX-02 upgrade from 0046 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  let before0047: unknown[] = [];
  const ids = {} as Record<'course' | 'a' | 'b', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const rows = () => raw('SELECT id, course_id, user_id, role, status, created_at, updated_at FROM enrollments ORDER BY created_at');

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    ids.course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'FIX-A', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    const user = async (email: string) => (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ($1, 'Ana', 'Quispe') RETURNING id", [email]))[0]!.id;
    ids.a = await user('fix.a@academiapath.example');
    ids.b = await user('fix.b@academiapath.example');
    await raw(
      `INSERT INTO enrollments (course_id, user_id, role, status, created_at) VALUES
       ($1, $2, 'student', 'active', '2026-03-01T10:00:00Z'), ($1, $3, 'student', 'inactive', '2026-04-02T11:30:00Z')`,
      [ids.course, ids.a, ids.b],
    );
    assert.equal((await raw("SELECT 1 FROM information_schema.columns WHERE table_name = 'enrollments' AND column_name = 'activated_at'")).length, 0, 'no column at 0046');
    before0047 = await rows();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('backfills activated_at from created_at; the column is NOT NULL with now() for new rows; nothing else changes', async () => {
    const backfilled = await raw<{ created_at: string; activated_at: string }>('SELECT created_at, activated_at FROM enrollments ORDER BY created_at');
    assert.deepEqual(
      backfilled.map((row) => new Date(row.activated_at).toISOString()),
      backfilled.map((row) => new Date(row.created_at).toISOString()),
    );
    assert.deepEqual(await rows(), before0047);
    const [column] = await raw<{ is_nullable: string; column_default: string }>("SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'enrollments' AND column_name = 'activated_at'");
    assert.deepEqual([column!.is_nullable, column!.column_default], ['NO', 'now()']);
    const c = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('fix.c@academiapath.example', 'Luis', 'Huamán') RETURNING id"))[0]!.id;
    const [fresh] = await raw<{ recent: boolean }>("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'student') RETURNING activated_at > now() - interval '1 minute' AS recent", [ids.course, c]);
    assert.equal(fresh!.recent, true);
  });

  it('running the migrations again, or the 0047 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'enrollments' ORDER BY column_name"),
      rows: await raw('SELECT id, created_at, activated_at FROM enrollments ORDER BY id'),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 48);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
