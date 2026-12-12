/**
 * AP-AUDIT-01 upgrade check: a database at 0044 holding audit rows (including an old grading row with feedback text) is
 * upgraded with 0045, which only adds two indexes to audit_log: (action, created_at, id) for action filters, and a
 * partial expression index on the row's course id (after.courseId, else before.courseId) for course filters. Existing
 * rows are not rewritten, the table stays append-only, and running the migrations, or the 0045 SQL itself, again is
 * safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0045_audit_01_viewer';

describe('AP-AUDIT-01 upgrade from 0044 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  let rowsBefore: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const rows = () => raw('SELECT * FROM audit_log ORDER BY created_at, id');
  const indexes = () => raw<{ indexname: string; indexdef: string }>("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'audit_log' ORDER BY indexname");

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const [admin] = await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name, system_role) VALUES ('audit.admin@academiapath.example', 'Ana', 'Quispe', 'administrator') RETURNING id");
    await raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata, ip_address, created_at) VALUES
       ($1, 'assignment.graded', 'assignment_submission', gen_random_uuid(), '{"before":null,"after":{"points":7,"feedback":"Texto antiguo"}}', '198.51.100.1', now() - interval '3 days'),
       ($1, 'enrollment.created', 'enrollment', gen_random_uuid(), '{"before":null,"after":{"courseId":"7f6d4a52-6a3b-4e55-9a0e-0c2b8f1d2e3f","role":"student"}}', NULL, now() - interval '2 days'),
       ($1, 'enrollment.deleted', 'enrollment', gen_random_uuid(), '{"before":{"courseId":"7f6d4a52-6a3b-4e55-9a0e-0c2b8f1d2e3f"},"after":null}', NULL, now() - interval '1 day'),
       ($1, 'auth.login', 'user', $1, '{"sessionId":"00000000-0000-4000-8000-000000000001"}', '198.51.100.2', now())`,
      [admin!.id],
    );
    assert.deepEqual((await indexes()).map((index) => index.indexname), ['audit_log_actor_user_id_idx', 'audit_log_created_at_idx', 'audit_log_entity_idx', 'audit_log_pkey']);
    rowsBefore = await rows();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds the action and course indexes; every existing row stays exactly as it was', async () => {
    const after0045 = await indexes();
    assert.deepEqual(after0045.map((index) => index.indexname), ['audit_log_action_created_at_idx', 'audit_log_actor_user_id_idx', 'audit_log_course_idx', 'audit_log_created_at_idx', 'audit_log_entity_idx', 'audit_log_pkey']);
    assert.match(after0045.find((index) => index.indexname === 'audit_log_action_created_at_idx')!.indexdef, /USING btree \(action, created_at, id\)$/);
    const course = after0045.find((index) => index.indexname === 'audit_log_course_idx')!.indexdef;
    assert.match(course, /COALESCE\(\(\(metadata -> 'after'::text\) ->> 'courseId'::text\), \(\(metadata -> 'before'::text\) ->> 'courseId'::text\)\)/);
    assert.match(course, /WHERE \(COALESCE\(/);
    assert.deepEqual(await rows(), rowsBefore);
    // The course index holds the two enrollment rows (after, then before); the others have no course id.
    const counted = await raw<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_log WHERE COALESCE(metadata->'after'->>'courseId', metadata->'before'->>'courseId') = '7f6d4a52-6a3b-4e55-9a0e-0c2b8f1d2e3f'",
    );
    assert.equal(counted[0]!.n, 2);
  });

  it('audit_log stays append-only', async () => {
    await assert.rejects(raw("UPDATE audit_log SET metadata = '{}'"), /append-only/);
    await assert.rejects(raw('DELETE FROM audit_log'), /append-only/);
    await assert.rejects(raw('TRUNCATE audit_log'), /append-only/);
  });

  it('running the migrations again, or the 0045 SQL itself again, changes nothing', async () => {
    const before = { indexes: await indexes(), rows: await rows() };
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 49);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual({ indexes: await indexes(), rows: await rows() }, before);
  });
});
