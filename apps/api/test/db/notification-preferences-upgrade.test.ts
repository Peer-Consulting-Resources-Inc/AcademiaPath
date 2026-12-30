/**
 * AP-NOTIF-01 upgrade check: a database at 0037 holding users, a course and existing notifications is upgraded with
 * 0038 (notification preferences, the `deadline_reminder` type). Existing data is untouched, the new table works with
 * its defaults (no rows = everything on), and running the migrations again, or the 0038 SQL itself again, is safe.
 * Skipped unless TEST_DATABASE_URL is set; synthetic users only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0038_notification_preferences';

describe('notification preferences upgrade from 0037 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'ana' | 'luis' | 'course', string>;
  let notificationsBefore: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = () => raw('SELECT id, user_id, type, course_id, entity_id, dedupe_key, data, event_at, read_at FROM notifications ORDER BY id');

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name) VALUES ('notif.ana@academiapath.example', 'Ana', 'Quispe'), ('notif.luis@academiapath.example', 'Luis', 'Ccori') RETURNING id, email",
    );
    ids.ana = people.find((p) => p.email.startsWith('notif.ana'))!.id;
    ids.luis = people.find((p) => p.email.startsWith('notif.luis'))!.id;
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2026-2', '2026-II', '2026-08-17', '2026-12-11', 2026) RETURNING id");
    const [course] = await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'NOTIF-A', 'Curso', 'published') RETURNING id", [term!.id]);
    ids.course = course!.id;
    await raw("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'student'), ($1, $3, 'student')", [ids.course, ids.ana, ids.luis]);
    await raw(
      `INSERT INTO notifications (user_id, type, course_id, entity_id, dedupe_key, data, read_at) VALUES
       ($1, 'announcement', $3, gen_random_uuid(), 'announcement:one', '{"title":"Bienvenida","courseCode":"NOTIF-A"}', NULL),
       ($1, 'grade_released', $3, gen_random_uuid(), 'grade:one', '{"activityTitle":"Ensayo","courseCode":"NOTIF-A"}', now()),
       ($2, 'direct_message', $3, gen_random_uuid(), 'conversation:one', '{"senderName":"Docente"}', NULL)`,
      [ids.ana, ids.luis, ids.course],
    );
    notificationsBefore = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0038 on top of existing data, which stays unchanged', async () => {
    const applied = await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations');
    assert.equal(applied[0]!.n, 64, 'migrations 0000–0063 (0039 is AP-P1-CLOSE, 0040 AP-MEET-01, 0041 AP-RUBRIC-01, 0042 AP-RUBRIC-02, 0043 AP-ANALYTICS-01, 0044 AP-MEET-02, 0045 AP-AUDIT-01, 0046 AP-TUTOR-02, 0047 AP-FIX-02, 0048 AP-STUDY-01, 0049 AP-STUDY-02, 0050 AP-STUDY-03, 0051 AP-STUDY-07A, 0052 AP-TERM-01, 0053 AP-PROG-01, 0054 AP-MAIL-01, 0055 AP-MEET-03, 0056 AP-MAIL-02, 0057 AP-MEET-04, 0058 AP-PROG-02, 0059 AP-SCORM-02, 0060 AP-MEET-06, 0061 AP-REBUILD-01A, 0062 AP-MEET-08)');
    assert.deepEqual(await snapshot(), notificationsBefore);
    assert.equal((await raw("SELECT to_regclass('notification_preferences')::text AS t"))[0]!.t, 'notification_preferences');
  });

  it('adds the deadline_reminder type and a channel type that can grow (AP-MAIL-01 added email)', async () => {
    const types = await raw<{ v: string }>("SELECT unnest(enum_range(NULL::notification_type))::text AS v");
    assert.ok(types.map((t) => t.v).includes('deadline_reminder'));
    const channels = await raw<{ v: string }>("SELECT unnest(enum_range(NULL::notification_channel))::text AS v");
    assert.deepEqual(channels.map((c) => c.v), ['in_app', 'email']);
  });

  it('starts with no stored preferences (everything on) and stores one row per person, type and channel', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM notification_preferences'))[0]!.n, 0);
    await raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'deadline_reminder', 'in_app', false)", [ids.ana]);
    await assert.rejects(raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'deadline_reminder', 'in_app', true)", [ids.ana]), { code: '23505' });
    await assert.rejects(raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'announcement', 'sms', false)", [ids.ana]), { code: '22P02' });
    await assert.rejects(raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES (gen_random_uuid(), 'announcement', 'in_app', false)"), { code: '23503' });
    await assert.rejects(raw("INSERT INTO notification_preferences (user_id, type, channel) VALUES ($1, 'announcement', 'in_app')", [ids.ana]), { code: '23502' });
  });

  it('running the migrations again changes nothing', async () => {
    const preferences = await raw('SELECT * FROM notification_preferences ORDER BY id');
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 64);
    assert.deepEqual(await snapshot(), notificationsBefore);
    assert.deepEqual(await raw('SELECT * FROM notification_preferences ORDER BY id'), preferences);
  });

  it('the 0038 SQL itself can run again safely (idempotent statements)', async () => {
    const preferences = await raw('SELECT * FROM notification_preferences ORDER BY id');
    const statements = (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
    assert.ok(statements.length >= 3);
    for (const statement of statements) await raw(statement);
    assert.deepEqual(await raw('SELECT * FROM notification_preferences ORDER BY id'), preferences);
    assert.deepEqual(await snapshot(), notificationsBefore);
  });
});
