import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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
