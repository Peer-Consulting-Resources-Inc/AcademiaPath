-- AP-MEET-08: the OneDrive file (Graph driveItem id) of a Microsoft Teams recording, kept once it was identified, so later
-- openings go straight to it. Additive: one nullable column (null: not identified yet) and its check; no stored row
-- changes. Every statement can run again safely.
ALTER TABLE "session_recordings" ADD COLUMN IF NOT EXISTS "teams_drive_item_id" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "session_recordings" ADD CONSTRAINT "session_recordings_teams_file_check" CHECK ("session_recordings"."teams_drive_item_id" IS NULL OR ("session_recordings"."teams_recording_id" IS NOT NULL AND "session_recordings"."teams_drive_item_id" ~ '^[!-~]+$' AND char_length("session_recordings"."teams_drive_item_id") <= 512));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
