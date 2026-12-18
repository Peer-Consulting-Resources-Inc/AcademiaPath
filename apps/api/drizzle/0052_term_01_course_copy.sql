-- AP-TERM-01: copying a course's content into a new term's offering. Additive: two new tables and a wider check.
-- course_copies is a copy and its progress (a fixed plan of steps and the next step to do); course_copy_items records,
-- for every copied row, the row it came from ("copied from"). The storage journal's operation check also accepts
-- `course_copy` (a copy writes new copies of document files). No existing row changes, and every statement can run again
-- safely.
CREATE TABLE IF NOT EXISTS "course_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_course_id" uuid NOT NULL,
	"source_course_id" uuid NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"append" boolean NOT NULL,
	"include_announcements" boolean NOT NULL,
	"include_calendar_events" boolean NOT NULL,
	"shift_days" integer NOT NULL,
	"plan" jsonb NOT NULL,
	"next_step" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"counts" jsonb NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "course_copies_status_check" CHECK ("course_copies"."status" IN ('running', 'completed')),
	CONSTRAINT "course_copies_distinct_check" CHECK ("course_copies"."source_course_id" <> "course_copies"."target_course_id"),
	CONSTRAINT "course_copies_plan_check" CHECK (jsonb_typeof("course_copies"."plan") = 'array' AND jsonb_array_length("course_copies"."plan") >= 1),
	CONSTRAINT "course_copies_next_step_check" CHECK ("course_copies"."next_step" >= 0 AND "course_copies"."next_step" <= jsonb_array_length("course_copies"."plan")),
	CONSTRAINT "course_copies_completed_check" CHECK (("course_copies"."status" = 'completed') = ("course_copies"."completed_at" IS NOT NULL)),
	CONSTRAINT "course_copies_counts_check" CHECK (jsonb_typeof("course_copies"."counts") = 'object'),
	CONSTRAINT "course_copies_skipped_check" CHECK (jsonb_typeof("course_copies"."skipped") = 'array')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "course_copy_items" (
	"copy_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_copy_items_pkey" PRIMARY KEY("copy_id","kind","source_id"),
	CONSTRAINT "course_copy_items_kind_check" CHECK ("course_copy_items"."kind" IN ('section', 'prerequisite', 'folder', 'activity', 'document', 'summary', 'question', 'study_pack', 'rubric_template', 'certificate_policy', 'announcement', 'calendar_event'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_copies" ADD CONSTRAINT "course_copies_target_course_id_courses_id_fk" FOREIGN KEY ("target_course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_copies" ADD CONSTRAINT "course_copies_source_course_id_courses_id_fk" FOREIGN KEY ("source_course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_copies" ADD CONSTRAINT "course_copies_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_copy_items" ADD CONSTRAINT "course_copy_items_copy_id_course_copies_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."course_copies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "course_copies_target_created_idx" ON "course_copies" USING btree ("target_course_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "course_copies_source_idx" ON "course_copies" USING btree ("source_course_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "course_copies_one_running_idx" ON "course_copies" USING btree ("target_course_id") WHERE "course_copies"."status" = 'running';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "course_copy_items_target_idx" ON "course_copy_items" USING btree ("kind","target_id");--> statement-breakpoint
-- Widen the journal's operation check (every existing value stays valid): replace it in one statement.
ALTER TABLE "document_storage_intents"
  DROP CONSTRAINT IF EXISTS "document_storage_intents_operation_check",
  ADD CONSTRAINT "document_storage_intents_operation_check" CHECK ("document_storage_intents"."operation" IN ('archive_import', 'document_upload', 'course_copy'));
