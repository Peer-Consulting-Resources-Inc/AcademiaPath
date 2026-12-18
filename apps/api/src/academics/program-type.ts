/**
 * AP-PROG-01 a course's program type: the type of its subject's program, else (a subject without a program) of the
 * course's own program. Only certification courses issue certificates. A course without any program (rows from before
 * programs were linked) follows the rule migration 0053 applied to programs, so nothing that worked stops: it is a
 * certification course while its certificates are switched on or it has issued any, otherwise academic.
 */
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { courses, type ProgramType } from '../db/schema/index.js';

type Reader = Pick<Database, 'select'>;

/**
 * The type as a SQL expression for a query over `courses` (unaliased). Written with fully qualified columns: Drizzle
 * renders single-table columns unqualified, which would bind them to the subqueries' own tables.
 */
export const COURSE_PROGRAM_TYPE = sql<ProgramType>`coalesce(
  (SELECT p.type FROM course_templates ct JOIN programs p ON p.id = ct.program_id WHERE ct.id = "courses"."template_id"),
  (SELECT p.type FROM programs p WHERE p.id = "courses"."program_id"),
  CASE
    WHEN EXISTS (SELECT 1 FROM course_certificate_policies cp WHERE cp.course_id = "courses"."id" AND cp.enabled)
      OR EXISTS (SELECT 1 FROM course_certificates cc WHERE cc.course_id = "courses"."id")
    THEN 'certification'::program_type
    ELSE 'academic'::program_type
  END
)`;

export async function courseProgramType(db: Reader, courseId: string): Promise<ProgramType> {
  const [row] = await db.select({ type: COURSE_PROGRAM_TYPE }).from(courses).where(eq(courses.id, courseId));
  return row?.type ?? 'academic';
}

export const issuesCertificates = (type: ProgramType) => type === 'certification';
