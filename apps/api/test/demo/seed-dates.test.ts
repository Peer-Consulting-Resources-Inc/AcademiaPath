/**
 * AP-QA-10 guard: the demo seed has no fixed dates, so it works whenever it runs. The seed runs on a fresh database
 * with its clock two years ahead and must succeed; every date it chose (terms, assignment due dates, scheduled
 * announcements, calendar events) must sit around that clock, so a date still anchored to today (a time bomb) fails
 * here. A re-run a further year later must find everything (terms and courses by code, activities and announcements
 * by title, events from the stored term's start) and create nothing. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DEMO_TERM, TERMS } from '../../scripts/demo/content.js';
import { DEMO_ZONE, demoDates } from '../../scripts/demo/dates.js';
import { seedDemo, type DemoReport } from '../../scripts/seed-demo.js';
import { dateIn } from '../../src/calendar/time.js';
import { createTestDatabase, testServerUrl } from '../helpers/database.js';

const PASSWORD = randomBytes(18).toString('base64url');
const DAY = 86_400_000;
const TWO_YEARS_AHEAD = new Date(Date.now() + 730 * DAY);
const THREE_YEARS_AHEAD = new Date(Date.now() + 1095 * DAY);
const TABLES = ['terms', 'courses', 'sections', 'activities', 'assignment_submissions', 'quiz_attempts', 'grades', 'announcements', 'calendar_events', 'forum_topics', 'messages', 'student_groups'];

describe('demo seed dates (AP-QA-10, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let root: string;
  let env: NodeJS.ProcessEnv;
  let report: DemoReport;
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await database.pool.query(text, params)).rows as T[];
  const counts = async () => Object.fromEntries(await Promise.all(TABLES.map(async (table) => [table, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n])));
  const within = (value: Date | string, from: Date, to: Date, label: string) => {
    const at = new Date(value).getTime();
    assert.ok(at >= from.getTime() && at <= to.getTime(), `${label}: ${new Date(value).toISOString()} is not between ${from.toISOString()} and ${to.toISOString()}`);
  };

  before(async () => {
    database = await createTestDatabase();
    root = await mkdtemp(join(tmpdir(), 'ap-demo-dates-'));
    env = { NODE_ENV: 'test', APP_ORIGINS: 'http://localhost:3000', DOCUMENT_STORAGE_DIR: join(root, 'store') };
  });

  after(async () => {
    await database?.drop();
    await rm(root, { recursive: true, force: true });
  });

  it('the seed succeeds with its clock two years ahead', async () => {
    report = await seedDemo(database.db, { password: PASSWORD, env, uploadFilesDir: null, clock: () => TWO_YEARS_AHEAD });
    assert.equal(report.courses.length, 4);
    assert.ok(report.counts['assignment submissions']!.created > 0 && report.counts.grades!.created > 0, 'students submitted before the deadline and were graded');
  });

  it('every date the seed chose sits around its clock: terms, due dates, announcements and events', async () => {
    const expected = demoDates(TWO_YEARS_AHEAD);
    const today = dateIn(TWO_YEARS_AHEAD, DEMO_ZONE);
    const terms = await sql<{ code: string; name: string; starts_on: string; ends_on: string }>('SELECT code, name, starts_on::text, ends_on::text FROM terms ORDER BY code');
    assert.deepEqual(
      terms.map((t) => [t.code, t.name, t.starts_on, t.ends_on]),
      TERMS.map((t) => [t.code, t.name, expected.terms[t.period].startsOn, expected.terms[t.period].endsOn]),
      'fixed codes and names, dates from the clock',
    );
    const current = terms.find((t) => t.code === DEMO_TERM)!;
    assert.ok(current.starts_on < today && today < current.ends_on, `the current term ${current.starts_on}…${current.ends_on} covers ${today}`);
    assert.ok(terms.find((t) => t.code !== DEMO_TERM)!.ends_on < current.starts_on, 'the previous term ends first');

    const assignments = await sql<{ title: string; due: string }>("SELECT approved_title AS title, approved_config->>'dueAt' AS due FROM activities WHERE type = 'assignment' AND approved_config IS NOT NULL");
    assert.ok(assignments.length >= 3);
    for (const a of assignments) within(a.due, TWO_YEARS_AHEAD, new Date(TWO_YEARS_AHEAD.getTime() + 30 * DAY), `due date of "${a.title}"`);
    const announcements = await sql<{ title: string; publish_at: Date }>("SELECT title, publish_at FROM announcements WHERE publish_at IS NOT NULL");
    assert.ok(announcements.length >= 3);
    for (const a of announcements) within(a.publish_at, new Date(TWO_YEARS_AHEAD.getTime() - DAY), new Date(TWO_YEARS_AHEAD.getTime() + 10 * DAY), `announcement "${a.title}"`);
    const events = await sql<{ title: string; starts_at: Date }>('SELECT title, starts_at FROM calendar_events');
    assert.ok(events.length >= 2);
    for (const e of events) within(e.starts_at, new Date(TWO_YEARS_AHEAD.getTime() - DAY), new Date(TWO_YEARS_AHEAD.getTime() + 120 * DAY), `event "${e.title}"`);
    const termEnd = await sql<{ start_date: string }>("SELECT start_date::text FROM calendar_events WHERE title = 'Fin del semestre 2026-2'");
    assert.deepEqual(termEnd, [{ start_date: current.ends_on }], 'the institutional event is the term’s last day');
    const institution = await sql<{ body: string }>("SELECT body FROM announcements WHERE title = 'Cierre del semestre 2026-2'");
    assert.match(institution[0]!.body, new RegExp(`termina el ${new Intl.DateTimeFormat('es-PE', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${current.ends_on}T00:00:00Z`))}\\.`));
  });

  it('a re-run a year later finds everything and creates nothing (no duplicate term, course, activity, announcement or event)', async () => {
    const before = await counts();
    const again = await seedDemo(database.db, { password: PASSWORD, env, uploadFilesDir: null, clock: () => THREE_YEARS_AHEAD });
    const created = Object.entries(again.counts).filter(([, c]) => c.created > 0);
    assert.deepEqual(created, [], 'nothing created on the re-run');
    assert.deepEqual(await counts(), before);
    assert.deepEqual(again.courses, report.courses, 'the same courses');
    const terms = await sql<{ starts_on: string }>('SELECT starts_on::text FROM terms WHERE code = $1', [DEMO_TERM]);
    assert.equal(terms[0]!.starts_on, demoDates(TWO_YEARS_AHEAD).terms.current.startsOn, 'an existing term keeps its dates');
  });
});
