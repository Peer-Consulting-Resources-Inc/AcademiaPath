/**
 * AP-ANALYTICS-01 performance: the at-risk report runs a fixed number of aggregate queries whatever the number of
 * students (never one per student) and answers for 500 students in reasonable time. 20 approved activities (10
 * assignments, 10 readings); 500 active students with submissions, released and unreleased grades, completion marks
 * and forum activity planted in bulk. Queries are counted with a logging database client on the same pool.
 * Against a temporary PostgreSQL database (skipped unless TEST_DATABASE_URL is set); synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import * as schema from '../../src/db/schema/index.js';
import { testServerUrl } from '../helpers/database.js';
import { COOKIE, createWorld, WEB_ORIGIN, type World } from '../helpers/authz.js';

const NOW = new Date('2026-10-15T15:00:00.000Z');
const DAY = 86_400_000;
const MAX_QUERIES = 25;
const MAX_MS = 3000;
const RUBRIC = JSON.stringify([{ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', title: 'Contenido', description: null, maxPoints: 10, levels: [] }]);

describe('at-risk report with 500 students (AP-ANALYTICS-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let logged: ReturnType<typeof buildApp>;
  const counter = { queries: 0 };
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await w.database.pool.query(text, params)).rows as T[];
  /** A request as the instructor through the counting app: its status, query count and duration. */
  const measured = async (url: string) => {
    counter.queries = 0;
    const started = performance.now();
    const res: LightMyRequestResponse = await logged.inject({ method: 'GET', url: `/api/v1${url}`, cookies: { [COOKIE]: w.sessionOf('instructor').token } });
    return { res, queries: counter.queries, ms: performance.now() - started };
  };
  /** `count` more synthetic students (numbered from `from`), enrolled 60 days ago, with work planted for each. */
  const plantStudents = async (from: number, count: number) => {
    const course = w.courses.A.id;
    await sql(
      `WITH people AS (
         INSERT INTO users (email, given_name, family_name)
         SELECT 'perf' || g || '@academiapath.example', 'Estudiante', 'Número ' || lpad(g::text, 3, '0') FROM generate_series($1::int, $2::int) g RETURNING id)
       INSERT INTO enrollments (course_id, user_id, role, created_at, activated_at) SELECT $3, id, 'student', $4, $4 FROM people`,
      [from, from + count - 1, course, new Date(NOW.getTime() - 60 * DAY)],
    );
    const fresh = `e.course_id = $1 AND e.role = 'student' AND u.email LIKE 'perf%' AND substring(u.email from 5 for position('@' in u.email) - 5)::int BETWEEN $2 AND $3`;
    // Every other student submitted each assignment (some days ago); their grades are released for half of them.
    await sql(
      `INSERT INTO assignment_submissions (course_id, activity_id, user_id, enrollment_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late, submitted_at)
       SELECT e.course_id, a.id, e.user_id, e.id, 'Trabajo', $4::jsonb, 10, $5::timestamptz, $5::timestamptz, false, $5::timestamptz - (a.position || ' days')::interval
       FROM enrollments e JOIN users u ON u.id = e.user_id JOIN activities a ON a.type = 'assignment' JOIN sections s ON s.id = a.section_id AND s.course_id = e.course_id
       WHERE ${fresh} AND (hashtext(u.email || a.id::text) % 2) = 0`,
      [course, from, from + count - 1, RUBRIC, NOW],
    );
    await sql(
      `INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, submission_id, points, max_points, graded_by_user_id, graded_at,
                           released_revision, released_points, released_max_points, released_detail, released_at, released_by_user_id)
       SELECT sub.course_id, sub.activity_id, sub.user_id, sub.enrollment_id, 'assignment', sub.id, abs(hashtext(sub.id::text)) % 11, 10, $4::uuid, $5::timestamptz,
              r.rev, CASE WHEN r.rev IS NULL THEN NULL ELSE abs(hashtext(sub.id::text)) % 11 END, CASE WHEN r.rev IS NULL THEN NULL ELSE 10 END,
              CASE WHEN r.rev IS NULL THEN NULL ELSE '{"feedback":null,"criteria":[]}'::jsonb END, CASE WHEN r.rev IS NULL THEN NULL ELSE $5::timestamptz END, CASE WHEN r.rev IS NULL THEN NULL ELSE $4::uuid END
       FROM assignment_submissions sub JOIN enrollments e ON e.id = sub.enrollment_id JOIN users u ON u.id = e.user_id
       CROSS JOIN LATERAL (SELECT CASE WHEN hashtext(sub.id::text) % 2 = 0 THEN 1 END AS rev) r
       WHERE ${fresh}`,
      [course, from, from + count - 1, w.userId('instructor'), NOW],
    );
    await sql(
      `INSERT INTO activity_completions (activity_id, course_id, enrollment_id, user_id, completed_at)
       SELECT a.id, e.course_id, e.id, e.user_id, $4::timestamptz - (abs(hashtext(u.email)) % 20 || ' days')::interval
       FROM enrollments e JOIN users u ON u.id = e.user_id JOIN activities a ON a.type = 'page' JOIN sections s ON s.id = a.section_id AND s.course_id = e.course_id
       WHERE ${fresh} AND (hashtext(u.email || a.id::text) % 3) <> 0`,
      [course, from, from + count - 1, NOW],
    );
    await sql(
      `INSERT INTO forum_topics (course_id, author_user_id, title, body, client_request_id, created_at, updated_at, last_activity_at)
       SELECT e.course_id, e.user_id, 'Pregunta', 'Texto.', gen_random_uuid(), $4::timestamptz - interval '2 days', $4::timestamptz - interval '2 days', $4::timestamptz - interval '2 days'
       FROM enrollments e JOIN users u ON u.id = e.user_id WHERE ${fresh} AND (hashtext(u.email) % 5) = 0`,
      [course, from, from + count - 1, NOW],
    );
  };
  const enrolled = async () => (await sql<{ n: number }>("SELECT count(*)::int AS n FROM enrollments WHERE course_id = $1 AND role = 'student' AND status = 'active'", [w.courses.A.id]))[0]!.n;

  before(async () => {
    w = await createWorld({ clock: () => NOW });
    for (let n = 1; n <= 10; n += 1) {
      const { id } = await w.createActivity('A', { type: 'assignment', title: `Tarea ${n}`, instructions: 'Escribe.', dueAt: new Date(NOW.getTime() + (n - 6) * DAY).toISOString(), rubric: [{ title: 'Contenido', maxPoints: 10 }] });
      await w.approve('A', id);
      await w.page('A', `Lectura ${n}`, 'Texto.', { approved: true });
    }
    const database = drizzle({ client: w.database.pool, schema, logger: { logQuery: () => void (counter.queries += 1) } });
    logged = buildApp({ config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: WEB_ORIGIN, LOGIN_RATE_LIMIT_MAX: '1000' }), database, clock: () => NOW });
    await logged.ready();
  });

  after(async () => {
    await logged?.close();
    await w?.close();
  });

  it('the number of queries does not grow with the number of students', async () => {
    await plantStudents(1, 48); // with "student" and "classmate": 50
    assert.equal(await enrolled(), 50);
    const small = await measured(`/courses/${w.courses.A.id}/at-risk?limit=100`);
    assert.equal(small.res.statusCode, 200, small.res.body);
    await plantStudents(49, 450);
    assert.equal(await enrolled(), 500);
    const large = await measured(`/courses/${w.courses.A.id}/at-risk?limit=100`);
    assert.equal(large.res.statusCode, 200, large.res.body);
    const report = large.res.json() as { summary: { total: number; high: number; medium: number; none: number }; items: Array<{ releasedAverage: number | null; lastActivityAt: string | null; missingCount: number }> };
    assert.equal(report.summary.total, 500);
    // The planted work is really evaluated: every level occurs, with released averages, missing work and activity.
    assert.ok(report.summary.high > 0 && report.summary.medium > 0 && report.summary.none > 0, JSON.stringify(report.summary));
    assert.ok(report.items.some((i) => i.releasedAverage !== null) && report.items.some((i) => i.missingCount > 0) && report.items.some((i) => i.lastActivityAt !== null));
    assert.equal(large.queries, small.queries, `${small.queries} queries for 50 students, ${large.queries} for 500`);
    assert.ok(large.queries <= MAX_QUERIES, `${large.queries} queries (at most ${MAX_QUERIES})`);
    console.log(`# at-risk report: ${large.queries} queries; 50 students ${Math.round(small.ms)} ms, 500 students ${Math.round(large.ms)} ms`);
  });

  it('500 students: every page and the CSV in reasonable time, with the same bounded queries', async () => {
    const timings: number[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const { res, queries, ms } = await measured(`/courses/${w.courses.A.id}/at-risk?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(res.statusCode, 200);
      assert.ok(queries <= MAX_QUERIES, `${queries} queries`);
      timings.push(ms);
      const body = res.json() as { items: Array<{ student: { id: string }; level: string }>; nextCursor: string | null };
      for (const item of body.items) seen.add(item.student.id);
      cursor = body.nextCursor;
    } while (cursor);
    assert.equal(seen.size, 500, 'every student once over 5 pages');
    const csv = await measured(`/courses/${w.courses.A.id}/at-risk/export.csv`);
    assert.equal(csv.res.statusCode, 200);
    assert.equal(csv.res.body.split('\r\n').filter(Boolean).length, 501, 'a header and 500 rows');
    assert.ok(csv.queries <= MAX_QUERIES + 1, `${csv.queries} queries (the export also writes one audit row)`);
    const slowest = Math.max(...timings, csv.ms);
    console.log(`# pages: ${timings.map((ms) => Math.round(ms)).join(', ')} ms; CSV ${Math.round(csv.ms)} ms; queries per page ${MAX_QUERIES} max`);
    assert.ok(slowest < MAX_MS, `slowest response ${Math.round(slowest)} ms (under ${MAX_MS} ms)`);
  });
});
