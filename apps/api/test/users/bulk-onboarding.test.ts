/**
 * AP-ENROLL-02: bulk student onboarding from a course CSV. An administrator previews a file (nothing changes), then
 * applies it: missing accounts are created as students with a pending invitation through the configured delivery mode,
 * everyone is enrolled, all in one transaction (a failure anywhere leaves nothing behind), audited with counts and the
 * file's SHA-256 (never a list of emails), and re-applying the same file changes nothing. When links are issued, the
 * apply response carries them once, as a CSV file (formula-escaped); they never appear in logs, the audit log or any
 * later response. Account creation and enrollment stay administrator-only: every course role, unenrolled and anonymous
 * users get the existing 403/401. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { createWorld, expectProblem, expectStatus, PEOPLE, WEB_ORIGIN, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

type Row = { line: number; email: string; givenName: string | null; familyName: string | null; outcome: string; errorCode: string | null; errorField: string | null };
type Result = {
  applied: boolean;
  delivery: string;
  rows: Row[];
  summary: { total: number; enroll: number; createAccount: number; unchanged: number; errors: number };
  invitations: { status: string; issued: number; notIssued: number } | null;
  activationLinks: { filename: string; count: number; expiresAt: string; csv: string } | null;
};
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const tokensIn = (csv: string) => [...csv.matchAll(/#token=([A-Za-z0-9_-]{43})/g)].map((m) => m[1]!);

describe('bulk student onboarding (AP-ENROLL-02)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const logs: string[] = [];
  let n = 0;
  /** A fresh synthetic address. */
  const fresh = (label = 'new') => `${label}.${(n += 1)}.onboarding@academiapath.example`;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const importCsv = (who: Person | null, csv: string, options: { apply?: boolean; identityConfirmed?: boolean; course?: 'A' | 'B'; csrf?: null } = {}) =>
    w.call(who, 'POST', `/courses/${w.courses[options.course ?? 'A'].id}/enrollments/import`, {
      payload: { csv, ...(options.apply ? { apply: true } : {}), ...(options.identityConfirmed ? { identityConfirmed: true } : {}) },
      ...(options.csrf === null ? { csrf: null } : {}),
    });
  const ok = async (csv: string, options: Parameters<typeof importCsv>[2] = {}) => expectStatus(await importCsv('admin', csv, options), 200) as Result;
  const counts = async () => ({
    users: (await raw<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n,
    enrollments: (await raw<{ n: number }>('SELECT count(*)::int AS n FROM enrollments'))[0]!.n,
    invitations: (await raw<{ n: number }>('SELECT count(*)::int AS n FROM account_invitations'))[0]!.n,
    audits: (await raw<{ n: number }>('SELECT count(*)::int AS n FROM audit_log'))[0]!.n,
  });
  /** An existing account (created by the administrator), not enrolled in any course. */
  const existing = async (email = fresh('existing')) => {
    const res = await w.call('admin', 'POST', '/users', { payload: { email, givenName: 'Existing', familyName: 'Student' } });
    return { email, id: (expectStatus(res, 201) as { user: { id: string } }).user.id };
  };

  before(async () => {
    w = await createWorld({ logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } } });
  });
  after(async () => {
    await w?.close();
  });

  it('preview plans every row of a mixed file and changes nothing', async () => {
    const known = await existing();
    const newcomer = fresh();
    const csv =
      '﻿email;given_name;family_name;preferred_language\r\n' +
      [
        `${known.email.toUpperCase()};;;`,
        `${newcomer};Ana;"Quispe; Mamani";en`,
        `${PEOPLE.student};;;`,
        `${fresh()};;Sin Nombre;`,
        `not-an-email;X;Y;`,
        `${newcomer};Ana;Otra;`,
        `${fresh()};Lang;Bad;fr`,
      ].join('\r\n');
    const before = await counts();
    const preview = await ok(csv);
    assert.equal(preview.applied, false);
    assert.equal(preview.delivery, 'local_link');
    assert.deepEqual(
      preview.rows.map((r) => [r.line, r.outcome, r.errorCode, r.errorField]),
      [
        [2, 'enroll', null, null],
        [3, 'create_account', null, null],
        [4, 'unchanged', null, null],
        [5, 'error', 'NAME_REQUIRED', 'given_name'],
        [6, 'error', 'INVALID_EMAIL', 'email'],
        [7, 'error', 'DUPLICATE_ROW', 'email'],
        [8, 'error', 'INVALID_LANGUAGE', 'preferred_language'],
      ],
    );
    assert.equal(preview.rows[0]!.email, known.email, 'emails are compared case-insensitively');
    assert.deepEqual([preview.rows[1]!.givenName, preview.rows[1]!.familyName], ['Ana', 'Quispe; Mamani']);
    assert.deepEqual(preview.summary, { total: 7, enroll: 1, createAccount: 1, unchanged: 1, errors: 4 });
    assert.equal(preview.activationLinks, null);
    assert.deepEqual(await counts(), before, 'a preview changes nothing');
    // Applying a file with any error applies nothing.
    expectProblem(await importCsv('admin', csv, { apply: true }), 422, 'IMPORT_HAS_ERRORS');
    assert.deepEqual(await counts(), before);
  });

  it('applies a mixed file in one transaction: new accounts (student, language, id), enrollments, invitations and links once; re-applying changes nothing', async () => {
    const known = await existing();
    const [ana, beto] = [fresh(), fresh()];
    const csv = [
      'email,given_name,family_name,preferred_language,institutional_id',
      `${ana},Ana,Quispe,en,U2026-001`,
      `${beto},"Beto, Jr.",Ríos,,`,
      `${known.email},,,,`,
      `${PEOPLE.classmate},,,,`,
    ].join('\n');
    const before = await counts();
    const applied = await ok(csv, { apply: true });
    assert.equal(applied.applied, true);
    assert.deepEqual(applied.summary, { total: 4, enroll: 1, createAccount: 2, unchanged: 1, errors: 0 });
    assert.deepEqual(applied.invitations, { status: 'issued', issued: 2, notIssued: 0 });
    const after = await counts();
    assert.equal(after.users, before.users + 2);
    assert.equal(after.enrollments, before.enrollments + 3);
    assert.equal(after.invitations, before.invitations + 2);

    const created = await raw<{ email: string; given_name: string; family_name: string; preferred_locale: string; institutional_id: string | null; system_role: string; role: string; status: string }>(
      `SELECT u.email, u.given_name, u.family_name, u.preferred_locale, u.institutional_id, u.system_role, e.role, e.status
       FROM users u JOIN enrollments e ON e.user_id = u.id AND e.course_id = $1 WHERE u.email = ANY($2) ORDER BY u.email`,
      [w.courses.A.id, [ana, beto]],
    );
    assert.deepEqual(
      created.map((u) => [u.email, u.given_name, u.family_name, u.preferred_locale, u.institutional_id, u.system_role, u.role, u.status]),
      [
        [ana, 'Ana', 'Quispe', 'en', 'U2026-001', 'user', 'student', 'active'],
        [beto, 'Beto, Jr.', 'Ríos', 'es', null, 'user', 'student', 'active'],
      ],
    );

    // The links file: one row per new account, absolute links on the web origin, the uploaded file's delimiter.
    const links = applied.activationLinks!;
    assert.equal(links.count, 2);
    assert.match(links.filename, /^activation-links-AUTHZ-A-\d{8}-\d{4}\.csv$/);
    const lines = links.csv.replace(/^﻿/, '').split('\r\n').filter(Boolean);
    assert.equal(lines[0], 'email,given_name,family_name,activation_link,expires_at');
    assert.deepEqual(lines.slice(1).map((line) => line.split(',')[0]), [ana, beto]);
    for (const line of lines.slice(1)) assert.match(line, new RegExp(`${WEB_ORIGIN}/activate#token=[A-Za-z0-9_-]{43}`));
    assert.ok(lines[2]!.includes('"Beto, Jr."'), 'a name with the delimiter is quoted');

    // Audited: counts and the file hash in one summary, no emails; each new account and enrollment on its own.
    const [summary] = await raw<{ metadata: { after: Record<string, unknown> } }>("SELECT metadata FROM audit_log WHERE action = 'enrollments.imported' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(summary!.metadata.after, { enrolled: 3, accountsCreated: 2, unchanged: 1, total: 4, invitationsIssued: 2, delivery: 'local_link', fileSha256: sha256(csv) });
    assert.ok(!JSON.stringify(summary).includes('@'), 'no email in the summary');
    const createdAudits = await raw<{ metadata: { after: Record<string, unknown> } }>("SELECT metadata FROM audit_log WHERE action = 'user.created' AND metadata->'after'->>'source' = 'csv_import'");
    assert.equal(createdAudits.length, 2);

    // Re-applying the same file: nothing changes, no new link, no new audit record.
    const again = await ok(csv, { apply: true });
    assert.deepEqual(again.summary, { total: 4, enroll: 0, createAccount: 0, unchanged: 4, errors: 0 });
    assert.equal(again.activationLinks, null);
    assert.deepEqual(await counts(), after);
  });

  it('a new student activates with a link from the file and signs in', async () => {
    const email = fresh('activates');
    const applied = await ok(`email;given_name;family_name\n${email};Rosa;Mamani`, { apply: true });
    const [token] = tokensIn(applied.activationLinks!.csv);
    const preview = await w.app.inject({ method: 'POST', url: '/api/v1/auth/activation/preview', headers: { origin: WEB_ORIGIN }, payload: { token } });
    assert.equal(expectStatus(preview, 200).email, email);
    const password = 'Rosa studies networks 2026';
    expectStatus(await w.app.inject({ method: 'POST', url: '/api/v1/auth/activate', headers: { origin: WEB_ORIGIN }, payload: { token, password } }), 204);
    const login = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: WEB_ORIGIN }, payload: { email, password } });
    assert.equal(expectStatus(login, 200).user.email, email);
  });

  it('all or nothing: a failure while writing the third row leaves no account, enrollment, invitation or audit behind', async () => {
    const boom = fresh('boom');
    await raw(`CREATE OR REPLACE FUNCTION ap_test_fail_marker() RETURNS trigger AS $$ BEGIN IF NEW.email = '${boom}' THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await raw('CREATE TRIGGER ap_test_fail_marker BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION ap_test_fail_marker()');
    try {
      const first = fresh();
      const known = await existing();
      const before = await counts();
      const res = await importCsv('admin', `email,given_name,family_name\n${first},Uno,Primero\n${known.email},,\n${boom},Tres,Falla`, { apply: true });
      assert.equal(res.statusCode, 500);
      assert.deepEqual(await counts(), before, 'nothing from the file was kept');
      assert.deepEqual(await raw('SELECT 1 FROM users WHERE email = $1', [first]), []);
    } finally {
      await raw('DROP TRIGGER IF EXISTS ap_test_fail_marker ON users');
    }
  });

  it('only administrators: every course role, unenrolled and anonymous callers keep the existing refusals', async () => {
    const csv = `email,given_name,family_name\n${fresh()},No,Access\n${PEOPLE.student},,`;
    const before = await counts();
    for (const who of ['designer', 'instructor', 'assistant', 'student', 'outsider', 'instructorB'] as const) {
      for (const apply of [false, true]) expectProblem(await importCsv(who, csv, { apply }), 403, 'FORBIDDEN');
    }
    expectProblem(await importCsv(null, csv), 401, 'UNAUTHENTICATED');
    expectProblem(await importCsv('admin', csv, { apply: true, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await w.call('admin', 'POST', '/courses/00000000-0000-4000-8000-000000000000/enrollments/import', { payload: { csv } }), 404, 'NOT_FOUND');
    assert.deepEqual(await counts(), before);
  });

  it('refuses files over 500 rows, a broken header and an unknown body field', async () => {
    const big = ['email;given_name;family_name', ...Array.from({ length: 501 }, (_, i) => `bulk${i}.onboarding@academiapath.example;S;${i}`)].join('\n');
    expectProblem(await importCsv('admin', big), 422, 'IMPORT_TOO_LARGE');
    expectProblem(await importCsv('admin', 'email,nickname\na@x.example,A'), 422, 'IMPORT_HEADER_INVALID');
    expectProblem(await w.call('admin', 'POST', `/courses/${w.courses.A.id}/enrollments/import`, { payload: { csv: 'a@x.example', send: true } }), 400, 'VALIDATION_ERROR');
  });

  it('institutional ids: taken by another account, or repeated in the file, is a row error', async () => {
    const holder = fresh('holder');
    await ok(`email,given_name,family_name,institutional_id\n${holder},Holder,One,ID-777`, { apply: true });
    const preview = await ok([`email,given_name,family_name,institutional_id`, `${fresh()},Dup,Taken,ID-777`, `${fresh()},Twice,One,ID-888`, `${fresh()},Twice,Two,ID-888`].join('\n'));
    assert.deepEqual(preview.rows.map((r) => [r.outcome, r.errorCode, r.errorField]), [
      ['error', 'INSTITUTIONAL_ID_TAKEN', 'institutional_id'],
      ['create_account', null, null],
      ['error', 'INSTITUTIONAL_ID_TAKEN', 'institutional_id'],
    ]);
  });

  it('activation links never appear in logs, the audit log or any later response; the file is offered only once', async () => {
    const [one, two] = [fresh(), fresh()];
    const csv = `email,given_name,family_name\n${one},One,Link\n${two},Two,Link`;
    const response = await importCsv('admin', csv, { apply: true });
    assert.equal(response.headers['cache-control'], 'no-store', 'no browser or proxy keeps a copy of the links');
    const applied = expectStatus(response, 200) as Result;
    const tokens = tokensIn(applied.activationLinks!.csv);
    assert.equal(tokens.length, 2);
    const later: string[] = [];
    later.push((await importCsv('admin', csv)).body, (await importCsv('admin', csv, { apply: true })).body);
    for (const email of [one, two]) {
      const found = expectStatus(await w.call('admin', 'GET', `/users?q=${encodeURIComponent(email)}`), 200) as { items: Array<{ id: string }> };
      later.push(JSON.stringify(found), (await w.call('admin', 'GET', `/users/${found.items[0]!.id}`)).body);
    }
    later.push((await w.call('admin', 'GET', `/courses/${w.courses.A.id}/enrollments?limit=100`)).body);
    const audit = JSON.stringify(await raw('SELECT * FROM audit_log'));
    const stored = JSON.stringify(await raw('SELECT * FROM account_invitations'));
    for (const token of tokens) {
      assert.ok(!logs.join('\n').includes(token), 'not in the API log');
      assert.ok(!audit.includes(token), 'not in the audit log');
      assert.ok(!stored.includes(token), 'stored only as a hash');
      for (const body of later) assert.ok(!body.includes(token), 'not in a later response');
    }
    assert.ok(later[1]!.includes('"activationLinks":null'), 're-applying offers no links');
  });

  it('formula-like names are escaped in the links file', async () => {
    const email = fresh('formula');
    const applied = await ok(`email,given_name,family_name\n${email},=HYPERLINK("http://evil.example"),+SUM(A1)`, { apply: true });
    const line = applied.activationLinks!.csv.split('\r\n').find((l) => l.startsWith(email))!;
    assert.ok(line.includes(`"'=HYPERLINK(""http://evil.example"")"`), line);
    assert.ok(line.includes(`'+SUM(A1)`), line);
  });

  describe('delivery modes', () => {
    it('administrator handoff: creating accounts needs the identity confirmation; then every new account gets a link', async () => {
      const handoff = await createWorld({ env: { ACCOUNT_INVITATION_DELIVERY: 'administrator_handoff' } });
      try {
        const [a, b] = ['handoff.a@universidad.edu.pe', 'handoff.b@universidad.edu.pe'];
        const csv = `email;given_name;family_name\n${a};Ana;Real\n${b};Beto;Real`;
        const call = (identityConfirmed: boolean) =>
          handoff.call('admin', 'POST', `/courses/${handoff.courses.A.id}/enrollments/import`, { payload: { csv, apply: true, ...(identityConfirmed ? { identityConfirmed: true } : {}) } });
        expectProblem(await call(false), 422, 'INVITATION_CONFIRMATION_REQUIRED');
        assert.deepEqual((await handoff.database.pool.query('SELECT 1 FROM users WHERE email = ANY($1)', [[a, b]])).rows, [], 'nothing created');
        const done = expectStatus(await call(true), 200) as Result;
        assert.equal(done.delivery, 'administrator_handoff');
        assert.deepEqual(done.invitations, { status: 'issued', issued: 2, notIssued: 0 });
        assert.equal(tokensIn(done.activationLinks!.csv).length, 2);
        const [audit] = (await handoff.database.pool.query("SELECT metadata FROM audit_log WHERE action = 'user.invitation_issued' ORDER BY created_at DESC LIMIT 1")).rows;
        assert.equal(audit.metadata.after.identityConfirmed, true);
      } finally {
        await handoff.close();
      }
    });

    it('disabled: accounts are created and enrolled without links; local links: real addresses get none', async () => {
      const disabled = await createWorld({ env: { ACCOUNT_INVITATION_DELIVERY: 'disabled' } });
      try {
        const done = expectStatus(
          await disabled.call('admin', 'POST', `/courses/${disabled.courses.A.id}/enrollments/import`, { payload: { csv: 'email,given_name,family_name\nno.links@academiapath.example,No,Links', apply: true } }),
          200,
        ) as Result;
        assert.deepEqual([done.summary.createAccount, done.invitations, done.activationLinks], [1, { status: 'disabled', issued: 0, notIssued: 1 }, null]);
      } finally {
        await disabled.close();
      }
      const local = await ok(`email,given_name,family_name\nreal.person@universidad.edu.pe,Real,Person\n${fresh()},Synthetic,Person`, { apply: true });
      assert.deepEqual(local.invitations, { status: 'issued', issued: 1, notIssued: 1 });
      assert.equal(local.activationLinks!.count, 1);
    });
  });
});
