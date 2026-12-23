import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { primaryId } from './columns.js';
import { courses } from './courses.js';
import { users } from './users.js';

/** One step of a content copy's plan, in order: the structure, each source activity, announcements, events, the end. */
export type CourseCopyStep =
  | { kind: 'structure' }
  | { kind: 'activity'; id: string; title: string }
  | { kind: 'announcements' }
  | { kind: 'calendar_events' }
  | { kind: 'finish' };

/** Items copied so far, per type (the API's CourseCopyCounts). */
export type CourseCopyCounts = {
  sections: number;
  sectionsReused: number;
  prerequisites: number;
  folders: number;
  lessons: number;
  links: number;
  documents: number;
  quizzes: number;
  questions: number;
  assignments: number;
  rubricTemplates: number;
  studyPacks: number;
  certificatePolicy: number;
  /** AP-SCORM-02 (absent in copies made before it). */
  examFacts?: number;
  scormPackages?: number;
  announcements: number;
  calendarEvents: number;
};

export type CourseCopySkip = { title: string; reason: 'FILE_MISSING' | 'SOURCE_REMOVED' };

/** What a copied row was: the `kind` of a course_copy_items row. */
export const COURSE_COPY_ITEM_KINDS = [
  'section',
  'prerequisite',
  'folder',
  'activity',
  'document',
  'summary',
  'question',
  'study_pack',
  'rubric_template',
  'certificate_policy',
  'exam_facts',
  'scorm_package',
  'announcement',
  'calendar_event',
] as const;
export type CourseCopyItemKind = (typeof COURSE_COPY_ITEM_KINDS)[number];

/**
 * AP-TERM-01 a copy of one course's content into another (a new term's offering), run in batches of ordinary requests.
 * `plan` is fixed when the copy starts (the source's activities at that time, in course order) and `next_step` is the
 * first step not done yet: each step is written in one transaction that also advances `next_step` while holding this
 * row's lock, so a step is never done twice, and calling again after an interruption resumes. `counts` and `skipped`
 * grow with the steps. At most one unfinished copy per target course.
 */
export const courseCopies = pgTable(
  'course_copies',
  {
    id: primaryId(),
    targetCourseId: uuid('target_course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    sourceCourseId: uuid('source_course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    requestedByUserId: uuid('requested_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    append: boolean('append').notNull(),
    includeAnnouncements: boolean('include_announcements').notNull(),
    includeCalendarEvents: boolean('include_calendar_events').notNull(),
    /** Target term start minus source term start, in days: every copied date moves by this. */
    shiftDays: integer('shift_days').notNull(),
    plan: jsonb('plan').$type<CourseCopyStep[]>().notNull(),
    nextStep: integer('next_step').notNull().default(0),
    status: text('status').notNull().default('running'),
    counts: jsonb('counts').$type<CourseCopyCounts>().notNull(),
    skipped: jsonb('skipped').$type<CourseCopySkip[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('course_copies_target_created_idx').on(t.targetCourseId, t.createdAt),
    index('course_copies_source_idx').on(t.sourceCourseId),
    uniqueIndex('course_copies_one_running_idx').on(t.targetCourseId).where(sql`${t.status} = 'running'`),
    check('course_copies_status_check', sql`${t.status} IN ('running', 'completed')`),
    check('course_copies_distinct_check', sql`${t.sourceCourseId} <> ${t.targetCourseId}`),
    check('course_copies_plan_check', sql`jsonb_typeof(${t.plan}) = 'array' AND jsonb_array_length(${t.plan}) >= 1`),
    check('course_copies_next_step_check', sql`${t.nextStep} >= 0 AND ${t.nextStep} <= jsonb_array_length(${t.plan})`),
    check('course_copies_completed_check', sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`),
    check('course_copies_counts_check', sql`jsonb_typeof(${t.counts}) = 'object'`),
    check('course_copies_skipped_check', sql`jsonb_typeof(${t.skipped}) = 'array'`),
  ],
);

/**
 * AP-TERM-01 where each copied row came from: one row per copied item (section, activity, document, question, study pack
 * revision…) with the source row's id and the new row's id. Written in the same transaction as the item. Rows are not
 * foreign keys (they point into several tables) and stay when an item is later deleted, as history.
 */
export const courseCopyItems = pgTable(
  'course_copy_items',
  {
    copyId: uuid('copy_id')
      .notNull()
      .references(() => courseCopies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    sourceId: uuid('source_id').notNull(),
    targetId: uuid('target_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'course_copy_items_pkey', columns: [t.copyId, t.kind, t.sourceId] }),
    index('course_copy_items_target_idx').on(t.kind, t.targetId),
    check(
      'course_copy_items_kind_check',
      sql`${t.kind} IN ('section', 'prerequisite', 'folder', 'activity', 'document', 'summary', 'question', 'study_pack', 'rubric_template', 'certificate_policy', 'exam_facts', 'scorm_package', 'announcement', 'calendar_event')`,
    ),
  ],
);
