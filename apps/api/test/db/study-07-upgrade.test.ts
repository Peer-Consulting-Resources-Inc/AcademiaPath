/**
 * AP-STUDY-07A upgrade check: a database at 0050 holding sections with several documents (with an approved pack, a
 * draft, a failed build, no pack, no extracted text) and a section without documents is upgraded with 0051, which adds
 * activities.study_main and gives every section that has documents a main study document: the one with an approved
 * pack, else one with any pack, else the most recently uploaded one with extracted text (else the most recent one).
 * Nothing else changes; at most one main document per section and only `file` activities hold, in SQL; running the
 * migrations, or the 0051 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0051_study_07_main_document';

describe('AP-STUDY-07A upgrade from 0050 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids: Record<string, string> = {};
  const before0051: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    activities: await raw('SELECT id, section_id, type, title, position, is_visible, config, review_status, approved_config, updated_at FROM activities ORDER BY id'),
    documents: await raw('SELECT id, activity_id, file_name, character_count, created_at FROM course_documents ORDER BY id'),
    packs: await raw('SELECT id, activity_id, revision, status, generator_version, updated_at FROM study_packs ORDER BY id'),
    sections: await raw('SELECT id, title, position, updated_at FROM sections ORDER BY id'),
  });
  const mains = async () =>
    Object.fromEntries((await raw<{ title: string; main: string | null }>(`SELECT s.title, (SELECT a.title FROM activities a WHERE a.section_id = s.id AND a.study_main) AS main FROM sections s ORDER BY s.position`)).map((row) => [row.title, row.main]));

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'STUDY-7', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('study.seven@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    const section = async (title: string, position: number) => (await raw<{ id: string }>('INSERT INTO sections (course_id, title, position) VALUES ($1, $2, $3) RETURNING id', [course, title, position]))[0]!.id;
    let position = 0;
    /** A file activity with one document uploaded at `uploadedAt`, with or without extracted text. */
    const document = async (sectionId: string, title: string, uploadedAt: string, characters = 120) => {
      const activity = (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', $2, $3, '{}') RETURNING id", [sectionId, title, position++]))[0]!.id;
      const doc = (
        await raw<{ id: string }>(
          `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id, created_at)
           VALUES ($1, gen_random_uuid(), $2, 'pdf', 100, repeat('a', 64), $3, $4, $5, 'not_scanned', 'none', $6, $7) RETURNING id`,
          [activity, `${title}.pdf`, characters ? 'extracted' : 'no_text', characters ? '[{"index":0,"kind":"page","label":"Page 1","text":"Texto"}]' : '[]', characters, ids.user, uploadedAt],
        )
      )[0]!.id;
      ids[title] = activity;
      return { activity, doc };
    };
    const pack = async (target: { activity: string; doc: string }, status: string, revision = 1) =>
      raw(
        `INSERT INTO study_packs (activity_id, document_id, revision, status, generator, generator_version, pack, failure_code, failure_message, created_by_user_id)
         VALUES ($1, $2, $3, $4, 'rules-v1', '1.0.0', $5, $6, $7, $8)`,
        [target.activity, target.doc, revision, status, status === 'failed' ? null : '{"schemaVersion":1,"modules":[]}', status === 'failed' ? 'no_text' : null, status === 'failed' ? 'No text.' : null, ids.user],
      );
    // Unit 1: an approved pack wins over a newer draft and the newest document.
    const unit1 = await section('Unit 1', 0);
    await pack(await document(unit1, 'U1 approved', '2026-03-01T10:00:00Z'), 'approved');
    await pack(await document(unit1, 'U1 draft', '2026-03-05T10:00:00Z'), 'draft');
    await document(unit1, 'U1 newest', '2026-03-09T10:00:00Z');
    // Unit 2: no approved pack; a pack of any status (here a draft) wins; a failed build is no pack.
    const unit2 = await section('Unit 2', 1);
    await pack(await document(unit2, 'U2 draft', '2026-03-01T10:00:00Z'), 'draft');
    await pack(await document(unit2, 'U2 failed', '2026-03-07T10:00:00Z'), 'failed');
    await document(unit2, 'U2 newest', '2026-03-09T10:00:00Z');
    // Unit 3: no packs: the most recently uploaded document with extracted text.
    const unit3 = await section('Unit 3', 2);
    await document(unit3, 'U3 older', '2026-03-01T10:00:00Z');
    await document(unit3, 'U3 text', '2026-03-05T10:00:00Z');
    await document(unit3, 'U3 scan', '2026-03-09T10:00:00Z', 0);
    // Unit 4: only a document without text: it is still the section's main document.
    const unit4 = await section('Unit 4', 3);
    await document(unit4, 'U4 scan', '2026-03-01T10:00:00Z', 0);
    // Unit 5: no documents (a page only): no main document.
    const unit5 = await section('Unit 5', 4);
    ids.page = (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'page', 'Welcome', 0, '{}') RETURNING id", [unit5]))[0]!.id;
    assert.equal((await raw("SELECT 1 FROM information_schema.columns WHERE table_name = 'activities' AND column_name = 'study_main'")).length, 0, 'no column at 0050');
    Object.assign(before0051, await snapshot());
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('gives every section with documents one main study document by the backfill rule; nothing else changes', async () => {
    assert.deepEqual(await mains(), { 'Unit 1': 'U1 approved', 'Unit 2': 'U2 draft', 'Unit 3': 'U3 text', 'Unit 4': 'U4 scan', 'Unit 5': null });
    assert.deepEqual(await snapshot(), before0051, 'activities (other columns), documents, packs and sections are unchanged');
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM activities WHERE study_main'))[0]!.n, 4);
    const [column] = await raw<{ is_nullable: string; column_default: string }>("SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'activities' AND column_name = 'study_main'");
    assert.deepEqual([column!.is_nullable, column!.column_default], ['NO', 'false']);
  });

  it('at most one main document per section, and only documents, in SQL', async () => {
    await assert.rejects(raw('UPDATE activities SET study_main = true WHERE id = $1', [ids['U1 draft']]), /activities_one_study_main_idx/);
    await assert.rejects(raw('UPDATE activities SET study_main = true WHERE id = $1', [ids.page]), /activities_study_main_type_check/);
    // Switching is unsetting first, then setting.
    await raw('UPDATE activities SET study_main = false WHERE id = $1', [ids['U1 approved']]);
    await raw('UPDATE activities SET study_main = true WHERE id = $1', [ids['U1 draft']]);
    assert.equal((await mains())['Unit 1'], 'U1 draft');
  });

  it('running the migrations again, or the 0051 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'activities' ORDER BY column_name"),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'activities' ORDER BY indexname"),
      mains: await mains(),
      data: await snapshot(),
    });
    const current = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 52);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), current);
  });
});
