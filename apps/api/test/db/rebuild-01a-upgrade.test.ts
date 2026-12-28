/**
 * AP-REBUILD-01 (phase A) upgrade check: a database at 0060 with approved content, content in review, a class recording
 * and an administrator's Teams settings is upgraded with 0061. It only adds: the content review setting (no row: off),
 * automatic recording (on) and the recordings' visibility (automatic); the recording students see stays visible and
 * nothing that existed changes. Running the migrations, or the 0061 SQL itself, again is safe and keeps later choices.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { contentReviewRequired } from '../../src/content/review-setting.js';
import { meetOptions } from '../../src/integrations/google-meet/options.js';
import { recordingsVisibility } from '../../src/integrations/live-class/provider.js';
import { meetingOptions } from '../../src/integrations/microsoft-teams/options.js';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0061_rebuild_01a_publish';

describe('AP-REBUILD-01A upgrade from 0060 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = { user: randomUUID(), course: randomUUID(), event: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = async () => ({
    activities: await raw('SELECT * FROM activities ORDER BY id'),
    recordings: await raw('SELECT id, title, url, position, updated_at FROM session_recordings'),
    settings: await raw('SELECT platform, teams_lobby_bypass, teams_presenters, updated_by_user_id, updated_at FROM live_class_settings'),
  });
  let earlier: Awaited<ReturnType<typeof existing>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'admin@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $2, 'UPG-061', 'Curso de prueba', 'published')", [ids.course, term!.id]);
    const [section] = await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]);
    await raw(
      `INSERT INTO activities (section_id, type, title, position, config, review_status, submitted_at, submitted_by_user_id)
       VALUES ($1, 'page', 'En revisión', 0, '{"body":"Texto"}', 'submitted', now(), $2), ($1, 'page', 'Borrador', 1, '{"body":"Texto"}', 'draft', NULL, NULL)`,
      [section!.id, ids.user],
    );
    await raw("INSERT INTO live_class_settings (id, platform, teams_lobby_bypass, updated_by_user_id) VALUES (1, 'microsoft_teams', 'organization', $1)", [ids.user]);
    await raw(
      "INSERT INTO calendar_events (id, scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, created_by_user_id, updated_by_user_id) VALUES ($1, 'course', $2, 'Clase 1', false, now() - interval '2 days', now() - interval '47 hours', 'America/Lima', 'published', 1, 'live_online', $3, $3)",
      [ids.event, ids.course, ids.user],
    );
    await raw(
      "INSERT INTO session_recordings (event_id, course_id, title, url, position, created_by_user_id) VALUES ($1, $2, 'Grabación', 'https://video.example/clase-1', 0, $3)",
      [ids.event, ids.course, ids.user],
    );
    earlier = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds the defaults and changes nothing else', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 62);
    assert.deepEqual(await existing(), earlier);
    assert.deepEqual(await raw('SELECT visible_to_students FROM session_recordings'), [{ visible_to_students: true }]);
    assert.equal(await contentReviewRequired(database.db), false);
    assert.deepEqual(await meetingOptions(database.db), { lobbyBypass: 'organization', presenters: 'organizer', recordAutomatically: true });
    assert.deepEqual(await meetOptions(database.db), { recordAutomatically: true });
    assert.equal(await recordingsVisibility(database.db), 'automatic');
  });

  it('accepts only the offered choices, and one row of settings', async () => {
    await assert.rejects(raw("UPDATE live_class_settings SET recordings_visibility = 'never'"), { code: '23514' });
    await assert.rejects(raw('INSERT INTO content_review_settings (id) VALUES (2)'), { code: '23514' });
  });

  it('running the migrations again, or the 0061 SQL itself again, keeps later choices', async () => {
    await raw('INSERT INTO content_review_settings (required) VALUES (true)');
    await raw("UPDATE live_class_settings SET teams_record_automatically = false, google_record_automatically = false, recordings_visibility = 'after_publish'");
    await raw('UPDATE session_recordings SET visible_to_students = false');
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.equal(await contentReviewRequired(database.db), true);
    assert.equal((await meetingOptions(database.db)).recordAutomatically, false);
    assert.deepEqual(await meetOptions(database.db), { recordAutomatically: false });
    assert.equal(await recordingsVisibility(database.db), 'after_publish');
    assert.deepEqual(await raw('SELECT visible_to_students FROM session_recordings'), [{ visible_to_students: false }]);
  });
});
