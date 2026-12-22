/**
 * AP-MEET-04 upgrade check: a database at 0056 with an institution account and a class with a Google Meet is upgraded
 * with 0057. It only adds two empty tables: the connection and the class are unchanged, and a class without a host row
 * is on the institution account. Deleting a personal account keeps its classes (link-only); running the migrations, or
 * the 0057 SQL itself, again is safe and keeps the accounts. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { hostOf } from '../../src/integrations/live-class/accounts.js';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0057_meet_04_own_accounts';

describe('AP-MEET-04 upgrade from 0056 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = { user: randomUUID(), course: randomUUID(), event: randomUUID(), account: randomUUID() };
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = async () => ({ connection: await raw('SELECT * FROM google_meet_connection'), events: await raw('SELECT * FROM calendar_events'), spaces: await raw('SELECT * FROM calendar_event_meet_spaces') });
  const account = "INSERT INTO personal_meeting_accounts (id, user_id, platform, account_email, account_subject, tenant_id, scopes, refresh_token_enc, status, connected_at) VALUES ($1, $2, $3, 'own@academiapath.example', $4, $5, '{openid}', 'sealed', 'connected', now())";
  let before_: Awaited<ReturnType<typeof existing>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'teacher@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $2, 'UPG-057', 'Curso de prueba', 'published')", [ids.course, term!.id]);
    await raw(
      "INSERT INTO google_meet_connection (id, account_email, account_subject, scopes, refresh_token_enc, status, connected_by_user_id, connected_at) VALUES (1, 'shared@academiapath.example', '1', '{openid}', 'sealed', 'connected', $1, now())",
      [ids.user],
    );
    await raw(
      "INSERT INTO calendar_events (id, scope, course_id, title, all_day, starts_at, ends_at, time_zone, status, session_number, session_mode, join_url, created_by_user_id, updated_by_user_id) VALUES ($1, 'course', $2, 'Clase 1', false, now(), now() + interval '1 hour', 'America/Lima', 'published', 1, 'live_online', 'https://meet.google.com/aaa-bbbb-ccc', $3, $3)",
      [ids.event, ids.course, ids.user],
    );
    await raw("INSERT INTO calendar_event_meet_spaces (event_id, course_id, space_name, meeting_uri, access_type, auto_recording, created_by_user_id) VALUES ($1, $2, 'spaces/upgrade', 'https://meet.google.com/aaa-bbbb-ccc', 'TRUSTED', false, $3)", [ids.event, ids.course, ids.user]);
    before_ = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds two empty tables and changes nothing else: the class stays on the institution account', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 58);
    assert.deepEqual(await existing(), before_);
    assert.deepEqual([await raw('SELECT * FROM personal_meeting_accounts'), await raw('SELECT * FROM calendar_event_meeting_hosts')], [[], []]);
    assert.deepEqual(await hostOf(database.db, ids.event), { kind: 'shared' });
  });

  it('one account per person and platform; a tenant for Microsoft only', async () => {
    await raw(account, [ids.account, ids.user, 'google_meet', '2', null]);
    await assert.rejects(raw(account, [randomUUID(), ids.user, 'google_meet', '3', null]), { code: '23505' });
    await assert.rejects(raw(account, [randomUUID(), ids.user, 'microsoft_teams', '3', null]), { code: '23514' });
    await assert.rejects(raw(account, [randomUUID(), ids.user, 'zoom', '3', null]), { code: '23514' });
  });

  it('running the migrations or the 0057 SQL again keeps the accounts; deleting one leaves its classes link-only', async () => {
    await raw("INSERT INTO calendar_event_meeting_hosts (event_id, course_id, platform, host, personal_account_id, account_subject) VALUES ($1, $2, 'google_meet', 'personal', $3, '2')", [ids.event, ids.course, ids.account]);
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await hostOf(database.db, ids.event), { kind: 'personal', id: ids.account });
    await raw('DELETE FROM personal_meeting_accounts WHERE id = $1', [ids.account]);
    assert.deepEqual(await hostOf(database.db, ids.event), { kind: 'link_only' });
    assert.deepEqual(await existing(), before_);
  });
});
