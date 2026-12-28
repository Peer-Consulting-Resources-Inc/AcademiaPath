-- AP-REBUILD-01 (phase A): the "content review before students see it" setting (no row: off), whether new meetings
-- record by themselves (on, per platform) and whether imported recordings reach students automatically (the default) or
-- once staff publish them. Additive: one new table and columns with defaults; nothing stored before changes, every
-- recording students see today stays visible. Every statement can run again safely.
CREATE TABLE IF NOT EXISTS "content_review_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_review_settings_singleton_check" CHECK ("content_review_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "session_recordings" ADD COLUMN IF NOT EXISTS "visible_to_students" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "live_class_settings" ADD COLUMN IF NOT EXISTS "teams_record_automatically" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "live_class_settings" ADD COLUMN IF NOT EXISTS "google_record_automatically" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "live_class_settings" ADD COLUMN IF NOT EXISTS "recordings_visibility" text DEFAULT 'automatic' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "content_review_settings" ADD CONSTRAINT "content_review_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_class_settings" ADD CONSTRAINT "live_class_settings_recordings_visibility_check" CHECK ("live_class_settings"."recordings_visibility" IN ('automatic', 'after_publish'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
