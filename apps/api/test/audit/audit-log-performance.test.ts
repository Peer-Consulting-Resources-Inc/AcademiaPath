/**
 * AP-AUDIT-01 index usage and timing on 100,000 audit rows (PostgreSQL). The list and export queries the routes run
 * (the same SQL builders) are explained with EXPLAIN ANALYZE for the main filters over a full 366-day range: none reads
 * audit_log sequentially, each uses the expected index, and each finishes well within the budget below (measured times
 * are reported as test diagnostics). Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { sql, type SQL } from 'drizzle-orm';
import { auditCountQuery, auditListQuery, type AuditFilters } from '../../src/audit-log/query.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';

const ROWS = 100_000;
const TIME_ZONE = 'America/Lima';
/** Generous for shared CI machines; locally each query takes a few milliseconds (see the diagnostics). */
const BUDGET_MS = 250;
const dateIn = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(Date.now() + days * 86_400_000));
const YEAR = { from: dateIn(-365), to: dateIn(0) };

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: PlanNode[] };
const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];

describe('AP-AUDIT-01 audit log queries on 100,000 rows (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  const ids = {} as { rareActor: string; busyActor: string; course: string; entity: string };

  before(async () => {
    database = await createTestDatabase();
    const q = (text: string, params: unknown[] = []) => database.pool.query(text, params);
    const users = (
      await q(`INSERT INTO users (email, given_name, family_name) SELECT 'perf' || g || '@academiapath.example', 'Perf', 'User ' || g FROM generate_series(1, 50) g RETURNING id`)
    ).rows.map((row: { id: string }) => row.id);
    ids.busyActor = users[0]!;
    ids.rareActor = users[49]!;
    const courses = Array.from({ length: 20 }, () => crypto.randomUUID());
    ids.course = courses[3]!;
    const entities = Array.from({ length: 2000 }, () => crypto.randomUUID());
    ids.entity = entities[17]!;
    // A realistic mix over 400 days: sign-ins, content edits, enrollments (with a course id), grades, gradings (old rows
    // with feedback text), a rare action, a rare actor and rows about the course itself. Deterministic per row number.
    await q(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata, ip_address, created_at)
       SELECT
         CASE WHEN g % 2500 = 0 THEN $1::uuid WHEN g % 40 = 0 THEN NULL ELSE ($2::uuid[])[1 + g % 49] END,
         CASE WHEN g % 1000 < 400 THEN 'auth.login' WHEN g % 1000 < 600 THEN 'activity.updated' WHEN g % 1000 < 700 THEN 'enrollment.created'
              WHEN g % 1000 < 800 THEN 'grade.recorded' WHEN g % 1000 < 990 THEN 'assignment.graded' WHEN g % 1000 < 999 THEN 'course.updated' ELSE 'certificate.revoked' END,
         CASE WHEN g % 1000 < 400 THEN 'user' WHEN g % 1000 < 600 THEN 'activity' WHEN g % 1000 < 700 THEN 'enrollment'
              WHEN g % 1000 < 800 THEN 'grade' WHEN g % 1000 < 990 THEN 'assignment_submission' WHEN g % 1000 < 999 THEN 'course' ELSE 'certificate' END,
         CASE WHEN g % 1000 >= 400 AND g % 1000 < 600 THEN ($3::uuid[])[1 + g % 2000]
              WHEN g % 1000 >= 990 AND g % 1000 < 999 THEN ($4::uuid[])[1 + g % 20]
              ELSE gen_random_uuid() END,
         CASE WHEN g % 1000 >= 600 AND g % 1000 < 700 THEN jsonb_build_object('before', NULL, 'after', jsonb_build_object('courseId', ($4::uuid[])[1 + g % 20], 'role', 'student'))
              WHEN g % 1000 >= 800 AND g % 1000 < 990 THEN jsonb_build_object('before', NULL, 'after', jsonb_build_object('points', 7, 'feedback', 'Synthetic feedback ' || g))
              ELSE jsonb_build_object('before', NULL, 'after', jsonb_build_object('n', g)) END,
         '203.0.113.9',
         date_trunc('second', now() - ((g * 7919) % (400 * 86400)) * interval '1 second')
       FROM generate_series(1, ${ROWS}) g`,
      [ids.rareActor, users.slice(0, 49), entities, courses],
    );
    await q('ANALYZE audit_log');
  });

  after(async () => {
    await database?.drop();
  });

  const explain = async (query: SQL) => {
    const result = await database.db.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`);
    const [plan] = (result.rows[0] as { 'QUERY PLAN': Array<{ Plan: PlanNode; 'Execution Time': number }> })['QUERY PLAN'];
    return { all: nodes(plan!.Plan), ms: plan!['Execution Time'] };
  };

  const scenarios: Array<{ name: string; filters: () => AuditFilters; indexes: string[]; count?: boolean }> = [
    { name: 'date range only (366 days)', filters: () => YEAR, indexes: ['audit_log_created_at_idx'] },
    { name: 'a rare action (0.1% of rows)', filters: () => ({ ...YEAR, actions: ['certificate.revoked'] }), indexes: ['audit_log_action_created_at_idx'] },
    { name: 'two rare actions', filters: () => ({ ...YEAR, actions: ['certificate.revoked', 'term.updated'] }), indexes: ['audit_log_action_created_at_idx'] },
    { name: 'two actions, one less rare (0.9%)', filters: () => ({ ...YEAR, actions: ['certificate.revoked', 'course.updated'] }), indexes: ['audit_log_action_created_at_idx', 'audit_log_created_at_idx'] },
    { name: 'a common action', filters: () => ({ ...YEAR, actions: ['auth.login'] }), indexes: ['audit_log_action_created_at_idx', 'audit_log_created_at_idx'] },
    { name: 'a rare actor (40 rows)', filters: () => ({ ...YEAR, actorId: ids.rareActor }), indexes: ['audit_log_actor_user_id_idx'] },
    { name: 'a busy actor', filters: () => ({ ...YEAR, actorId: ids.busyActor }), indexes: ['audit_log_actor_user_id_idx', 'audit_log_created_at_idx'] },
    { name: 'one entity', filters: () => ({ ...YEAR, entityType: 'activity', entityId: ids.entity }), indexes: ['audit_log_entity_idx'] },
    { name: 'one course', filters: () => ({ ...YEAR, courseId: ids.course }), indexes: ['audit_log_course_idx', 'audit_log_entity_idx'] },
    { name: 'course and action', filters: () => ({ ...YEAR, courseId: ids.course, actions: ['enrollment.created'] }), indexes: ['audit_log_course_idx'] },
    { name: 'export size check: a rare action', filters: () => ({ ...YEAR, actions: ['certificate.revoked'] }), indexes: ['audit_log_action_created_at_idx'], count: true },
    { name: 'export size check: one course', filters: () => ({ ...YEAR, courseId: ids.course }), indexes: ['audit_log_course_idx'], count: true },
  ];

  for (const scenario of scenarios) {
    it(`${scenario.name}: an index, no sequential read of audit_log, under ${BUDGET_MS} ms`, async (t) => {
      const query = scenario.count
        ? auditCountQuery(scenario.filters(), { timeZone: TIME_ZONE, cap: 10_001 })
        : auditListQuery(scenario.filters(), { timeZone: TIME_ZONE, limit: 51, cursor: null });
      await explain(query); // warm the cache like a real second request
      const { all, ms } = await explain(query);
      const onAudit = all.filter((node) => node['Relation Name'] === 'audit_log');
      assert.ok(onAudit.length > 0, 'reads audit_log');
      assert.deepEqual(onAudit.filter((node) => node['Node Type'] === 'Seq Scan').map((node) => node['Node Type']), [], 'no sequential scan of audit_log');
      const used = new Set(all.map((node) => node['Index Name']).filter(Boolean));
      assert.ok(scenario.indexes.some((name) => used.has(name)), `expected one of ${scenario.indexes.join(', ')}; used ${[...used].join(', ')}`);
      assert.ok(ms < BUDGET_MS, `${ms} ms`);
      t.diagnostic(`${scenario.name}: ${ms.toFixed(2)} ms using ${[...used].filter((name) => String(name).startsWith('audit_log_')).join(', ')}`);
    });
  }

  it('the next page (a cursor in the middle of the year) uses the same index and time budget', async (t) => {
    const first = await database.db.execute(sql`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, id FROM audit_log ORDER BY created_at DESC, id DESC OFFSET 50000 LIMIT 1`);
    const cursor = first.rows[0] as { at: string; id: string };
    const { all, ms } = await explain(auditListQuery({ ...YEAR, actions: ['assignment.graded'] }, { timeZone: TIME_ZONE, limit: 51, cursor }));
    assert.deepEqual(all.filter((node) => node['Relation Name'] === 'audit_log' && node['Node Type'] === 'Seq Scan'), []);
    assert.ok(ms < BUDGET_MS, `${ms} ms`);
    t.diagnostic(`cursor page: ${ms.toFixed(2)} ms`);
  });
});
