-- AP-STUDY-03: flashcards, practice tests and the mock exam (all ungraded). study_pack_card_states holds each reader's
-- Leitner state per flashcard (box 1-5, when it is due, how often it was missed); study_pack_attempts holds practice
-- test and mock exam attempts (questions fixed at the start against the pack revision, answers, deadline in exam mode,
-- score once finished), at most one unfinished per reader, activity and test or mode. Rows go with their activity (or
-- pack revision); accounts are deactivated, never deleted. Additive only, and every statement can run again safely.
CREATE TABLE IF NOT EXISTS "study_pack_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mode" text NOT NULL,
	"test_id" text,
	"module_id" text,
	"question_ids" jsonb NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"time_limit_minutes" integer,
	"pass_percent" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"timed_out" boolean DEFAULT false NOT NULL,
	"total" integer NOT NULL,
	"correct_count" integer,
	"percent" integer,
	"passed" boolean,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_pack_attempts_kind_check" CHECK ("study_pack_attempts"."kind" IN ('practice', 'mock')),
	CONSTRAINT "study_pack_attempts_mode_check" CHECK ("study_pack_attempts"."mode" IN ('exam', 'practice')),
	CONSTRAINT "study_pack_attempts_test_check" CHECK (("study_pack_attempts"."kind" = 'practice') = ("study_pack_attempts"."test_id" IS NOT NULL) AND ("study_pack_attempts"."kind" = 'mock' OR "study_pack_attempts"."mode" = 'practice')),
	CONSTRAINT "study_pack_attempts_deadline_check" CHECK (("study_pack_attempts"."deadline_at" IS NOT NULL) = ("study_pack_attempts"."kind" = 'mock' AND "study_pack_attempts"."mode" = 'exam')),
	CONSTRAINT "study_pack_attempts_total_check" CHECK ("study_pack_attempts"."total" BETWEEN 1 AND 200 AND jsonb_typeof("study_pack_attempts"."question_ids") = 'array' AND jsonb_array_length("study_pack_attempts"."question_ids") = "study_pack_attempts"."total"),
	CONSTRAINT "study_pack_attempts_answers_check" CHECK (jsonb_typeof("study_pack_attempts"."answers") = 'object'),
	CONSTRAINT "study_pack_attempts_result_check" CHECK (("study_pack_attempts"."finished_at" IS NULL) = ("study_pack_attempts"."percent" IS NULL) AND ("study_pack_attempts"."percent" IS NULL) = ("study_pack_attempts"."correct_count" IS NULL) AND ("study_pack_attempts"."percent" IS NULL OR "study_pack_attempts"."percent" BETWEEN 0 AND 100))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "study_pack_card_states" (
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"card_id" text NOT NULL,
	"box" integer NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"wrong_count" integer DEFAULT 0 NOT NULL,
	"last_result" text NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_pack_card_states_pkey" PRIMARY KEY("user_id","activity_id","card_id"),
	CONSTRAINT "study_pack_card_states_box_check" CHECK ("study_pack_card_states"."box" BETWEEN 1 AND 5),
	CONSTRAINT "study_pack_card_states_wrong_count_check" CHECK ("study_pack_card_states"."wrong_count" >= 0),
	CONSTRAINT "study_pack_card_states_last_result_check" CHECK ("study_pack_card_states"."last_result" IN ('known', 'unknown')),
	CONSTRAINT "study_pack_card_states_card_check" CHECK (char_length("study_pack_card_states"."card_id") BETWEEN 1 AND 40)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_attempts" ADD CONSTRAINT "study_pack_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_attempts" ADD CONSTRAINT "study_pack_attempts_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_attempts" ADD CONSTRAINT "study_pack_attempts_pack_id_study_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."study_packs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_card_states" ADD CONSTRAINT "study_pack_card_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "study_pack_card_states" ADD CONSTRAINT "study_pack_card_states_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_attempts_user_activity_idx" ON "study_pack_attempts" USING btree ("user_id","activity_id","kind");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_attempts_activity_id_idx" ON "study_pack_attempts" USING btree ("activity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_attempts_pack_id_idx" ON "study_pack_attempts" USING btree ("pack_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "study_pack_attempts_one_open_idx" ON "study_pack_attempts" USING btree ("user_id","activity_id","kind","mode",coalesce("test_id", '')) WHERE "study_pack_attempts"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "study_pack_card_states_activity_id_idx" ON "study_pack_card_states" USING btree ("activity_id");
