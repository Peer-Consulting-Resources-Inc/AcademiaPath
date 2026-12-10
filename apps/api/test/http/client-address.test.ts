/**
 * AP-SEC-06: the real client address behind the web proxy, for rate limits, audit records and request logs.
 *
 * - TRUST_PROXY stays as it was (unset in the deployment; hop counts refused): X-Forwarded-For is never used by
 *   itself, so a client cannot choose its address by sending one.
 * - The web app calls the API for the browser and forwards the browser's address in X-AP-Client-IP with the shared
 *   X-AP-Proxy-Token. `clientAddress(request)` uses that address only when the token matches API_PROXY_TOKEN (at least
 *   32 bytes, compared in constant time) and the address is a plain IPv4/IPv6 literal; otherwise both headers are
 *   ignored and `request.ip` is used.
 * - Sign-in and activation limits, audit records and request log lines use `clientAddress`; the token is never logged.
 *
 * The configuration and helper tests need no database; the rate-limit and audit tests are skipped unless
 * TEST_DATABASE_URL is set. Synthetic accounts and documentation addresses (RFC 5737, RFC 3849) only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type BuildAppOptions } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { loadConfig } from '../../src/config.js';
import { createDatabase } from '../../src/db/client.js';
import { auditLog, userCredentials, users } from '../../src/db/schema/index.js';
import { clientAddress } from '../../src/http/client-address.js';
import { createWorld, type World } from '../helpers/authz.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';
import { multipartBody } from '../helpers/documents.js';

const ORIGIN = 'http://localhost:3000';
const TOKEN = randomBytes(32).toString('hex');
const OTHER_TOKEN = randomBytes(32).toString('hex');
const A = '203.0.113.10';
const B = '203.0.113.20';
const V6 = '2001:db8::7';
/** light-my-request's default peer address: the connecting proxy (the web app, or Google's front end). */
const PEER = '127.0.0.1';

const proxied = (address: string, token = TOKEN) => ({ 'x-ap-client-ip': address, 'x-ap-proxy-token': token });
type LogLine = Record<string, unknown> & { level?: number; msg?: string; req?: { remoteAddress?: string } };

describe('client address configuration (AP-SEC-06, unit)', () => {
  it('TRUST_PROXY still refuses hop counts and "true" (unchanged by AP-SEC-06)', () => {
    assert.equal(loadConfig({}).trustProxy, false);
    for (const bad of ['1', '2', 'true']) assert.throws(() => loadConfig({ TRUST_PROXY: bad }), /TRUST_PROXY/, bad);
  });

  it('API_PROXY_TOKEN turns the forwarded client address on only with at least 32 bytes', () => {
    assert.deepEqual([loadConfig({}).proxyToken, loadConfig({}).proxyTokenTooShort], [null, false]);
    assert.deepEqual([loadConfig({ API_PROXY_TOKEN: '' }).proxyToken, loadConfig({ API_PROXY_TOKEN: '  ' }).proxyTokenTooShort], [null, false]);
    assert.equal(loadConfig({ API_PROXY_TOKEN: TOKEN }).proxyToken, TOKEN);
    assert.equal(loadConfig({ API_PROXY_TOKEN: ` ${TOKEN}\n` }).proxyToken, TOKEN, 'surrounding whitespace is not part of the token');
    assert.equal(loadConfig({ API_PROXY_TOKEN: 'x'.repeat(32) }).proxyToken, 'x'.repeat(32));
    const short = loadConfig({ API_PROXY_TOKEN: 'x'.repeat(31) });
    assert.deepEqual([short.proxyToken, short.proxyTokenTooShort], [null, true], 'too short: the feature stays off');
  });
});

