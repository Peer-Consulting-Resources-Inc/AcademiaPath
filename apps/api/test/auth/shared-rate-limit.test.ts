/**
 * AP-P1-CLOSE: sign-in and account-activation attempts are counted in PostgreSQL, so every API instance enforces the
 * same limits (before, each instance counted in its own memory and N instances allowed N times the attempts). Limits,
 * keys and responses are unchanged: LOGIN_RATE_LIMIT_MAX attempts per client address and email in fixed windows of
 * LOGIN_RATE_LIMIT_WINDOW_MINUTES, then 429 RATE_LIMITED. Activation (AP-ENROLL-02): 10 attempts per invitation token
 * and 200 per client address in 15 minutes, each counter shared by the instances too. Counters store
 * only SHA-256 digests, expired ones are pruned inline, and when the database cannot be reached each instance counts
 * in memory exactly as before. Other rate-limited routes keep counting per instance.
 * Skipped unless TEST_DATABASE_URL is set; synthetic accounts only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type BuildAppOptions } from '../../src/app.js';
import { ACTIVATION_LIMITS } from '../../src/routes/auth.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { createDatabase } from '../../src/db/client.js';
import { userCredentials, users } from '../../src/db/schema/index.js';
import { SHARED_RATE_LIMIT_PRUNE_BATCH, sharedRateLimitStore } from '../../src/http/shared-rate-limit.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';

const PASSWORD = randomBytes(18).toString('base64url');
const ORIGIN = 'http://localhost:3000';
const MAX = 3;
const WINDOW_MS = 15 * 60_000;

type App = ReturnType<typeof buildApp>;

function expectError(res: LightMyRequestResponse, statusCode: number, code: string) {
  assert.equal(res.statusCode, statusCode, res.body);
  assert.match(String(res.headers['content-type']), /^application\/problem\+json/);
  const problem = res.json();
  assert.equal(problem.title, STATUS_CODES[statusCode]);
  assert.equal(problem.code, code, res.body);
}

describe('shared sign-in and activation rate limits (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let passwordHash: string;
  let now = new Date();
  let seq = 0;
  const apps: App[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const counters = () => raw<{ key: string; hits: number; expires_at: Date }>('SELECT key, hits, expires_at FROM auth_rate_limits ORDER BY hits DESC, key');

  /** One API instance; every instance of a test shares the database and the (controlled) clock. */
  const makeApp = (env: NodeJS.ProcessEnv = {}, options: Partial<BuildAppOptions> = {}) => {
    const app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: String(MAX), LOGIN_RATE_LIMIT_WINDOW_MINUTES: '15', ...env }),
      database: database.db,
      clock: () => now,
      ...options,
    });
    apps.push(app);
    return app;
  };

  const createAccount = async () => {
    seq += 1;
    const email = `shared${seq}@academiapath.example`;
    const [user] = await database.db.insert(users).values({ email, givenName: 'Test', familyName: `Shared ${seq}` }).returning();
    await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash });
    return email;
  };

  const login = (app: App, email: string, password = 'wrong-password', remoteAddress?: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: ORIGIN }, payload: { email, password }, ...(remoteAddress ? { remoteAddress } : {}) });

  before(async () => {
    database = await createTestDatabase();
    passwordHash = await hashPassword(PASSWORD);
  });

  beforeEach(async () => {
    now = new Date();
    await raw('DELETE FROM auth_rate_limits');
  });

  after(async () => {
    for (const app of apps) await app.close();
    await database?.drop();
  });

  it('is enforced across two separate API instances sharing one database (and by any new instance)', async () => {
    const email = await createAccount();
    const [a, b] = [makeApp(), makeApp()];
    expectError(await login(a, email), 401, 'INVALID_CREDENTIALS');
    expectError(await login(b, email), 401, 'INVALID_CREDENTIALS');
    const third = await login(a, email);
    expectError(third, 401, 'INVALID_CREDENTIALS');
    assert.equal(third.headers['x-ratelimit-remaining'], '0');
    const blocked = await login(b, email);
    expectError(blocked, 429, 'RATE_LIMITED');
    assert.equal(blocked.json().detail, 'Too many attempts. Try again later.');
    assert.equal(blocked.headers['retry-after'], String(WINDOW_MS / 1000), 'Retry-After: the rest of the window');
    expectError(await login(a, email.toUpperCase(), PASSWORD), 429, 'RATE_LIMITED');
    expectError(await login(makeApp(), email, PASSWORD), 429, 'RATE_LIMITED');
    // Another client address, or another account from this address, has its own counter.
    assert.equal((await login(b, email, PASSWORD, '198.51.100.20')).statusCode, 200);
    assert.equal((await login(a, await createAccount(), PASSWORD)).statusCode, 200);

    const rows = await counters();
    assert.deepEqual(rows.map((r) => r.hits), [6, 1, 1]);
    for (const row of rows) assert.match(row.key, /^[0-9a-f]{64}$/, 'only a digest of the route and client key is stored');
    assert.ok(!JSON.stringify(rows).includes('@') && !JSON.stringify(rows).includes('127.0.0.1'));
    assert.equal(rows[0]!.expires_at.getTime(), now.getTime() + WINDOW_MS);
  });

  it('resets when the window ends, on every instance', async () => {
    const email = await createAccount();
    const [a, b] = [makeApp(), makeApp()];
    for (let attempt = 0; attempt < MAX; attempt += 1) expectError(await login(a, email), 401, 'INVALID_CREDENTIALS');
    expectError(await login(b, email), 429, 'RATE_LIMITED');
    const opened = now.getTime();
    now = new Date(opened + WINDOW_MS - 1_000);
    const late = await login(a, email);
    expectError(late, 429, 'RATE_LIMITED');
    assert.equal(late.headers['retry-after'], '1');
    now = new Date(opened + WINDOW_MS);
    const fresh = await login(b, email);
    expectError(fresh, 401, 'INVALID_CREDENTIALS');
    assert.equal(fresh.headers['x-ratelimit-remaining'], String(MAX - 1), 'a new window starts at one attempt');
    assert.equal(fresh.headers['x-ratelimit-reset'], String(WINDOW_MS / 1000));
    assert.equal((await login(a, email, PASSWORD)).statusCode, 200);
    assert.deepEqual((await counters()).map((r) => r.hits), [2]);
  });

  it('does not reveal whether an account exists: same statuses, codes and headers, and one counter each', async () => {
    const known = await createAccount();
    const unknown = `nobody${seq}@academiapath.example`;
    const a = makeApp();
    const trace = async (email: string) => {
      const steps = [];
      for (let attempt = 0; attempt < MAX + 2; attempt += 1) {
        const res = await login(a, email);
        steps.push([res.statusCode, res.json().code, res.headers['x-ratelimit-limit'], res.headers['x-ratelimit-remaining'], res.headers['x-ratelimit-reset'], res.headers['retry-after'] ?? null]);
      }
      return steps;
    };
    const forKnown = await trace(known);
    assert.deepEqual(forKnown.map((s) => s[0]), [401, 401, 401, 429, 429]);
    assert.deepEqual(await trace(unknown), forKnown);
    assert.deepEqual((await counters()).map((r) => r.hits), [MAX + 2, MAX + 2]);
  });

  it('counts concurrent attempts exactly once each, across instances', async () => {
    const email = await createAccount();
    const [a, b] = [makeApp(), makeApp()];
    const results = await Promise.all(Array.from({ length: 24 }, (_, n) => login(n % 2 ? a : b, email)));
    const allowed = results.filter((r) => r.statusCode === 401);
    assert.equal(allowed.length, MAX, 'exactly the limit gets through');
    assert.equal(results.filter((r) => r.statusCode === 429).length, 24 - MAX);
    assert.deepEqual(allowed.map((r) => r.headers['x-ratelimit-remaining']).sort(), ['0', '1', '2']);
    assert.deepEqual((await counters()).map((r) => r.hits), [24]);

    // The store itself: 40 simultaneous increments of one key return 1..40, each exactly once.
    const Store = sharedRateLimitStore({ db: database.db, now: () => now, routes: new Set(['/probe']), onUnavailable: (error) => assert.fail(String(error)) });
    const store = new Store({}).child({ routeInfo: { url: '/probe' } });
    const incr = () => new Promise<number>((resolve, reject) => store.incr('probe', (error, result) => (error ? reject(error) : resolve(result!.current)), WINDOW_MS, MAX));
    const counts = await Promise.all(Array.from({ length: 40 }, incr));
    assert.deepEqual(counts.sort((x, y) => x - y), Array.from({ length: 40 }, (_, n) => n + 1));
  });

  it('shares the activation limits too (AP-ENROLL-02: per token and per client address, one pair of counters per route)', async () => {
    const [a, b] = [makeApp(), makeApp()];
    const preview = (app: App) =>
      app.inject({ method: 'POST', url: '/api/v1/auth/activation/preview', headers: { origin: ORIGIN }, payload: { token: 'y'.repeat(43) }, remoteAddress: '203.0.113.50' });
    for (let attempt = 0; attempt < ACTIVATION_LIMITS.perToken; attempt += 1) expectError(await preview(attempt % 2 ? a : b), 400, 'INVITATION_INVALID');
    expectError(await preview(a), 429, 'RATE_LIMITED');
    expectError(await preview(b), 429, 'RATE_LIMITED');
    const activate = await a.inject({ method: 'POST', url: '/api/v1/auth/activate', headers: { origin: ORIGIN }, payload: { token: 'y'.repeat(43), password: 'a-long-enough-new-password' }, remoteAddress: '203.0.113.50' });
    expectError(activate, 400, 'INVITATION_INVALID');
    // Preview: the address and the token counters both saw 12 attempts; activation: 1 each.
    assert.deepEqual((await counters()).map((r) => r.hits), [ACTIVATION_LIMITS.perToken + 2, ACTIVATION_LIMITS.perToken + 2, 1, 1]);
  });

  it('leaves the other rate-limited routes counting on each instance, as before', async () => {
    const a = makeApp();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await a.inject({ method: 'GET', url: `/api/v1/certificates/verify/${'z'.repeat(43)}` });
      assert.equal(res.headers['x-ratelimit-limit'], '60', res.body);
    }
    assert.deepEqual(await counters(), [], 'certificate verification is not counted in the database');
  });

  it('prunes expired counters as attempts arrive (at most a batch per attempt; no scheduled job)', async () => {
    const expired = new Date(now.getTime() - 60_000);
    await raw(
      `INSERT INTO auth_rate_limits (key, hits, expires_at)
       SELECT encode(sha256(convert_to('expired-' || n, 'UTF8')), 'hex'), 3, $1 FROM generate_series(1, $2::int) AS n`,
      [expired, SHARED_RATE_LIMIT_PRUNE_BATCH + 50],
    );
    await raw("INSERT INTO auth_rate_limits (key, hits, expires_at) VALUES ($1, 2, $2)", ['e'.repeat(64), new Date(now.getTime() + 60_000)]);
    const a = makeApp();
    const email = await createAccount();
    await login(a, email);
    const remaining = await raw<{ n: number }>('SELECT count(*)::int AS n FROM auth_rate_limits WHERE expires_at <= $1', [now]);
    assert.equal(remaining[0]!.n, 50, `one attempt prunes ${SHARED_RATE_LIMIT_PRUNE_BATCH} expired counters`);
    await login(a, email);
    assert.deepEqual((await counters()).map((r) => r.hits), [2, 2], 'the live counter and the attempts’ own counter remain');
  });

  it('with the database unreachable, each instance counts in memory exactly as before (500, then 429) and logs a warning', async () => {
    const unreachable = createDatabase('postgresql://probe@127.0.0.1:1/none');
    unreachable.pool.on('error', () => {});
    const lines: string[] = [];
    const down = makeApp({}, { database: unreachable.db, clock: () => new Date(), logger: { level: 'warn', stream: { write: (line: string) => void lines.push(line) } } });
    try {
      const email = 'down@academiapath.example';
      const CLIENT = '192.0.2.77';
      const seen = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const res = await login(down, email, PASSWORD, CLIENT);
        seen.push([res.statusCode, res.json().code, res.headers['x-ratelimit-remaining']]);
      }
      // Measured before AP-P1-CLOSE with the same settings: the attempt is counted, then the sign-in itself fails.
      assert.deepEqual(seen, [
        [500, 'INTERNAL_ERROR', '2'],
        [500, 'INTERNAL_ERROR', '1'],
        [500, 'INTERNAL_ERROR', '0'],
        [429, 'RATE_LIMITED', '0'],
        [429, 'RATE_LIMITED', '0'],
      ]);
      const preview = await down.inject({ method: 'POST', url: '/api/v1/auth/activation/preview', headers: { origin: ORIGIN }, payload: { token: 'a'.repeat(43) } });
      expectError(preview, 500, 'INTERNAL_ERROR');
      const warnings = lines.map((line) => JSON.parse(line)).filter((entry) => /shared rate-limit store is unavailable/.test(entry.msg));
      assert.ok(warnings.length >= 5, lines.join('\n'));
      assert.equal(warnings[0].severity, 'WARNING');
      assert.equal(warnings[0].rateLimitRoute, '/api/v1/auth/login');
      const logged = JSON.stringify(warnings);
      assert.ok(!logged.includes(email) && !logged.includes(PASSWORD) && !logged.includes(CLIENT), `no email, password or client address in the warnings: ${logged}`);
    } finally {
      await down.close();
      await unreachable.pool.end();
    }
  });
});
