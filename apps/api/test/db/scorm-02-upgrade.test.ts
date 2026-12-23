/**
 * AP-SCORM-02 upgrade check: a database at 0058 with a graded quiz and assignment is upgraded with 0059. It adds empty
 * SCORM tables and one empty grade column; every existing row is unchanged and still valid. The new rules accept SCORM
 * grades and refuse mixed or cross-course ones, packages never change, and running the migrations, or the 0059 SQL
 * itself, again is safe. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0059_scorm_02_playback';

describe('AP-SCORM-02 upgrade from 0058 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids = Object.fromEntries(['user', 'course', 'other', 'section', 'quiz', 'scorm', 'enrollment', 'quizAttempt', 'package', 'attempt'].map((key) => [key, randomUUID()])) as Record<string, string>;
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const existing = async () => ({ grades: await raw('SELECT id, source, points, max_points, quiz_attempt_id, submission_id, revision FROM grades ORDER BY id'), activities: await raw('SELECT * FROM activities ORDER BY id'), categories: await raw('SELECT * FROM grade_category_activities') });
  let earlier: Awaited<ReturnType<typeof existing>>;

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    await raw("INSERT INTO users (id, email, given_name, family_name) VALUES ($1, 'student@academiapath.example', 'Ana', 'Prueba')", [ids.user]);
    const [term] = await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id");
    await raw("INSERT INTO courses (id, term_id, code, title, status) VALUES ($1, $3, 'UPG-059', 'Curso de prueba', 'published'), ($2, $3, 'UPG-059B', 'Otro curso', 'published')", [ids.course, ids.other, term!.id]);
    await raw("INSERT INTO enrollments (id, course_id, user_id, role) VALUES ($1, $2, $3, 'student')", [ids.enrollment, ids.course, ids.user]);
    await raw("INSERT INTO sections (id, course_id, title, position) VALUES ($1, $2, 'Unidad 1', 0)", [ids.section, ids.course]);
    await raw("INSERT INTO activities (id, section_id, type, title, position) VALUES ($1, $3, 'quiz', 'Control', 0), ($2, $3, 'scorm', 'Paquete', 1)", [ids.quiz, ids.scorm, ids.section]);
    await raw(
      "INSERT INTO quiz_attempts (id, activity_id, course_id, enrollment_id, user_id, attempt_number, attempt_limit, quiz_version_approved_at, status, started_at, submitted_at, graded_at, score, max_score, feedback_enabled) VALUES ($1, $2, $3, $4, $5, 1, 1, now(), 'submitted', now() - interval '1 hour', now(), now(), 8, 10, false)",
      [ids.quizAttempt, ids.quiz, ids.course, ids.enrollment, ids.user],
    );
    await raw("INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, quiz_attempt_id, points, max_points, graded_at) VALUES ($1, $2, $3, $4, 'quiz', $5, 8, 10, now())", [ids.course, ids.quiz, ids.user, ids.enrollment, ids.quizAttempt]);
    earlier = await existing();
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('adds empty tables, leaves SCORM off and changes no existing row', async () => {
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 60);
    assert.deepEqual(await existing(), earlier);
    for (const table of ['scorm_settings', 'scorm_packages', 'scorm_package_files', 'scorm_attempts', 'scorm_attempt_items', 'scorm_launches']) assert.deepEqual(await raw(`SELECT * FROM ${table}`), [], table);
    assert.deepEqual(await raw('SELECT scorm_attempt_id FROM grades'), [{ scorm_attempt_id: null }]);
  });

  it('accepts a SCORM grade and category, and refuses mixed sources, another course and package changes', async () => {
    await raw(
      "INSERT INTO scorm_packages (id, activity_id, storage_key, file_name, byte_size, sha256, standard, items, file_count, unpacked_bytes, sequencing, malware_scan_status, malware_scanner, uploaded_by_user_id) VALUES ($1, $2, $3, 'p.zip', 10, repeat('a', 64), 'scorm_1_2', '[{}]', 1, 10, false, 'not_scanned', 'none', $4)",
      [ids.package, ids.scorm, randomUUID(), ids.user],
    );
    const attempt = "INSERT INTO scorm_attempts (id, activity_id, course_id, enrollment_id, user_id, package_id, attempt_number, started_at, last_opened_at) VALUES ($1, $2, $3, $4, $5, $6, 1, now(), now())";
    await assert.rejects(raw(attempt, [ids.attempt, ids.scorm, ids.other, ids.enrollment, ids.user, ids.package]), { code: '23503' });
    await raw(attempt, [ids.attempt, ids.scorm, ids.course, ids.enrollment, ids.user, ids.package]);
    const grade = 'INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, quiz_attempt_id, scorm_attempt_id, points, max_points, graded_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 85, 100, now())';
    const values = (source: string, quizAttempt: string | null, scormAttempt: string | null) => [ids.course, ids.scorm, ids.user, ids.enrollment, source, quizAttempt, scormAttempt];
    await assert.rejects(raw(grade, values('scorm', null, null)), { code: '23514' });
    await assert.rejects(raw(grade, values('quiz', ids.quizAttempt!, ids.attempt!)), { code: '23514' });
    await raw(grade, values('scorm', null, ids.attempt!));
    await assert.rejects(raw("UPDATE scorm_packages SET file_name = 'other.zip'"), { code: '23001' });
    await assert.rejects(raw('INSERT INTO scorm_settings (id, enabled) VALUES (2, true)'), { code: '23514' });
  });

  it('running the migrations or the 0059 SQL again keeps everything', async () => {
    const before = [await existing(), await raw('SELECT * FROM scorm_attempts')];
    await migrate(database.db, { migrationsFolder });
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual([await existing(), await raw('SELECT * FROM scorm_attempts')], before);
  });
});
