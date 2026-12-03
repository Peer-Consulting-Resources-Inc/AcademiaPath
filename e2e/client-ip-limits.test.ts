/**
 * AP-SEC-06 through the real web proxy: the web app forwards its caller's address (the right-most X-Forwarded-For
 * entry, the one Google's front end appends on Cloud Run) with the shared proxy token, so two clients keep separate
 * sign-in limits. Wrong passwords from one address no longer lock the account for everyone.
 *
 * e2e/run.sh gives the disposable API and web app the same random API_PROXY_TOKEN (never printed). This test sets
 * X-Forwarded-For itself, as Google's front end would. A dedicated synthetic account and documentation addresses only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { hashPassword } from '../apps/api/src/auth/password.ts';
import { API, BASE } from './support.ts';

const LIMIT = Number(process.env.E2E_LOGIN_RATE_LIMIT_MAX);
const A = '203.0.113.110';
const B = '203.0.113.120';
const email = `e2e-client-ip-${randomBytes(4).toString('hex')}@academiapath.example`;
const password = randomBytes(18).toString('base64url');
let userId: string;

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

/** A sign-in through the web proxy, as if Google's front end had appended `forwardedFor`'s last entry. */
async function signIn(forwardedFor: string, secret = 'wrong-password'): Promise<number> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': forwardedFor },
    body: JSON.stringify({ email, password: secret }),
  });
  await res.arrayBuffer();
  return res.status;
}

before(async () => {
  assert.ok(process.env.DATABASE_URL && process.env.PG_MODULE && LIMIT > 0, 'run through e2e/run.sh');
  const [user] = await sql<{ id: string }>(`INSERT INTO users (email, given_name, family_name) VALUES ($1, 'E2E', 'Client IP') RETURNING id`, [email]);
  userId = user!.id;
  await sql('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [userId, await hashPassword(password)]);
});

describe('real client address through the web proxy (AP-SEC-06)', () => {
  it('two client addresses keep separate sign-in limits: a lockout from A leaves B free', async () => {
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) assert.equal(await signIn(A), 401, `attempt ${attempt} from A`);
    assert.equal(await signIn(A), 429, 'A has used its attempts');
    assert.equal(await signIn(A, password), 429, 'A stays limited, even with the right password');
    assert.equal(await signIn(`${A}, ${B}`), 401, 'B (the right-most entry) still has its own attempts');
    assert.equal(await signIn(B, password), 200, 'and B signs in');
    assert.equal(await signIn(`${B}, ${A}`), 429, 'claiming B further left does not help A');
    const audited = await sql<{ ip: string }>(`SELECT host(ip_address) AS ip FROM audit_log WHERE action = 'auth.login' AND actor_user_id = $1`, [userId]);
    assert.deepEqual(audited, [{ ip: B }], 'the sign-in is audited with the client address');
  });
});
