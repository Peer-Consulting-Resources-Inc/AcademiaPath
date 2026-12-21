/**
 * AP-MEET-01 upgrade check: a database at 0039 holding a course with a teaching session, an ordinary event and
 * notifications is upgraded with 0040 (the session_recordings table and the recording_available notification type).
 * Existing rows are untouched, the new table enforces its rules (a session of the same course, https links, title and
 * position limits, removed with its event), and running the migrations again, or the 0040 SQL itself again, is safe.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0040_meet_01_recordings';

describe('AP-MEET-01 upgrade from 0039 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'teacher' | 'student' | 'course' | 'otherCourse' | 'session' | 'event' | 'otherSession', string>;
  let before0040: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    events: await raw('SELECT * FROM calendar_events ORDER BY id'),
    notifications: await raw('SELECT * FROM notifications ORDER BY id'),
    preferences: await raw('SELECT * FROM notification_preferences ORDER BY id'),
  });
  const types = async () => (await raw<{ v: string }>("SELECT unnest(enum_range(NULL::notification_type))::text AS v")).map((r) => r.v);
  const recording = (eventId: string, courseId: string, overrides: Record<string, unknown> = {}) => {
    const row = { title: 'Grabación', url: 'https://video.example.edu/clase-1', position: 0, ...overrides };
    return raw(
      'INSERT INTO session_recordings (event_id, course_id, title, url, position, created_by_user_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [eventId, courseId, row.title, row.url, row.position, ids.teacher],
    );
  };

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name) VALUES ('meet.teacher@academiapath.example', 'Rosa', 'Mamani'), ('meet.student@academiapath.example', 'Iván', 'Condori') RETURNING id, email",
    );
    ids.teacher = people.find((p) => p.email.startsWith('meet.teacher'))!.id;
    ids.student = people.find((p) => p.email.startsWith('meet.student'))!.id;
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    const courses = await raw<{ id: string; code: string }>(
      "INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'MEET-A', 'Curso', 'published'), ($1, 'MEET-B', 'Otro', 'published') RETURNING id, code",
      [term!.id],
    );
    ids.course = courses.find((c) => c.code === 'MEET-A')!.id;
    ids.otherCourse = courses.find((c) => c.code === 'MEET-B')!.id;
    await raw("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'instructor'), ($1, $3, 'student')", [ids.course, ids.teacher, ids.student]);
    const event = (courseId: string, title: string, session: boolean, published = true) =>
      raw<{ id: string }>(
        `INSERT INTO calendar_events (scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, published_at, session_number, session_mode, join_url, created_by_user_id, updated_by_user_id)
         VALUES ('course', $1, $2, false, '2027-04-05T19:00:00-05:00', '2027-04-05T21:00:00-05:00', 'America/Lima', ${published ? "'published', now()" : "'hidden', NULL"},
                 ${session ? "1, 'live_online', 'https://meet.google.com/abc-defg-hij'" : 'NULL, NULL, NULL'}, $3, $3) RETURNING id`,
        [courseId, title, ids.teacher],
      );
    ids.session = (await event(ids.course, 'Sesión 1', true))[0]!.id;
    ids.event = (await event(ids.course, 'Reunión', false))[0]!.id;
    // Never published, so it may be deleted (a published event can only be cancelled).
    ids.otherSession = (await event(ids.otherCourse, 'Sesión 1 B', true, false))[0]!.id;
    await raw(
      `INSERT INTO notifications (user_id, type, course_id, entity_id, dedupe_key, data) VALUES
       ($1, 'announcement', $2, $3, 'announcement:meet', '{"title":"Sesión 1","courseCode":"MEET-A"}')`,
      [ids.student, ids.course, ids.session],
    );
    await raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'announcement', 'in_app', false)", [ids.student]);
    assert.equal((await raw("SELECT 1 FROM pg_tables WHERE tablename = 'session_recordings'")).length, 0, 'no recordings table at 0039');
    assert.ok(!(await types()).includes('recording_available'));
    before0040 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0040 on top of existing data, which stays unchanged', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 56, 'migrations 0000–0055');
    assert.deepEqual(await snapshot(), before0040);
    const all = await types();
    assert.deepEqual(all.slice(all.indexOf('deadline_reminder'), all.indexOf('deadline_reminder') + 2), ['deadline_reminder', 'recording_available'], 'later migrations add after these (0054)');
  });

  it('the new type can be stored in notifications and preferences', async () => {
    await raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'recording_available', 'in_app', false)", [ids.student]);
    await raw(
      "INSERT INTO notifications (user_id, type, course_id, entity_id, dedupe_key, data) VALUES ($1, 'recording_available', $2, gen_random_uuid(), 'recording_available:upgrade', '{}')",
      [ids.student, ids.course],
    );
    await raw("DELETE FROM notifications WHERE dedupe_key = 'recording_available:upgrade'");
    await raw("DELETE FROM notification_preferences WHERE type = 'recording_available'");
  });

  it('a recording belongs to an event of its own course and carries a valid https link, title and position', async () => {
    const [{ id }] = (await recording(ids.session, ids.course)) as [{ id: string }];
    assert.ok(id);
    await assert.rejects(recording(ids.session, ids.otherCourse), { code: '23503' }, 'event of another course');
    await assert.rejects(recording(ids.session, ids.course, { url: 'http://video.example.edu/1' }), { code: '23514' });
    await assert.rejects(recording(ids.session, ids.course, { url: `https://video.example.edu/${'a'.repeat(2000)}` }), { code: '23514' });
    await assert.rejects(recording(ids.session, ids.course, { title: 'x'.repeat(201) }), { code: '23514' });
    await assert.rejects(recording(ids.session, ids.course, { title: '' }), { code: '23514' });
    await assert.rejects(recording(ids.session, ids.course, { position: 10 }), { code: '23514' });
    await assert.rejects(recording(ids.session, ids.course, { position: -1 }), { code: '23514' });
    await recording(ids.otherSession, ids.otherCourse, { position: 3 });
  });

  it('removing an event removes its recordings', async () => {
    await raw('DELETE FROM calendar_events WHERE id = $1', [ids.otherSession]);
    assert.equal((await raw('SELECT 1 FROM session_recordings WHERE event_id = $1', [ids.otherSession])).length, 0);
    assert.equal((await raw('SELECT 1 FROM session_recordings WHERE event_id = $1', [ids.session])).length, 1);
  });

  it('running the migrations again, or the 0040 SQL itself again, changes nothing', async () => {
    const columns = () => raw("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'session_recordings' ORDER BY column_name");
    const constraints = () => raw("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'session_recordings'::regclass ORDER BY conname");
    const indexes = () => raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'session_recordings' ORDER BY indexname");
    const shape = { columns: await columns(), constraints: await constraints(), indexes: await indexes(), types: await types() };
    const rows = await raw('SELECT * FROM session_recordings ORDER BY id');
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 56);
    const statements = (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint');
    for (const statement of statements) await raw(statement);
    assert.deepEqual({ columns: await columns(), constraints: await constraints(), indexes: await indexes(), types: await types() }, shape);
    assert.deepEqual(await raw('SELECT * FROM session_recordings ORDER BY id'), rows);
    assert.deepEqual(await snapshot(), { ...before0040, events: before0040.events!.filter((e) => (e as { id: string }).id !== ids.otherSession) });
  });
});
