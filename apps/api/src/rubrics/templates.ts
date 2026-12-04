/**
 * AP-RUBRIC-02 rubric templates: views and lookups shared by the template routes, applying a template to an assignment
 * and course portability. Templates hold criteria in the assignment rubric shape; they are validated, and copied with
 * new ids, by assignments/model.ts (`rubricFromInput`), never shared by reference.
 */
import { and, eq, isNull, or } from 'drizzle-orm';
import { criterionView, rubricTotal } from '../assignments/model.js';
import type { Database } from '../db/client.js';
import { rubricTemplates } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';

export type TemplateRecord = typeof rubricTemplates.$inferSelect;
type Reader = Pick<Database, 'select'>;

export const templateNotFound = () => new ApiProblem(404, 'NOT_FOUND', 'Rubric template not found.');

export function templateView(row: TemplateRecord) {
  return {
    id: row.id,
    scope: row.scope,
    courseId: row.courseId,
    title: row.title,
    description: row.description,
    criteria: row.criteria.map(criterionView),
    totalPoints: rubricTotal(row.criteria),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** What the audit log keeps of a template (its criteria themselves are not repeated there). */
export const templateAuditView = (row: TemplateRecord) => ({ scope: row.scope, courseId: row.courseId, title: row.title, criteria: row.criteria.length });

/** A template that authors of `courseId` may use: one of that course's templates or a shared one; anything else is 404. */
export async function usableTemplate(reader: Reader, courseId: string, templateId: string): Promise<TemplateRecord> {
  const [row] = await reader
    .select()
    .from(rubricTemplates)
    .where(and(eq(rubricTemplates.id, templateId), or(eq(rubricTemplates.courseId, courseId), and(eq(rubricTemplates.scope, 'shared'), isNull(rubricTemplates.courseId)))));
  if (!row) throw templateNotFound();
  return row;
}
