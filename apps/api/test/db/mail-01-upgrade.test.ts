/**
 * AP-MAIL-01 upgrade check: a database at 0053 with users, a Google connection, notifications and in-app preferences is
 * upgraded with 0054. It only adds: the live_class and course_added notification types, the email channel, the email
 * switch (no row: off) and an empty email outbox with its rules (one row per person and key; queued, sent or failed; at
 * most three attempts). Existing rows are unchanged; running the migrations, or the 0054 SQL itself, again is safe.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0054_mail_01_email';

describe('AP-MAIL-01 upgrade from 0053 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids: Record<string, string> = {};
  let before0054: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = async () => [
    await raw('SELECT * FROM notifications ORDER BY id'),
    await raw('SELECT * FROM notification_preferences ORDER BY id'),
    await raw('SELECT * FROM google_meet_connection'),
    await raw('SELECT id, email, preferred_locale, is_active FROM users ORDER BY id'),
  ];
  const values = async (type: string) => (await raw<{ v: string }>(`SELECT unnest(enum_range(NULL::${type}))::text AS v`)).map((row) => row.v);

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    ids.user = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('mail.one@academiapath.example', 'Ana', 'Quispe') RETURNING id"))[0]!.id;
    await raw(
      `INSERT INTO google_meet_connection (id, account_email, account_subject, scopes, refresh_token_enc, status, connected_at)
       VALUES (1, 'it.training@academiapath.example', '1087', ARRAY['openid', 'email'], 'sealed', 'connected', now())`,
    );
    await raw("INSERT INTO notifications (user_id, type, entity_id, dedupe_key, data) VALUES ($1, 'announcement', gen_random_uuid(), 'announcement:one', '{\"title\":\"Aviso\"}')", [ids.user]);
    await raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'announcement', 'in_app', false)", [ids.user]);
    before0054 = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds the two types, the email channel, the switch (off) and an empty outbox; existing rows are unchanged', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 58);
    assert.deepEqual(await existing(), before0054);
    const types = await values('notification_type');
    assert.ok(types.includes('live_class') && types.includes('course_added'));
    assert.deepEqual(await values('notification_channel'), ['in_app', 'email']);
    assert.deepEqual(await raw('SELECT * FROM email_settings'), [], 'no row: email is off');
    assert.deepEqual(await raw('SELECT * FROM email_outbox'), []);
  });

  it('enforces the outbox and switch rules', async () => {
    const insert = (key: string, extra = '', values = '') =>
      raw(`INSERT INTO email_outbox (user_id, dedupe_key, type, entity_id, link${extra}) VALUES ($1, $2, 'live_class', gen_random_uuid(), '/dashboard'${values})`, [ids.user, key]);
    await insert('live_class:one');
    const [row] = await raw<{ status: string; attempts: number; data: unknown }>("SELECT status, attempts, data FROM email_outbox WHERE dedupe_key = 'live_class:one'");
    assert.deepEqual(row, { status: 'queued', attempts: 0, data: {} });
    await assert.rejects(insert('live_class:one'), { code: '23505' });
    await assert.rejects(insert('live_class:two', ', status', ", 'bounced'"), { code: '23514' });
    await assert.rejects(insert('live_class:three', ', attempts', ', 4'), { code: '23514' });
    await assert.rejects(insert(''), { code: '23514' });
    await raw("INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, 'course_added', 'email', false)", [ids.user]);
    await raw('INSERT INTO email_settings (id, enabled) VALUES (1, true)');
    await assert.rejects(raw('INSERT INTO email_settings (id, enabled) VALUES (2, true)'), { code: '23514' });
    // Removing the person removes their queued emails.
    const other = (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ('mail.two@academiapath.example', 'Luis', 'Rojas') RETURNING id"))[0]!.id;
    await raw("INSERT INTO email_outbox (user_id, dedupe_key, type, entity_id, link) VALUES ($1, 'k', 'announcement', gen_random_uuid(), '/x')", [other]);
    await raw('DELETE FROM users WHERE id = $1', [other]);
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox WHERE user_id = $1', [other]))[0]!.n, 0);
  });

  it('running the migrations again, or the 0054 SQL itself again, changes nothing', async () => {
    const outbox = await raw('SELECT * FROM email_outbox ORDER BY id');
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 58);
    assert.deepEqual(await raw('SELECT * FROM email_outbox ORDER BY id'), outbox);
    assert.deepEqual(await values('notification_channel'), ['in_app', 'email']);
  });
});
