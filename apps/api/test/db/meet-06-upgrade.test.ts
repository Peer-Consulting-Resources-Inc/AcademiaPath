/**
 * AP-MEET-06 upgrade check: a database at 0059 where an administrator chose Microsoft Teams, with a class that has a
 * Teams meeting, is upgraded with 0060. It only adds who skips the lobby (everyone) and who can present (the organizer):
 * the platform, its author and the meeting are unchanged. Running the migrations, or the 0060 SQL itself, again is safe
 * and keeps a later choice. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { meetingOptions } from '../../src/integrations/microsoft-teams/options.js';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0060_meet_06_lobby';

describe('AP-MEET-06 upgrade from 0059 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = { user: randomUUID(), course: randomUUID(), event: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = async () => ({
    settings: await raw('SELECT id, platform, updated_by_user_id, updated_at FROM live_class_settings'),
    events: await raw('SELECT * FROM calendar_events'),
    meetings: await raw('SELECT * FROM calendar_event_teams_meetings'),
  });
  let earlier: Awaited<ReturnType<typeof existing>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'admin@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $2, 'UPG-060', 'Curso de prueba', 'published')", [ids.course, term!.id]);
    await raw("INSERT INTO live_class_settings (id, platform, updated_by_user_id) VALUES (1, 'microsoft_teams', $1)", [ids.user]);
    await raw(
      "INSERT INTO calendar_events (id, scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, join_url, created_by_user_id, updated_by_user_id) VALUES ($1, 'course', $2, 'Clase 1', false, now() + interval '1 day', now() + interval '25 hours', 'America/Lima', 'published', 1, 'live_online', 'https://teams.microsoft.com/l/meetup-join/x', $3, $3)",
      [ids.event, ids.course, ids.user],
    );
    await raw("INSERT INTO calendar_event_teams_meetings (event_id, course_id, meeting_id, join_url, created_by_user_id) VALUES ($1, $2, 'MSoUpgrade', 'https://teams.microsoft.com/l/meetup-join/x', $3)", [ids.event, ids.course, ids.user]);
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
    assert.deepEqual(await meetingOptions(database.db), { lobbyBypass: 'everyone', presenters: 'organizer', recordAutomatically: true });
  });

  it('accepts only the offered choices; without a row the defaults apply', async () => {
    await assert.rejects(raw("UPDATE live_class_settings SET teams_lobby_bypass = 'invited'"), { code: '23514' });
    await assert.rejects(raw("UPDATE live_class_settings SET teams_presenters = 'organization'"), { code: '23514' });
    await raw('DELETE FROM live_class_settings');
    assert.deepEqual(await meetingOptions(database.db), { lobbyBypass: 'everyone', presenters: 'organizer', recordAutomatically: true });
    await raw("INSERT INTO live_class_settings (id, platform, updated_by_user_id) VALUES (1, 'microsoft_teams', $1)", [ids.user]);
  });

  it('running the migrations again, or the 0060 SQL itself again, keeps a later choice', async () => {
    await raw("UPDATE live_class_settings SET teams_lobby_bypass = 'organization', teams_presenters = 'everyone'");
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await meetingOptions(database.db), { lobbyBypass: 'organization', presenters: 'everyone', recordAutomatically: true });
  });
});
