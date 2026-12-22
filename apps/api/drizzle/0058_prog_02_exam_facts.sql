-- AP-PROG-02: exam facts of a certification course without an approved mock exam (questions, minutes, pass mark, answers
-- per question), set by its course team. Additive only: one new empty table; nothing is backfilled or changed. Every
-- statement can run again safely.
CREATE TABLE IF NOT EXISTS "course_exam_facts" (
	"course_id" uuid PRIMARY KEY NOT NULL,
	"question_count" integer NOT NULL,
	"time_limit_minutes" integer NOT NULL,
	"pass_percent" integer NOT NULL,
	"answers_per_question" integer NOT NULL,
	"updated_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_exam_facts_question_count_check" CHECK ("course_exam_facts"."question_count" BETWEEN 1 AND 500),
	CONSTRAINT "course_exam_facts_time_limit_check" CHECK ("course_exam_facts"."time_limit_minutes" BETWEEN 1 AND 600),
	CONSTRAINT "course_exam_facts_pass_percent_check" CHECK ("course_exam_facts"."pass_percent" BETWEEN 1 AND 100),
	CONSTRAINT "course_exam_facts_answers_check" CHECK ("course_exam_facts"."answers_per_question" BETWEEN 2 AND 10)
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_exam_facts" ADD CONSTRAINT "course_exam_facts_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "course_exam_facts" ADD CONSTRAINT "course_exam_facts_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
