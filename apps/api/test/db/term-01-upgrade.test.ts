/**
 * AP-TERM-01 upgrade check: a database at 0051 holding storage journal entries is upgraded with 0052, which adds the
 * content copy tables (course_copies, course_copy_items) and lets the journal record `course_copy` files. Existing rows
 * do not change and other operations are still refused; at most one unfinished copy per course holds in SQL; running the
 * migrations, or the 0052 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0052_term_01_course_copy';

describe('AP-TERM-01 upgrade from 0051 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids: Record<string, string> = {};
  let intentsBefore: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const intents = () => raw('SELECT storage_key, operation, operation_id, lease_expires_at FROM document_storage_intents ORDER BY storage_key');
  const tables = async () => (await raw<{ name: string }>("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'course_cop%' ORDER BY 1")).map((row) => row.name);

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    for (const code of ['TERM-A', 'TERM-B']) ids[code] = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, $2, 'Curso', 'draft') RETURNING id", [term, code]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('term.one@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    await raw(
      `INSERT INTO document_storage_intents (storage_key, operation, operation_id, lease_expires_at) VALUES
       (gen_random_uuid(), 'archive_import', gen_random_uuid(), now() + interval '1 hour'), (gen_random_uuid(), 'document_upload', gen_random_uuid(), now() + interval '1 hour')`,
    );
    await assert.rejects(raw("INSERT INTO document_storage_intents (storage_key, operation, operation_id, lease_expires_at) VALUES (gen_random_uuid(), 'course_copy', gen_random_uuid(), now())"), /document_storage_intents_operation_check/);
    assert.deepEqual(await tables(), [], 'no copy tables at 0051');
    intentsBefore = await intents();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds the copy tables; the journal accepts course_copy and keeps its rows; one unfinished copy per course', async () => {
    assert.deepEqual(await tables(), ['course_copies', 'course_copy_items']);
    assert.deepEqual(await intents(), intentsBefore);
    await raw("INSERT INTO document_storage_intents (storage_key, operation, operation_id, lease_expires_at) VALUES (gen_random_uuid(), 'course_copy', gen_random_uuid(), now())");
    await assert.rejects(raw("INSERT INTO document_storage_intents (storage_key, operation, operation_id, lease_expires_at) VALUES (gen_random_uuid(), 'other', gen_random_uuid(), now())"), /document_storage_intents_operation_check/);
    const copy = (sourceId: string, targetId: string) =>
      raw<{ id: string }>(
        `INSERT INTO course_copies (target_course_id, source_course_id, requested_by_user_id, append, include_announcements, include_calendar_events, shift_days, plan, counts)
         VALUES ($1, $2, $3, false, false, false, 0, '[{"kind":"structure"},{"kind":"finish"}]', '{}') RETURNING id`,
        [targetId, sourceId, ids.user],
      );
    const [first] = await copy(ids['TERM-A']!, ids['TERM-B']!);
    await assert.rejects(copy(ids['TERM-A']!, ids['TERM-B']!), /course_copies_one_running_idx/);
    await assert.rejects(copy(ids['TERM-A']!, ids['TERM-A']!), /course_copies_distinct_check/);
    await assert.rejects(raw("UPDATE course_copies SET status = 'completed' WHERE id = $1", [first!.id]), /course_copies_completed_check/);
    await assert.rejects(raw('UPDATE course_copies SET next_step = 3 WHERE id = $1', [first!.id]), /course_copies_next_step_check/);
    await raw("UPDATE course_copies SET status = 'completed', completed_at = now(), next_step = 2 WHERE id = $1", [first!.id]);
    await copy(ids['TERM-A']!, ids['TERM-B']!);
    await raw("INSERT INTO course_copy_items (copy_id, kind, source_id, target_id) VALUES ($1, 'activity', gen_random_uuid(), gen_random_uuid())", [first!.id]);
    await assert.rejects(raw("INSERT INTO course_copy_items (copy_id, kind, source_id, target_id) VALUES ($1, 'enrollment', gen_random_uuid(), gen_random_uuid())", [first!.id]), /course_copy_items_kind_check/);
  });

  it('running the migrations again, or the 0052 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('course_copies', 'course_copy_items', 'document_storage_intents') ORDER BY 1, 2"),
      constraints: await raw("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid IN ('course_copies'::regclass, 'course_copy_items'::regclass, 'document_storage_intents'::regclass) ORDER BY 1"),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('course_copies', 'course_copy_items') ORDER BY 1"),
      rows: await raw('SELECT id, status FROM course_copies ORDER BY id'),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
