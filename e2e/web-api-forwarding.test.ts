/**
 * AP-SEC-06, web side. The browser reaches the API only through the web app's `/api/*` rewrite (JSON calls, uploads
 * and downloads alike; there are no route handlers, server actions or server-side API calls), and `src/proxy.ts` runs
 * on the small ones of known length. It removes any X-AP-Client-IP / X-AP-Proxy-Token the browser sent and, with
 * API_PROXY_TOKEN configured, sends the X-Forwarded-For entry CLIENT_IP_PROXY_HOPS places from the right (default 1,
 * the one Google's front end appends; never a client-supplied one further left) with the token.
 *
 * The proxy step runs only for requests below 1,000,000 bytes with a declared length, never for multipart uploads
 * (Next.js holds the body of every request it runs for in memory first). Everything else streams to the API as on main:
 * an unauthorized or oversized request is refused before it is sent, and its audit record carries the shared address.
 *
 * Unit tests of the header rules and of the proxy matcher; then the same rules through the real web proxy and API
 * (e2e/run.sh gives both the same random token; the API's audit records show which address arrived), a second web
 * server from the same build with CLIENT_IP_PROXY_HOPS=2, uploads near the proxy's 27 MiB body limit, an unauthorized
 * 26 MiB upload, an oversized JSON body and a download.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { hashPassword } from '../apps/api/src/auth/password.ts';
import { largeValidPackage } from '../apps/api/test/helpers/scorm.ts';
import { exactPdf } from '../apps/api/test/helpers/uploads.ts';
import { apiRequestHeaders, forwardedClientAddress, parseClientIpProxyHops } from '../apps/web/src/lib/api-forwarding.ts';
import { config as proxyConfig } from '../apps/web/src/proxy.ts';
import { API, BASE } from './support.ts';

const WEB_DIR = fileURLToPath(new URL('../apps/web/', import.meta.url));
const { unstable_doesMiddlewareMatch: matches } = createRequire(join(WEB_DIR, 'package.json'))('next/experimental/testing/server') as {
  unstable_doesMiddlewareMatch: (options: { config: unknown; url: string; headers?: Record<string, string> }) => boolean;
};

const TOKEN = 'f'.repeat(64);
const CLIENT = '203.0.113.9';
const forwarded = (headers: Headers) => ({ client: headers.get('x-ap-client-ip'), token: headers.get('x-ap-proxy-token') });

describe('web → API request headers (AP-SEC-06, unit)', () => {
  it('hops 1 (default): the right-most X-Forwarded-For entry, with the token', () => {
    for (const [value, client] of [
      [CLIENT, CLIENT],
      [`192.0.2.1, ${CLIENT}`, CLIENT],
      [`192.0.2.1,198.51.100.2 ,  ${CLIENT} `, CLIENT],
      ['2001:db8::5', '2001:db8::5'],
      [`${CLIENT}, 2001:db8::5`, '2001:db8::5'],
    ] as const) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': value }), TOKEN)), { client, token: TOKEN }, value);
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': value }), TOKEN, 1)), { client, token: TOKEN }, value);
    }
    // Several X-Forwarded-For lines are one list, in order.
    const lines = new Headers([['x-forwarded-for', '192.0.2.1'], ['x-forwarded-for', `198.51.100.2, ${CLIENT}`]]);
    assert.deepEqual(forwarded(apiRequestHeaders(lines, TOKEN)), { client: CLIENT, token: TOKEN });
  });

  it('hops 2 (behind a load balancer): the entry before the right-most one', () => {
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': `${CLIENT}, 198.51.100.250` }), TOKEN, 2)), { client: CLIENT, token: TOKEN });
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': `192.0.2.1, ${CLIENT}, 198.51.100.250` }), TOKEN, 2)), { client: CLIENT, token: TOKEN });
    assert.equal(forwardedClientAddress(`192.0.2.1, 2001:db8::9, 198.51.100.250`, 2), '2001:db8::9');
  });

  it('too few entries, or a chosen entry that is not an IP literal: no address and no token are sent', () => {
    for (const [value, hops] of [
      [CLIENT, 2],
      [`${CLIENT}, 198.51.100.250`, 3],
      ['', 1],
      ['unknown', 1],
      [`${CLIENT}, `, 1],
      [`${CLIENT}:443`, 1],
      [`[2001:db8::5]`, 1],
      [`fe80::1%eth0`, 1],
      [`unknown, 198.51.100.250`, 2],
    ] as const) {
      assert.equal(forwardedClientAddress(value, hops), null, `${value} (hops ${hops})`);
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': value }), TOKEN, hops)), { client: null, token: null }, `${value} (hops ${hops})`);
    }
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers(), TOKEN)), { client: null, token: null }, 'no X-Forwarded-For at all');
  });

  it('CLIENT_IP_PROXY_HOPS: unset means 1; otherwise a whole number from 1 to 9', () => {
    assert.equal(parseClientIpProxyHops(undefined), 1);
    assert.equal(parseClientIpProxyHops(''), 1);
    assert.equal(parseClientIpProxyHops(' 2 '), 2);
    for (const bad of ['0', '10', '-1', '1.5', 'two', 'true']) assert.throws(() => parseClientIpProxyHops(bad), /CLIENT_IP_PROXY_HOPS/, bad);
  });

  it('removes X-AP-* headers sent by the browser, in every case', () => {
    const browser = { 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': 'forged' };
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, 'x-forwarded-for': CLIENT }), TOKEN)), { client: CLIENT, token: TOKEN }, 'replaced by its own values');
    for (const extra of [{}, { 'x-forwarded-for': 'unknown' }]) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, ...extra }), TOKEN)), { client: null, token: null }, JSON.stringify(extra));
    }
    // No usable token configured: the feature is off and nothing is sent.
    for (const token of [undefined, '', '   ', 'x'.repeat(31)]) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, 'x-forwarded-for': CLIENT }), token)), { client: null, token: null }, String(token));
    }
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'X-AP-Client-IP': '192.0.2.66', 'X-AP-Proxy-Token': 'forged' }), TOKEN)), { client: null, token: null });
  });

  it('keeps every other request header, and never changes the incoming headers', () => {
    const incoming = new Headers({ cookie: 'ap_session=s', origin: BASE, 'x-csrf-token': 'c', 'content-type': 'multipart/form-data; boundary=b', 'x-forwarded-for': `192.0.2.1, ${CLIENT}`, 'x-ap-client-ip': '192.0.2.66' });
    const before = [...incoming.entries()];
    const outgoing = apiRequestHeaders(incoming, ` ${TOKEN}\n`);
    assert.deepEqual([...incoming.entries()], before, 'the incoming headers are not modified');
    for (const name of ['cookie', 'origin', 'x-csrf-token', 'content-type', 'x-forwarded-for']) assert.equal(outgoing.get(name), incoming.get(name), name);
    assert.deepEqual(forwarded(outgoing), { client: CLIENT, token: TOKEN }, 'surrounding whitespace is not part of the token');
  });

  it('the proxy runs only on /api requests that are small and of known length (never uploads), and on nothing else', () => {
    for (const path of ['/api', '/api/v1/auth/login', '/api/v1/courses/1/sections/2/documents', '/api/v1/certificates/c/pdf', '/api/v1/me?x=1']) {
      assert.equal(matches({ config: proxyConfig, url: path }), true, `${path} (no body)`);
      assert.equal(matches({ config: proxyConfig, url: path, headers: { 'content-type': 'application/json' } }), true, `${path} (JSON)`);
    }
    for (const path of ['/', '/login', '/courses/1', '/_next/static/chunks/app.js', '/apiv1', '/favicon.ico']) {
      assert.equal(matches({ config: proxyConfig, url: path }), false, path);
    }
    // Next.js holds the body of every request this proxy runs for in memory, so it runs only below 1,000,000 bytes with
    // a declared length; everything else streams to the API untouched.
    const json = (headers: Record<string, string>) => matches({ config: proxyConfig, url: '/api/v1/auth/login', headers: { 'content-type': 'application/json', ...headers } });
    for (const length of ['0', '2', '999999']) assert.equal(json({ 'content-length': length }), true, `Content-Length ${length}`);
    for (const length of ['1000000', '27262976', String(26 * 1024 * 1024)]) assert.equal(json({ 'content-length': length }), false, `Content-Length ${length}`);
    for (const encoding of ['chunked', 'gzip, chunked']) assert.equal(json({ 'transfer-encoding': encoding }), false, `Transfer-Encoding ${encoding}`);
    for (const type of ['multipart/form-data; boundary=----b', 'multipart/form-data']) {
      assert.equal(matches({ config: proxyConfig, url: '/api/v1/courses/1/scorm-inspections', headers: { 'content-type': type, 'content-length': '100' } }), false, type);
    }
  });
});

describe('web → API request headers through the real web proxy (AP-SEC-06)', () => {
  const token = process.env.API_PROXY_TOKEN ?? '';
  const email = `e2e-forwarding-${randomBytes(4).toString('hex')}@academiapath.example`;
  const password = randomBytes(18).toString('base64url');
  let userId: string;
  let courseId: string;
  let sectionId: string;
  let signedIn: { cookie: string; csrfToken: string };
  const responses: Response[] = [];
  const servers: ChildProcess[] = [];

  async function sql<T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
    const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      return (await client.query<T>(text, params)).rows;
    } finally {
      await client.end();
    }
  }
  const lastSignInAddress = async () =>
    (await sql<{ ip: string }>(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'auth.login' AND actor_user_id = $1 ORDER BY created_at DESC LIMIT 1`, [userId]))[0]!.ip;

  /** Signs this file's account in through `base` and returns the address the API audited. */
  async function signInFrom(headers: Record<string, string>, base = BASE): Promise<string> {
    const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify({ email, password }) });
    responses.push(res);
    assert.equal(res.status, 200, await res.clone().text());
    signedIn = {
      cookie: res.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; '),
      csrfToken: ((await res.json()) as { csrfToken: string }).csrfToken,
    };
    return lastSignInAddress();
  }
  const upload = async (path: string, file: Buffer, fileName: string, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('title', 'Client address check');
    form.append('file', new Blob([new Uint8Array(file)]), fileName);
    // Sent as one buffer, so an early refusal cannot race the upload (see AP-QA-08).
    const encoded = new Response(form);
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { cookie: signedIn.cookie, origin: BASE, 'x-csrf-token': signedIn.csrfToken, 'content-type': encoded.headers.get('content-type')!, ...extra },
      body: new Uint8Array(await encoded.arrayBuffer()),
    });
    responses.push(res);
    return res;
  };

  /** A free local port for a second web server. */
  const freePort = () =>
    new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
  /** `next start` from the same build (same /api rewrite to the same API), with other web settings; its output is kept. */
  async function startWeb(env: Record<string, string>): Promise<{ base: string; output: () => string; exited: Promise<number | null> }> {
    const port = await freePort();
    const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--port', String(port)], { cwd: WEB_DIR, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    servers.push(child);
    let output = '';
    child.stdout!.on('data', (data) => (output += data));
    child.stderr!.on('data', (data) => (output += data));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    return { base: `http://localhost:${port}`, output: () => output, exited };
  }
  async function untilServing(base: string, exited: Promise<number | null>) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const up = await fetch(`${base}/login`).then((res) => res.ok, () => false);
      if (up) return;
      const gone = await Promise.race([exited.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250))]);
      if (gone) throw new Error('the web server exited');
    }
    throw new Error('the web server did not start');
  }

  /**
   * A 26 MiB body sent as 26 chunks of 1 MiB, 100 ms apart, with a raw HTTP client, which reads a response that arrives
   * mid-upload (once the API has answered, the proxy may close the connection while the client is still writing).
   */
  function pacedPost(path: string, contentType: string, prefix: Buffer, suffix: Buffer, fill: number) {
    const chunk = Buffer.alloc(1024 * 1024, fill);
    const started = performance.now();
    let sent = 0;
    return new Promise<{ status: number; afterMs: number; sentMiB: number; body: string }>((resolve, reject) => {
      const req = request(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': contentType, 'content-length': prefix.length + 26 * chunk.length + suffix.length, origin: BASE } });
      req.on('response', (res) => {
        const outcome = { status: res.statusCode!, afterMs: Math.round(performance.now() - started), sentMiB: sent / chunk.length, body: '' };
        res.on('data', (data) => (outcome.body += data));
        res.on('end', () => resolve(outcome));
      });
      req.on('error', (error) => setTimeout(() => reject(error), 1_000));
      void (async () => {
        const write = (data: Buffer) => new Promise<void>((done) => (req.write(data) ? done() : req.once('drain', done)));
        await write(prefix);
        for (let i = 0; i < 26 && !req.destroyed && !req.writableEnded; i += 1) {
          await write(chunk);
          sent += chunk.length;
          await new Promise((r) => setTimeout(r, 100));
        }
        if (!req.destroyed) req.end(suffix);
      })().catch(() => undefined);
    });
  }

  before(async () => {
    assert.ok(process.env.DATABASE_URL && process.env.PG_MODULE && process.env.DOCUMENT_STORAGE_DIR && token.length >= 32, 'run through e2e/run.sh (it sets API_PROXY_TOKEN)');
    // A synthetic administrator: its own rate limits; administrators may inspect and add content in any course.
    const [user] = await sql<{ id: string }>(`INSERT INTO users (email, given_name, family_name, system_role) VALUES ($1, 'E2E', 'Forwarding', 'administrator') RETURNING id`, [email]);
    userId = user!.id;
    await sql('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [userId, await hashPassword(password)]);
    const [course] = await sql<{ id: string }>(`SELECT id FROM courses WHERE code = 'ITIL4-F-2026-2-A'`);
    courseId = course!.id;
    sectionId = (await sql<{ id: string }>('SELECT id FROM sections WHERE course_id = $1 ORDER BY position LIMIT 1', [courseId]))[0]!.id;
  });
  after(() => {
    for (const server of servers) server.kill();
  });

  it('JSON requests: the API receives the right-most X-Forwarded-For entry, never one further left', async () => {
    assert.equal(await signInFrom({ 'x-forwarded-for': '203.0.113.81' }), '203.0.113.81');
    assert.equal(await signInFrom({ 'x-forwarded-for': '192.0.2.200, 203.0.113.82' }), '203.0.113.82');
    assert.equal(await signInFrom({ 'x-forwarded-for': '2001:db8::82' }), '2001:db8::82');
  });

  it('X-AP-* headers sent by the browser never reach the API, even with the real token', async () => {
    const browser = { 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': token };
    // Without X-Forwarded-For (only possible when the web app is reached directly, never on Cloud Run), Next.js fills it
    // with the connecting address before src/proxy.ts runs, so the caller's own address is forwarded: 127.0.0.1 or ::1,
    // depending on how this machine resolves localhost. Whatever it is, the browser's claim is never used.
    const own = await signInFrom({});
    assert.notEqual(own, '192.0.2.66');
    assert.equal(await signInFrom(browser), own);
    assert.equal(await signInFrom({ ...browser, 'x-forwarded-for': '203.0.113.83' }), '203.0.113.83');
  });

  it('multipart uploads skip the proxy step: audited with the shared address, browser X-AP-* headers ignored by the API', async () => {
    await signInFrom({});
    const fileName = `client-address-check-${randomBytes(4).toString('hex')}.txt`;
    const forged = { 'x-forwarded-for': '192.0.2.201, 203.0.113.84', 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': 'forged-token-forged-token-forged-token' };
    const res = await upload(`/courses/${courseId}/sections/${sectionId}/documents`, Buffer.from('not a course document'), fileName, forged);
    assert.equal(res.status, 415, 'refused as a .txt file (nothing is stored), and audited');
    const audited = await sql<{ ip: string }>(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'document.upload_rejected' AND metadata->'after'->>'fileName' = $1`, [fileName]);
    // The API's own peer, the web app (the API listens on 127.0.0.1): neither the browser's claim nor X-Forwarded-For.
    assert.deepEqual(audited, [{ ip: '127.0.0.1' }]);
  });

  it('an unauthenticated 26 MiB upload is refused before it is sent (streamed, as on main)', async (t) => {
    const outcome = await pacedPost(
      `/api/v1/courses/${courseId}/scorm-inspections`,
      'multipart/form-data; boundary=b',
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="big.zip"\r\nContent-Type: application/zip\r\n\r\n'),
      Buffer.from('\r\n--b--\r\n'),
      7,
    );
    t.diagnostic(`refused with ${outcome.status} after ${outcome.afterMs} ms, with ${outcome.sentMiB} of 26 MiB sent`);
    assert.equal(outcome.status, 401);
    assert.ok(outcome.sentMiB < 26, `refused before the upload ended (${outcome.sentMiB} MiB sent)`);
  });

  it('authenticated uploads near the 27 MiB proxy body limit arrive whole: 24 MiB is inspected, 26 MiB reaches the API (its own 413)', async () => {
    await signInFrom({ 'x-forwarded-for': '203.0.113.85' });
    const inspected = await upload(`/courses/${courseId}/scorm-inspections`, largeValidPackage(24), 'large-package.zip', { 'x-forwarded-for': '203.0.113.85' });
    assert.equal(inspected.status, 200, await inspected.clone().text());
    assert.equal(((await inspected.json()) as { status: string }).status, 'valid');
    // Above the API's 25 MiB package limit (its largest upload) but below the proxy's 27 MiB: it reaches the API whole and
    // the API refuses it. A proxy limit below the upload size would truncate it instead (Next.js then answers 500).
    const tooLarge = await upload(`/courses/${courseId}/scorm-inspections`, largeValidPackage(26), 'too-large-package.zip');
    assert.equal(tooLarge.status, 413);
    assert.equal(((await tooLarge.json()) as { code: string }).code, 'PAYLOAD_TOO_LARGE');
  });

  it('a 9 MB document goes up and comes back down through the proxy, byte for byte', async () => {
    const pdf = exactPdf(9 * 1024 * 1024, 'Proxy round trip');
    const created = await upload(`/courses/${courseId}/sections/${sectionId}/documents`, pdf, 'proxy-round-trip.pdf');
    assert.equal(created.status, 201, await created.clone().text());
    const { activityId } = (await created.json()) as { activityId: string };
    const download = await fetch(`${API}/courses/${courseId}/activities/${activityId}/document/file`, { headers: { cookie: signedIn.cookie } });
    responses.push(download);
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(createHash('sha256').update(bytes).digest('hex'), createHash('sha256').update(pdf).digest('hex'));
  });

  it('an unauthenticated 26 MiB JSON body is refused by the API before it is sent (streamed as on main)', async (t) => {
    // 1,000,000 bytes or more: the proxy step is skipped, so the web app never holds it. The API refuses it on its headers
    // (413) and closes the connection (Fastify does for a body that is too large), which races with the web proxy still
    // sending: the browser then gets the API's 413, or the proxy's own 500 or 400. Measured on main and on this branch
    // alike (30 runs each: 22 × 413, 6 × 500, 2 × 400). Held by the web app first, it would be answered only after the
    // whole body (26 MiB) was sent.
    const outcome = await pacedPost('/api/v1/auth/login', 'application/json', Buffer.from('{"email":"oversized@example.invalid","password":"'), Buffer.from('"}'), 112);
    t.diagnostic(`refused with ${outcome.status} after ${outcome.afterMs} ms, with ${outcome.sentMiB} of 26 MiB sent`);
    assert.ok([413, 500, 400].includes(outcome.status), `refused (${outcome.status})`);
    assert.ok(outcome.sentMiB < 26, `refused before the body ended (${outcome.sentMiB} MiB sent)`);
    assert.equal((await fetch(`${API}/health`)).status, 200, 'the web app and the API still answer');
    assert.equal(await signInFrom({ 'x-forwarded-for': '203.0.113.86' }), '203.0.113.86', 'and sign-in still forwards the client address');
  });

  it('a chunked request (no declared length) skips the proxy step and still reaches the API', async () => {
    const forged = { 'x-forwarded-for': '203.0.113.87', 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': 'forged-token-forged-token-forged-token' };
    const status = await new Promise<number>((resolve, reject) => {
      // No Content-Length: Node sends Transfer-Encoding: chunked.
      const req = request(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...forged } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      });
      req.on('error', reject);
      req.write(`{"email":${JSON.stringify(email)},`);
      req.end(`"password":${JSON.stringify(password)}}`);
    });
    assert.equal(status, 200, 'signed in');
    // Not forwarded by the web app, and the browser's claim ignored: the API records the web app's own connection.
    assert.equal(await lastSignInAddress(), '127.0.0.1');
  });

  it('activation and ordinary JSON writes forward the client address', async () => {
    // Activation is limited per client address (AP-ENROLL-02: 200 in 15 minutes, besides 10 per link), so each attempt
    // uses a different (unknown) link: A uses its attempts, B still has its own.
    const limit = 200;
    const preview = async (address: string, attempt: number) => {
      const token = `y${String(attempt).padStart(42, '0')}`;
      const res = await fetch(`${API}/auth/activation/preview`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': address }, body: JSON.stringify({ token }) });
      await res.arrayBuffer();
      return res.status;
    };
    for (let attempt = 1; attempt <= limit; attempt += 1) assert.equal(await preview('203.0.113.88', attempt), 400, `attempt ${attempt}`);
    assert.equal(await preview('203.0.113.88', limit + 1), 429, 'A has used its activation attempts');
    assert.equal(await preview('203.0.113.89', 1), 400, 'B has its own');
    // An administrator's ordinary JSON write (creating an account) is audited with the client address.
    await signInFrom({ 'x-forwarded-for': '203.0.113.90' });
    const res = await fetch(`${API}/users`, {
      method: 'POST',
      headers: { cookie: signedIn.cookie, origin: BASE, 'x-csrf-token': signedIn.csrfToken, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.90' },
      body: JSON.stringify({ email: `e2e-created-${randomBytes(4).toString('hex')}@academiapath.example`, givenName: 'E2E', familyName: 'Created' }),
    });
    responses.push(res);
    assert.equal(res.status, 201, await res.clone().text());
    const created = ((await res.json()) as { user: { id: string } }).user.id;
    assert.deepEqual(await sql(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'user.created' AND entity_id = $1`, [created]), [{ ip: '203.0.113.90' }]);
  });

  it('the course-import preview works through the proxy: a real export (proxy step) and a 5 MB one (streamed)', async () => {
    await signInFrom({});
    const exported = await fetch(`${API}/courses/${courseId}/export`, { headers: { cookie: signedIn.cookie } });
    assert.equal(exported.status, 200);
    const text = await exported.text();
    const preview = async (body: string) => {
      const res = await fetch(`${API}/course-imports/preview`, { method: 'POST', headers: { cookie: signedIn.cookie, origin: BASE, 'x-csrf-token': signedIn.csrfToken, 'content-type': 'application/json' }, body });
      responses.push(res);
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()) as { valid: boolean; unsupportedFields: string[] };
    };
    assert.ok(Buffer.byteLength(text) < 1_000_000, `the demo export is ${Buffer.byteLength(text)} bytes`);
    assert.deepEqual(await preview(text).then((r) => [r.valid, r.unsupportedFields]), [true, []]);
    // The same package with 5 MB of extra data (an unknown field): 1,000,000 bytes or more, so it skips the proxy step.
    const large = JSON.stringify({ ...JSON.parse(text), notes: 'n'.repeat(5 * 1024 * 1024) });
    assert.ok(Buffer.byteLength(large) >= 5 * 1024 * 1024);
    assert.deepEqual(await preview(large).then((r) => [r.valid, r.unsupportedFields]), [true, ['$.notes']]);
  });

  it('CLIENT_IP_PROXY_HOPS=2 (a second web server from the same build): the entry before the right-most one', async () => {
    const web = await startWeb({ CLIENT_IP_PROXY_HOPS: '2' });
    await untilServing(web.base, web.exited);
    assert.equal(await signInFrom({ 'x-forwarded-for': '192.0.2.202, 203.0.113.91, 198.51.100.250' }, web.base), '203.0.113.91');
    // Too few entries: nothing is forwarded, so the API records the web app's own connection (it listens on 127.0.0.1).
    assert.equal(await signInFrom({ 'x-forwarded-for': '203.0.113.92' }, web.base), '127.0.0.1', 'too few entries: no address is forwarded');
    assert.match(web.output(), /Client addresses: forwarded to the API \(API_PROXY_TOKEN is set; CLIENT_IP_PROXY_HOPS=2\)/);
    assert.ok(!web.output().includes(token), 'the token is never logged');
  });

  it('an invalid CLIENT_IP_PROXY_HOPS stops the web server at start', async () => {
    const web = await startWeb({ CLIENT_IP_PROXY_HOPS: 'two' });
    // The timer is cleared: left running, it would keep this file open for 30 s after its last test.
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([web.exited, new Promise<'running'>((resolve) => (timer = setTimeout(() => resolve('running'), 30_000)))]);
    clearTimeout(timer);
    assert.notEqual(code, 'running', 'it did not stop');
    assert.notEqual(code, 0);
    assert.match(web.output(), /CLIENT_IP_PROXY_HOPS must be a whole number/);
  });

  it('says at start that client addresses are forwarded (never the token), and the token never reaches the browser', async () => {
    const webLog = await readFile(join(dirname(process.env.DOCUMENT_STORAGE_DIR!), 'web.log'), 'utf8');
    assert.match(webLog, /Client addresses: forwarded to the API \(API_PROXY_TOKEN is set; CLIENT_IP_PROXY_HOPS=1\)/);
    assert.ok(!webLog.includes(token));
    assert.ok(responses.length >= 10, `${responses.length} responses checked`);
    for (const res of responses) {
      for (const [name, value] of res.headers) {
        assert.ok(!name.startsWith('x-middleware-') && !name.startsWith('x-ap-'), name);
        assert.ok(!value.includes(token), name);
      }
    }
  });
});
