-- AP-TUTOR-02: the guided tutor searches whole approved documents. document_search_pages holds the pages (slides,
-- paragraphs) of the document each file activity's APPROVED version points at, with a generated, accent-folded
-- 'simple' text-search vector and a GIN index. A trigger on activities.approved_config keeps it in step: approving a
-- version replaces the activity's rows; working copies, drafts, returned and replaced versions are never indexed.
-- Rows go with their activity or document (ON DELETE CASCADE). Existing approved documents are backfilled below.
-- Additive only (no existing row changes), and every statement can run again safely.
CREATE TABLE IF NOT EXISTS "document_search_pages" (
	"activity_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"segment_index" integer NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"text" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, lower(translate(text, 'áàäâéèëêíìïîóòöôúùüûñçÁÀÄÂÉÈËÊÍÌÏÎÓÒÖÔÚÙÜÛÑÇ', 'aaaaeeeeiiiioooouuuuncaaaaeeeeiiiioooouuuunc')))) STORED NOT NULL,
	CONSTRAINT "document_search_pages_pkey" PRIMARY KEY("activity_id","segment_index"),
	CONSTRAINT "document_search_pages_kind_check" CHECK ("document_search_pages"."kind" IN ('page', 'slide', 'paragraph'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_search_pages" ADD CONSTRAINT "document_search_pages_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_search_pages" ADD CONSTRAINT "document_search_pages_document_id_course_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."course_documents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_search_pages_document_id_idx" ON "document_search_pages" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_search_pages_search_idx" ON "document_search_pages" USING gin ("search");
--> statement-breakpoint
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
  DELETE FROM "document_search_pages" WHERE "activity_id" = NEW."id";
  IF approved IS NOT NULL THEN
    -- Only the activity's own document, and only pages with text.
    INSERT INTO "document_search_pages" ("activity_id", "document_id", "segment_index", "kind", "label", "text")
    SELECT NEW."id", d."id", coalesce((s.value ->> 'index')::int, (s.ordinality - 1)::int), s.value ->> 'kind', coalesce(s.value ->> 'label', ''), btrim(s.value ->> 'text')
    FROM "course_documents" d
    CROSS JOIN LATERAL jsonb_array_elements(d."segments") WITH ORDINALITY AS s(value, ordinality)
    WHERE d."id" = approved AND d."activity_id" = NEW."id" AND btrim(coalesce(s.value ->> 'text', '')) <> ''
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "activities_document_search_pages" ON "activities";
--> statement-breakpoint
CREATE TRIGGER "activities_document_search_pages"
  AFTER INSERT OR UPDATE OF "approved_config" ON "activities"
  FOR EACH ROW EXECUTE FUNCTION "document_search_pages_sync"();
--> statement-breakpoint
-- Backfill: the approved document of every file activity (its own document only; pages with text only).
INSERT INTO "document_search_pages" ("activity_id", "document_id", "segment_index", "kind", "label", "text")
SELECT a."id", d."id", coalesce((s.value ->> 'index')::int, (s.ordinality - 1)::int), s.value ->> 'kind', coalesce(s.value ->> 'label', ''), btrim(s.value ->> 'text')
FROM "activities" a
JOIN "course_documents" d ON d."activity_id" = a."id" AND d."id"::text = a."approved_config" ->> 'documentId'
CROSS JOIN LATERAL jsonb_array_elements(d."segments") WITH ORDINALITY AS s(value, ordinality)
WHERE a."type" = 'file' AND btrim(coalesce(s.value ->> 'text', '')) <> ''
ON CONFLICT DO NOTHING;
