/**
 * AP-STUDY-03 upgrade check: a database at 0049 holding a document activity with an approved study pack and a reader's
 * progress is upgraded with 0050, which adds study_pack_card_states and study_pack_attempts. Existing rows do not change;
 * the new tables' rules hold in SQL (Leitner box 1–5, one unfinished attempt per reader, test or mode, a deadline only
 * in exam mode, a score only when finished, rows go with their activity or pack revision); running the migrations, or
 * the 0050 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0050_study_03_practice';

describe('AP-STUDY-03 upgrade from 0049 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  let before0050: unknown[] = [];
  const ids = {} as Record<'user' | 'activity' | 'pack', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = () => raw('SELECT user_id, activity_id, read_sections, last_section_id FROM study_pack_progress');

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'STUDY-C', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    const section = (await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [course]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('study.c@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    ids.activity = (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'file', 'Manual', 0, '{}') RETURNING id", [section]))[0]!.id;
    const document = (
      await raw<{ id: string }>(
        `INSERT INTO course_documents (activity_id, storage_key, file_name, format, byte_size, sha256, extraction_status, segments, character_count, malware_scan_status, malware_scanner, uploaded_by_user_id)
         VALUES ($1, gen_random_uuid(), 'manual.pdf', 'pdf', 100, repeat('a', 64), 'extracted', '[{"index":0,"kind":"page","label":"Page 1","text":"Texto"}]', 5, 'not_scanned', 'none', $2) RETURNING id`,
        [ids.activity, ids.user],
      )
    )[0]!.id;
    ids.pack = (
      await raw<{ id: string }>(
        `INSERT INTO study_packs (activity_id, document_id, revision, status, generator, generator_version, pack, created_by_user_id)
         VALUES ($1, $2, 1, 'approved', 'rules-v1', '1.0.0', '{"schemaVersion":1,"modules":[]}', $3) RETURNING id`,
        [ids.activity, document, ids.user],
      )
    )[0]!.id;
    await raw(`INSERT INTO study_pack_progress (user_id, activity_id, read_sections, last_section_id) VALUES ($1, $2, '["m1s1"]', 'm1s1')`, [ids.user, ids.activity]);
    assert.equal((await raw("SELECT 1 FROM information_schema.tables WHERE table_name IN ('study_pack_card_states', 'study_pack_attempts')")).length, 0, 'no tables at 0049');
    before0050 = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds empty card state and attempt tables; existing progress does not change', async () => {
    assert.deepEqual(await existing(), before0050);
    assert.deepEqual(await raw('SELECT (SELECT count(*)::int FROM study_pack_card_states) AS cards, (SELECT count(*)::int FROM study_pack_attempts) AS attempts'), [{ cards: 0, attempts: 0 }]);
  });

  it('enforces the practice rules in SQL', async () => {
    const card = (cardId: string, box: number, result = 'known') =>
      raw('INSERT INTO study_pack_card_states (user_id, activity_id, card_id, box, due_at, last_result) VALUES ($1, $2, $3, $4, now(), $5)', [ids.user, ids.activity, cardId, box, result]);
    await card('m1-fc1', 1);
    await assert.rejects(card('m1-fc1', 2), /study_pack_card_states_pkey/);
    await assert.rejects(card('m1-fc2', 0), /study_pack_card_states_box_check/);
    await assert.rejects(card('m1-fc2', 6), /study_pack_card_states_box_check/);
    await assert.rejects(card('m1-fc2', 1, 'maybe'), /study_pack_card_states_last_result_check/);

    const attempt = (values: { kind: string; mode: string; testId?: string | null; deadline?: boolean; questions?: string[]; finished?: boolean; percent?: number | null }) =>
      raw(
        `INSERT INTO study_pack_attempts (user_id, activity_id, pack_id, kind, mode, test_id, question_ids, total, deadline_at, finished_at, correct_count, percent)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12) RETURNING id`,
        [
          ids.user,
          ids.activity,
          ids.pack,
          values.kind,
          values.mode,
          values.testId ?? null,
          JSON.stringify(values.questions ?? ['m1-q1', 'm1-q2']),
          (values.questions ?? ['m1-q1', 'm1-q2']).length,
          values.deadline ? new Date(Date.now() + 3_600_000) : null,
          values.finished ? new Date() : null,
          values.finished ? 1 : null,
          values.finished ? (values.percent ?? 50) : null,
        ],
      );
    await attempt({ kind: 'practice', mode: 'practice', testId: 'm1-pt1' });
    // One unfinished attempt per reader and test (or mock exam mode); finished ones may repeat.
    await assert.rejects(attempt({ kind: 'practice', mode: 'practice', testId: 'm1-pt1' }), /study_pack_attempts_one_open_idx/);
    await attempt({ kind: 'practice', mode: 'practice', testId: 'm1-pt1', finished: true });
    await attempt({ kind: 'practice', mode: 'practice', testId: 'm1-pt2' });
    await attempt({ kind: 'mock', mode: 'exam', deadline: true });
    await attempt({ kind: 'mock', mode: 'practice' });
    await assert.rejects(attempt({ kind: 'mock', mode: 'exam', deadline: true }), /study_pack_attempts_one_open_idx/);
    // A practice test has a test and practice mode; a deadline only in exam mode; a score only when finished.
    await assert.rejects(attempt({ kind: 'practice', mode: 'practice', finished: true }), /study_pack_attempts_test_check/);
    await assert.rejects(attempt({ kind: 'practice', mode: 'exam', testId: 'm1-pt3', finished: true }), /study_pack_attempts_test_check/);
    await assert.rejects(attempt({ kind: 'mock', mode: 'exam', finished: true }), /study_pack_attempts_deadline_check/);
    await assert.rejects(attempt({ kind: 'mock', mode: 'practice', deadline: true, finished: true }), /study_pack_attempts_deadline_check/);
    await assert.rejects(attempt({ kind: 'mock', mode: 'practice', finished: true, percent: 101 }), /study_pack_attempts_result_check/);
    await assert.rejects(attempt({ kind: 'mock', mode: 'practice', finished: true, questions: [] }), /study_pack_attempts_total_check/);
    // Rows go with their activity.
    await raw('DELETE FROM activities WHERE id = $1', [ids.activity]);
    assert.deepEqual(await raw('SELECT (SELECT count(*)::int FROM study_pack_card_states) AS cards, (SELECT count(*)::int FROM study_pack_attempts) AS attempts'), [{ cards: 0, attempts: 0 }]);
  });

  it('running the migrations again, or the 0050 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('study_pack_card_states', 'study_pack_attempts') ORDER BY table_name, column_name"),
      constraints: await raw("SELECT conname FROM pg_constraint WHERE conrelid IN ('study_pack_card_states'::regclass, 'study_pack_attempts'::regclass) ORDER BY conname"),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('study_pack_card_states', 'study_pack_attempts') ORDER BY indexname"),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 59);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
