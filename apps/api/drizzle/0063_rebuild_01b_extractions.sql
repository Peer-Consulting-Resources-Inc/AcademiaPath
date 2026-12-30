-- AP-REBUILD-01 (phase B): PDFs read by the PDF reader, page by page. document_extractions keeps each document's reading
-- (progress, the structured content, its text and the quality report), document_extraction_pages the pages of a reading
-- that is still going on. The guided tutor's search index (migration 0046) takes a document's text from its finished
-- reading when it has one, and is filled again when a reading is finished. Additive: two new tables and one new trigger;
-- no stored row changes, and documents without a reading are indexed exactly as before. Every statement can run again
-- safely.
CREATE TABLE IF NOT EXISTS "document_extractions" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"version" integer NOT NULL,
	"page_count" integer,
	"pages_read" integer DEFAULT 0 NOT NULL,
	"content" jsonb,
	"segments" jsonb,
	"quality" jsonb,
	"plan" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"started_by_user_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "document_extractions_status_check" CHECK ("document_extractions"."status" IN ('reading', 'complete', 'failed')),
	CONSTRAINT "document_extractions_pages_check" CHECK ("document_extractions"."pages_read" >= 0 AND ("document_extractions"."page_count" IS NULL OR "document_extractions"."page_count" >= 0)),
	CONSTRAINT "document_extractions_attempts_check" CHECK ("document_extractions"."attempts" >= 0),
	CONSTRAINT "document_extractions_result_check" CHECK (("document_extractions"."content" IS NULL) = ("document_extractions"."segments" IS NULL) AND ("document_extractions"."content" IS NULL) = ("document_extractions"."quality" IS NULL) AND ("document_extractions"."status" <> 'complete' OR "document_extractions"."content" IS NOT NULL)),
	CONSTRAINT "document_extractions_segments_check" CHECK ("document_extractions"."segments" IS NULL OR jsonb_typeof("document_extractions"."segments") = 'array')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "document_extraction_pages" (
	"document_id" uuid NOT NULL,
	"page" integer NOT NULL,
	"content" jsonb NOT NULL,
	CONSTRAINT "document_extraction_pages_pkey" PRIMARY KEY("document_id","page"),
	CONSTRAINT "document_extraction_pages_page_check" CHECK ("document_extraction_pages"."page" >= 1)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_extractions" ADD CONSTRAINT "document_extractions_document_id_course_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."course_documents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_extractions" ADD CONSTRAINT "document_extractions_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_extraction_pages" ADD CONSTRAINT "document_extraction_pages_document_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document_extractions"("document_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- The indexed pages of one activity: the text of its approved document (its own document only, pages with text only).
CREATE OR REPLACE FUNCTION "document_search_pages_fill"("target_activity" uuid, "approved" uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "document_search_pages" WHERE "activity_id" = "target_activity";
  IF "approved" IS NOT NULL THEN
    INSERT INTO "document_search_pages" ("activity_id", "document_id", "segment_index", "kind", "label", "text")
    SELECT "target_activity", d."id", coalesce((s.value ->> 'index')::int, (s.ordinality - 1)::int), s.value ->> 'kind', coalesce(s.value ->> 'label', ''), btrim(s.value ->> 'text')
    FROM "course_documents" d
    LEFT JOIN "document_extractions" e ON e."document_id" = d."id"
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(e."segments", d."segments")) WITH ORDINALITY AS s(value, ordinality)
    WHERE d."id" = "approved" AND d."activity_id" = "target_activity" AND btrim(coalesce(s.value ->> 'text', '')) <> ''
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;
--> statement-breakpoint
-- As in migration 0046, with the text taken by document_search_pages_fill.
CREATE OR REPLACE FUNCTION "document_search_pages_sync"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  approved uuid;
  previous uuid;
BEGIN
  IF NEW."type" <> 'file' THEN
    RETURN NULL;
  END IF;
  IF NEW."approved_config" ->> 'documentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    approved := (NEW."approved_config" ->> 'documentId')::uuid;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."approved_config" ->> 'documentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      previous := (OLD."approved_config" ->> 'documentId')::uuid;
    END IF;
    -- The same approved document as before (for example a summary refresh approved again): nothing to re-index.
    IF previous IS NOT DISTINCT FROM approved AND (approved IS NULL OR EXISTS (SELECT 1 FROM "document_search_pages" WHERE "activity_id" = NEW."id" AND "document_id" = approved)) THEN
      RETURN NULL;
    END IF;
  END IF;
  PERFORM "document_search_pages_fill"(NEW."id", approved);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A finished reading: the document's text is new, so an activity whose approved document it is gets its pages again.
CREATE OR REPLACE FUNCTION "document_extractions_search_sync"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "document_search_pages_fill"(a."id", d."id")
  FROM "course_documents" d
  JOIN "activities" a ON a."id" = d."activity_id"
  WHERE d."id" = NEW."document_id" AND a."type" = 'file' AND a."approved_config" ->> 'documentId' = NEW."document_id"::text;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "document_extractions_search_pages_insert" ON "document_extractions";
--> statement-breakpoint
CREATE TRIGGER "document_extractions_search_pages_insert"
  AFTER INSERT ON "document_extractions"
  FOR EACH ROW WHEN (NEW."segments" IS NOT NULL) EXECUTE FUNCTION "document_extractions_search_sync"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "document_extractions_search_pages_update" ON "document_extractions";
--> statement-breakpoint
CREATE TRIGGER "document_extractions_search_pages_update"
  AFTER UPDATE OF "segments" ON "document_extractions"
  FOR EACH ROW WHEN (NEW."segments" IS NOT NULL) EXECUTE FUNCTION "document_extractions_search_sync"();