describe('clientAddress(request) (AP-SEC-06, no database)', () => {
  const closers: Array<() => Promise<unknown>> = [];
  after(async () => {
    for (const close of closers) await close();
  });

  /** An app (on a database that is never reached) with a test route that reports clientAddress and request.ip. */
  const makeApp = async (env: Record<string, string>, lines?: LogLine[]) => {
    const database = createDatabase('postgresql://client-address@127.0.0.1:1/none');
    const app = buildApp({
      config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, ...env }),
      database: database.db,
      ...(lines ? { logger: { level: 'info', stream: { write: (line: string) => void lines.push(JSON.parse(line) as LogLine) } } } : {}),
    });
    app.get('/api/v1/__test/address', async (request) => ({ address: clientAddress(request), ip: request.ip }));
    await app.ready();
    closers.push(async () => (await app.close(), await database.pool.end()));
    return async (headers: Record<string, string | string[]> = {}, remoteAddress?: string) =>
      (await app.inject({ method: 'GET', url: '/api/v1/__test/address', headers, ...(remoteAddress ? { remoteAddress } : {}) })).json() as { address: string; ip: string };
  };

  it('with the matching token, the forwarded IPv4 or IPv6 literal is the client address', async () => {
    const address = await makeApp({ API_PROXY_TOKEN: TOKEN });
    assert.deepEqual(await address(proxied(A)), { address: A, ip: PEER });
    assert.deepEqual(await address(proxied(V6)), { address: V6, ip: PEER });
    assert.deepEqual(await address(proxied('::ffff:198.51.100.4')), { address: '::ffff:198.51.100.4', ip: PEER });
  });

  it('ignores both headers without the matching token: missing, wrong, repeated, or none configured', async () => {
    const address = await makeApp({ API_PROXY_TOKEN: TOKEN });
    const cases: Array<Record<string, string | string[]>> = [
      { 'x-ap-client-ip': A },
      proxied(A, OTHER_TOKEN),
      proxied(A, TOKEN.slice(0, -1)),
      proxied(A, `${TOKEN}0`),
      proxied(A, TOKEN.toUpperCase()),
      proxied(A, ''),
      { 'x-ap-client-ip': A, 'x-ap-proxy-token': [TOKEN, TOKEN] },
      { 'x-ap-client-ip': [A, B], 'x-ap-proxy-token': TOKEN },
    ];
    for (const headers of cases) {
      assert.deepEqual(await address(headers), { address: PEER, ip: PEER }, JSON.stringify(headers));
    }
    for (const env of [{}, { API_PROXY_TOKEN: TOKEN.slice(0, 31) }] as Array<Record<string, string>>) {
      const unconfigured = await makeApp(env);
      assert.deepEqual(await unconfigured(proxied(A, env.API_PROXY_TOKEN ?? TOKEN)), { address: PEER, ip: PEER }, JSON.stringify(env));
    }
  });

  it('ignores a malformed forwarded address, even with the matching token', async () => {
    const address = await makeApp({ API_PROXY_TOKEN: TOKEN });
    for (const bad of ['', 'not-an-ip', `${A}, ${B}`, ` ${A}`, `${A}:443`, '203.0.113.300', '0203.0.113.1', 'fe80::1%eth0', `[${V6}]`, 'localhost']) {
      assert.deepEqual(await address(proxied(bad)), { address: PEER, ip: PEER }, JSON.stringify(bad));
    }
  });

  it('X-Forwarded-For is never used by itself: a client cannot choose its address', async () => {
    const address = await makeApp({ API_PROXY_TOKEN: TOKEN });
    assert.deepEqual(await address({ 'x-forwarded-for': A }, '192.0.2.10'), { address: '192.0.2.10', ip: '192.0.2.10' });
    assert.deepEqual(await address({ 'x-forwarded-for': `${B}, ${A}` }), { address: PEER, ip: PEER });
    // Through the web app, the forwarded address wins whatever X-Forwarded-For says.
    assert.deepEqual(await address({ 'x-forwarded-for': `${B}, 198.51.100.9`, ...proxied(A) }), { address: A, ip: PEER });
  });

  it('says once at startup whether forwarded addresses are used, never the token', async () => {
    const startupLines = async (env: Record<string, string>) => {
      const lines: LogLine[] = [];
      await makeApp(env, lines);
      return lines.filter((line) => String(line.msg).startsWith('Client addresses:')).map((line) => [line.level, line.msg, line.forwardedByWebProxy]);
    };
    assert.deepEqual(await startupLines({ API_PROXY_TOKEN: TOKEN }), [[30, 'Client addresses: addresses forwarded by the web proxy are used', true]]);
    assert.deepEqual(await startupLines({}), [[30, 'Client addresses: API_PROXY_TOKEN is not set, so addresses forwarded by the web proxy are ignored', false]]);
    const short = TOKEN.slice(0, 31);
    const lines = await startupLines({ API_PROXY_TOKEN: short });
    assert.deepEqual(lines, [[40, 'Client addresses: API_PROXY_TOKEN is shorter than 32 bytes, so addresses forwarded by the web proxy are ignored', false]]);
    assert.ok(!JSON.stringify(lines).includes(short) && !JSON.stringify(lines).includes(TOKEN));
  });

  it('request log lines carry the client address, and the proxy token is never logged', async () => {
    const lines: LogLine[] = [];
    const address = await makeApp({ API_PROXY_TOKEN: TOKEN }, lines);
    await address(proxied(A));
    await address(proxied(B, OTHER_TOKEN));
    const incoming = lines.filter((line) => line.msg === 'incoming request');
    assert.deepEqual(
      incoming.map((line) => line.req?.remoteAddress),
      [A, PEER],
    );
    const all = JSON.stringify(lines);
    for (const secret of [TOKEN, OTHER_TOKEN]) assert.ok(!all.includes(secret), 'the token is not in the logs');
  });
});

