/**
 * AP-PROG-01 upgrade check: a database at 0052 with programs whose courses have a certificate policy switched on (through
 * the subject's program, or through the course's own program when the subject has none), a policy switched off only, an
 * issued certificate (later revoked) without a policy, or nothing at all, is upgraded with 0053. It adds programs.type,
 * `academic` by default, and makes exactly the programs with a switched-on policy or an issued certificate
 * `certification`. Certificates are untouched (they still verify); nothing else changes; running the migrations, or the
 * 0053 SQL itself, again is safe. Skipped unless TEST_DATABASE_URL is set; synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createTestDatabase, migrationsBefore, migrationsFolder, testServerUrl } from '../helpers/database.js';

const TAG = '0053_prog_01_program_type';

describe('AP-PROG-01 upgrade from 0052 (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let previous: Awaited<ReturnType<typeof migrationsBefore>> | undefined;
  const ids: Record<string, string> = {};
  let certificatesBefore: unknown[] = [];
  let programsBefore: unknown[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await database.pool.query(sql, params)).rows as T[];
  const types = async () => Object.fromEntries((await raw<{ code: string; type: string }>('SELECT code, type FROM programs ORDER BY code')).map((row) => [row.code, row.type]));

  before(async () => {
    previous = await migrationsBefore(TAG);
    database = await createTestDatabase({ migrationsFolder: previous.folder });
    const term = (await raw<{ id: string }>("INSERT INTO terms (code, name, starts_on, ends_on, academic_year) VALUES ('2027-1', '2027-I', '2027-03-08', '2027-07-09', 2027) RETURNING id"))[0]!.id;
    const user = async (email: string) => (await raw<{ id: string }>("INSERT INTO users (email, given_name, family_name) VALUES ($1, 'Ana', 'Quispe') RETURNING id", [email]))[0]!.id;
    ids.staff = await user('prog.staff@academiaprog.example');
    ids.student = await user('prog.student@academiaprog.example');
    for (const code of ['ENABLED', 'COURSE-PROGRAM', 'DISABLED', 'ISSUED', 'EMPTY']) {
      ids[code] = (await raw<{ id: string }>("INSERT INTO programs (code, name) VALUES ($1, $2) RETURNING id", [code, `Program ${code}`]))[0]!.id;
    }
    /** A course of a subject (with or without a program of its own) in a program. */
    const course = async (code: string, programId: string, subjectProgramId: string | null) => {
      const template = (await raw<{ id: string }>("INSERT INTO course_templates (program_id, code, title) VALUES ($1, $2, 'Subject') RETURNING id", [subjectProgramId, `${code}-T`]))[0]!.id;
      return (await raw<{ id: string }>("INSERT INTO courses (term_id, program_id, template_id, code, title, status) VALUES ($1, $2, $3, $4, 'Course', 'published') RETURNING id", [term, programId, template, code]))[0]!.id;
    };
    const policy = (courseId: string, enabled: boolean) =>
      raw("INSERT INTO course_certificate_policies (course_id, enabled, require_completion, require_final_grade, issuer_name, updated_by_user_id) VALUES ($1, $2, true, false, 'Synthetic Institute', $3)", [courseId, enabled, ids.staff]);
    // A switched-on policy, through the subject's program.
    await policy(await course('C-ENABLED', ids.ENABLED!, ids.ENABLED!), true);
    // A subject without a program: the course's own program counts.
    await policy(await course('C-COURSE-PROGRAM', ids['COURSE-PROGRAM']!, null), true);
    // A policy that is switched off: nothing works today, so nothing changes.
    await policy(await course('C-DISABLED', ids.DISABLED!, ids.DISABLED!), false);
    // A certificate issued (and later revoked) under a policy that no longer exists.
    const issuedCourse = await course('C-ISSUED', ids.ISSUED!, ids.ISSUED!);
    const enrollment = (await raw<{ id: string }>("INSERT INTO enrollments (course_id, user_id, role) VALUES ($1, $2, 'student') RETURNING id", [issuedCourse, ids.student]))[0]!.id;
    const snapshot = { version: 1, requireCompletion: true, requireFinalGrade: false, minimumGradePercent: null, issuerName: 'Synthetic Institute' };
    ids.token = randomBytes(32).toString('base64url');
    await raw(
      `INSERT INTO course_certificates (verification_token, certificate_number, course_id, user_id, enrollment_id, recipient_name, course_title, course_code, term_name, academic_year, issuer_name, policy_version, policy_snapshot, issued_by_user_id)
       VALUES ($1, 'AP-PROG-0100-0001', $2, $3, $4, 'Ana Quispe', 'Course', 'C-ISSUED', '2027-I', 2027, 'Synthetic Institute', 1, $5::jsonb, $6)`,
      [ids.token, issuedCourse, ids.student, enrollment, JSON.stringify(snapshot), ids.staff],
    );
    await raw("UPDATE course_certificates SET status = 'revoked', revoked_at = now(), revoked_by_user_id = $1, revocation_reason = 'Issued in error.'", [ids.staff]);
    // A program with courses but no certificates.
    await course('C-EMPTY', ids.EMPTY!, ids.EMPTY!);
    assert.equal((await raw("SELECT 1 FROM information_schema.columns WHERE table_name = 'programs' AND column_name = 'type'")).length, 0, 'no type at 0052');
    certificatesBefore = await raw('SELECT * FROM course_certificates ORDER BY id');
    programsBefore = await raw('SELECT id, code, name, description, is_active, created_at, updated_at FROM programs ORDER BY id');
    await migrate(database.db, { migrationsFolder });
  });

  after(async () => {
    await database?.drop();
    await previous?.cleanup();
  });

  it('makes certification exactly the programs with a switched-on policy or an issued certificate; the rest are academic', async () => {
    assert.deepEqual(await types(), { 'COURSE-PROGRAM': 'certification', DISABLED: 'academic', EMPTY: 'academic', ENABLED: 'certification', ISSUED: 'certification' });
    assert.deepEqual(await raw('SELECT id, code, name, description, is_active, created_at, updated_at FROM programs ORDER BY id'), programsBefore, 'nothing else changes');
    assert.deepEqual(await raw('SELECT * FROM course_certificates ORDER BY id'), certificatesBefore, 'certificates are untouched');
    const [column] = await raw<{ is_nullable: string; column_default: string }>("SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'programs' AND column_name = 'type'");
    assert.deepEqual([column!.is_nullable, column!.column_default], ['NO', "'academic'::program_type"]);
    const [fresh] = await raw<{ type: string }>("INSERT INTO programs (code, name) VALUES ('NEW', 'New program') RETURNING type");
    assert.equal(fresh!.type, 'academic');
    await assert.rejects(raw("UPDATE programs SET type = 'diploma' WHERE code = 'NEW'"), /invalid input value for enum/);
  });

  it('running the migrations again, or the 0053 SQL itself again, changes nothing', async () => {
    const shape = async () => ({
      columns: await raw("SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'programs' ORDER BY column_name"),
      types: await types(),
    });
    const before = await shape();
    await migrate(database.db, { migrationsFolder });
    assert.equal((await raw<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]!.n, 54);
    for (const statement of (await readFile(join(migrationsFolder, `${TAG}.sql`), 'utf8')).split('--> statement-breakpoint')) await raw(statement);
    assert.deepEqual(await shape(), before);
  });
});
