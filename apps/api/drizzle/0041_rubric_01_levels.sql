-- AP-RUBRIC-01: rubric performance levels and per-criterion comments. Criterion scores gain the chosen level (nullable)
-- and the grader's comment (nullable, 1 to 2,000 characters), and the rubric trigger (0009) now also checks levels
-- against the submission's rubric snapshot: on a criterion with levels, the level must be one of that criterion's levels
-- and the points exactly its points; on a criterion without levels, there is no level. Existing rows have no levels and
-- stay valid. Additive only, and every statement can run again safely (IF NOT EXISTS / duplicate_object / OR REPLACE).
ALTER TABLE "assignment_criterion_scores" ADD COLUMN IF NOT EXISTS "level_id" uuid;--> statement-breakpoint
ALTER TABLE "assignment_criterion_scores" ADD COLUMN IF NOT EXISTS "comment" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "assignment_criterion_scores" ADD CONSTRAINT "assignment_criterion_scores_comment_check" CHECK ("assignment_criterion_scores"."comment" IS NULL OR char_length("assignment_criterion_scores"."comment") BETWEEN 1 AND 2000);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "assignment_criterion_scores_check_rubric"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  criterion jsonb;
  chosen jsonb;
BEGIN
  SELECT c INTO criterion
  FROM "assignment_submissions" s, jsonb_array_elements(s.rubric) AS c
  WHERE s.id = NEW.submission_id AND c ->> 'id' = NEW.criterion_id::text;
  IF criterion IS NULL THEN
    RAISE EXCEPTION 'criterion % is not part of the submission rubric', NEW.criterion_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.max_points <> (criterion ->> 'maxPoints')::integer THEN
    RAISE EXCEPTION 'criterion maximum does not match the submission rubric' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(criterion -> 'levels') = 'array' AND jsonb_array_length(criterion -> 'levels') > 0 THEN
    IF NEW.level_id IS NULL THEN
      RAISE EXCEPTION 'criterion % is graded by level', NEW.criterion_id USING ERRCODE = 'check_violation';
    END IF;
    SELECT l INTO chosen FROM jsonb_array_elements(criterion -> 'levels') AS l WHERE l ->> 'id' = NEW.level_id::text;
    IF chosen IS NULL THEN
      RAISE EXCEPTION 'level % is not a level of criterion %', NEW.level_id, NEW.criterion_id USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.points <> (chosen ->> 'points')::integer THEN
      RAISE EXCEPTION 'points must equal the points of the chosen level' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.level_id IS NOT NULL THEN
    RAISE EXCEPTION 'criterion % has no levels', NEW.criterion_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