describe('client address for rate limits and audit records (AP-SEC-06, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  const PASSWORD = randomBytes(18).toString('base64url');
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let passwordHash: string;
  let seq = 0;
  const apps: Array<ReturnType<typeof buildApp>> = [];

  const makeApp = (env: NodeJS.ProcessEnv = {}, options: Partial<BuildAppOptions> = {}) => {
    const app = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, LOGIN_RATE_LIMIT_MAX: '3', ...env }), database: database.db, ...options });
    apps.push(app);
    return app;
  };
  const createAccount = async (values: Partial<typeof users.$inferInsert> = {}) => {
    seq += 1;
    const email = `client-address-${seq}@academiapath.example`;
    const [user] = await database.db.insert(users).values({ email, givenName: 'Client', familyName: `Address ${seq}`, ...values }).returning();
    await database.db.insert(userCredentials).values({ userId: user!.id, passwordHash });
    return { email, id: user!.id };
  };
  const login = (app: ReturnType<typeof buildApp>, email: string, headers: Record<string, string> = {}, password = 'wrong-password') =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: ORIGIN, ...headers }, payload: { email, password } });
  /** Status codes of attempts made one after another (in order, never concurrently). */
  const statuses = async (attempts: Array<() => Promise<LightMyRequestResponse>>) => {
    const result: number[] = [];
    for (const attempt of attempts) result.push((await attempt()).statusCode);
    return result;
  };
  const auditedIps = async (action: string, entityId: string) =>
    (await database.db.select({ ip: auditLog.ipAddress }).from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.entityId, entityId)))).map((row) => row.ip);

  before(async () => {
    database = await createTestDatabase();
    passwordHash = await hashPassword(PASSWORD);
  });
  after(async () => {
    for (const app of apps) await app.close();
    await database?.drop();
  });

  it('with the token, each client address has its own sign-in limit: a lockout from A leaves B free', async () => {
    const app = makeApp({ API_PROXY_TOKEN: TOKEN });
    const { email } = await createAccount();
    const fromA = () => login(app, email, proxied('203.0.113.31'));
    assert.deepEqual(await statuses([fromA, fromA, fromA, fromA]), [401, 401, 401, 429]);
    assert.equal((await login(app, email, proxied('203.0.113.31'), PASSWORD)).statusCode, 429, 'A stays locked out, even with the right password');
    assert.equal((await login(app, email, proxied('203.0.113.32'))).statusCode, 401, 'B still gets its own attempts');
    assert.equal((await login(app, email, proxied('203.0.113.32'), PASSWORD)).statusCode, 200, 'and B can sign in');
  });

  it('without a valid token (missing, wrong, or none configured), forwarded addresses share the peer bucket', async () => {
    const cases: Array<[NodeJS.ProcessEnv, (address: string) => Record<string, string>]> = [
      [{ API_PROXY_TOKEN: TOKEN }, (address) => ({ 'x-ap-client-ip': address })],
      [{ API_PROXY_TOKEN: TOKEN }, (address) => proxied(address, OTHER_TOKEN)],
      [{}, (address) => proxied(address)],
      [{ API_PROXY_TOKEN: TOKEN.slice(0, 31) }, (address) => proxied(address, TOKEN.slice(0, 31))],
    ];
    for (const [env, headers] of cases) {
      const app = makeApp(env);
      const { email } = await createAccount();
      // Every attempt claims a different client address; they are all counted together, for the connecting peer.
      assert.deepEqual(
        await statuses(['203.0.113.41', '203.0.113.42', '203.0.113.43', '203.0.113.44'].map((address) => () => login(app, email, headers(address)))),
        [401, 401, 401, 429],
        JSON.stringify(env),
      );
    }
  });

  it('a malformed forwarded address is ignored, even with the token', async () => {
    const app = makeApp({ API_PROXY_TOKEN: TOKEN });
    const { email } = await createAccount();
    assert.deepEqual(await statuses(['not-an-ip', `${A}, ${B}`, '203.0.113.300', 'fe80::1%eth0'].map((bad) => () => login(app, email, proxied(bad)))), [401, 401, 401, 429]);
  });

  it('a spoofed X-Forwarded-For never creates a new bucket (callers of the API URL itself share one)', async () => {
    const app = makeApp({ API_PROXY_TOKEN: TOKEN });
    const { email } = await createAccount();
    const via = (forwarded: string) => login(app, email, { 'x-forwarded-for': forwarded });
    assert.deepEqual(await statuses(['192.0.2.1', '192.0.2.2, 203.0.113.51', '203.0.113.52', '192.0.2.3'].map((forwarded) => () => via(forwarded))), [401, 401, 401, 429]);
  });

  it('activation limits are per client address too (AP-ENROLL-02: 200 per 15 minutes, whatever the token)', async () => {
    const app = makeApp({ API_PROXY_TOKEN: TOKEN });
    const attempt = (address: string, n: number) =>
      app.inject({ method: 'POST', url: '/api/v1/auth/activation/preview', headers: { origin: ORIGIN, ...proxied(address) }, payload: { token: `${String(n).padStart(3, '0')}${'y'.repeat(40)}` } });
    const first = await statuses(Array.from({ length: 200 }, (_, n) => () => attempt('203.0.113.61', n)));
    assert.ok(first.every((status) => status === 400), 'the first 200 are answered');
    assert.equal((await attempt('203.0.113.61', 999)).statusCode, 429);
    assert.equal((await attempt('203.0.113.62', 999)).statusCode, 400, 'another client is not refused');
  });

  it('audit records carry the client address (sign-in, sign-out and audited changes); the peer without a valid token', async () => {
    const app = makeApp({ API_PROXY_TOKEN: TOKEN, LOGIN_RATE_LIMIT_MAX: '1000' });
    const admin = await createAccount({ systemRole: 'administrator' });
    const signedIn = await login(app, admin.email, proxied('198.51.100.71'), PASSWORD);
    assert.equal(signedIn.statusCode, 200, signedIn.body);
    const session = signedIn.cookies.find((cookie) => cookie.name === 'ap_session')!.value;
    const csrf = (signedIn.json() as { csrfToken: string }).csrfToken;
    const write = (url: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url, headers: { origin: ORIGIN, 'x-csrf-token': csrf, ...headers }, cookies: { ap_session: session } });

    // An audited change (recordAudit): reactivating an account.
    const inactive = await createAccount({ isActive: false });
    assert.equal((await write(`/api/v1/users/${inactive.id}/reactivate`, proxied(V6))).statusCode, 200);
    assert.equal((await write('/api/v1/auth/logout', proxied('198.51.100.73', OTHER_TOKEN))).statusCode, 204);

    assert.deepEqual(await auditedIps('auth.login', admin.id), ['198.51.100.71']);
    assert.deepEqual(await auditedIps('user.reactivated', inactive.id), [V6]);
    assert.deepEqual(await auditedIps('auth.logout', admin.id), [PEER], 'a wrong token: the connecting peer is recorded');
  });
});

