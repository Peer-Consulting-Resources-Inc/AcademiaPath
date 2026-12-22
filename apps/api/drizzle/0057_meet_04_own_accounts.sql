-- AP-MEET-04: teachers can host live classes on their own Google or Microsoft account. Additive only, two new tables: a
-- person's own meeting account (at most one per platform, sealed tokens) and the account that hosts each class's meeting.
-- Nothing is backfilled: a meeting without a host row was created on the institution account and keeps using it.
-- Disconnecting an account clears it from its classes (ON DELETE SET NULL). Every statement can run again safely.
CREATE TABLE IF NOT EXISTS "calendar_event_meeting_hosts" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"host" text NOT NULL,
	"personal_account_id" uuid,
	"account_subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_event_meeting_hosts_platform_check" CHECK ("calendar_event_meeting_hosts"."platform" IN ('google_meet', 'microsoft_teams')),
	CONSTRAINT "calendar_event_meeting_hosts_host_check" CHECK ("calendar_event_meeting_hosts"."host" IN ('shared', 'personal') AND ("calendar_event_meeting_hosts"."host" = 'personal' OR "calendar_event_meeting_hosts"."personal_account_id" IS NULL))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personal_meeting_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_email" text NOT NULL,
	"account_subject" text NOT NULL,
	"tenant_id" text,
	"scopes" text[] NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_meeting_accounts_user_platform_unique" UNIQUE("user_id","platform"),
	CONSTRAINT "personal_meeting_accounts_platform_check" CHECK ("personal_meeting_accounts"."platform" IN ('google_meet', 'microsoft_teams')),
	CONSTRAINT "personal_meeting_accounts_status_check" CHECK ("personal_meeting_accounts"."status" IN ('connected', 'reconnect_needed')),
	CONSTRAINT "personal_meeting_accounts_tenant_check" CHECK (("personal_meeting_accounts"."platform" = 'microsoft_teams') = ("personal_meeting_accounts"."tenant_id" IS NOT NULL))
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_meeting_hosts" ADD CONSTRAINT "calendar_event_meeting_hosts_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_meeting_hosts" ADD CONSTRAINT "calendar_event_meeting_hosts_event_fk" FOREIGN KEY ("event_id","course_id") REFERENCES "public"."calendar_events"("id","course_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "calendar_event_meeting_hosts" ADD CONSTRAINT "calendar_event_meeting_hosts_account_fk" FOREIGN KEY ("personal_account_id") REFERENCES "public"."personal_meeting_accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "personal_meeting_accounts" ADD CONSTRAINT "personal_meeting_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_meeting_hosts_course_idx" ON "calendar_event_meeting_hosts" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_meeting_hosts_account_idx" ON "calendar_event_meeting_hosts" USING btree ("personal_account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_event_meeting_hosts_subject_idx" ON "calendar_event_meeting_hosts" USING btree ("platform","account_subject");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personal_meeting_accounts_subject_idx" ON "personal_meeting_accounts" USING btree ("platform","account_subject");