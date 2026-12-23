/**
 * AP-ANALYTICS-01 upgrade check: a database at 0042 holding courses, enrollments, an assignment with a graded
 * submission and a rubric template is upgraded with 0043 (course_risk_thresholds). Existing rows are untouched; the
 * table enforces, directly in SQL, one row per course, every threshold in its range, that deleting the course removes
 * its row and that its author cannot be deleted; running the migrations again, or the 0043 SQL itself again, is safe.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0043_analytics_01_risk_thresholds';
const CHECK = '23514';
const VALID = { low_grade_percent: 60, min_released_grades: 2, inactivity_days: 7, pace_gap_points: 25, missing_work_high: 2 };
type Values = typeof VALID;

describe('AP-ANALYTICS-01 upgrade from 0042 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'teacher' | 'student' | 'term' | 'course' | 'other', string>;
  let before0043: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    courses: await raw('SELECT * FROM courses ORDER BY id'),
    // The columns of 0043's time (AP-FIX-02 later adds activated_at, backfilled from created_at).
    enrollments: await raw('SELECT id, course_id, user_id, role, status, created_at, updated_at FROM enrollments ORDER BY id'),
    // The columns of this migration's time (AP-STUDY-07A later adds study_main, false for existing rows).
    activities: (await raw('SELECT * FROM activities ORDER BY id')).map(({ study_main: _main, ...row }) => row),
    submissions: await raw('SELECT * FROM assignment_submissions ORDER BY id'),
    // 0059 (AP-SCORM-02) added an empty column to grades.
    grades: (await raw('SELECT * FROM grades ORDER BY id')).map(({ scorm_attempt_id: _attempt, ...row }) => row),
    templates: await raw('SELECT * FROM rubric_templates ORDER BY id'),
  });
  const save = (courseId: string, values: Partial<Values> = {}) => {
    const row = { ...VALID, ...values };
    return raw(
      'INSERT INTO course_risk_thresholds (course_id, low_grade_percent, min_released_grades, inactivity_days, pace_gap_points, missing_work_high, updated_by_user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [courseId, row.low_grade_percent, row.min_released_grades, row.inactivity_days, row.pace_gap_points, row.missing_work_high, ids.teacher],
    );
  };

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      "INSERT INTO users (email, given_name, family_name) VALUES ('risk.teacher@academiapath.example', 'Rosa', 'Mamani'), ('risk.student@academiapath.example', 'Iván', 'Condori') RETURNING id, email",
    );
    ids.teacher = people.find((p) => p.email.startsWith('risk.teacher'))!.id;
    ids.student = people.find((p) => p.email.startsWith('risk.student'))!.id;
    ids.term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const courses = await raw<{ id: string; code: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'RISK-A', 'Curso', 'published'), ($1, 'RISK-B', 'Otro', 'draft') RETURNING id, code", [ids.term]);
    ids.course = courses.find((c) => c.code === 'RISK-A')!.id;
    ids.other = courses.find((c) => c.code === 'RISK-B')!.id;
    await raw("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'instructor')", [ids.course, ids.teacher]);
    const [enrollment] = await raw<{ id: string }>("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'student') RETURNING id", [ids.course, ids.student]);
    const [section] = await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]);
    const [activity] = await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'assignment', 'Ensayo', 0, '{}') RETURNING id", [section!.id]);
    const rubric = JSON.stringify([{ id: randomUUID(), title: 'Contenido', description: null, maxPoints: 5 }]);
    const [submission] = await raw<{ id: string }>(
      `INSERT INTO assignment_submissions (activity_id, course_id, enrollment_id, user_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late)
       VALUES ($1, $2, $3, $4, 'Mi ensayo', $5, 5, now() - interval '1 day', now() + interval '7 days', false) RETURNING id`,
      [activity!.id, ids.course, enrollment!.id, ids.student, rubric],
    );
    await raw(
      `INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, submission_id, points, max_points, graded_by_user_id, graded_at)
       VALUES ($1, $2, $3, $4, 'assignment', $5, 4, 5, $6, now())`,
      [ids.course, activity!.id, ids.student, enrollment!.id, submission!.id, ids.teacher],
    );
    await raw("INSERT INTO rubric_templates (scope, course_id, title, criteria, created_by_user_id) VALUES ('course', $1, 'Plantilla', $2::jsonb, $3)", [ids.course, rubric, ids.teacher]);
    assert.equal((await raw("SELECT 1 FROM pg_tables WHERE tablename = 'course_risk_thresholds'")).length, 0, 'no thresholds table at 0042');
    before0043 = await snapshot();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0043 on top of existing data, which stays unchanged; no course has a row (defaults apply)', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60, 'migrations 0000–0059');
    assert.deepEqual(await snapshot(), before0043);
    assert.deepEqual(await raw('SELECT count(*)::int AS n FROM course_risk_thresholds'), [{ n: 0 }]);
  });

  it('enforces the ranges, one row per course, and an existing course and author, in SQL', async () => {
    await save(ids.course);
    await assert.rejects(save(ids.course), { code: '23505' }, 'one row per course');
    await assert.rejects(save(randomUUID()), { code: '23503' }, 'an existing course');
    const ranges: Array<[keyof Values, number, number]> = [
      ['low_grade_percent', 1, 100],
      ['min_released_grades', 1, 50],
      ['inactivity_days', 1, 180],
      ['pace_gap_points', 1, 100],
      ['missing_work_high', 1, 50],
    ];
    for (const [column, min, max] of ranges) {
      await assert.rejects(save(ids.other, { [column]: min - 1 }), { code: CHECK }, `${column} below ${min}`);
      await assert.rejects(save(ids.other, { [column]: max + 1 }), { code: CHECK }, `${column} above ${max}`);
    }
    await save(ids.other, { low_grade_percent: 100, min_released_grades: 50, inactivity_days: 180, pace_gap_points: 100, missing_work_high: 50 });
    await raw('DELETE FROM course_risk_thresholds WHERE course_id = $1', [ids.other]);
    await save(ids.other, { low_grade_percent: 1, min_released_grades: 1, inactivity_days: 1, pace_gap_points: 1, missing_work_high: 1 });
    await assert.rejects(raw('DELETE FROM users WHERE id = $1', [ids.teacher]), { code: '23503' }, 'the author of a change is kept');
  });

  it('deleting a course removes its thresholds only', async () => {
    await raw('DELETE FROM courses WHERE id = $1', [ids.other]);
    assert.deepEqual(await raw('SELECT course_id FROM course_risk_thresholds'), [{ course_id: ids.course }]);
  });

  it('running the migrations again, or the 0043 SQL itself again, changes nothing', async () => {
    const columns = () => raw("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'course_risk_thresholds' ORDER BY column_name");
    const constraints = () => raw("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'course_risk_thresholds'::regclass ORDER BY conname");
    const shape = { columns: await columns(), constraints: await constraints() };
    assert.equal(shape.constraints.length, 8, 'primary key, 2 foreign keys and 5 range checks');
    const rows = await raw('SELECT * FROM course_risk_thresholds ORDER BY course_id');
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual({ columns: await columns(), constraints: await constraints() }, shape);
    assert.deepEqual(await raw('SELECT * FROM course_risk_thresholds ORDER BY course_id'), rows);
  });
});
