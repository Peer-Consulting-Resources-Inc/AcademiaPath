-- AP-PROG-01: a program is a certification program (its courses can issue certificates) or an academic one (they never
-- do). Additive: a new enum and a new column, `academic` for every existing program. So that nothing that works today
-- stops working, the backfill makes a program a certification program when one of its courses (through the course's
-- subject, else the course's own program) has its certificate policy switched on, or has issued certificates (valid or
-- revoked). Issued certificates themselves are not touched and stay valid. Every statement can run again safely.
DO $$ BEGIN
  CREATE TYPE "public"."program_type" AS ENUM('academic', 'certification');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "type" "program_type" DEFAULT 'academic' NOT NULL;--> statement-breakpoint
UPDATE "programs" SET "type" = 'certification'
WHERE "type" = 'academic'
  AND "id" IN (
    SELECT coalesce("subject"."program_id", "course"."program_id")
    FROM "courses" "course"
    LEFT JOIN "course_templates" "subject" ON "subject"."id" = "course"."template_id"
    WHERE coalesce("subject"."program_id", "course"."program_id") IS NOT NULL
      AND (
        EXISTS (SELECT 1 FROM "course_certificate_policies" "policy" WHERE "policy"."course_id" = "course"."id" AND "policy"."enabled")
        OR EXISTS (SELECT 1 FROM "course_certificates" "certificate" WHERE "certificate"."course_id" = "course"."id")
      )
  );
