import { sql } from 'drizzle-orm';
import { check, integer, pgTable, uuid } from 'drizzle-orm/pg-core';
import { timestamps } from './columns.js';
import { courses } from './courses.js';
import { users } from './users.js';

/**
 * AP-ANALYTICS-01: a course's at-risk thresholds, set by its instructors or administrators. A course without a row uses
 * the defaults (analytics/at-risk.ts: 60 %, 2 released grades, 7 days, 25 points, 2 missing assignments). One row per
 * course, removed with the course. Nothing about students is stored: flags are computed when the report is read.
 */
export const courseRiskThresholds = pgTable(
  'course_risk_thresholds',
  {
    courseId: uuid('course_id')
      .primaryKey()
      .references(() => courses.id, { onDelete: 'cascade' }),
    lowGradePercent: integer('low_grade_percent').notNull(),
    minReleasedGrades: integer('min_released_grades').notNull(),
    inactivityDays: integer('inactivity_days').notNull(),
    paceGapPoints: integer('pace_gap_points').notNull(),
    missingWorkHigh: integer('missing_work_high').notNull(),
    updatedByUserId: uuid('updated_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    check('course_risk_thresholds_low_grade_check', sql`${t.lowGradePercent} BETWEEN 1 AND 100`),
    check('course_risk_thresholds_min_released_check', sql`${t.minReleasedGrades} BETWEEN 1 AND 50`),
    check('course_risk_thresholds_inactivity_check', sql`${t.inactivityDays} BETWEEN 1 AND 180`),
    check('course_risk_thresholds_pace_gap_check', sql`${t.paceGapPoints} BETWEEN 1 AND 100`),
    check('course_risk_thresholds_missing_high_check', sql`${t.missingWorkHigh} BETWEEN 1 AND 50`),
  ],
);
