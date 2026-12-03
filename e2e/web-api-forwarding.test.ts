/**
 * AP-SEC-06, web side. The browser reaches the API only through the web app's `/api/*` rewrite (JSON calls, uploads
 * and downloads alike; there are no route handlers, server actions or server-side API calls), and `src/proxy.ts` runs
 * on those that are not multipart uploads. It removes any X-AP-Client-IP / X-AP-Proxy-Token the browser sent and, with
 * API_PROXY_TOKEN configured, sends the X-Forwarded-For entry CLIENT_IP_PROXY_HOPS places from the right (default 1,
 * the one Google's front end appends; never a client-supplied one further left) with the token.
 *
 * The proxy step never runs for multipart uploads (Next.js would hold their bodies in memory first): uploads stream to
 * the API as before, an unauthorized one is refused before it is sent, and its audit record carries the shared address.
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

  it('the proxy runs on /api requests that are not multipart uploads, and on nothing else', () => {
    for (const path of ['/api', '/api/v1/auth/login', '/api/v1/courses/1/sections/2/documents', '/api/v1/certificates/c/pdf', '/api/v1/me?x=1']) {
      assert.equal(matches({ config: proxyConfig, url: path }), true, `${path} (no body)`);
      assert.equal(matches({ config: proxyConfig, url: path, headers: { 'content-type': 'application/json' } }), true, `${path} (JSON)`);
    }
    for (const path of ['/', '/login', '/courses/1', '/_next/static/chunks/app.js', '/apiv1', '/favicon.ico']) {
      assert.equal(matches({ config: proxyConfig, url: path }), false, path);
    }
    // Uploads stream to the API untouched: Next.js holds the body of every request this proxy runs for in memory.
    for (const type of ['multipart/form-data; boundary=----b', 'multipart/form-data']) {
      assert.equal(matches({ config: proxyConfig, url: '/api/v1/courses/1/scorm-inspections', headers: { 'content-type': type } }), false, type);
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
    // 26 chunks of 1 MiB, 100 ms apart, with a raw HTTP client, which reads a response that arrives mid-upload.
    const prefix = Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="big.zip"\r\nContent-Type: application/zip\r\n\r\n');
    const suffix = Buffer.from('\r\n--b--\r\n');
    const chunk = Buffer.alloc(1024 * 1024, 7);
    const started = performance.now();
    let sent = 0;
    const outcome = await new Promise<{ status: number; afterMs: number; sentMiB: number }>((resolve, reject) => {
      const req = request(`${BASE}/api/v1/courses/${courseId}/scorm-inspections`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=b', 'content-length': prefix.length + 26 * chunk.length + suffix.length, origin: BASE },
      });
      req.on('response', (res) => {
        resolve({ status: res.statusCode!, afterMs: Math.round(performance.now() - started), sentMiB: sent / chunk.length });
        res.resume();
      });
      // Once the API has answered, the proxy may close the connection while this client is still writing.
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

  it('a JSON body above the proxy body limit (27 MiB) is refused, and the web app keeps serving', async (t) => {
    // The proxy step runs for JSON, so Next.js holds the body in memory, cuts it off at the limit and forwards that; the
    // API refuses anything over its 1 MiB JSON limit (20 MiB for course imports), and forwarding the cut-off body fails
    // in the web proxy, which then answers 500 itself (measured). Either way it is refused and nothing breaks.
    const res = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ email: 'oversized@example.invalid', password: 'p'.repeat(28 * 1024 * 1024) }),
    });
    responses.push(res);
    t.diagnostic(`28 MiB JSON body: ${res.status} ${(await res.clone().text()).slice(0, 80)}`);
    assert.ok([413, 500].includes(res.status), `refused (${res.status})`);
    assert.equal((await fetch(`${API}/health`)).status, 200, 'the web app and the API still answer');
    assert.equal(await signInFrom({ 'x-forwarded-for': '203.0.113.86' }), '203.0.113.86', 'and sign-in still forwards the client address');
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
    const code = await Promise.race([web.exited, new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), 30_000))]);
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
