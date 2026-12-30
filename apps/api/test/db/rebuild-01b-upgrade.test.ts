/**
 * AP-REBUILD-01B upgrade check: a database at 0062 with an approved document and a draft one is upgraded with 0063. It
 * only adds the tables of the PDF reader: stored rows and the search index stay as they are, documents without a reading
 * are indexed as before, a finished reading replaces the indexed text of an approved document (never of a draft), and
 * running the migrations, or the 0063 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0063_rebuild_01b_extractions';
const segments = (texts: string[]) => JSON.stringify(texts.map((text, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text })));

describe('AP-REBUILD-01B upgrade from 0062 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'user' | 'section' | 'approved' | 'draft' | 'approvedDoc' | 'draftDoc', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const stored = async () => ({
    activities: await raw('SELECT * FROM activities ORDER BY id'),
    documents: await raw('SELECT * FROM course_documents ORDER BY id'),
    pages: await raw('SELECT * FROM document_search_pages ORDER BY activity_id, segment_index'),
  });
  const pages = async () => (await raw<{ document_id: string; segment_index: number; text: string }>('SELECT document_id, segment_index, text FROM document_search_pages ORDER BY activity_id, segment_index')).map((row) => [row.document_id, row.segment_index, row.text]);
  const insertDocument = async (activityId: string, texts: string[]) =>
    (
      await raw<{ id: string }>(
        `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id)
         VALUES ($1, gen_random_uuid(), 'manual.pdf', 'pdf', 1024, repeat('a', 64), 'extracted', $2::jsonb, 100, 'clean', 'test', $3) RETURNING id`,
        [activityId, segments(texts), ids.user],
      )
    )[0]!.id;
  const config = (documentId: string) => JSON.stringify({ documentId, summaryId: '00000000-0000-4000-8000-000000000001', summaryRevision: 1, fileName: 'manual.pdf', format: 'pdf' });
  const approve = (activityId: string, documentId: string) =>
    raw(
      `UPDATE activities SET config = $2::jsonb, approved_config = $2::jsonb, approved_title = title, approved_at = now(), review_status = 'approved', submitted_at = now(), reviewed_at = now() WHERE id = $1`,
      [activityId, config(documentId)],
    );
  const startReading = (documentId: string) => raw(`INSERT INTO document_extractions (document_id, status, version, plan) VALUES ($1, 'reading', 1, '{}'::jsonb)`, [documentId]);
  const finishReading = (documentId: string, texts: string[]) => raw(`UPDATE document_extractions SET status = 'complete', content = '{}'::jsonb, quality = '{}'::jsonb, segments = $2::jsonb WHERE document_id = $1`, [documentId, segments(texts)]);
  let earlier: Awaited<ReturnType<typeof stored>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('reader.up@academiapath.example', 'Ana', 'Prueba') RETURNING id"))[0]!.id;
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'UPG-063', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    ids.section = (await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [course]))[0]!.id;
    const activity = async (title: string, position: number) =>
      (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', $2, $3, '{}'::jsonb) RETURNING id", [ids.section, title, position]))[0]!.id;
    ids.approved = await activity('Manual', 0);
    ids.draft = await activity('Borrador', 1);
    ids.approvedDoc = await insertDocument(ids.approved, ['left column right column mixed up', ' ']);
    ids.draftDoc = await insertDocument(ids.draft, ['Draft text.']);
    await approve(ids.approved, ids.approvedDoc);
    earlier = await stored();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('changes no stored row, and starts without readings', async () => {
    assert.deepEqual(await stored(), earlier);
    assert.deepEqual(await raw('SELECT * FROM document_extractions'), []);
    assert.deepEqual(await pages(), [[ids.approvedDoc, 0, 'left column right column mixed up']]);
  });

  it('indexes the text of a finished reading, only for the approved document', async () => {
    await startReading(ids.approvedDoc);
    assert.deepEqual(await pages(), [[ids.approvedDoc, 0, 'left column right column mixed up']], 'a reading that goes on changes nothing');
    await finishReading(ids.approvedDoc, ['left column', '', 'right column']);
    assert.deepEqual(await pages(), [[ids.approvedDoc, 0, 'left column'], [ids.approvedDoc, 2, 'right column']]);
    await startReading(ids.draftDoc);
    await finishReading(ids.draftDoc, ['Draft text, read.']);
    assert.equal((await pages()).length, 2, 'a draft is never searched');
    await approve(ids.draft, ids.draftDoc);
    assert.deepEqual((await pages()).find(([documentId]) => documentId === ids.draftDoc), [ids.draftDoc, 0, 'Draft text, read.']);
    // A document of a version the students do not have yet does not touch theirs.
    const next = await insertDocument(ids.approved, ['Next version.']);
    await startReading(next);
    await finishReading(next, ['Next version, read.']);
    assert.ok(!(await pages()).some(([documentId]) => documentId === next));
    await approve(ids.approved, next);
    assert.deepEqual((await pages()).filter(([documentId]) => documentId !== ids.draftDoc), [[next, 0, 'Next version, read.']]);
  });

  it('accepts only consistent readings', async () => {
    const document = await insertDocument(ids.draft, ['Another.']);
    const insert = (columns: string, values: string) => raw(`INSERT INTO document_extractions (document_id, version, plan, ${columns}) VALUES ($1, 1, '{}'::jsonb, ${values})`, [document]);
    await assert.rejects(insert('status', "'waiting'"), /document_extractions_status_check/);
    await assert.rejects(insert('status', "'complete'"), /document_extractions_result_check/);
    await assert.rejects(insert('status, segments', "'reading', '[]'::jsonb"), /document_extractions_result_check/);
    await assert.rejects(insert('status, pages_read', "'reading', -1"), /document_extractions_pages_check/);
    await insert('status', "'reading'");
    await assert.rejects(raw(`INSERT INTO document_extraction_pages (document_id, page, content) VALUES ($1, 0, '{}'::jsonb)`, [document]), /document_extraction_pages_page_check/);
    await raw(`INSERT INTO document_extraction_pages (document_id, page, content) VALUES ($1, 1, '{}'::jsonb)`, [document]);
    await raw('DELETE FROM course_documents WHERE id = $1', [document]);
    assert.deepEqual(await raw('SELECT * FROM document_extraction_pages'), [], 'a reading goes with its document');
  });

  it('running it again is safe and keeps the readings', async () => {
    const before = { stored: await stored(), readings: await raw('SELECT * FROM document_extractions ORDER BY document_id') };
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 64);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual({ stored: await stored(), readings: await raw('SELECT * FROM document_extractions ORDER BY document_id') }, before);
  });
});
