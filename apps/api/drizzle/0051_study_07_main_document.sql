-- AP-STUDY-07A: the main study document of a section. activities.study_main marks at most one `file` activity per section
-- as the document whose study pack students see; other documents are plain materials. Additive: a new column (false for
-- every existing row), a check and a partial unique index. The backfill gives every section that has documents a main
-- document: the one with an approved study pack, else one with any pack, else the most recently uploaded document
-- with extracted text (a section whose documents have no text gets its most recent one). Ties go to the most recently
-- uploaded. Only sections without a main document are touched and nothing else changes, so every statement can run
-- again safely.
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "study_main" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "activities_one_study_main_idx" ON "activities" USING btree ("section_id") WHERE "activities"."study_main";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "activities" ADD CONSTRAINT "activities_study_main_type_check" CHECK (NOT "activities"."study_main" OR "activities"."type" = 'file');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
UPDATE "activities" SET "study_main" = true
FROM (
  SELECT DISTINCT ON ("candidate"."section_id") "candidate"."id"
  FROM "activities" "candidate"
  INNER JOIN "course_documents" "document" ON "document"."activity_id" = "candidate"."id"
  WHERE "candidate"."type" = 'file'
    AND NOT EXISTS (SELECT 1 FROM "activities" "main" WHERE "main"."section_id" = "candidate"."section_id" AND "main"."study_main")
  ORDER BY
    "candidate"."section_id",
    EXISTS (SELECT 1 FROM "study_packs" "pack" WHERE "pack"."activity_id" = "candidate"."id" AND "pack"."status" = 'approved') DESC,
    EXISTS (SELECT 1 FROM "study_packs" "pack" WHERE "pack"."activity_id" = "candidate"."id" AND "pack"."pack" IS NOT NULL) DESC,
    ("document"."character_count" > 0) DESC,
    "document"."created_at" DESC,
    "candidate"."id"
) "chosen"
WHERE "activities"."id" = "chosen"."id";
