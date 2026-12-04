-- AP-RUBRIC-02: reusable rubric templates. A course template belongs to one course (course_id set; removed with the
-- course); a shared template has no course (course_id null), enforced by rubric_templates_scope_check. `criteria` has
-- the shape of an assignment rubric and is validated by the API with the assignment rubric rules. Additive only, and
-- every statement can run again safely (IF NOT EXISTS / duplicate_object).
DO $$ BEGIN
	CREATE TYPE "public"."rubric_template_scope" AS ENUM('course', 'shared');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rubric_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" "rubric_template_scope" NOT NULL,
	"course_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"criteria" jsonb NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rubric_templates_scope_check" CHECK (("rubric_templates"."scope" = 'course') = ("rubric_templates"."course_id" IS NOT NULL)),
	CONSTRAINT "rubric_templates_title_check" CHECK (char_length("rubric_templates"."title") BETWEEN 1 AND 200),
	CONSTRAINT "rubric_templates_description_check" CHECK ("rubric_templates"."description" IS NULL OR char_length("rubric_templates"."description") BETWEEN 1 AND 1000),
	CONSTRAINT "rubric_templates_criteria_check" CHECK (CASE WHEN jsonb_typeof("rubric_templates"."criteria") = 'array' THEN jsonb_array_length("rubric_templates"."criteria") BETWEEN 1 AND 20 ELSE false END)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "rubric_templates" ADD CONSTRAINT "rubric_templates_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "rubric_templates" ADD CONSTRAINT "rubric_templates_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rubric_templates_course_id_idx" ON "rubric_templates" USING btree ("course_id");
