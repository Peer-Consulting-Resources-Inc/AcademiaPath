import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { primaryId } from './columns.js';
import { activities } from './content.js';
import { courses, enrollments } from './courses.js';
import { malwareScanStatusEnum } from './enums.js';
import { users } from './users.js';

/**
 * AP-SCORM-02 the institution's switch for SCORM activities (administrators). One row at most; without it, SCORM is
 * off and nothing about SCORM activities appears anywhere. Turning it off keeps every package, attempt and grade.
 */
export const scormSettings = pgTable(
  'scorm_settings',
  {
    id: smallint('id').primaryKey().default(1),
    enabled: boolean('enabled').notNull().default(false),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('scorm_settings_singleton_check', sql`${t.id} = 1`)],
);

/** One item (SCO or asset) of a package, as inspected (scorm/manifest.ts PlayableItem). */
export type ScormPackageItem = {
  id: string;
  title: string | null;
  scormType: 'sco' | 'asset';
  path: string;
  query: string;
  fragment: string;
  masteryScore: number | null;
  launchData: string | null;
};

/**
 * One uploaded SCORM package of an activity (the activity's working and approved settings name one each). The zip is
 * stored once in document storage and never extracted. Rows never change (trigger): a new upload is a new row.
 */
export const scormPackages = pgTable(
  'scorm_packages',
  {
    id: primaryId(),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    /** Server-generated file name in storage; never derived from user input. */
    storageKey: uuid('storage_key').notNull().unique(),
    /** Sanitized original name, for display only. */
    fileName: text('file_name').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    standard: text('standard').$type<'scorm_1_2' | 'scorm_2004'>().notNull(),
    items: jsonb('items').$type<ScormPackageItem[]>().notNull(),
    fileCount: integer('file_count').notNull(),
    unpackedBytes: integer('unpacked_bytes').notNull(),
    /** The package declares SCORM 2004 sequencing or navigation rules, which AcademiaPath does not run. */
    sequencing: boolean('sequencing').notNull(),
    malwareScanStatus: malwareScanStatusEnum('malware_scan_status').notNull(),
    malwareScanner: text('malware_scanner').notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('scorm_packages_activity_id_idx').on(t.activityId),
    check('scorm_packages_byte_size_check', sql`${t.byteSize} > 0`),
    check('scorm_packages_sha256_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('scorm_packages_standard_check', sql`${t.standard} IN ('scorm_1_2', 'scorm_2004')`),
    check('scorm_packages_items_check', sql`jsonb_typeof(${t.items}) = 'array' AND jsonb_array_length(${t.items}) >= 1`),
  ],
);

/**
 * Where each file of a package is inside its stored zip, so one file can be served by reading only its own bytes. Only
 * files listed here can be served. `path_key` is the file's path in lower case (names differing only in case are
 * refused when a package is added).
 */
export const scormPackageFiles = pgTable(
  'scorm_package_files',
  {
    packageId: uuid('package_id')
      .notNull()
      .references(() => scormPackages.id, { onDelete: 'cascade' }),
    pathKey: text('path_key').notNull(),
    dataOffset: integer('data_offset').notNull(),
    compressedSize: integer('compressed_size').notNull(),
    size: integer('size').notNull(),
    /** ZIP compression method: 0 stored, 8 deflated. */
    method: smallint('method').notNull(),
  },
  (t) => [
    primaryKey({ name: 'scorm_package_files_pkey', columns: [t.packageId, t.pathKey] }),
    check('scorm_package_files_numbers_check', sql`${t.dataOffset} >= 0 AND ${t.compressedSize} >= 0 AND ${t.size} >= 0 AND ${t.method} IN (0, 8)`),
  ],
);

/**
 * One student's attempt at a SCORM activity, on the package version it was started with. `status`, `score` (basis
 * points of the full score) and `completed_at` are calculated by the API from its items; `completed_at` is kept once
 * set. A reset attempt stays as history and no longer counts.
 */
export const scormAttempts = pgTable(
  'scorm_attempts',
  {
    id: primaryId(),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'restrict' }),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'restrict' }),
    enrollmentId: uuid('enrollment_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    packageId: uuid('package_id')
      .notNull()
      .references(() => scormPackages.id, { onDelete: 'restrict' }),
    attemptNumber: integer('attempt_number').notNull(),
    status: text('status').$type<'in_progress' | 'completed' | 'passed' | 'failed'>().notNull().default('in_progress'),
    score: integer('score'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    resetAt: timestamp('reset_at', { withTimezone: true }),
    resetByUserId: uuid('reset_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  },
  (t) => [
    unique('scorm_attempts_activity_user_number_unique').on(t.activityId, t.userId, t.attemptNumber),
    unique('scorm_attempts_id_activity_user_unique').on(t.id, t.activityId, t.userId),
    index('scorm_attempts_course_user_idx').on(t.courseId, t.userId),
    index('scorm_attempts_package_idx').on(t.packageId),
    foreignKey({
      name: 'scorm_attempts_enrollment_fk',
      columns: [t.enrollmentId, t.courseId, t.userId],
      foreignColumns: [enrollments.id, enrollments.courseId, enrollments.userId],
    }).onDelete('restrict'),
    check('scorm_attempts_number_check', sql`${t.attemptNumber} >= 1`),
    check('scorm_attempts_status_check', sql`${t.status} IN ('in_progress', 'completed', 'passed', 'failed')`),
    check('scorm_attempts_score_check', sql`${t.score} IS NULL OR ${t.score} BETWEEN 0 AND 10000`),
    check('scorm_attempts_reset_check', sql`(${t.resetAt} IS NULL) = (${t.resetByUserId} IS NULL)`),
  ],
);

/**
 * What the package stored for one item (SCO) of an attempt. `data` holds the tracked elements (status, score, location,
 * suspend data); `records` the interactions and objectives, size-capped and not reported. Time is in hundredths of a
 * second: closed sessions in `total_time`, the current one in `session_time`. `ended`: the last session ended without
 * asking to be resumed, so a finished item reopens for review only. `launch_id` is the only session that may write.
 */
export const scormAttemptItems = pgTable(
  'scorm_attempt_items',
  {
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => scormAttempts.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    status: text('status').$type<'in_progress' | 'completed' | 'passed' | 'failed'>().notNull().default('in_progress'),
    score: integer('score'),
    data: jsonb('data').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    records: jsonb('records').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    totalTime: integer('total_time').notNull().default(0),
    sessionTime: integer('session_time').notNull().default(0),
    ended: boolean('ended').notNull().default(false),
    launchId: uuid('launch_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'scorm_attempt_items_pkey', columns: [t.attemptId, t.itemId] }),
    check('scorm_attempt_items_status_check', sql`${t.status} IN ('in_progress', 'completed', 'passed', 'failed')`),
    check('scorm_attempt_items_score_check', sql`${t.score} IS NULL OR ${t.score} BETWEEN 0 AND 10000`),
    check('scorm_attempt_items_time_check', sql`${t.totalTime} >= 0 AND ${t.sessionTime} >= 0`),
    check('scorm_attempt_items_data_check', sql`jsonb_typeof(${t.data}) = 'object' AND jsonb_typeof(${t.records}) = 'object'`),
  ],
);

/**
 * One opening of an item: the random token in its content addresses is stored only as a SHA-256 hash, tied to this user,
 * activity, attempt and package version, and ends after about four hours. Staff previews have no attempt.
 */
export const scormLaunches = pgTable(
  'scorm_launches',
  {
    id: primaryId(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activityId: uuid('activity_id')
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    packageId: uuid('package_id')
      .notNull()
      .references(() => scormPackages.id, { onDelete: 'cascade' }),
    attemptId: uuid('attempt_id').references(() => scormAttempts.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    /** `normal` is recorded; `review` (a finished item) and `browse` (staff preview) are not. */
    mode: text('mode').$type<'normal' | 'review' | 'browse'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('scorm_launches_user_expires_idx').on(t.userId, t.expiresAt),
    check('scorm_launches_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('scorm_launches_mode_check', sql`${t.mode} IN ('normal', 'review', 'browse')`),
    check('scorm_launches_attempt_check', sql`(${t.mode} = 'browse') = (${t.attemptId} IS NULL)`),
    check('scorm_launches_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
