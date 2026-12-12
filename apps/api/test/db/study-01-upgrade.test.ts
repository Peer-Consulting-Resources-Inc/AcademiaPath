/**
 * AP-STUDY-01 upgrade check: a database at 0047 holding a document activity and its document is upgraded with 0048,
 * which adds course_documents.structure (NULL for existing documents: nothing is re-extracted) and the study_packs
 * table. Existing rows do not change; the table's rules hold in SQL (one working and one approved revision per
 * activity, a failed build has no pack and a failure code, revisions cascade with their activity); running the
 * migrations, or the 0048 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0048_study_01_packs';

describe('AP-STUDY-01 upgrade from 0047 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  let before0048: unknown[] = [];
  const ids = {} as Record<'user' | 'activity' | 'other' | 'document' | 'otherDocument', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const documents = () => raw('SELECT id, activity_id, file_name, format, sha256, segments, character_count, created_at FROM course_documents ORDER BY file_name');
  const insertPack = (activity: string, document: string, revision: number, status: string, pack: object | null, failure: string | null) =>
    raw(
      `INSERT INTO study_packs (activity_id, document_id, revision, status, generator, generator_version, pack, failure_code, created_by_user_id)
       VALUES ($1, $2, $3, $4, 'rules-v1', '1.0.0', $5, $6, $7) RETURNING id`,
      [activity, document, revision, status, pack === null ? null : JSON.stringify(pack), failure, ids.user],
    );

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'STUDY-A', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    const section = (await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [course]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('study.a@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    const activity = async (title: string, position: number) =>
      (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', $2, $3, '{}') RETURNING id", [section, title, position]))[0]!.id;
    ids.activity = await activity('Manual', 0);
    ids.other = await activity('Guía', 1);
    const document = async (activityId: string, fileName: string) =>
      (
        await raw<{ id: string }>(
          `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id)
           VALUES ($1, gen_random_uuid(), $2, 'pdf', 100, repeat('a', 64), 'extracted', '[{"index":0,"kind":"page","label":"Page 1","text":"Texto"}]', 5, 'not_scanned', 'none', $3) RETURNING id`,
          [activityId, fileName, ids.user],
        )
      )[0]!.id;
    ids.document = await document(ids.activity, 'manual.pdf');
    ids.otherDocument = await document(ids.other, 'guia.pdf');
    assert.equal((await raw("SELECT 1 FROM information_schema.tables WHERE table_name = 'study_packs'")).length, 0, 'no table at 0047');
    before0048 = await documents();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds course_documents.structure (NULL for existing documents) and an empty study_packs table; nothing else changes', async () => {
    assert.deepEqual(await documents(), before0048);
    assert.deepEqual(await raw('SELECT structure FROM course_documents'), [{ structure: null }, { structure: null }]);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM study_packs'), [{ n: 0 }]);
  });

  it('enforces the revision rules in SQL', async () => {
    const pack = { schemaVersion: 1, modules: [] };
    await insertPack(ids.activity, ids.document, 1, 'approved', pack, null);
    await insertPack(ids.activity, ids.document, 2, 'draft', pack, null);
    // One working and one approved revision per activity; unique revision numbers.
    await assert.rejects(insertPack(ids.activity, ids.document, 3, 'failed', null, 'timeout'), /study_packs_one_working_idx/);
    await assert.rejects(insertPack(ids.activity, ids.document, 3, 'approved', pack, null), /study_packs_one_approved_idx/);
    await assert.rejects(insertPack(ids.activity, ids.document, 2, 'superseded', pack, null), /study_packs_activity_revision_unique/);
    // A failed build has no pack and a failure code; draft, submitted and approved revisions have a pack.
    // (Rows breaking both rules are refused by whichever check PostgreSQL evaluates first.)
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 1, 'failed', pack, 'timeout'), /study_packs_(pack|failure)_check/);
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 1, 'failed', null, null), /study_packs_failure_check/);
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 1, 'draft', null, null), /study_packs_(pack|failure)_check/);
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 1, 'failed', pack, null), /study_packs_pack_check/);
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 0, 'draft', pack, null), /study_packs_revision_check/);
    await assert.rejects(insertPack(ids.other, ids.otherDocument, 1, 'draft', pack, 'timeout'), /study_packs_failure_check/);
    // A superseded failed build keeps no pack.
    await insertPack(ids.other, ids.otherDocument, 1, 'superseded', null, 'timeout');
    await insertPack(ids.other, ids.otherDocument, 2, 'failed', null, 'no_text');
    // Revisions go with their activity.
    await raw('DELETE FROM activities WHERE id = $1', [ids.other]);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM study_packs WHERE activity_id = $1', [ids.other]), [{ n: 0 }]);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM study_packs'), [{ n: 2 }]);
  });

  it('running the migrations again, or the 0048 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('study_packs', 'course_documents') ORDER BY table_name, column_name"),
      constraints: await raw("SELECT conname FROM pg_constraint WHERE conrelid = 'study_packs'::regclass ORDER BY conname"),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'study_packs' ORDER BY indexname"),
      rows: await raw('SELECT id, revision, status FROM study_packs ORDER BY revision'),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 49);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
