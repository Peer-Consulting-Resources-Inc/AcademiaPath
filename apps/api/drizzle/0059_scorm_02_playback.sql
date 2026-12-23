-- AP-SCORM-02: SCORM packages as course activities. Additive: six new empty tables, one new nullable column on "grades",
-- one new value of "grade_source", and three rules that accept more than before (every existing row stays valid): a
-- grade may come from a SCORM attempt, a grade category may contain a SCORM activity, and a content copy may record a
-- copied package or exam facts. No existing row is changed. Without a row in "scorm_settings", SCORM is off. Every
-- statement can run again safely.
ALTER TYPE "public"."grade_source" ADD VALUE IF NOT EXISTS 'scorm';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorm_settings_singleton_check" CHECK ("scorm_settings"."id" = 1)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"activity_id" uuid NOT NULL,
	"storage_key" uuid NOT NULL,
	"file_name" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"standard" text NOT NULL,
	"items" jsonb NOT NULL,
	"file_count" integer NOT NULL,
	"unpacked_bytes" integer NOT NULL,
	"sequencing" boolean NOT NULL,
	"malware_scan_status" "malware_scan_status" NOT NULL,
	"malware_scanner" text NOT NULL,
	"uploaded_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorm_packages_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "scorm_packages_byte_size_check" CHECK ("scorm_packages"."byte_size" > 0),
	CONSTRAINT "scorm_packages_sha256_check" CHECK ("scorm_packages"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "scorm_packages_standard_check" CHECK ("scorm_packages"."standard" IN ('scorm_1_2', 'scorm_2004')),
	CONSTRAINT "scorm_packages_items_check" CHECK (jsonb_typeof("scorm_packages"."items") = 'array' AND jsonb_array_length("scorm_packages"."items") >= 1)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_package_files" (
	"package_id" uuid NOT NULL,
	"path_key" text NOT NULL,
	"data_offset" integer NOT NULL,
	"compressed_size" integer NOT NULL,
	"size" integer NOT NULL,
	"method" smallint NOT NULL,
	CONSTRAINT "scorm_package_files_pkey" PRIMARY KEY("package_id","path_key"),
	CONSTRAINT "scorm_package_files_numbers_check" CHECK ("scorm_package_files"."data_offset" >= 0 AND "scorm_package_files"."compressed_size" >= 0 AND "scorm_package_files"."size" >= 0 AND "scorm_package_files"."method" IN (0, 8))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"activity_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"score" integer,
	"started_at" timestamp with time zone NOT NULL,
	"last_opened_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"reset_at" timestamp with time zone,
	"reset_by_user_id" uuid,
	CONSTRAINT "scorm_attempts_activity_user_number_unique" UNIQUE("activity_id","user_id","attempt_number"),
	CONSTRAINT "scorm_attempts_id_activity_user_unique" UNIQUE("id","activity_id","user_id"),
	CONSTRAINT "scorm_attempts_number_check" CHECK ("scorm_attempts"."attempt_number" >= 1),
	CONSTRAINT "scorm_attempts_status_check" CHECK ("scorm_attempts"."status" IN ('in_progress', 'completed', 'passed', 'failed')),
	CONSTRAINT "scorm_attempts_score_check" CHECK ("scorm_attempts"."score" IS NULL OR "scorm_attempts"."score" BETWEEN 0 AND 10000),
	CONSTRAINT "scorm_attempts_reset_check" CHECK (("scorm_attempts"."reset_at" IS NULL) = ("scorm_attempts"."reset_by_user_id" IS NULL))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_attempt_items" (
	"attempt_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"score" integer,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"records" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"total_time" integer DEFAULT 0 NOT NULL,
	"session_time" integer DEFAULT 0 NOT NULL,
	"ended" boolean DEFAULT false NOT NULL,
	"launch_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorm_attempt_items_pkey" PRIMARY KEY("attempt_id","item_id"),
	CONSTRAINT "scorm_attempt_items_status_check" CHECK ("scorm_attempt_items"."status" IN ('in_progress', 'completed', 'passed', 'failed')),
	CONSTRAINT "scorm_attempt_items_score_check" CHECK ("scorm_attempt_items"."score" IS NULL OR "scorm_attempt_items"."score" BETWEEN 0 AND 10000),
	CONSTRAINT "scorm_attempt_items_time_check" CHECK ("scorm_attempt_items"."total_time" >= 0 AND "scorm_attempt_items"."session_time" >= 0),
	CONSTRAINT "scorm_attempt_items_data_check" CHECK (jsonb_typeof("scorm_attempt_items"."data") = 'object' AND jsonb_typeof("scorm_attempt_items"."records") = 'object')
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorm_launches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"attempt_id" uuid,
	"item_id" text NOT NULL,
	"mode" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scorm_launches_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "scorm_launches_token_hash_check" CHECK ("scorm_launches"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "scorm_launches_mode_check" CHECK ("scorm_launches"."mode" IN ('normal', 'review', 'browse')),
	CONSTRAINT "scorm_launches_attempt_check" CHECK (("scorm_launches"."mode" = 'browse') = ("scorm_launches"."attempt_id" IS NULL)),
	CONSTRAINT "scorm_launches_expiry_check" CHECK ("scorm_launches"."expires_at" > "scorm_launches"."created_at")
);--> statement-breakpoint
ALTER TABLE "grades" ADD COLUMN IF NOT EXISTS "scorm_attempt_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempt_items" ADD CONSTRAINT "scorm_attempt_items_attempt_id_scorm_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."scorm_attempts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_package_id_scorm_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."scorm_packages"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_reset_by_user_id_users_id_fk" FOREIGN KEY ("reset_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_attempts" ADD CONSTRAINT "scorm_attempts_enrollment_fk" FOREIGN KEY ("enrollment_id","course_id","user_id") REFERENCES "public"."enrollments"("id","course_id","user_id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_launches" ADD CONSTRAINT "scorm_launches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_launches" ADD CONSTRAINT "scorm_launches_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_launches" ADD CONSTRAINT "scorm_launches_package_id_scorm_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."scorm_packages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_launches" ADD CONSTRAINT "scorm_launches_attempt_id_scorm_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."scorm_attempts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_package_files" ADD CONSTRAINT "scorm_package_files_package_id_scorm_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."scorm_packages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_packages" ADD CONSTRAINT "scorm_packages_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_packages" ADD CONSTRAINT "scorm_packages_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scorm_settings" ADD CONSTRAINT "scorm_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "grades" ADD CONSTRAINT "grades_scorm_attempt_fk" FOREIGN KEY ("scorm_attempt_id","activity_id","user_id") REFERENCES "public"."scorm_attempts"("id","activity_id","user_id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scorm_attempts_course_user_idx" ON "scorm_attempts" USING btree ("course_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scorm_attempts_package_idx" ON "scorm_attempts" USING btree ("package_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scorm_launches_user_expires_idx" ON "scorm_launches" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scorm_packages_activity_id_idx" ON "scorm_packages" USING btree ("activity_id");--> statement-breakpoint
-- The new enum value is compared as text: it cannot be used in the transaction that adds it.
ALTER TABLE "grades"
  DROP CONSTRAINT IF EXISTS "grades_source_check",
  ADD CONSTRAINT "grades_source_check" CHECK (("grades"."source"::text = 'quiz' AND "grades"."quiz_attempt_id" IS NOT NULL AND "grades"."submission_id" IS NULL AND "grades"."scorm_attempt_id" IS NULL AND "grades"."graded_by_user_id" IS NULL)
        OR ("grades"."source"::text = 'assignment' AND "grades"."submission_id" IS NOT NULL AND "grades"."quiz_attempt_id" IS NULL AND "grades"."scorm_attempt_id" IS NULL AND "grades"."graded_by_user_id" IS NOT NULL)
        OR ("grades"."source"::text = 'scorm' AND "grades"."scorm_attempt_id" IS NOT NULL AND "grades"."quiz_attempt_id" IS NULL AND "grades"."submission_id" IS NULL AND "grades"."graded_by_user_id" IS NULL));--> statement-breakpoint
ALTER TABLE "course_copy_items"
  DROP CONSTRAINT IF EXISTS "course_copy_items_kind_check",
  ADD CONSTRAINT "course_copy_items_kind_check" CHECK ("course_copy_items"."kind" IN ('section', 'prerequisite', 'folder', 'activity', 'document', 'summary', 'question', 'study_pack', 'rubric_template', 'certificate_policy', 'exam_facts', 'scorm_package', 'announcement', 'calendar_event'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "grade_category_activities_check_activity"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "activities" a
    JOIN "sections" s ON s.id = a.section_id
    WHERE a.id = NEW.activity_id
      AND s.course_id = NEW.course_id
      AND a.type IN ('quiz', 'assignment', 'scorm')
  ) THEN
    RAISE EXCEPTION 'activity % is not a gradable activity of course %', NEW.activity_id, NEW.course_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- A stored package never changes (like uploaded documents, migration 0013).
CREATE OR REPLACE TRIGGER "scorm_packages_immutable"
  BEFORE UPDATE ON "scorm_packages"
  FOR EACH ROW EXECUTE FUNCTION "document_records_reject_update"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "scorm_package_files_immutable"
  BEFORE UPDATE ON "scorm_package_files"
  FOR EACH ROW EXECUTE FUNCTION "document_records_reject_update"();--> statement-breakpoint
-- An attempt belongs to an activity of its own course (like grades and submissions, migration 0009).
CREATE OR REPLACE TRIGGER "scorm_attempts_activity_course"
  BEFORE INSERT OR UPDATE OF "activity_id", "course_id" ON "scorm_attempts"
  FOR EACH ROW EXECUTE FUNCTION "grading_check_activity_course"();
