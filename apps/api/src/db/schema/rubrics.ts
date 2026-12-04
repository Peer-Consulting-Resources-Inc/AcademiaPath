import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { primaryId, timestamps } from './columns.js';
import { courses } from './courses.js';
import type { RubricCriterion } from './grading.js';
import { users } from './users.js';

/** AP-RUBRIC-02: a course template belongs to one course; a shared template is available to every course. */
export const rubricTemplateScopeEnum = pgEnum('rubric_template_scope', ['course', 'shared']);

/**
 * AP-RUBRIC-02 reusable rubric templates. `criteria` has the shape of an assignment rubric (criteria with optional
 * levels, server-generated ids) and is validated by the same rules (assignments/model.ts). Applying a template copies
 * its criteria into an assignment with new ids, so later edits of the template never change assignments or
 * submissions. Deleting a course removes its templates.
 */
export const rubricTemplates = pgTable(
  'rubric_templates',
  {
    id: primaryId(),
    scope: rubricTemplateScopeEnum('scope').notNull(),
    courseId: uuid('course_id').references(() => courses.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    criteria: jsonb('criteria').$type<RubricCriterion[]>().notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    index('rubric_templates_course_id_idx').on(t.courseId),
    check('rubric_templates_scope_check', sql`(${t.scope} = 'course') = (${t.courseId} IS NOT NULL)`),
    check('rubric_templates_title_check', sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    check('rubric_templates_description_check', sql`${t.description} IS NULL OR char_length(${t.description}) BETWEEN 1 AND 1000`),
    check('rubric_templates_criteria_check', sql`CASE WHEN jsonb_typeof(${t.criteria}) = 'array' THEN jsonb_array_length(${t.criteria}) BETWEEN 1 AND 20 ELSE false END`),
  ],
);
