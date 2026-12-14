import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { StudyPack } from '../../study-packs/types.js';
import { primaryId } from './columns.js';
import { activities } from './content.js';
import { courseDocuments } from './documents.js';
import { studyPackStatusEnum } from './enums.js';
import { users } from './users.js';

/**
 * AP-STUDY-01 study pack revisions of a document activity. Each build (automatic after extraction, a retry, a regenerate
 * or a page restore) adds a revision. At most one revision is the working one (draft, submitted or failed) and at most
 * one is approved; students only ever read the approved one, which stays live until a newer revision is approved (it
 * then becomes `superseded`). `pack` is the generator-neutral StudyPack JSON (null when the build failed).
 */
export const studyPacks = pgTable(
  'study_packs',
  {
    id: primaryId(),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => courseDocuments.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    status: studyPackStatusEnum('status').notNull(),
    /** Generator identifier and version, e.g. `rules-v1` and `1.0.0`. */
    generator: text('generator').notNull(),
    generatorVersion: text('generator_version').notNull(),
    pack: jsonb('pack').$type<StudyPack>(),
    failureCode: text('failure_code'),
    failureMessage: text('failure_message'),
    /** Pages removed by the cleaning rules that staff restored (kept in this and later builds). */
    restoredPages: jsonb('restored_pages').$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    buildMs: integer('build_ms'),
    packBytes: integer('pack_bytes'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    submittedByUserId: uuid('submitted_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewComment: text('review_comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('study_packs_activity_revision_unique').on(t.activityId, t.revision),
    index('study_packs_document_id_idx').on(t.documentId),
    uniqueIndex('study_packs_one_approved_idx').on(t.activityId).where(sql`${t.status} = 'approved'`),
    uniqueIndex('study_packs_one_working_idx').on(t.activityId).where(sql`${t.status} IN ('draft', 'submitted', 'failed')`),
    check('study_packs_revision_check', sql`${t.revision} >= 1`),
    // A failed build has no pack; draft, submitted and approved revisions always have one; a superseded revision keeps
    // whatever it had.
    check('study_packs_pack_check', sql`CASE ${t.status} WHEN 'failed' THEN ${t.pack} IS NULL WHEN 'superseded' THEN true ELSE ${t.pack} IS NOT NULL END`),
    check('study_packs_pack_object_check', sql`${t.pack} IS NULL OR jsonb_typeof(${t.pack}) = 'object'`),
    check('study_packs_restored_pages_check', sql`jsonb_typeof(${t.restoredPages}) = 'array'`),
    check('study_packs_failure_check', sql`(${t.failureCode} IS NULL) = (${t.pack} IS NOT NULL)`),
  ],
);

/**
 * AP-STUDY-02 a reader's own progress in a document's study pack: the sections marked read and the section to resume
 * at. Section ids are the pack's (`m1s2`); they are kept across pack revisions, so a section that still exists stays
 * ticked. Only the reader themself can read or change it.
 */
export const studyPackProgress = pgTable(
  'study_pack_progress',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    readSections: jsonb('read_sections').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    lastSectionId: text('last_section_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'study_pack_progress_pkey', columns: [t.userId, t.activityId] }),
    index('study_pack_progress_activity_id_idx').on(t.activityId),
    check('study_pack_progress_read_sections_check', sql`jsonb_typeof(${t.readSections}) = 'array' AND jsonb_array_length(${t.readSections}) <= 400`),
    check('study_pack_progress_last_section_check', sql`${t.lastSectionId} IS NULL OR char_length(${t.lastSectionId}) <= 40`),
  ],
);

/** AP-STUDY-02 private notes: one per reader and section, visible only to their author (never to staff). */
export const studyPackNotes = pgTable(
  'study_pack_notes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    sectionId: text('section_id').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'study_pack_notes_pkey', columns: [t.userId, t.activityId, t.sectionId] }),
    index('study_pack_notes_activity_id_idx').on(t.activityId),
    check('study_pack_notes_section_check', sql`char_length(${t.sectionId}) BETWEEN 1 AND 40`),
    check('study_pack_notes_body_check', sql`char_length(${t.body}) BETWEEN 1 AND 5000`),
  ],
);

/**
 * AP-STUDY-03 a reader's Leitner state of one flashcard: box 1–5 (Knew it moves a card up a box, Not yet back to box 1),
 * when it is due again, and how often it was missed ("My mistakes"). Only the reader themself can read or change it.
 */
export const studyPackCardStates = pgTable(
  'study_pack_card_states',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    cardId: text('card_id').notNull(),
    box: integer('box').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    wrongCount: integer('wrong_count').notNull().default(0),
    lastResult: text('last_result').$type<'known' | 'unknown'>().notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'study_pack_card_states_pkey', columns: [t.userId, t.activityId, t.cardId] }),
    index('study_pack_card_states_activity_id_idx').on(t.activityId),
    check('study_pack_card_states_box_check', sql`${t.box} BETWEEN 1 AND 5`),
    check('study_pack_card_states_wrong_count_check', sql`${t.wrongCount} >= 0`),
    check('study_pack_card_states_last_result_check', sql`${t.lastResult} IN ('known', 'unknown')`),
    check('study_pack_card_states_card_check', sql`char_length(${t.cardId}) BETWEEN 1 AND 40`),
  ],
);

