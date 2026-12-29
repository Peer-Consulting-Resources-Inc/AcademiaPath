/**
 * AP-MEET-08 upgrade check: a database at 0061 with a Teams recording and a pasted link is upgraded with 0062. It only
 * adds the recording's file (none yet) and its check; nothing that existed changes, and running the migrations, or the
 * 0062 SQL itself, again is safe and keeps a stored file. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0062_meet_08_recording_file';

describe('AP-MEET-08 upgrade from 0061 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = { user: randomUUID(), course: randomUUID(), event: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = () => raw('SELECT id, title, url, position, teams_recording_id, visible_to_students, created_at, updated_at FROM session_recordings ORDER BY position');
  let earlier: Awaited<ReturnType<typeof existing>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'admin@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $2, 'UPG-062', 'Curso de prueba', 'published')", [ids.course, term!.id]);
    await raw(
      "INSERT INTO calendar_events (id, scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, created_by_user_id, updated_by_user_id) VALUES ($1, 'course', $2, 'Clase 1', false, now() - interval '2 days', now() - interval '47 hours', 'America/Lima', 'published', 1, 'live_online', $3, $3)",
      [ids.event, ids.course, ids.user],
    );
    await raw(
      `INSERT INTO session_recordings (event_id, course_id, title, url, position, teams_recording_id, created_by_user_id)
       VALUES ($1, $2, 'Clase 1', 'https://teams.microsoft.com/', 0, 'VjEjrecording', $3), ($1, $2, 'Enlace', 'https://video.example/clase-1', 1, NULL, $3)`,
      [ids.event, ids.course, ids.user],
    );
    earlier = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds only the file, not known yet; what existed is unchanged', async () => {
    assert.deepEqual(await existing(), earlier);
    assert.deepEqual(await raw('SELECT teams_drive_item_id FROM session_recordings'), [{ teams_drive_item_id: null }, { teams_drive_item_id: null }]);
  });

  it('keeps a file only with a Teams recording, and only a well-formed one', async () => {
    await raw("UPDATE session_recordings SET teams_drive_item_id = '01ABCDEF' WHERE position = 0");
    await assert.rejects(raw("UPDATE session_recordings SET teams_drive_item_id = '01ABCDEF' WHERE position = 1"), /session_recordings_teams_file_check/);
    for (const value of ['', 'with space', 'x'.repeat(513)]) await assert.rejects(raw('UPDATE session_recordings SET teams_drive_item_id = $1 WHERE position = 0', [value]), /session_recordings_teams_file_check/);
  });

  it('running it again is safe and keeps the stored file', async () => {
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await raw('SELECT teams_drive_item_id FROM session_recordings ORDER BY position'), [{ teams_drive_item_id: '01ABCDEF' }, { teams_drive_item_id: null }]);
  });
});
