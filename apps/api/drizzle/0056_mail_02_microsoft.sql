-- AP-MAIL-02: notification email can also be sent from the Microsoft 365 account connected for Teams. Additive: the
-- account email is sent from (`google` or `microsoft`; null: whichever account can send, Google first). Before this
-- migration email could only be on through Google, so email that is on keeps Google. Every statement can run again safely.
ALTER TABLE "email_settings" ADD COLUMN IF NOT EXISTS "sender" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "email_settings" ADD CONSTRAINT "email_settings_sender_check" CHECK ("email_settings"."sender" IS NULL OR "email_settings"."sender" IN ('google', 'microsoft'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
UPDATE "email_settings" SET "sender" = 'google' WHERE "sender" IS NULL AND "enabled";
