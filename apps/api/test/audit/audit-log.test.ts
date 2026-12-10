/**
 * AP-AUDIT-01 audit log viewer (PostgreSQL). Administrators list, open and export the append-only audit log, filtered by
 * a required date range (at most 366 days, institution time zone), actor, one or more actions, entity and course; newest
 * first with a stable (created_at, id) cursor. Free-text feedback, comments and revocation reasons are no longer stored;
 * older rows that hold them (and anything token- or password-like) are shown as "[redacted]" and never rewritten. The
 * CSV export (at most 10,000 rows, formula-escaped, no-store) is itself audited with its filters and row count only.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { AUDIT_ACTIONS } from '../../src/audit-log/actions.js';
import { REDACTED, redact } from '../../src/audit-log/redact.js';
import { createWorld, expectProblem, expectStatus, expectUnauthenticated, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

type Entry = {
  id: string;
  createdAt: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: { id: string; name: string; email: string } | null;
  course: { id: string; code: string; title: string } | null;
  ipAddress: string | null;
};
type Detail = Entry & { before: Record<string, unknown> | null; after: Record<string, unknown> | null; context: Record<string, unknown> | null };
type Page = { items: Entry[]; nextCursor: string | null };

const DAY = 86_400_000;
const TIME_ZONE = 'America/Lima';
/** A calendar date in the institution time zone, `days` from now. */
const dateIn = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(Date.now() + days * DAY));
const RECENT = { from: dateIn(-30), to: dateIn(1) };
const FEEDBACK = 'RETRO-PRIVADA: tu ensayo necesita conclusiones más claras.';
const COMMENT = 'REVISION-PRIVADA: falta la bibliografía.';
const LEGACY = {
  feedback: 'LEGACY-FEEDBACK: muy buen trabajo, Ana.',
  comment: 'LEGACY-COMMENT: corrige la introducción.',
  reason: 'LEGACY-REASON: emitido por error a Luis.',
  token: 'LEGACY-TOKEN-0123456789abcdef',
  password: 'LEGACY-PASSWORD-hunter2',
};
const SECRETS = [FEEDBACK, COMMENT, ...Object.values(LEGACY)];
/** A day long ago that no other row uses, for the paging and export-limit rows. */
const PAGING_DAY = dateIn(-200);
const BULK_DAY = dateIn(-300);

