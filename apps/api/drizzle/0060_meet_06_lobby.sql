-- AP-MEET-06: who skips the lobby and who can present in new Microsoft Teams meetings. Additive: two columns with a
-- default on "live_class_settings" (everyone skips the lobby, only the organizer presents); the platform chosen before is
-- unchanged. Without a row the same defaults apply. No meeting is changed. Every statement can run again safely.
ALTER TABLE "live_class_settings" ADD COLUMN IF NOT EXISTS "teams_lobby_bypass" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "live_class_settings" ADD COLUMN IF NOT EXISTS "teams_presenters" text DEFAULT 'organizer' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_class_settings" ADD CONSTRAINT "live_class_settings_teams_lobby_bypass_check" CHECK ("live_class_settings"."teams_lobby_bypass" IN ('everyone', 'organization', 'organizer'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_class_settings" ADD CONSTRAINT "live_class_settings_teams_presenters_check" CHECK ("live_class_settings"."teams_presenters" IN ('organizer', 'everyone'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
