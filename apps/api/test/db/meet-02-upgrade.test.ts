/**
 * AP-MEET-02 upgrade check: a database at 0043 holding a course, a live teaching session with a manual link, a class
 * recording and a signed-in user is upgraded with 0044 (google_meet_connection, google_oauth_states,
 * calendar_event_meet_spaces, session_recordings.source_name). Existing rows are untouched (the recording has no
 * source); the new tables enforce, directly in SQL, a single connection row, valid statuses and access types, one space
 * per session and one import per Google recording; deleting a session removes its space, ending a sign-in session
 * removes its pending authorization; running the migrations again, or the 0044 SQL itself again, is safe.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0044_meet_02_google_meet';
const CHECK = '23514';
const UNIQUE = '23505';

describe('AP-MEET-02 upgrade from 0043 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'admin' | 'teacher' | 'term' | 'course' | 'event' | 'other' | 'recording' | 'session', string>;
  let before0044: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    events: await raw('SELECT * FROM calendar_events ORDER BY id'),
    recordings: await raw('SELECT id, event_id, course_id, title, url, position, created_by_user_id, created_at, updated_at FROM session_recordings ORDER BY id'),
    sessions: await raw('SELECT * FROM sessions ORDER BY id'),
  });
  const connection = (values: { id?: number; status?: string } = {}) =>
    raw(
      `INSERT INTO google_meet_connection (id, account_email, account_subject, scopes, refresh_token_enc, status, connected_by_user_id, connected_at)
       VALUES ($1, 'it.training@academiapath.example', '1087', ARRAY['openid', 'email'], 'v1.a.b.c', $2, $3, now())`,
      [values.id ?? 1, values.status ?? 'connected', ids.admin],
    );
  const space = (eventId: string, values: { accessType?: string; uri?: string; name?: string } = {}) =>
    raw(
      `INSERT INTO calendar_event_meet_spaces (event_id, course_id, space_name, meeting_uri, access_type, auto_recording, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, true, $6)`,
      [eventId, ids.course, values.name ?? `spaces/${eventId.slice(0, 8)}`, values.uri ?? 'https://meet.google.com/abc-defg-hij', values.accessType ?? 'TRUSTED', ids.teacher],
    );

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name, system_role) VALUES ('meet.admin@academiapath.example', 'Ana', 'Quispe', 'administrator'), ('meet.teacher@academiapath.example', 'Luis', 'Huamán', 'user') RETURNING id, email",
    );
    ids.admin = people.find((p) => p.email.startsWith('meet.admin'))!.id;
    ids.teacher = people.find((p) => p.email.startsWith('meet.teacher'))!.id;
    ids.term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    ids.course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'MEET-A', 'Curso', 'published') RETURNING id", [ids.term]))[0]!.id;
    const events = await raw<{ id: string; title: string }>(
      `INSERT INTO calendar_events (scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, join_url, created_by_user_id, updated_by_user_id)
       VALUES ('course', $1, 'Sesión 1', false, now() - interval '2 hours', now() - interval '1 hour', 'America/Lima', 'published', 1, 'live_online', 'https://meet.google.com/aaa-bbbb-ccc', $2, $2),
              ('course', $1, 'Sesión 2', false, now() + interval '1 day', now() + interval '1 day 1 hour', 'America/Lima', 'published', 2, 'live_online', NULL, $2, $2)
       RETURNING id, title`,
      [ids.course, ids.teacher],
    );
    ids.event = events.find((e) => e.title === 'Sesión 1')!.id;
    ids.other = events.find((e) => e.title === 'Sesión 2')!.id;
    ids.recording = (
      await raw<{ id: string }>("INSERT INTO session_recordings (event_id, course_id, title, url, position, created_by_user_id) VALUES ($1, $2, 'Grabación', 'https://video.example/1', 0, $3) RETURNING id", [ids.event, ids.course, ids.teacher])
    )[0]!.id;
    ids.session = (await raw<{ id: string }>("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, repeat('1', 64), now() + interval '8 hours') RETURNING id", [ids.admin]))[0]!.id;
    for (const table of ['google_meet_connection', 'google_oauth_states', 'calendar_event_meet_spaces']) {
      assert.equal((await raw('SELECT 1 FROM pg_tables WHERE tablename = $1', [table])).length, 0, `no ${table} at 0043`);
    }
    before0044 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0044 on top of existing data, which stays unchanged; existing recordings have no Google source', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 45, 'migrations 0000–0044');
    assert.deepEqual(await snapshot(), before0044);
    assert.deepEqual(await raw('SELECT source_name FROM session_recordings'), [{ source_name: null }]);
    for (const table of ['google_meet_connection', 'google_oauth_states', 'calendar_event_meet_spaces']) {
      assert.deepEqual(await raw(`SELECT count(*)::int AS n FROM ${table}`), [{ n: 0 }], table);
    }
  });

  it('the connection is a single row with a known status', async () => {
    await assert.rejects(connection({ id: 2 }), { code: CHECK }, 'only id 1');
    await assert.rejects(connection({ status: 'paused' }), { code: CHECK });
    await connection();
    await assert.rejects(connection(), { code: UNIQUE }, 'one row');
    await raw("UPDATE google_meet_connection SET status = 'reconnect_needed'");
    // The administrator who connected it can be removed; the row stays (connected_by becomes empty).
    await raw('DELETE FROM sessions WHERE user_id = $1', [ids.admin]);
    await raw('DELETE FROM users WHERE id = $1', [ids.admin]);
    assert.deepEqual(await raw('SELECT connected_by_user_id, status FROM google_meet_connection'), [{ connected_by_user_id: null, status: 'reconnect_needed' }]);
  });

  it('pending authorizations belong to a sign-in session and go with it', async () => {
    const [user] = await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name, system_role) VALUES ('meet.admin2@academiapath.example', 'Eva', 'Rojas', 'administrator') RETURNING id");
    const [session] = await raw<{ id: string }>("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, repeat('2', 64), now() + interval '8 hours') RETURNING id", [user!.id]);
    const insert = (hash: string) =>
      raw("INSERT INTO google_oauth_states (state_hash, user_id, session_id, code_verifier_enc, redirect_uri, expires_at) VALUES ($1, $2, $3, 'v1.a.b.c', 'http://localhost:3000/api/v1/integrations/google-meet/callback', now() + interval '10 minutes')", [hash, user!.id, session!.id]);
    await insert('a'.repeat(64));
    await assert.rejects(insert('a'.repeat(64)), { code: UNIQUE });
    await insert('b'.repeat(64));
    await raw('DELETE FROM sessions WHERE id = $1', [session!.id]);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM google_oauth_states'), [{ n: 0 }]);
  });

  it('one space per session, with a Meet link and a known access type; deleting the session removes it', async () => {
    await assert.rejects(space(ids.event, { accessType: 'PUBLIC' }), { code: CHECK });
    await assert.rejects(space(ids.event, { uri: 'http://meet.google.com/abc' }), { code: CHECK });
    await assert.rejects(space(ids.event, { name: 'rooms/abc' }), { code: CHECK });
    await space(ids.event);
    await assert.rejects(space(ids.event), { code: UNIQUE });
    await space(ids.other, { accessType: 'OPEN' });
    await raw('DELETE FROM calendar_events WHERE id = $1', [ids.other]);
    assert.deepEqual(await raw('SELECT event_id FROM calendar_event_meet_spaces'), [{ event_id: ids.event }]);
  });

  it('a Google recording is imported once; manual recordings need no source', async () => {
    const add = (position: number, source: string | null) =>
      raw("INSERT INTO session_recordings (event_id, course_id, title, url, position, created_by_user_id, source_name) VALUES ($1, $2, 'Recording', 'https://drive.google.com/file/d/x/view', $3, $4, $5)", [ids.event, ids.course, position, ids.teacher, source]);
    await add(1, 'conferenceRecords/abc/recordings/def');
    await assert.rejects(add(2, 'conferenceRecords/abc/recordings/def'), { code: UNIQUE });
    await assert.rejects(add(2, 'something-else'), { code: CHECK });
    await add(2, null);
    await add(3, null);
  });

  it('running the migrations again, or the 0044 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw(
        "SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('google_meet_connection', 'google_oauth_states', 'calendar_event_meet_spaces', 'session_recordings') ORDER BY table_name, column_name",
      ),
      constraints: await raw(
        "SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid::regclass::text IN ('google_meet_connection', 'google_oauth_states', 'calendar_event_meet_spaces', 'session_recordings') ORDER BY 1, 2",
      ),
      indexes: await raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('google_meet_connection', 'google_oauth_states', 'calendar_event_meet_spaces', 'session_recordings') ORDER BY 1"),
    });
    const rows = async () => ({
      connection: await raw('SELECT * FROM google_meet_connection'),
      spaces: await raw('SELECT * FROM calendar_event_meet_spaces ORDER BY event_id'),
      recordings: await raw('SELECT * FROM session_recordings ORDER BY position'),
    });
    const before = { shape: await shape(), rows: await rows() };
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 45);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual({ shape: await shape(), rows: await rows() }, before);
  });
});