describe('multipart uploads: browser X-AP-* headers reach the API and are ignored without the token (AP-SEC-06, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  // The web app's proxy step does not run for multipart requests (so uploads stream to the API), which means it neither
  // removes X-AP-* headers a browser adds to an upload nor adds its own: the API's token check is what protects them.
  let world: World;
  let storage: string;
  let tokenApp: ReturnType<typeof buildApp>;
  before(async () => {
    world = await createWorld();
    storage = await mkdtemp(join(tmpdir(), 'ap-client-address-'));
    tokenApp = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, API_PROXY_TOKEN: TOKEN, DOCUMENT_STORAGE_DIR: storage }), database: world.database.db });
    await tokenApp.ready();
  });
  after(async () => {
    await tokenApp?.close();
    await world?.close();
    if (storage) await rm(storage, { recursive: true, force: true });
  });

  /** A refused upload (a .txt file: 415, nothing stored), which is audited with the client address. */
  const auditedUploadAddress = async (headers: Record<string, string>) => {
    const instructor = world.sessionOf('instructor');
    const fileName = `client-address-${randomBytes(4).toString('hex')}.txt`;
    const { payload, contentType } = multipartBody([{ name: 'title', value: 'Client address check' }, { name: 'file', filename: fileName, data: Buffer.from('not a course document') }]);
    const res = await tokenApp.inject({
      method: 'POST',
      url: `/api/v1/courses/${world.courses.A.id}/sections/${world.courses.A.sectionId}/documents`,
      payload,
      cookies: { ap_session: instructor.token },
      headers: { 'content-type': contentType, 'x-csrf-token': instructor.csrfToken, origin: ORIGIN, ...headers },
    });
    assert.equal(res.statusCode, 415, res.body);
    const { rows } = await world.database.pool.query<{ ip: string }>(
      `SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'document.upload_rejected' AND metadata->'after'->>'fileName' = $1`,
      [fileName],
    );
    assert.equal(rows.length, 1);
    return rows[0]!.ip;
  };

  it('a forged or missing token: the browser-supplied address is ignored and the connecting peer is audited', async () => {
    assert.equal(await auditedUploadAddress({ 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': 'forged-token-forged-token-forged-token' }), PEER);
    assert.equal(await auditedUploadAddress({ 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': OTHER_TOKEN }), PEER);
    assert.equal(await auditedUploadAddress({ 'x-ap-client-ip': '192.0.2.66' }), PEER);
    assert.equal(await auditedUploadAddress({}), PEER);
  });

  it('only the holder of the token can set it (the web app no longer does, for uploads)', async () => {
    assert.equal(await auditedUploadAddress(proxied('192.0.2.67')), '192.0.2.67');
  });
});
