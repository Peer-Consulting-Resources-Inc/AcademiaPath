/**
 * AP-RUBRIC-01 upgrade check: a database at 0040 holding a graded assignment submission (points-only rubric, criterion
 * scores, a released grade) is upgraded with 0041 (assignment_criterion_scores.level_id and comment, and the rubric
 * trigger that now also checks levels). Existing rows are untouched and still valid; the trigger refuses, directly in
 * SQL, a level of another criterion, points that differ from the level's, a missing level on a levelled criterion and a
 * level on a criterion without levels; comments are at most 2,000 characters; running the migrations again, or the 0041
 * SQL itself again, is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0041_rubric_01_levels';
const CHECK_VIOLATION = '23514';

describe('AP-RUBRIC-01 upgrade from 0040 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = {} as Record<'teacher' | 'student' | 'classmate' | 'course' | 'activity' | 'oldSubmission' | 'levelled' | 'studentEnrollment' | 'classmateEnrollment', string>;
  const crit = { old: [randomUUID(), randomUUID()] as [string, string], content: randomUUID(), argument: randomUUID(), writing: randomUUID() };
  const lvl = { excellent: randomUUID(), good: randomUUID(), poor: randomUUID(), strong: randomUUID(), weak: randomUUID() };
  let before0041: Record<string, unknown[]> = {};
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const snapshot = async () => ({
    scores: await raw('SELECT id, submission_id, criterion_id, points, max_points, created_at, updated_at FROM assignment_criterion_scores ORDER BY id'),
    submissions: await raw('SELECT * FROM assignment_submissions ORDER BY id'),
    // 0059 (AP-SCORM-02) added an empty column to grades.
    grades: (await raw('SELECT * FROM grades ORDER BY id')).map(({ scorm_attempt_id: _attempt, ...row }) => row),
  });
  const score = (criterionId: string, points: number, maxPoints: number, levelId: string | null = null, comment: string | null = null, submissionId = ids.levelled) =>
    raw('INSERT INTO assignment_criterion_scores (submission_id, criterion_id, points, max_points, level_id, comment) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [
      submissionId,
      criterionId,
      points,
      maxPoints,
      levelId,
      comment,
    ]);
  const submit = (enrollmentId: string, userId: string, rubric: unknown, maxPoints: number) =>
    raw<{ id: string }>(
      `INSERT INTO assignment_submissions (activity_id, course_id, enrollment_id, user_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late)
       VALUES ($1, $2, $3, $4, 'Mi ensayo', $5, $6, now() - interval '1 day', now() + interval '7 days', false) RETURNING id`,
      [ids.activity, ids.course, enrollmentId, userId, JSON.stringify(rubric), maxPoints],
    );

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const people = await raw<{ id: string; email: string }>(
      `INSERT INTO users (email, given_name, family_name) VALUES ('lvl.teacher@academiapath.example', 'Rosa', 'Mamani'),
       ('lvl.student@academiapath.example', 'Iván', 'Condori'), ('lvl.classmate@academiapath.example', 'Luz', 'Huamán') RETURNING id, email`,
    );
    const person = (prefix: string) => people.find((p) => p.email.startsWith(prefix))!.id;
    [ids.teacher, ids.student, ids.classmate] = [person('lvl.teacher'), person('lvl.student'), person('lvl.classmate')];
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    ids.course = (await raw<{ id: string }>("INSERT INTO courses (term_id, code, title, status) VALUES ($1, 'LVL-A', 'Curso', 'published') RETURNING id", [term!.id]))[0]!.id;
    const [section] = await raw<{ id: string }>("INSERT INTO sections (course_id, title, position) VALUES ($1, 'Unidad 1', 0) RETURNING id", [ids.course]);
    ids.activity = (await raw<{ id: string }>("INSERT INTO activities (section_id, type, title, position, config) VALUES ($1, 'assignment', 'Ensayo', 0, '{}') RETURNING id", [section!.id]))[0]!.id;
    const enrolled = await raw<{ id: string; user_id: string }>(
      "INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'instructor'), ($1, $3, 'student'), ($1, $4, 'student') RETURNING id, user_id",
      [ids.course, ids.teacher, ids.student, ids.classmate],
    );
    ids.studentEnrollment = enrolled.find((e) => e.user_id === ids.student)!.id;
    ids.classmateEnrollment = enrolled.find((e) => e.user_id === ids.classmate)!.id;
    // A graded and released submission against a points-only rubric, as every submission was before 0041.
    const oldRubric = [
      { id: crit.old[0], title: 'Contenido', description: null, maxPoints: 5 },
      { id: crit.old[1], title: 'Redacción', description: null, maxPoints: 4 },
    ];
    ids.oldSubmission = (await submit(ids.studentEnrollment, ids.student, oldRubric, 9))[0]!.id;
    await raw('INSERT INTO assignment_criterion_scores (submission_id, criterion_id, points, max_points) VALUES ($1, $2, 4, 5), ($1, $3, 3, 4)', [ids.oldSubmission, crit.old[0], crit.old[1]]);
    await raw(
      `INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, submission_id, points, max_points, feedback, graded_by_user_id, graded_at,
                           released_revision, released_points, released_max_points, released_detail, released_at, released_by_user_id)
       VALUES ($1, $2, $3, $4, 'assignment', $5, 7, 9, 'Bien', $6, now(), 1, 7, 9, $7, now(), $6)`,
      [ids.course, ids.activity, ids.student, ids.studentEnrollment, ids.oldSubmission, ids.teacher, JSON.stringify({ feedback: 'Bien', criteria: [{ criterionId: crit.old[0], title: 'Contenido', points: 4, maxPoints: 5 }] })],
    );
    assert.equal((await raw("SELECT 1 FROM information_schema.columns WHERE table_name = 'assignment_criterion_scores' AND column_name IN ('level_id', 'comment')")).length, 0, 'no level columns at 0040');
    before0041 = await snapshot();
    await migrate(database.db, { migrationsFolder });
    // A levelled submission (the classmate's) for the trigger checks.
    const levelled = [
      { id: crit.content, title: 'Contenido', description: null, maxPoints: 5, levels: [
        { id: lvl.excellent, title: 'Excelente', description: null, points: 5 },
        { id: lvl.good, title: 'Bueno', description: null, points: 3 },
        { id: lvl.poor, title: 'Insuficiente', description: null, points: 0 },
      ] },
      { id: crit.argument, title: 'Argumentación', description: null, maxPoints: 4, levels: [
        { id: lvl.strong, title: 'Sólida', description: null, points: 4 },
        { id: lvl.weak, title: 'Débil', description: null, points: 1 },
      ] },
      { id: crit.writing, title: 'Redacción', description: null, maxPoints: 3 },
    ];
    ids.levelled = (await submit(ids.classmateEnrollment, ids.classmate, levelled, 12))[0]!.id;
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('applies 0041 on top of existing data, which stays unchanged and valid', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60, 'migrations 0000–0059');
    const now = await snapshot();
    assert.deepEqual({ ...now, submissions: now.submissions.filter((s) => (s as { id: string }).id !== ids.levelled) }, before0041, 'existing rows unchanged');
    assert.deepEqual(await raw('SELECT level_id, comment FROM assignment_criterion_scores WHERE submission_id = $1', [ids.oldSubmission]), [
      { level_id: null, comment: null },
      { level_id: null, comment: null },
    ]);
    // Re-saving an existing score (as a regrade does) still passes the new trigger.
    await raw('UPDATE assignment_criterion_scores SET points = 5 WHERE submission_id = $1 AND criterion_id = $2', [ids.oldSubmission, crit.old[0]]);
    await raw('UPDATE assignment_criterion_scores SET points = 4 WHERE submission_id = $1 AND criterion_id = $2', [ids.oldSubmission, crit.old[0]]);
  });

  it('the trigger accepts a level of the criterion with its points, and refuses everything else', async () => {
    await score(crit.content, 3, 5, lvl.good, 'Buen trabajo');
    await score(crit.argument, 4, 4, lvl.strong);
    await score(crit.writing, 2, 3, null, 'Revisa las tildes');
    await raw('DELETE FROM assignment_criterion_scores WHERE submission_id = $1', [ids.levelled]);

    const refused = async (why: string, attempt: () => Promise<unknown>, code = CHECK_VIOLATION) => assert.rejects(attempt, { code }, why);
    await refused('a level of another criterion', () => score(crit.content, 4, 5, lvl.strong));
    await refused('an unknown level', () => score(crit.content, 5, 5, randomUUID()));
    await refused('points that differ from the level', () => score(crit.content, 4, 5, lvl.good));
    await refused('no level on a levelled criterion', () => score(crit.content, 3, 5, null));
    await refused('a level on a criterion without levels', () => score(crit.writing, 3, 3, lvl.excellent));
    await refused('a level on a submission from before levels', () => score(crit.old[1], 3, 4, lvl.good, null, ids.oldSubmission));
    await refused('a comment over 2,000 characters', () => score(crit.writing, 2, 3, null, 'x'.repeat(2001)));
    await refused('an empty comment', () => score(crit.writing, 2, 3, null, ''));
    await score(crit.writing, 2, 3, null, 'x'.repeat(2000));

    // Updates are checked too.
    const [row] = await score(crit.content, 5, 5, lvl.excellent);
    await refused('changing the points away from the level', () => raw('UPDATE assignment_criterion_scores SET points = 4 WHERE id = $1', [(row as { id: string }).id]));
    await refused('switching to another criterion’s level', () => raw('UPDATE assignment_criterion_scores SET level_id = $2, points = 4 WHERE id = $1', [(row as { id: string }).id, lvl.strong]));
    await raw('UPDATE assignment_criterion_scores SET level_id = $2, points = 0 WHERE id = $1', [(row as { id: string }).id, lvl.poor]);
  });

  it('running the migrations again, or the 0041 SQL itself again, changes nothing', async () => {
    const columns = () => raw("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'assignment_criterion_scores' ORDER BY column_name");
    const constraints = () => raw("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'assignment_criterion_scores'::regclass ORDER BY conname");
    const triggers = () => raw("SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = 'assignment_criterion_scores'::regclass AND NOT tgisinternal ORDER BY tgname");
    const fn = () => raw("SELECT md5(prosrc) AS h FROM pg_proc WHERE proname = 'assignment_criterion_scores_check_rubric'");
    const shape = { columns: await columns(), constraints: await constraints(), triggers: await triggers(), fn: await fn() };
    const rows = await raw('SELECT * FROM assignment_criterion_scores ORDER BY id');
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60);
    const statements = (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint');
    for (const statement of statements) await raw(statement);
    assert.deepEqual({ columns: await columns(), constraints: await constraints(), triggers: await triggers(), fn: await fn() }, shape);
    assert.deepEqual(await raw('SELECT * FROM assignment_criterion_scores ORDER BY id'), rows);
    await assert.rejects(score(crit.content, 4, 5, lvl.good), { code: CHECK_VIOLATION }, 'the trigger still applies');
  });
});
