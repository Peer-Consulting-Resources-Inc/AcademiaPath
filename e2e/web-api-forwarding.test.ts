/**
 * AP-SEC-06, web side. The browser reaches the API only through the web app's `/api/*` rewrite (JSON calls, uploads
 * and downloads alike; there are no route handlers, server actions or server-side API calls), and `src/proxy.ts` runs
 * on every one of those requests. It removes any X-AP-Client-IP / X-AP-Proxy-Token the browser sent and, with
 * API_PROXY_TOKEN configured, sends the right-most X-Forwarded-For entry (the one Google's front end appends; never a
 * client-supplied one further left) with the token.
 *
 * Unit tests of the header rules and of the proxy matcher, then the same rules observed through the real web proxy
 * and API (e2e/run.sh gives both the same random token; the API's audit records show which address arrived).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { before, describe, it } from 'node:test';
import { hashPassword } from '../apps/api/src/auth/password.ts';
import { apiRequestHeaders } from '../apps/web/src/lib/api-forwarding.ts';
import { config as proxyConfig } from '../apps/web/src/proxy.ts';
import { API, apiGet, BASE, session } from './support.ts';

const { unstable_doesMiddlewareMatch: matches } = createRequire(new URL('../apps/web/package.json', import.meta.url))('next/experimental/testing/server') as {
  unstable_doesMiddlewareMatch: (options: { config: unknown; url: string }) => boolean;
};

const TOKEN = 'f'.repeat(64);
const CLIENT = '203.0.113.9';
const forwarded = (headers: Headers) => ({ client: headers.get('x-ap-client-ip'), token: headers.get('x-ap-proxy-token') });

describe('web → API request headers (AP-SEC-06, unit)', () => {
  it('sends the right-most X-Forwarded-For entry and the token', () => {
    for (const [value, client] of [
      [CLIENT, CLIENT],
      [`192.0.2.1, ${CLIENT}`, CLIENT],
      [`192.0.2.1,198.51.100.2 ,  ${CLIENT} `, CLIENT],
      ['2001:db8::5', '2001:db8::5'],
      [`${CLIENT}, 2001:db8::5`, '2001:db8::5'],
    ] as const) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ 'x-forwarded-for': value }), TOKEN)), { client, token: TOKEN }, value);
    }
    // Several X-Forwarded-For lines are one list, in order.
    const lines = new Headers([['x-forwarded-for', '192.0.2.1'], ['x-forwarded-for', `198.51.100.2, ${CLIENT}`]]);
    assert.deepEqual(forwarded(apiRequestHeaders(lines, TOKEN)), { client: CLIENT, token: TOKEN });
  });

  it('removes X-AP-* headers sent by the browser, in every case', () => {
    const browser = { 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': 'forged' };
    // Replaced by the web app's own values.
    assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, 'x-forwarded-for': CLIENT }), TOKEN)), { client: CLIENT, token: TOKEN });
    // No address to forward (no X-Forwarded-For, or a last entry that is not an IP literal): nothing is sent at all.
    for (const extra of [{}, { 'x-forwarded-for': 'unknown' }, { 'x-forwarded-for': `${CLIENT}, ` }, { 'x-forwarded-for': `${CLIENT}:443` }]) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, ...extra }), TOKEN)), { client: null, token: null }, JSON.stringify(extra));
    }
    // No usable token configured: the feature is off and nothing is sent.
    for (const token of [undefined, '', '   ', 'x'.repeat(31)]) {
      assert.deepEqual(forwarded(apiRequestHeaders(new Headers({ ...browser, 'x-forwarded-for': CLIENT }), token)), { client: null, token: null }, String(token));
    }
    // Upper-case header names are the same headers.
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

  it('the proxy runs on every /api request and on nothing else', () => {
    for (const path of ['/api', '/api/v1/auth/login', '/api/v1/courses/1/sections/2/documents', '/api/v1/certificates/c/pdf', '/api/v1/me?x=1']) {
      assert.equal(matches({ config: proxyConfig, url: path }), true, path);
    }
    for (const path of ['/', '/login', '/courses/1', '/_next/static/chunks/app.js', '/apiv1', '/favicon.ico']) {
      assert.equal(matches({ config: proxyConfig, url: path }), false, path);
    }
  });
});

describe('web → API request headers through the real web proxy (AP-SEC-06)', () => {
  const token = process.env.API_PROXY_TOKEN ?? '';
  const email = `e2e-forwarding-${randomBytes(4).toString('hex')}@academiapath.example`;
  const password = randomBytes(18).toString('base64url');
  let userId: string;
  const responses: Response[] = [];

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
  /** The address of the latest sign-in audit record of this file's account. */
  async function signInFrom(headers: Record<string, string>): Promise<string> {
    const res = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify({ email, password }) });
    responses.push(res);
    assert.equal(res.status, 200, await res.text());
    const [row] = await sql<{ ip: string }>(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'auth.login' AND actor_user_id = $1 ORDER BY created_at DESC LIMIT 1`, [userId]);
    return row!.ip;
  }

  before(async () => {
    assert.ok(process.env.DATABASE_URL && process.env.PG_MODULE && token.length >= 32, 'run through e2e/run.sh (it sets API_PROXY_TOKEN)');
    const [user] = await sql<{ id: string }>(`INSERT INTO users (email, given_name, family_name) VALUES ($1, 'E2E', 'Forwarding') RETURNING id`, [email]);
    userId = user!.id;
    await sql('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [userId, await hashPassword(password)]);
  });

  it('JSON requests: the API receives the right-most X-Forwarded-For entry, never one further left', async () => {
    assert.equal(await signInFrom({ 'x-forwarded-for': '203.0.113.81' }), '203.0.113.81');
    assert.equal(await signInFrom({ 'x-forwarded-for': '192.0.2.200, 203.0.113.82' }), '203.0.113.82');
    assert.equal(await signInFrom({ 'x-forwarded-for': '2001:db8::82' }), '2001:db8::82');
  });

  it('X-AP-* headers sent by the browser never reach the API, even with the real token', async () => {
    const browser = { 'x-ap-client-ip': '192.0.2.66', 'x-ap-proxy-token': token };
    // No X-Forwarded-For (only possible locally): no address is forwarded, so the API records its peer, the web app.
    assert.equal(await signInFrom(browser), '127.0.0.1');
    assert.equal(await signInFrom({ ...browser, 'x-forwarded-for': '203.0.113.83' }), '203.0.113.83');
  });

  it('uploads (multipart) through the proxy carry the client address too', async () => {
    const { cookies, csrfToken } = await session('instructor');
    const courseId = (await apiGet<{ items: Array<{ id: string; code: string }> }>('instructor', '/courses?limit=100')).items.find((c) => c.code === 'ITIL4-F-2026-2-A')!.id;
    const section = (await apiGet<{ items: Array<{ id: string }> }>('instructor', `/courses/${courseId}/sections?limit=100`)).items[0]!.id;
    const fileName = `client-address-check-${randomBytes(4).toString('hex')}.txt`;
    const form = new FormData();
    form.append('title', 'Client address check');
    form.append('file', new Blob(['not a course document']), fileName);
    const res = await fetch(`${API}/courses/${courseId}/sections/${section}/documents`, {
      method: 'POST',
      headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '), origin: BASE, 'x-csrf-token': csrfToken, 'x-forwarded-for': '192.0.2.201, 203.0.113.84', 'x-ap-client-ip': '192.0.2.66' },
      body: form,
    });
    responses.push(res);
    assert.equal(res.status, 415, 'refused as a .txt file (nothing is stored), and audited');
    const audited = await sql<{ ip: string }>(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'document.upload_rejected' AND metadata->'after'->>'fileName' = $1`, [fileName]);
    assert.deepEqual(audited, [{ ip: '203.0.113.84' }]);
  });

  it('the token never reaches the browser', async () => {
    assert.ok(responses.length >= 6);
    for (const res of responses) {
      for (const [name, value] of res.headers) {
        assert.ok(!name.startsWith('x-middleware-') && !name.startsWith('x-ap-'), name);
        assert.ok(!value.includes(token), name);
      }
    }
  });
});
