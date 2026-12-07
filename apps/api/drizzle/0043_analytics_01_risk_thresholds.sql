-- AP-ANALYTICS-01: per-course thresholds of the at-risk students report. One optional row per course (a course
-- without one uses the defaults in the API), removed with the course; every value is a whole number in its range.
-- Nothing about students is stored. Additive only, and every statement can run again safely (IF NOT EXISTS /
-- duplicate_object).
CREATE TABLE IF NOT EXISTS "course_risk_thresholds" (
	"course_id" uuid PRIMARY KEY NOT NULL,
	"low_grade_percent" integer NOT NULL,
	"min_released_grades" integer NOT NULL,
	"inactivity_days" integer NOT NULL,
	"pace_gap_points" integer NOT NULL,
	"missing_work_high" integer NOT NULL,
	"updated_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_risk_thresholds_low_grade_check" CHECK ("course_risk_thresholds"."low_grade_percent" BETWEEN 1 AND 100),
	CONSTRAINT "course_risk_thresholds_min_released_check" CHECK ("course_risk_thresholds"."min_released_grades" BETWEEN 1 AND 50),
	CONSTRAINT "course_risk_thresholds_inactivity_check" CHECK ("course_risk_thresholds"."inactivity_days" BETWEEN 1 AND 180),
	CONSTRAINT "course_risk_thresholds_pace_gap_check" CHECK ("course_risk_thresholds"."pace_gap_points" BETWEEN 1 AND 100),
	CONSTRAINT "course_risk_thresholds_missing_high_check" CHECK ("course_risk_thresholds"."missing_work_high" BETWEEN 1 AND 50)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "course_risk_thresholds" ADD CONSTRAINT "course_risk_thresholds_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "course_risk_thresholds" ADD CONSTRAINT "course_risk_thresholds_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
