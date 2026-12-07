-- AP-MEET-02: Google Meet automation with one organizer account. google_meet_connection holds that account (a single
-- row; tokens sealed with AES-256-GCM by the API, never in clear), google_oauth_states the pending authorization
-- requests of an administrator's sign-in session (state hash, sealed PKCE verifier; removed with the session),
-- calendar_event_meet_spaces the Meet space created for a teaching session (removed with it), and
-- session_recordings.source_name the Google recording an imported recording came from (each imported once).
-- Additive only (existing rows are untouched; manual recordings have no source), and every statement can run again
-- safely (IF NOT EXISTS / duplicate_object).
CREATE TABLE IF NOT EXISTS "calendar_event_meet_spaces" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"space_name" text NOT NULL,
	"meeting_uri" text NOT NULL,
	"access_type" text NOT NULL,
	"auto_recording" boolean NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recordings_checked_at" timestamp with time zone,
	CONSTRAINT "calendar_event_meet_spaces_name_check" CHECK ("calendar_event_meet_spaces"."space_name" ~ '^spaces/[A-Za-z0-9_-]{1,128}$'),
	CONSTRAINT "calendar_event_meet_spaces_uri_check" CHECK ("calendar_event_meet_spaces"."meeting_uri" LIKE 'https://meet.google.com/%' AND char_length("calendar_event_meet_spaces"."meeting_uri") <= 2000),
	CONSTRAINT "calendar_event_meet_spaces_access_check" CHECK ("calendar_event_meet_spaces"."access_type" IN ('OPEN', 'TRUSTED', 'RESTRICTED'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "google_meet_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"account_email" text NOT NULL,
	"account_subject" text NOT NULL,
	"scopes" text[] NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"connected_by_user_id" uuid,
	"connected_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_meet_connection_singleton_check" CHECK ("google_meet_connection"."id" = 1),
	CONSTRAINT "google_meet_connection_status_check" CHECK ("google_meet_connection"."status" IN ('connected', 'reconnect_needed'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "google_oauth_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"code_verifier_enc" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session_recordings" ADD COLUMN IF NOT EXISTS "source_name" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "calendar_event_meet_spaces" ADD CONSTRAINT "calendar_event_meet_spaces_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "calendar_event_meet_spaces" ADD CONSTRAINT "calendar_event_meet_spaces_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "calendar_event_meet_spaces" ADD CONSTRAINT "calendar_event_meet_spaces_event_fk" FOREIGN KEY ("event_id","course_id") REFERENCES "public"."calendar_events"("id","course_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "google_meet_connection" ADD CONSTRAINT "google_meet_connection_connected_by_user_id_users_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "google_oauth_states" ADD CONSTRAINT "google_oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "google_oauth_states" ADD CONSTRAINT "google_oauth_states_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_meet_spaces_course_idx" ON "calendar_event_meet_spaces" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_oauth_states_expires_idx" ON "google_oauth_states" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_recordings_source_unique" ON "session_recordings" USING btree ("source_name") WHERE "session_recordings"."source_name" IS NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "session_recordings" ADD CONSTRAINT "session_recordings_source_check" CHECK ("session_recordings"."source_name" IS NULL OR "session_recordings"."source_name" ~ '^conferenceRecords/[A-Za-z0-9_-]{1,128}/recordings/[A-Za-z0-9_-]{1,128}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;