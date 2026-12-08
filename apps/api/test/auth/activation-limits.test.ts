/**
 * AP-ENROLL-02 activation limits for classrooms. A whole class activates from one network address (one NAT), so the
 * limits are now: per invitation token, 10 attempts per 15 minutes; per client address (AP-SEC-06 clientAddress), 200
 * per 15 minutes; each counted separately for the preview and the activation, in the shared PostgreSQL store. Wrong,
 * used, expired and revoked tokens all keep the same answer. Skipped unless TEST_DATABASE_URL is set; synthetic data.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { hashInvitationToken } from '../../src/users/accounts.js';
import { createWorld, expectProblem, expectStatus, PEOPLE, WEB_ORIGIN, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

const MINUTE = 60_000;
const CLASSROOM = '198.51.100.77';
const tokensIn = (csv: string) => [...csv.matchAll(/#token=([A-Za-z0-9_-]{43})/g)].map((m) => m[1]!);

describe('activation limits (AP-ENROLL-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let now = new Date();
  let batch = 0;
  const activation = (path: 'activation/preview' | 'activate', payload: object, address = CLASSROOM) =>
    w.app.inject({ method: 'POST', url: `/api/v1/auth/${path}`, headers: { origin: WEB_ORIGIN }, payload, remoteAddress: address });
  /** New student accounts with activation links, through the bulk onboarding import. */
  const newStudents = async (count: number) => {
    batch += 1;
    const rows = Array.from({ length: count }, (_, i) => `limit${batch}.${i}@academiapath.example;Student;${batch}-${i}`);
    const res = await w.call('admin', 'POST', `/courses/${w.courses.A.id}/enrollments/import`, { payload: { csv: ['email;given_name;family_name', ...rows].join('\n'), apply: true } });
    const tokens = tokensIn((expectStatus(res, 200) as { activationLinks: { csv: string } }).activationLinks.csv);
    assert.equal(tokens.length, count);
    return tokens;
  };

  before(async () => {
    w = await createWorld({ clock: () => now });
  });
  after(async () => {
    await w?.close();
  });

  it('30 students behind one address all activate', async () => {
    const tokens = await newStudents(30);
    for (const [i, token] of tokens.entries()) {
      expectStatus(await activation('activation/preview', { token }), 200);
      expectStatus(await activation('activate', { token, password: `Classroom password ${i} of 30` }), 204);
    }
  });

  it('an 11th attempt on the same token within 15 minutes gets 429, from any address; the token works again after the window', async () => {
    const [token] = await newStudents(1);
    // Ten refused attempts (a weak password), each from a different address: the limit follows the token.
    for (let i = 0; i < 10; i += 1) expectProblem(await activation('activate', { token, password: 'aaaaaaaaaaaa' }, `203.0.113.${10 + i}`), 422, 'PASSWORD_TOO_WEAK');
    const limited = await activation('activate', { token, password: 'A strong password at last' }, '203.0.113.99');
    assert.equal(limited.statusCode, 429);
    // Another student's token, from the same addresses, is not affected.
    const [other] = await newStudents(1);
    expectStatus(await activation('activate', { token: other, password: 'Another strong password' }, '203.0.113.10'), 204);
    now = new Date(now.getTime() + 15 * MINUTE + 1000);
    expectStatus(await activation('activate', { token, password: 'A strong password at last' }, '203.0.113.99'), 204);
  });

  it('per address: 200 attempts per 15 minutes, then 429 for any token', async () => {
    const address = '192.0.2.200';
    for (let i = 0; i < 200; i += 1) {
      const token = `${String(i).padStart(3, '0')}${'z'.repeat(40)}`;
      expectProblem(await activation('activation/preview', { token }, address), 400, 'INVITATION_INVALID');
    }
    assert.equal((await activation('activation/preview', { token: 'q'.repeat(43) }, address)).statusCode, 429);
    // Counted per route: the activation itself still answers from that address.
    expectProblem(await activation('activate', { token: 'q'.repeat(43), password: 'Some long password' }, address), 400, 'INVITATION_INVALID');
  });

  it('wrong, used, expired and revoked tokens get the identical answer', async () => {
    const [used, , revoked] = await newStudents(3);
    const email = (i: number) => `limit${batch}.${i}@academiapath.example`;
    expectStatus(await activation('activate', { token: used, password: 'First and only use' }), 204);
    // The second student's link is replaced by one that expired a minute ago (a known token); the third is revoked.
    const expired = 'e'.repeat(43);
    await w.database.pool.query('UPDATE account_invitations SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL AND user_id = (SELECT id FROM users WHERE email = $1)', [email(1)]);
    await w.database.pool.query(
      `INSERT INTO account_invitations (user_id, token_hash, created_by_user_id, created_at, expires_at)
       VALUES ((SELECT id FROM users WHERE email = $1), $2, (SELECT id FROM users WHERE email = $3), now() - interval '2 hours', now() - interval '1 minute')`,
      [email(1), hashInvitationToken(expired), PEOPLE.admin],
    );
    await w.database.pool.query('UPDATE account_invitations SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL AND user_id = (SELECT id FROM users WHERE email = $1)', [email(2)]);
    for (const path of ['activation/preview', 'activate'] as const) {
      const answers = [];
      for (const token of ['w'.repeat(43), used, expired, revoked]) {
        const res = await activation(path, path === 'activate' ? { token, password: 'Some long password' } : { token }, `198.51.100.${answers.length + 1}`);
        answers.push({ status: res.statusCode, body: res.json() });
      }
      assert.equal(answers[0]!.status, 400);
      for (const answer of answers) assert.deepEqual(answer, answers[0], path);
    }
  });
});
