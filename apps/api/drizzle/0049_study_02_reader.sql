-- AP-STUDY-02: the study pack reader. study_pack_progress holds each reader's own progress in a document's study pack
-- (sections marked read, the section to resume at); study_pack_notes holds private notes, one per reader and section,
-- visible only to their author. Rows go with their activity (ON DELETE CASCADE); accounts are deactivated, never
-- deleted (ON DELETE RESTRICT). Additive only (no existing row changes), and every statement can run again safely.
CREATE TABLE IF NOT EXISTS "study_pack_notes" (
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"section_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_pack_notes_pkey" PRIMARY KEY("user_id","activity_id","section_id"),
	CONSTRAINT "study_pack_notes_section_check" CHECK (char_length("study_pack_notes"."section_id") BETWEEN 1 AND 40),
	CONSTRAINT "study_pack_notes_body_check" CHECK (char_length("study_pack_notes"."body") BETWEEN 1 AND 5000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "study_pack_progress" (
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"read_sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_section_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_pack_progress_pkey" PRIMARY KEY("user_id","activity_id"),
	CONSTRAINT "study_pack_progress_read_sections_check" CHECK (jsonb_typeof("study_pack_progress"."read_sections") = 'array' AND jsonb_array_length("study_pack_progress"."read_sections") <= 400),
	CONSTRAINT "study_pack_progress_last_section_check" CHECK ("study_pack_progress"."last_section_id" IS NULL OR char_length("study_pack_progress"."last_section_id") <= 40)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_notes" ADD CONSTRAINT "study_pack_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_notes" ADD CONSTRAINT "study_pack_notes_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_progress" ADD CONSTRAINT "study_pack_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_progress" ADD CONSTRAINT "study_pack_progress_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_notes_activity_id_idx" ON "study_pack_notes" USING btree ("activity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_progress_activity_id_idx" ON "study_pack_progress" USING btree ("activity_id");
