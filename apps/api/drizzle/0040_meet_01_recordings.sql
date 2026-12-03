-- AP-MEET-01: class recordings (links to videos hosted elsewhere) on course teaching sessions, and the
-- recording_available notification type. Additive only, and every statement can run again safely (IF NOT EXISTS /
-- duplicate_object). The new enum value is not used in this migration (PostgreSQL forbids that in the transaction that
-- adds it). Deleting a calendar event removes its recordings (composite foreign key, same course).
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'recording_available';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"position" integer NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_recordings_title_check" CHECK (char_length("session_recordings"."title") BETWEEN 1 AND 200),
	CONSTRAINT "session_recordings_url_check" CHECK ("session_recordings"."url" LIKE 'https://%' AND char_length("session_recordings"."url") <= 2000),
	CONSTRAINT "session_recordings_position_check" CHECK ("session_recordings"."position" BETWEEN 0 AND 9)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "session_recordings" ADD CONSTRAINT "session_recordings_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "session_recordings" ADD CONSTRAINT "session_recordings_event_fk" FOREIGN KEY ("event_id","course_id") REFERENCES "public"."calendar_events"("id","course_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_recordings_event_position_idx" ON "session_recordings" USING btree ("event_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_recordings_course_idx" ON "session_recordings" USING btree ("course_id");
