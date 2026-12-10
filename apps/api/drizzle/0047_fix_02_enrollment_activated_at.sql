-- AP-FIX-02: enrollments.activated_at, when the enrollment last became active (created, or reactivated by the
-- enrollment update route). The at-risk report measures a student from it, so a student who rejoins a course is not
-- judged on the time away. No existing column recorded a reactivation reliably (updated_at also moves on role
-- changes), so this is the smallest safe addition: existing rows are backfilled from created_at (earlier
-- reactivations are not reconstructed), then the column gets its default and NOT NULL. Every statement can run again.
ALTER TABLE "enrollments" ADD COLUMN IF NOT EXISTS "activated_at" timestamp with time zone;--> statement-breakpoint
UPDATE "enrollments" SET "activated_at" = "created_at" WHERE "activated_at" IS NULL;--> statement-breakpoint
ALTER TABLE "enrollments" ALTER COLUMN "activated_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "enrollments" ALTER COLUMN "activated_at" SET NOT NULL;