export type StudyPackAttemptAnswers = Record<string, { choice: number | null; flagged: boolean }>;

/**
 * AP-STUDY-03 practice test and mock exam attempts (ungraded; never in the gradebook). The questions are fixed when the
 * attempt starts, against the pack revision it started on. A practice test and a mock exam in practice mode reveal each
 * answer once given (and lock it); a mock exam in exam mode reveals nothing until it is finished, and has a deadline.
 * At most one unfinished attempt per reader, activity and test (or mock exam mode).
 */
export const studyPackAttempts = pgTable(
  'study_pack_attempts',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    packId: uuid('pack_id')
      .notNull()
      .references(() => studyPacks.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'practice' | 'mock'>().notNull(),
    mode: text('mode').$type<'exam' | 'practice'>().notNull(),
    testId: text('test_id'),
    moduleId: text('module_id'),
    questionIds: jsonb('question_ids').$type<string[]>().notNull(),
    answers: jsonb('answers').$type<StudyPackAttemptAnswers>().notNull().default(sql`'{}'::jsonb`),
    timeLimitMinutes: integer('time_limit_minutes'),
    passPercent: integer('pass_percent'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    timedOut: boolean('timed_out').notNull().default(false),
    total: integer('total').notNull(),
    correctCount: integer('correct_count'),
    percent: integer('percent'),
    passed: boolean('passed'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('study_pack_attempts_user_activity_idx').on(t.userId, t.activityId, t.kind),
    index('study_pack_attempts_activity_id_idx').on(t.activityId),
    index('study_pack_attempts_pack_id_idx').on(t.packId),
    uniqueIndex('study_pack_attempts_one_open_idx').on(t.userId, t.activityId, t.kind, t.mode, sql`coalesce(${t.testId}, '')`).where(sql`${t.finishedAt} IS NULL`),
    check('study_pack_attempts_kind_check', sql`${t.kind} IN ('practice', 'mock')`),
    check('study_pack_attempts_mode_check', sql`${t.mode} IN ('exam', 'practice')`),
    check('study_pack_attempts_test_check', sql`(${t.kind} = 'practice') = (${t.testId} IS NOT NULL) AND (${t.kind} = 'mock' OR ${t.mode} = 'practice')`),
    check('study_pack_attempts_deadline_check', sql`(${t.deadlineAt} IS NOT NULL) = (${t.kind} = 'mock' AND ${t.mode} = 'exam')`),
    check('study_pack_attempts_total_check', sql`${t.total} BETWEEN 1 AND 200 AND jsonb_typeof(${t.questionIds}) = 'array' AND jsonb_array_length(${t.questionIds}) = ${t.total}`),
    check('study_pack_attempts_answers_check', sql`jsonb_typeof(${t.answers}) = 'object'`),
    check('study_pack_attempts_result_check', sql`(${t.finishedAt} IS NULL) = (${t.percent} IS NULL) AND (${t.percent} IS NULL) = (${t.correctCount} IS NULL) AND (${t.percent} IS NULL OR ${t.percent} BETWEEN 0 AND 100)`),
  ],
);
