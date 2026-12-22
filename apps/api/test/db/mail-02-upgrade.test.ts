/**
 * AP-MAIL-02 upgrade check: a database at 0055 whose email notifications are on (AP-MAIL-01: through Google, the only
 * way then) is upgraded with 0056. It only adds the account email goes out from (`email_settings.sender`, Google or
 * Microsoft): email that is on keeps Google, so connecting Microsoft later changes nothing on its own. Running the
 * migrations, or the 0056 SQL itself, again is safe and keeps a later choice. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0056_mail_02_microsoft';

describe('AP-MAIL-02 upgrade from 0055 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const settings = () => raw('SELECT id, enabled, sender FROM email_settings');
  const rerun = async () => {
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
  };

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw('INSERT INTO email_settings (id, enabled, updated_at) VALUES (1, true, now())');
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('email that is on keeps Google', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 58);
    assert.deepEqual(await settings(), [{ id: 1, enabled: true, sender: 'google' }]);
  });

  it('only Google or Microsoft (or none) can be the sender', async () => {
    await assert.rejects(raw("UPDATE email_settings SET sender = 'zoom'"), { code: '23514' });
    await raw("UPDATE email_settings SET sender = 'microsoft'");
    await raw('UPDATE email_settings SET sender = NULL, enabled = false');
    assert.deepEqual(await settings(), [{ id: 1, enabled: false, sender: null }]);
  });

  it('running the migrations again, or the 0056 SQL itself again, keeps the choice', async () => {
    await raw("UPDATE email_settings SET sender = 'microsoft', enabled = true");
    await migrate(database.db, { migrationsFolder });
    await rerun();
    assert.deepEqual(await settings(), [{ id: 1, enabled: true, sender: 'microsoft' }]);
    await raw('UPDATE email_settings SET sender = NULL, enabled = false');
    await rerun();
    assert.deepEqual(await settings(), [{ id: 1, enabled: false, sender: null }], 'email that is off has no sender until one is chosen or email is turned on');
  });
});
