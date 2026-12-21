/**
 * AP-STUDY-02 upgrade check: a database at 0048 holding a document activity with an approved study pack is upgraded
 * with 0049, which adds study_pack_progress and study_pack_notes. Existing rows do not change; the new tables' rules hold
 * in SQL (one progress row per reader and activity, one note per reader and section, note length 1–5,000, rows go with
 * their activity); running the migrations, or the 0049 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is
 * set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0049_study_02_reader';

describe('AP-STUDY-02 upgrade from 0048 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  let before0049: unknown[] = [];
  const ids = {} as Record<'user' | 'activity' | 'other', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const packs = () => raw('SELECT id, activity_id, revision, status, pack FROM study_packs ORDER BY revision');

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'STUDY-B', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    const section = (await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [course]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('study.b@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    const activity = async (title: string, position: number) =>
      (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', $2, $3, '{}') RETURNING id", [section, title, position]))[0]!.id;
    ids.activity = await activity('Manual', 0);
    ids.other = await activity('Guía', 1);
    const document = (
      await raw<{ id: string }>(
        `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id)
         VALUES ($1, gen_random_uuid(), 'manual.pdf', 'pdf', 100, repeat('a', 64), 'extracted', '[{"index":0,"kind":"page","label":"Page 1","text":"Texto"}]', 5, 'not_scanned', 'none', $2) RETURNING id`,
        [ids.activity, ids.user],
      )
    )[0]!.id;
    await raw(
      `INSERT INTO study_packs (activity_id, document_id, revision, status, generator, generator_version, pack, created_by_user_id)
       VALUES ($1, $2, 1, 'approved', 'rules-v1', '1.0.0', '{"schemaVersion":1,"modules":[]}', $3)`,
      [ids.activity, document, ids.user],
    );
    assert.equal((await raw("SELECT 1 FROM information_schema.tables WHERE table_name IN ('study_pack_progress', 'study_pack_notes')")).length, 0, 'no tables at 0048');
    before0049 = await packs();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds empty study_pack_progress and study_pack_notes tables; existing study packs do not change', async () => {
    assert.deepEqual(await packs(), before0049);
    assert.deepEqual(await raw('SELECT (SELECT count(*)::int FROM study_pack_progress) AS progress, (SELECT count(*)::int FROM study_pack_notes) AS notes'), [{ progress: 0, notes: 0 }]);
  });

  it('enforces the reader rules in SQL', async () => {
    const progress = (activity: string, read: string, last: string | null) =>
      raw('INSERT INTO study_pack_progress (user_id, activity_id, read_sections, last_section_id) VALUES ($1, $2, $3::jsonb, $4)', [ids.user, activity, read, last]);
    const note = (activity: string, section: string, body: string) => raw('INSERT INTO study_pack_notes (user_id, activity_id, section_id, body) VALUES ($1, $2, $3, $4)', [ids.user, activity, section, body]);
    await progress(ids.activity, '["m1s1"]', 'm1s1');
    await assert.rejects(progress(ids.activity, '[]', null), /study_pack_progress_pkey/);
    await assert.rejects(progress(ids.other, '{}', null), /study_pack_progress_read_sections_check/);
    await assert.rejects(progress(ids.other, JSON.stringify(Array.from({ length: 401 }, (_, n) => `m1s${n}`)), null), /study_pack_progress_read_sections_check/);
    await assert.rejects(progress(ids.other, '[]', 'x'.repeat(41)), /study_pack_progress_last_section_check/);
    await note(ids.activity, 'm1s1', 'Mine');
    await assert.rejects(note(ids.activity, 'm1s1', 'Again'), /study_pack_notes_pkey/);
    await assert.rejects(note(ids.activity, 'm1s2', ''), /study_pack_notes_body_check/);
    await assert.rejects(note(ids.activity, 'm1s2', 'x'.repeat(5001)), /study_pack_notes_body_check/);
    await assert.rejects(note(ids.activity, '', 'x'), /study_pack_notes_section_check/);
    await note(ids.other, 'm1s1', 'Other');
    await progress(ids.other, '[]', null);
    // Rows go with their activity; an account with reader data cannot be deleted (accounts are deactivated instead).
    await raw('DELETE FROM activities WHERE id = $1', [ids.other]);
    assert.deepEqual(await raw('SELECT (SELECT count(*)::int FROM study_pack_progress) AS progress, (SELECT count(*)::int FROM study_pack_notes) AS notes'), [{ progress: 1, notes: 1 }]);
    await assert.rejects(raw('DELETE FROM users WHERE id = $1', [ids.user]), /violates foreign key constraint/);
  });

  it('running the migrations again, or the 0049 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('study_pack_progress', 'study_pack_notes') ORDER BY table_name, column_name"),
      constraints: await raw("SELECT conname FROM pg_constraint WHERE conrelid IN ('study_pack_progress'::regclass, 'study_pack_notes'::regclass) ORDER BY conname"),
      indexes: await raw("SELECT indexname FROM pg_indexes WHERE tablename IN ('study_pack_progress', 'study_pack_notes') ORDER BY indexname"),
      rows: await raw('SELECT user_id, activity_id, section_id, body FROM study_pack_notes ORDER BY section_id'),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 56);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
