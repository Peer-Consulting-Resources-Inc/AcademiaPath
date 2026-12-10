/**
 * AP-TUTOR-02 upgrade check: a database at 0045 holding an approved document (three pages, one of them empty) and a
 * document that was never approved is upgraded with 0046 (document_search_pages). The backfill indexes the approved
 * document's non-empty pages only, with an accent-folded search vector; existing rows are untouched; from then on
 * approving another version of a document re-indexes it; and running the migrations, or the 0046 SQL itself, again is
 * safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0046_tutor_02_document_pages';
const segments = (texts: string[]) => JSON.stringify(texts.map((text, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text })));

describe('AP-TUTOR-02 upgrade from 0045 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'user' | 'course' | 'section' | 'approved' | 'draft' | 'approvedDoc' | 'draftDoc', string>;
  let before0046: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = () => raw('SELECT id, config, approved_config, review_status FROM activities ORDER BY id');
  const pages = () => raw<{ activity_id: string; document_id: string; segment_index: number; label: string; text: string }>('SELECT activity_id, document_id, segment_index, label, text FROM document_search_pages ORDER BY activity_id, segment_index');
  const insertDocument = async (activityId: string, texts: string[]) =>
    (
      await raw<{ id: string }>(
        `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id)
         VALUES ($1, gen_random_uuid(), 'manual.pdf', 'pdf', 1024, repeat('a', 64), 'extracted', $2::jsonb, 100, 'clean', 'test', $3) RETURNING id`,
        [activityId, segments(texts), ids.user],
      )
    )[0]!.id;
  const config = (documentId: string) => JSON.stringify({ documentId, summaryId: '00000000-0000-4000-8000-000000000001', summaryRevision: 1, fileName: 'manual.pdf', format: 'pdf' });

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('tutor.up@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    ids.course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'TUT-A', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    ids.section = (await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]))[0]!.id;
    const activity = async (title: string, position: number) =>
      (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', $2, $3, '{}'::jsonb) RETURNING id", [ids.section, title, position]))[0]!.id;
    ids.approved = await activity('Manual aprobado', 0);
    ids.draft = await activity('Borrador', 1);
    ids.approvedDoc = await insertDocument(ids.approved, ['La gestión de incidentes restaura el servicio.', '   ', 'The escalation matrix assigns a severity.']);
    ids.draftDoc = await insertDocument(ids.draft, ['Draft text that students must never read.']);
    await raw(
      `UPDATE activities SET config = $2::jsonb, approved_config = $2::jsonb, approved_title = title, approved_at = now(), review_status = 'approved', submitted_at = now(), reviewed_at = now() WHERE id = $1`,
      [ids.approved, config(ids.approvedDoc)],
    );
    await raw('UPDATE activities SET config = $2::jsonb WHERE id = $1', [ids.draft, config(ids.draftDoc)]);
    assert.equal((await raw("SELECT 1 FROM pg_tables WHERE tablename = 'document_search_pages'")).length, 0, 'no search table at 0045');
    before0046 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('backfills the approved document’s non-empty pages only, with an accent-folded search vector; existing rows are untouched', async () => {
    assert.deepEqual(
      (await pages()).map((row) => [row.activity_id, row.document_id, row.segment_index, row.label]),
      [
        [ids.approved, ids.approvedDoc, 0, 'Page 1'],
        [ids.approved, ids.approvedDoc, 2, 'Page 3'],
      ],
    );
    const [hit] = await raw<{ segment_index: number }>("SELECT segment_index FROM document_search_pages WHERE search @@ to_tsquery('simple', 'gestion:* & incidentes:*')");
    assert.equal(hit?.segment_index, 0, 'accent-folded: "gestión" is found as "gestion"');
    assert.deepEqual(await snapshot(), before0046);
    const indexes = await raw<{ indexname: string; indexdef: string }>("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'document_search_pages' ORDER BY indexname");
    assert.ok(indexes.some((index) => /USING gin \(search\)/.test(index.indexdef)), JSON.stringify(indexes));
  });

  it('approving another version of a document re-indexes it; removing the activity removes its pages', async () => {
    const v2 = await insertDocument(ids.approved, ['Version two only talks about the continuity ledger.']);
    await raw("UPDATE activities SET approved_config = jsonb_set(approved_config, '{documentId}', to_jsonb($2::text)) WHERE id = $1", [ids.approved, v2]);
    assert.deepEqual((await pages()).map((row) => [row.document_id, row.text]), [[v2, 'Version two only talks about the continuity ledger.']]);
    // Approving the draft indexes it.
    await raw("UPDATE activities SET approved_config = config, approved_title = title, approved_at = now(), review_status = 'approved', submitted_at = now(), reviewed_at = now() WHERE id = $1", [ids.draft]);
    assert.deepEqual((await pages()).map((row) => row.document_id).sort(), [v2, ids.draftDoc].sort());
    await raw('DELETE FROM activities WHERE id = $1', [ids.draft]);
    assert.deepEqual((await pages()).map((row) => row.document_id), [v2]);
  });

  it('running the migrations again, or the 0046 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT column_name, data_type, is_nullable, is_generated FROM information_schema.columns WHERE table_name = 'document_search_pages' ORDER BY column_name"),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'document_search_pages' ORDER BY indexname"),
      triggers: await raw("SELECT tgname FROM pg_trigger WHERE tgrelid = 'activities'::regclass AND NOT tgisinternal ORDER BY tgname"),
    });
    const before = { shape: await shape(), pages: await pages() };
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 47);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual({ shape: await shape(), pages: await pages() }, before);
  });
});
