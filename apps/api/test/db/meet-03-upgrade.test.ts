/**
 * AP-MEET-03 upgrade check: a database at 0054 with a teaching session that has a Google Meet, another session without
 * one and an ordinary event is upgraded with 0055. It only adds: the platform setting (no row: Google Meet), the
 * Microsoft connection and pending authorizations, Teams meetings, the platform of each class (`calendar_event_platforms`:
 * Google Meet for the session with a Meet, nothing for the others) and `session_recordings.teams_recording_id`. Existing
 * rows do not change (calendar_events keeps its columns);
 * running the migrations, or the 0055 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0055_meet_03_platforms';

describe('AP-MEET-03 upgrade from 0054 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids: Record<string, string> = {};
  let eventsBefore: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const events = () => raw('SELECT * FROM calendar_events ORDER BY title');

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2026-2', '2026-II', '2026-08-17', '2026-12-11', 2026) RETURNING id"))[0]!.id;
    ids.course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'MEET-03', 'Curso', 'published') RETURNING id", [term]))[0]!.id;
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('meet.three@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    const event = async (title: string, session: boolean) =>
      (
        await raw<{ id: string }>(
          `INSERT INTO calendar_events (scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, created_by_user_id, updated_by_user_id)
           VALUES ('course', $1, $2, false, now(), now() + interval '1 hour', 'America/Lima', 'published', $3, $4, $5, $5) RETURNING id`,
          [ids.course, title, session ? Math.floor(Math.random() * 900) + 1 : null, session ? 'live_online' : null, ids.user],
        )
      )[0]!.id;
    ids.meet = await event('A Meet session', true);
    ids.plain = await event('B Session with a pasted link', true);
    ids.ordinary = await event('C Ordinary event', false);
    await raw("UPDATE calendar_events SET join_url = 'https://meet.google.com/abc-defg-hij' WHERE id = $1", [ids.meet]);
    await raw(
      "INSERT INTO calendar_event_meet_spaces (event_id, course_id, space_name, meeting_uri, access_type, auto_recording, created_by_user_id) VALUES ($1, $2, 'spaces/abc', 'https://meet.google.com/abc-defg-hij', 'TRUSTED', true, $3)",
      [ids.meet, ids.course, ids.user],
    );
    eventsBefore = await events();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('marks only the session with a Meet as a Google Meet session; nothing else changes', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 59);
    assert.deepEqual(await events(), eventsBefore);
    assert.deepEqual(await raw('SELECT event_id, course_id, platform FROM calendar_event_platforms'), [{ event_id: ids.meet, course_id: ids.course, platform: 'google_meet' }]);
    assert.deepEqual(await raw('SELECT * FROM live_class_settings'), [], 'no row: Google Meet, today\'s behaviour');
    for (const table of ['microsoft_teams_connection', 'microsoft_oauth_states', 'calendar_event_teams_meetings']) assert.deepEqual(await raw(`SELECT * FROM ${table}`), [], table);
  });

  it('enforces the new rules', async () => {
    await assert.rejects(raw("INSERT INTO calendar_event_platforms (event_id, course_id, platform) VALUES ($1, $2, 'webex')", [ids.plain, ids.course]), { code: '23514' });
    await assert.rejects(raw("INSERT INTO calendar_event_platforms (event_id, course_id, platform) VALUES ($1, $2, 'zoom')", [ids.ordinary, ids.user]), { code: '23503' });
    await assert.rejects(raw("INSERT INTO live_class_settings (id, platform) VALUES (1, 'webex')"), { code: '23514' });
    await assert.rejects(raw("INSERT INTO live_class_settings (id, platform) VALUES (2, 'zoom')"), { code: '23514' });
    const long = 'x'.repeat(600);
    await raw("INSERT INTO calendar_event_teams_meetings (event_id, course_id, meeting_id, join_url, created_by_user_id) VALUES ($1, $2, $3, 'https://teams.microsoft.com/l/meetup-join/x', $4)", [ids.plain, ids.course, long, ids.user]);
    await assert.rejects(raw("UPDATE calendar_event_teams_meetings SET meeting_id = 'has space' WHERE event_id = $1", [ids.plain]), { code: '23514' });
    await assert.rejects(raw("UPDATE calendar_event_teams_meetings SET join_url = 'http://teams.microsoft.com/x' WHERE event_id = $1", [ids.plain]), { code: '23514' });
    const recording = (teamsId: string | null, source: string | null) =>
      raw("INSERT INTO session_recordings (event_id, course_id, title, url, position, created_by_user_id, teams_recording_id, source_name) VALUES ($1, $2, 'Rec', 'https://graph.microsoft.com/v1.0/me/onlineMeetings', 0, $3, $4, $5)", [ids.plain, ids.course, ids.user, teamsId, source]);
    await recording('VjEjabc', null);
    await assert.rejects(recording('VjEjabc', null), { code: '23505' });
    await assert.rejects(recording('VjEjdef', 'conferenceRecords/a/recordings/b'), { code: '23514' });
    // Removing the session removes its Teams meeting and platform.
    await raw("INSERT INTO calendar_event_platforms (event_id, course_id, platform) VALUES ($1, $2, 'microsoft_teams')", [ids.plain, ids.course]);
    await raw('DELETE FROM session_recordings WHERE event_id = $1', [ids.plain]);
    await raw('DELETE FROM calendar_events WHERE id = $1', [ids.plain]);
    assert.deepEqual(await raw('SELECT * FROM calendar_event_teams_meetings'), []);
    assert.deepEqual(await raw('SELECT * FROM calendar_event_platforms WHERE event_id = $1', [ids.plain]), []);
  });

  it('running the migrations again, or the 0055 SQL itself again, changes nothing', async () => {
    const before = await raw('SELECT * FROM calendar_event_platforms ORDER BY event_id');
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 59);
    assert.deepEqual(await raw('SELECT * FROM calendar_event_platforms ORDER BY event_id'), before);
  });
});
