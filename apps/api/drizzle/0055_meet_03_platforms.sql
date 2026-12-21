-- AP-MEET-03: the live-class platform becomes a setting (Google Meet, Microsoft Teams, Zoom or another platform with a
-- pasted link) and Microsoft Teams is added through Microsoft Graph. Additive only: the setting (no row = Google Meet,
-- today's behaviour), the platform each teaching session was created with, the Microsoft connection and its pending
-- authorizations, the Teams meeting of a session, and the Teams recording a class recording came from. Existing tables
-- keep their columns except session_recordings, which gains a nullable column. The only backfill records the sessions
-- that already have a Google Meet as Google Meet sessions. Every statement can run again safely.
CREATE TABLE IF NOT EXISTS "calendar_event_platforms" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_event_platforms_platform_check" CHECK ("calendar_event_platforms"."platform" IN ('google_meet', 'microsoft_teams', 'zoom', 'other'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_event_teams_meetings" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"meeting_id" text NOT NULL,
	"join_url" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"recordings_checked_at" timestamp with time zone,
	CONSTRAINT "calendar_event_teams_meetings_id_check" CHECK ("calendar_event_teams_meetings"."meeting_id" ~ '^[!-~]+$' AND char_length("calendar_event_teams_meetings"."meeting_id") <= 1024),
	CONSTRAINT "calendar_event_teams_meetings_url_check" CHECK ("calendar_event_teams_meetings"."join_url" LIKE 'https://%' AND char_length("calendar_event_teams_meetings"."join_url") <= 2000)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "live_class_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"platform" text DEFAULT 'google_meet' NOT NULL,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_class_settings_singleton_check" CHECK ("live_class_settings"."id" = 1),
	CONSTRAINT "live_class_settings_platform_check" CHECK ("live_class_settings"."platform" IN ('google_meet', 'microsoft_teams', 'zoom', 'other'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "microsoft_oauth_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"code_verifier_enc" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "microsoft_teams_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"account_email" text NOT NULL,
	"account_object_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"scopes" text[] NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"connected_by_user_id" uuid,
	"connected_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "microsoft_teams_connection_singleton_check" CHECK ("microsoft_teams_connection"."id" = 1),
	CONSTRAINT "microsoft_teams_connection_status_check" CHECK ("microsoft_teams_connection"."status" IN ('connected', 'reconnect_needed'))
);--> statement-breakpoint
ALTER TABLE "session_recordings" ADD COLUMN IF NOT EXISTS "teams_recording_id" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_platforms" ADD CONSTRAINT "calendar_event_platforms_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_platforms" ADD CONSTRAINT "calendar_event_platforms_event_fk" FOREIGN KEY ("event_id","course_id") REFERENCES "public"."calendar_events"("id","course_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_teams_meetings" ADD CONSTRAINT "calendar_event_teams_meetings_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_teams_meetings" ADD CONSTRAINT "calendar_event_teams_meetings_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_teams_meetings" ADD CONSTRAINT "calendar_event_teams_meetings_event_fk" FOREIGN KEY ("event_id","course_id") REFERENCES "public"."calendar_events"("id","course_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_class_settings" ADD CONSTRAINT "live_class_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "microsoft_oauth_states" ADD CONSTRAINT "microsoft_oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "microsoft_oauth_states" ADD CONSTRAINT "microsoft_oauth_states_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "microsoft_teams_connection" ADD CONSTRAINT "microsoft_teams_connection_connected_by_user_id_users_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_platforms_course_idx" ON "calendar_event_platforms" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_teams_meetings_course_idx" ON "calendar_event_teams_meetings" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "microsoft_oauth_states_expires_idx" ON "microsoft_oauth_states" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_recordings_teams_unique" ON "session_recordings" USING btree ("event_id","teams_recording_id") WHERE "session_recordings"."teams_recording_id" IS NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "session_recordings" ADD CONSTRAINT "session_recordings_teams_check" CHECK ("session_recordings"."teams_recording_id" IS NULL OR ("session_recordings"."teams_recording_id" ~ '^[!-~]+$' AND char_length("session_recordings"."teams_recording_id") <= 1024 AND "session_recordings"."source_name" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
INSERT INTO "calendar_event_platforms" ("event_id", "course_id", "platform")
SELECT "event_id", "course_id", 'google_meet' FROM "calendar_event_meet_spaces"
ON CONFLICT ("event_id") DO NOTHING;
