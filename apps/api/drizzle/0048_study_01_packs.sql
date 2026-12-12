-- AP-STUDY-01: study packs. course_documents.structure holds the layout hints captured at extraction (PDF outline and
-- per-line font hints, DOCX heading levels, PPTX slide titles); existing documents keep NULL (no re-extraction; the
-- builder falls back to text-only rules). study_packs holds one row per revision of a document activity's study pack:
-- at most one working revision (draft, submitted or failed) and one approved revision per activity; older ones are
-- superseded. A failed build has no pack and a failure code. Rows go with their activity or document (ON DELETE
-- CASCADE). Additive only (no existing row changes), and every statement can run again safely.
DO $$ BEGIN
  CREATE TYPE "public"."study_pack_status" AS ENUM('draft', 'submitted', 'approved', 'superseded', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "study_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"activity_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"status" "study_pack_status" NOT NULL,
	"generator" text NOT NULL,
	"generator_version" text NOT NULL,
	"pack" jsonb,
	"failure_code" text,
	"failure_message" text,
	"restored_pages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"build_ms" integer,
	"pack_bytes" integer,
	"created_by_user_id" uuid NOT NULL,
	"submitted_by_user_id" uuid,
	"submitted_at" timestamp with time zone,
	"reviewed_by_user_id" uuid,
	"reviewed_at" timestamp with time zone,
	"review_comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_packs_activity_revision_unique" UNIQUE("activity_id","revision"),
	CONSTRAINT "study_packs_revision_check" CHECK ("study_packs"."revision" >= 1),
	CONSTRAINT "study_packs_pack_check" CHECK (CASE "study_packs"."status" WHEN 'failed' THEN "study_packs"."pack" IS NULL WHEN 'superseded' THEN true ELSE "study_packs"."pack" IS NOT NULL END),
	CONSTRAINT "study_packs_pack_object_check" CHECK ("study_packs"."pack" IS NULL OR jsonb_typeof("study_packs"."pack") = 'object'),
	CONSTRAINT "study_packs_restored_pages_check" CHECK (jsonb_typeof("study_packs"."restored_pages") = 'array'),
	CONSTRAINT "study_packs_failure_check" CHECK (("study_packs"."failure_code" IS NULL) = ("study_packs"."pack" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "course_documents" ADD COLUMN IF NOT EXISTS "structure" jsonb;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_packs" ADD CONSTRAINT "study_packs_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_packs" ADD CONSTRAINT "study_packs_document_id_course_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."course_documents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_packs" ADD CONSTRAINT "study_packs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_packs" ADD CONSTRAINT "study_packs_submitted_by_user_id_users_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_packs" ADD CONSTRAINT "study_packs_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_packs_document_id_idx" ON "study_packs" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "study_packs_one_approved_idx" ON "study_packs" USING btree ("activity_id") WHERE "study_packs"."status" = 'approved';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "study_packs_one_working_idx" ON "study_packs" USING btree ("activity_id") WHERE "study_packs"."status" IN ('draft', 'submitted', 'failed');