describe('AP-AUDIT-01 audit log viewer (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids = {} as Record<'pageA' | 'pageB' | 'returned' | 'assignment' | 'submission' | 'legacyGraded' | 'legacyReturned' | 'legacyRevoked' | 'legacyNested' | 'formulaUser', string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const query = (filters: Record<string, string | string[] | number | undefined>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [value]) params.append(key, String(item));
    }
    return params.toString();
  };
  const list = (who: Person | null, filters: Record<string, string | string[] | number | undefined>) => w.call(who, 'GET', `/audit-log?${query(filters)}`);
  const page = async (filters: Record<string, string | string[] | number | undefined>) => expectStatus(await list('admin', filters), 200) as Page;
  /** Every page of a filtered list, following the cursor. */
  const all = async (filters: Record<string, string | string[] | number | undefined>) => {
    const items: Entry[] = [];
    let cursor: string | undefined;
    do {
      const next = await page({ ...filters, limit: 100, cursor });
      items.push(...next.items);
      cursor = next.nextCursor ?? undefined;
    } while (cursor);
    return items;
  };
  const exportCsv = (who: Person | null, filters: Record<string, string | string[] | number | undefined>) => w.call(who, 'GET', `/audit-log/export.csv?${query(filters)}`);
  /** A successful CSV response (not JSON). */
  const csvOk = (res: Awaited<ReturnType<typeof exportCsv>>) => {
    assert.equal(res.statusCode, 200, `${res.statusCode} ${res.body}`);
    return res;
  };
  const legacyRow = async (action: string, entityType: string, entityId: string | null, metadata: object, at = 'now()') =>
    (await raw<{ id: string }>(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata, ip_address, created_at) VALUES ($1, $2, $3, $4, $5, '198.51.100.20', ${at}) RETURNING id`, [w.userId('instructor'), action, entityType, entityId, JSON.stringify(metadata)]))[0]!.id;

  before(async () => {
    w = await createWorld();
    ids.pageA = await w.page('A', 'Lectura A', 'Contenido A', { approved: true });
    ids.pageB = await w.page('B', 'Lectura B', 'Contenido B', { approved: true });
    // A design-team review returned with a comment (AP-AUDIT-01: the audit row keeps only its length).
    ids.returned = (await w.createActivity('A', { type: 'page', title: 'Lectura devuelta', body: 'Borrador' })).id;
    await w.ok('instructor', 'POST', `${w.activityUrl('A', ids.returned)}/submit`, 200);
    await w.ok('designer', 'POST', `${w.activityUrl('A', ids.returned)}/review`, 200, { payload: { decision: 'return', comment: COMMENT } });
    // A graded assignment with written feedback (the audit row keeps only its length).
    const assignment = await w.assignment('A', 'Ensayo');
    ids.assignment = assignment.id;
    const submission = await w.ok<{ id: string }>('student', 'POST', `${w.activityUrl('A', assignment.id)}/submissions`, 201, { payload: { body: 'Mi ensayo.' } });
    ids.submission = submission.id;
    await w.ok('instructor', 'PUT', `${w.activityUrl('A', assignment.id)}/submissions/${submission.id}/grade`, 200, {
      payload: { scores: [{ criterionId: assignment.rubric[0]!, points: 4 }, { criterionId: assignment.rubric[1]!, points: 3 }], feedback: FEEDBACK },
    });
    // Rows written before AP-AUDIT-01, with free text and secrets in them (inserted as they were, never rewritten).
    ids.legacyGraded = await legacyRow('assignment.graded', 'assignment_submission', submission.id, {
      before: { points: 5, maxPoints: 9, feedback: 'LEGACY-FEEDBACK: muy buen trabajo, Ana.', commentLengths: { c1: 12 } },
      after: { points: 7, maxPoints: 9, feedback: LEGACY.feedback, commentLengths: { c1: 12 }, revision: 2 },
    });
    ids.legacyReturned = await legacyRow('activity.returned', 'activity', ids.returned, { before: { reviewStatus: 'in_review' }, after: { reviewStatus: 'returned', comment: LEGACY.comment } });
    ids.legacyRevoked = await legacyRow('certificate.revoked', 'certificate', w.newId(), { before: { status: 'issued' }, after: { status: 'revoked', reason: LEGACY.reason, courseId: w.courses.A.id } });
    ids.legacyNested = await legacyRow('google_meet.connected', 'integration', null, {
      before: null,
      after: { accountEmail: 'it@academiapath.example', refreshToken: LEGACY.token, nested: [{ password: LEGACY.password, keep: 'visible' }], scopes: ['openid'] },
    });
    // An actor whose name a spreadsheet would run as a formula (only possible through data entered elsewhere).
    ids.formulaUser = (await raw<{ id: string }>(`INSERT INTO users (email, given_name, family_name) VALUES ('formula@academiapath.example', '=HYPERLINK("http://evil.example")', '+Cmd') RETURNING id`))[0]!.id;
    await raw(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1, 'user.updated', 'user', $1, '{"before":null,"after":{"note":"-2+3"}}')`, [ids.formulaUser]);
  });

  after(async () => {
    await w?.close();
  });

  it('only administrators read the audit log: every course role, unenrolled and anonymous callers keep the existing refusals', async () => {
    const [first] = (await page(RECENT)).items;
    assert.ok(first);
    const paths = [`/audit-log?${query(RECENT)}`, `/audit-log/${first.id}`, `/audit-log/export.csv?${query(RECENT)}`, `/audit-log?${query({ ...RECENT, courseId: w.courses.A.id })}`];
    for (const path of paths) {
      assert.equal((await w.call('admin', 'GET', path)).statusCode, 200, path);
      for (const who of ['designer', 'instructor', 'assistant', 'student', 'outsider', 'instructorB'] as const) expectProblem(await w.call(who, 'GET', path), 403, 'FORBIDDEN');
      expectUnauthenticated(await w.call(null, 'GET', path));
    }
  });

  it('the date range is required, valid and at most 366 days (institution calendar days, both ends included)', async () => {
    for (const filters of [{}, { from: RECENT.from }, { to: RECENT.to }, { from: '2026-02-30', to: RECENT.to }, { from: 'yesterday', to: RECENT.to }]) {
      expectProblem(await list('admin', filters), 400, 'VALIDATION_ERROR');
      expectProblem(await exportCsv('admin', filters), 400, 'VALIDATION_ERROR');
    }
    expectProblem(await list('admin', { from: dateIn(0), to: dateIn(-1) }), 422, 'RANGE_INVALID');
    const year = { from: dateIn(-365), to: dateIn(0) };
    expectStatus(await list('admin', year), 200);
    csvOk(await exportCsv('admin', year));
    for (const tooLong of [{ from: dateIn(-366), to: dateIn(0) }, { from: '2024-01-01', to: '2026-01-01' }]) {
      expectProblem(await list('admin', tooLong), 422, 'RANGE_INVALID');
      expectProblem(await exportCsv('admin', tooLong), 422, 'RANGE_INVALID');
    }
    // Days are calendar days in the institution time zone: a row at 23:30 Lima time belongs to that day, not the next.
    const lateEvening = await legacyRow('term.updated', 'term', w.newId(), { before: null, after: {} }, `('${dateIn(-100)} 23:30'::timestamp AT TIME ZONE '${TIME_ZONE}')`);
    assert.ok((await page({ from: dateIn(-100), to: dateIn(-100), action: 'term.updated' })).items.some((item) => item.id === lateEvening));
    assert.ok(!(await page({ from: dateIn(-99), to: dateIn(-99), action: 'term.updated' })).items.some((item) => item.id === lateEvening));
    // Unknown fields, unknown actions, too many actions, an entity id without its type and bad ids are refused.
    for (const bad of [{ ...RECENT, extra: '1' }, { ...RECENT, action: 'course.deleted_forever' }, { ...RECENT, action: Array(21).fill('course.created') }, { ...RECENT, entityId: ids.pageA }, { ...RECENT, actorId: 'nobody' }, { ...RECENT, limit: 101 }]) {
      expectProblem(await list('admin', bad), 400, 'VALIDATION_ERROR');
    }
    expectProblem(await list('admin', { ...RECENT, cursor: 'not-a-cursor' }), 400, 'INVALID_CURSOR');
  });

  it('filters by actor, by one or more actions, by entity and by course (including rows whose course comes from their entity)', async () => {
    const byInstructor = await all({ ...RECENT, actorId: w.userId('instructor') });
    assert.ok(byInstructor.length > 0 && byInstructor.every((item) => item.actor?.id === w.userId('instructor')));
    assert.ok(byInstructor.some((item) => item.action === 'activity.created'));
    assert.equal(byInstructor.find((item) => item.action === 'activity.created')!.actor!.email, 'instructor@academiapath.example');

    const approved = await all({ ...RECENT, action: 'activity.approved' });
    assert.ok(approved.length >= 2 && approved.every((item) => item.action === 'activity.approved'));
    const reviews = await all({ ...RECENT, action: ['activity.approved', 'activity.returned'] });
    assert.deepEqual([...new Set(reviews.map((item) => item.action))].sort(), ['activity.approved', 'activity.returned']);

    const entity = await all({ ...RECENT, entityType: 'activity', entityId: ids.pageA });
    assert.deepEqual(entity.map((item) => item.action).sort(), ['activity.approved', 'activity.created', 'activity.submitted']);
    assert.ok((await all({ ...RECENT, entityType: 'assignment_submission' })).every((item) => item.entityType === 'assignment_submission'));

    // Course A: rows that name the course (enrollments, activity.created) and rows that only point at one of its
    // entities (an approval, a submission, a grade). Nothing from course B.
    const courseA = await all({ ...RECENT, courseId: w.courses.A.id });
    const actionsA = new Set(courseA.map((item) => item.action));
    for (const action of ['enrollment.created', 'activity.created', 'activity.approved', 'activity.returned', 'assignment.submitted', 'assignment.graded', 'certificate.revoked']) assert.ok(actionsA.has(action), action);
    assert.ok(courseA.every((item) => item.course?.id === w.courses.A.id && item.course.code === 'AUTHZ-A'));
    assert.ok(!courseA.some((item) => item.entityId === ids.pageB));
    assert.ok((await all({ ...RECENT, courseId: w.courses.B.id })).some((item) => item.entityId === ids.pageB));
    assert.deepEqual((await page({ ...RECENT, courseId: w.newId() })).items, []);
    // Filters combine; IP addresses stay visible to administrators.
    const combined = await all({ ...RECENT, courseId: w.courses.A.id, action: 'activity.approved', actorId: w.userId('designer') });
    assert.ok(combined.length >= 1 && combined.every((item) => item.action === 'activity.approved' && item.actor?.id === w.userId('designer')));
    assert.ok(combined.every((item) => item.ipAddress === '127.0.0.1'));
  });

  it('newest first, with a stable cursor through rows that share the same time', async () => {
    const at = `'${PAGING_DAY} 10:00:00.123456-05'::timestamptz`;
    for (let i = 0; i < 7; i += 1) await legacyRow('storage.write_recovered', 'document_storage_intent', w.newId(), { before: null, after: { i } }, at);
    await legacyRow('storage.write_recovered', 'document_storage_intent', w.newId(), { before: null, after: { i: 'later' } }, `${at} + interval '1 microsecond'`);
    await legacyRow('storage.write_recovered', 'document_storage_intent', w.newId(), { before: null, after: { i: 'earlier' } }, `${at} - interval '1 microsecond'`);
    const expected = (await raw<{ id: string }>("SELECT id FROM audit_log WHERE action = 'storage.write_recovered' ORDER BY created_at DESC, id DESC")).map((row) => row.id);
    assert.equal(expected.length, 9);
    const filters = { from: PAGING_DAY, to: PAGING_DAY, action: 'storage.write_recovered', limit: 2 };
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const next = await page({ ...filters, cursor });
      seen.push(...next.items.map((item) => item.id));
      cursor = next.nextCursor ?? undefined;
      pages += 1;
      // A row written while paging (same time as the others) does not shift or repeat later pages.
      if (pages === 1) await legacyRow('storage.write_recovered', 'document_storage_intent', w.newId(), { before: null, after: { i: 'new' } }, `${at} + interval '1 second'`);
    } while (cursor);
    assert.deepEqual(seen, expected);
    assert.equal(pages, 5);
    // Microsecond order: the row 1 µs later comes first, the row 1 µs earlier last.
    const first = expectStatus(await w.call('admin', 'GET', `/audit-log/${seen[0]}`), 200) as Detail;
    const last = expectStatus(await w.call('admin', 'GET', `/audit-log/${seen.at(-1)}`), 200) as Detail;
    assert.deepEqual([first.after?.i, last.after?.i], ['later', 'earlier']);
  });

  it('one entry with before/after; older rows with feedback, comments, reasons and secrets are redacted, never rewritten', async () => {
    const graded = expectStatus(await w.call('admin', 'GET', `/audit-log/${ids.legacyGraded}`), 200) as Detail;
    assert.equal(graded.action, 'assignment.graded');
    assert.deepEqual(graded.before, { points: 5, maxPoints: 9, feedback: REDACTED, commentLengths: { c1: 12 } });
    assert.deepEqual(graded.after, { points: 7, maxPoints: 9, feedback: REDACTED, commentLengths: { c1: 12 }, revision: 2 });
    assert.equal(graded.course?.id, w.courses.A.id, 'the course comes from the submission');
    assert.equal(graded.ipAddress, '198.51.100.20');
    const returned = expectStatus(await w.call('admin', 'GET', `/audit-log/${ids.legacyReturned}`), 200) as Detail;
    assert.deepEqual(returned.after, { reviewStatus: 'returned', comment: REDACTED });
    const revoked = expectStatus(await w.call('admin', 'GET', `/audit-log/${ids.legacyRevoked}`), 200) as Detail;
    assert.deepEqual(revoked.after, { status: 'revoked', reason: REDACTED, courseId: w.courses.A.id });
    const nested = expectStatus(await w.call('admin', 'GET', `/audit-log/${ids.legacyNested}`), 200) as Detail;
    assert.deepEqual(nested.after, { accountEmail: 'it@academiapath.example', refreshToken: REDACTED, nested: [{ password: REDACTED, keep: 'visible' }], scopes: ['openid'] });
    // Sign-ins keep their extra context (a session row id, not a secret).
    const login = (await page({ ...RECENT, action: 'auth.login', actorId: w.userId('admin') })).items[0]!;
    const loginDetail = expectStatus(await w.call('admin', 'GET', `/audit-log/${login.id}`), 200) as Detail;
    assert.deepEqual([loginDetail.before, loginDetail.after, Object.keys(loginDetail.context ?? {})], [null, null, ['sessionId']]);
    // The stored rows still hold what was written (append-only); only what is shown is redacted.
    assert.equal((await raw<{ f: string }>("SELECT metadata->'after'->>'feedback' AS f FROM audit_log WHERE id = $1", [ids.legacyGraded]))[0]!.f, LEGACY.feedback);
    // Not found and bad ids follow the existing conventions.
    expectProblem(await w.call('admin', 'GET', `/audit-log/${w.newId()}`), 404, 'NOT_FOUND');
    expectProblem(await w.call('admin', 'GET', '/audit-log/not-a-uuid'), 400, 'VALIDATION_ERROR');
  });

  it('new grading, review and revocation rows store lengths, never the text', async () => {
    const rows = await raw<{ action: string; metadata: { before: Record<string, unknown> | null; after: Record<string, unknown> } }>(
      "SELECT action, metadata FROM audit_log WHERE action IN ('assignment.graded', 'activity.returned') AND id NOT IN ($1, $2) ORDER BY created_at",
      [ids.legacyGraded, ids.legacyReturned],
    );
    const graded = rows.find((row) => row.action === 'assignment.graded')!;
    const returned = rows.find((row) => row.action === 'activity.returned')!;
    assert.equal(graded.metadata.after.feedbackLength, FEEDBACK.length);
    assert.equal(returned.metadata.after.commentLength, COMMENT.length);
    for (const row of [graded, returned]) {
      const text = JSON.stringify(row.metadata);
      assert.ok(!text.includes(FEEDBACK) && !text.includes(COMMENT), `${row.action}: no free text`);
      assert.ok(!('feedback' in row.metadata.after) && !('comment' in row.metadata.after), `${row.action}: no text keys`);
    }
    // A regrade records the previous feedback's length, too.
    const { rubric } = await w.ok<{ rubric: Array<{ id: string }> }>('instructor', 'GET', `${w.activityUrl('A', ids.assignment)}/submissions/${ids.submission}`, 200);
    await w.ok('instructor', 'PUT', `${w.activityUrl('A', ids.assignment)}/submissions/${ids.submission}/grade`, 200, {
      payload: { scores: [{ criterionId: rubric[0]!.id, points: 5 }, { criterionId: rubric[1]!.id, points: 4 }], feedback: 'Mejor.' },
    });
    const regrade = (await raw<{ metadata: { before: Record<string, unknown>; after: Record<string, unknown> } }>("SELECT metadata FROM audit_log WHERE action = 'assignment.graded' AND entity_id = $1 ORDER BY created_at DESC LIMIT 1", [ids.submission]))[0]!;
    assert.deepEqual([regrade.metadata.before.feedbackLength, regrade.metadata.after.feedbackLength], [FEEDBACK.length, 'Mejor.'.length]);
    assert.ok(!JSON.stringify(regrade.metadata).includes(FEEDBACK));
  });

  it('no list, detail or export response contains a redacted value', async () => {
    const bodies: string[] = [];
    bodies.push((await list('admin', { ...RECENT, limit: 100 })).body, (await exportCsv('admin', RECENT)).body);
    for (const id of [ids.legacyGraded, ids.legacyReturned, ids.legacyRevoked, ids.legacyNested]) bodies.push((await w.call('admin', 'GET', `/audit-log/${id}`)).body);
    for (const item of await all(RECENT)) bodies.push((await w.call('admin', 'GET', `/audit-log/${item.id}`)).body);
    for (const body of bodies) for (const secret of SECRETS) assert.ok(!body.includes(secret), `"${secret.slice(0, 20)}…" not shown`);
  });

  it('CSV export: the same filters, formula escaping, no-store, and the export itself is audited with filters and a count', async () => {
    const filters = { ...RECENT, courseId: w.courses.A.id, action: ['activity.approved', 'activity.returned', 'assignment.graded'] };
    const expected = await all(filters);
    const exportsBefore = (await raw<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'audit_log.exported'"))[0]!.n;
    const response = csvOk(await exportCsv('admin', filters));
    assert.equal(response.headers['content-type'], 'text/csv; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.match(String(response.headers['content-disposition']), new RegExp(`^attachment; filename="audit-log-${RECENT.from.replaceAll('-', '')}-${RECENT.to.replaceAll('-', '')}\\.csv"$`));
    const lines = response.body.replace(/^﻿/, '').split('\r\n').filter(Boolean);
    assert.equal(lines[0], '"created_at","actor_name","actor_email","action","entity_type","entity_id","course_code","ip_address","before","after","context"');
    assert.equal(lines.length - 1, expected.length);
    assert.ok(lines.slice(1).every((line) => line.includes('"AUTHZ-A"')));
    assert.ok(lines.some((line) => line.includes(`"${REDACTED}"`) || line.includes(`""${REDACTED}""`)), 'redacted values appear as [redacted]');
    // Local time with its offset, in the institution time zone.
    assert.match(lines[1]!, /^"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}-05:00",/);
    // One audit row per export: filters and the row count only, no emails or row contents.
    const audits = await raw<{ actor: string; entity_type: string; entity_id: string | null; metadata: { before: null; after: Record<string, unknown> } }>(
      "SELECT actor_user_id AS actor, entity_type, entity_id, metadata FROM audit_log WHERE action = 'audit_log.exported' ORDER BY created_at DESC, id DESC",
    );
    assert.equal(audits.length, exportsBefore + 1);
    assert.deepEqual([audits[0]!.actor, audits[0]!.entity_type, audits[0]!.entity_id, audits[0]!.metadata.before], [w.userId('admin'), 'audit_log', null, null]);
    assert.deepEqual(audits[0]!.metadata.after, {
      filters: { from: RECENT.from, to: RECENT.to, actorId: null, actions: ['activity.approved', 'activity.returned', 'assignment.graded'], entityType: null, entityId: null, courseId: w.courses.A.id },
      rowCount: expected.length,
    });
    assert.ok(!JSON.stringify(audits[0]!.metadata).includes('@'), 'no email addresses');
    // The export shows up in the log it exports, as an action of its own.
    assert.ok((await page({ ...RECENT, action: 'audit_log.exported' })).items.length >= 1);

    // Formula escaping: an actor named =HYPERLINK(...) and a value starting with "-" are text, never formulas.
    const formulaBody = csvOk(await exportCsv('admin', { ...RECENT, actorId: ids.formulaUser })).body;
    assert.ok(formulaBody.includes(`"'=HYPERLINK(""http://evil.example"") +Cmd"`), formulaBody);
    assert.ok(!/(^|,)"[=+\-@]/m.test(formulaBody.replace(/^﻿/, '')), 'no cell starts with a formula character');
  });

  it('exports at most 10,000 rows: 10,000 are exported, one more is refused with a clear message and nothing is audited', async () => {
    await raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata, created_at)
       SELECT NULL, 'storage.write_recovery_failed', 'document_storage_intent', gen_random_uuid(), '{"before":null,"after":{}}', ('${BULK_DAY} 12:00'::timestamp AT TIME ZONE '${TIME_ZONE}') + g * interval '1 millisecond'
       FROM generate_series(1, 10000) g`,
    );
    const filters = { from: BULK_DAY, to: BULK_DAY, action: 'storage.write_recovery_failed' };
    const body = csvOk(await exportCsv('admin', filters)).body;
    assert.equal(body.replace(/^﻿/, '').split('\r\n').filter(Boolean).length, 10_001, 'a header and 10,000 rows');
    await raw(`INSERT INTO audit_log (action, entity_type, metadata, created_at) VALUES ('storage.write_recovery_failed', 'document_storage_intent', '{}', ('${BULK_DAY} 13:00'::timestamp AT TIME ZONE '${TIME_ZONE}'))`);
    const audited = (await raw<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'audit_log.exported'"))[0]!.n;
    const tooMany = expectProblem(await exportCsv('admin', filters), 422, 'EXPORT_TOO_LARGE');
    assert.match(tooMany.detail, /10,000/);
    assert.equal((await raw<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'audit_log.exported'"))[0]!.n, audited, 'a refused export is not audited');
    // The list still pages through all of them.
    assert.equal((await page({ ...filters, limit: 100 })).items.length, 100);
  });

  it('every action the API writes is a known action (the filter list and the labels cover them all)', async () => {
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(join(dir, entry.name));
        else if (entry.name.endsWith('.ts')) files.push(join(dir, entry.name));
      }
    };
    await walk(new URL('../../src', import.meta.url).pathname);
    const written = new Set<string>();
    for (const file of files) {
      for (const line of (await readFile(file, 'utf8')).split('\n')) {
        if (!/\baction: /.test(line) || /\baction: (string|GuideAction|input\.action|change\.action|intent)/.test(line)) continue;
        for (const match of line.matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/g)) written.add(match[1]!);
      }
    }
    // Dynamic names: forum topic moderation and the announcement and calendar change helpers.
    for (const verb of ['pinned', 'unpinned', 'locked', 'unlocked', 'hidden', 'restored']) written.add(`forum.topic.${verb}`);
    for (const action of ['announcement.archived', 'announcement.published', 'announcement.scheduled', 'announcement.unscheduled', 'announcement.updated', 'calendar_event.cancelled', 'calendar_event.updated']) {
      written.add(action);
    }
    const known = new Set<string>(AUDIT_ACTIONS);
    assert.deepEqual([...written].filter((action) => !known.has(action)).sort(), []);
    assert.ok(known.has('audit_log.exported'));
    assert.equal(new Set(AUDIT_ACTIONS).size, AUDIT_ACTIONS.length, 'no duplicates');
  });

  it('redaction rules: free-text and secret-like keys at any depth; lengths, counts and ordinary values stay', () => {
    assert.deepEqual(
      redact({
        feedback: 'a',
        Comment: 'b',
        comments: ['c'],
        reason: 'd',
        revocationReason: 'e',
        apiKey: 'f',
        accessToken: 'g',
        token_hash: 'h',
        passwordHash: 'i',
        clientSecret: 'j',
        credentials: { user: 'k' },
        feedbackLength: 3,
        commentLengths: { x: 1 },
        reasonLength: 2,
        sessionId: 's',
        title: 'Lectura',
        list: [{ note: 'n', notes: 'm', points: 1 }],
      }),
      {
        feedback: REDACTED,
        Comment: REDACTED,
        comments: REDACTED,
        reason: REDACTED,
        revocationReason: REDACTED,
        apiKey: REDACTED,
        accessToken: REDACTED,
        token_hash: REDACTED,
        passwordHash: REDACTED,
        clientSecret: REDACTED,
        credentials: REDACTED,
        feedbackLength: 3,
        commentLengths: { x: 1 },
        reasonLength: 2,
        sessionId: 's',
        title: 'Lectura',
        list: [{ note: REDACTED, notes: REDACTED, points: 1 }],
      },
    );
    assert.equal(redact(null), null);
    assert.equal(REDACTED, '[redacted]');
  });
});
