-- AP-AUDIT-01: indexes for the administrators' audit log viewer. EXPLAIN on 100,000 rows showed a sequential scan for
-- an action filter (now (action, created_at, id)) and for the course filter on the course id a row recorded (now a
-- partial expression index on after.courseId, else before.courseId). Indexes only: no row of the append-only
-- audit_log is rewritten. Safe to run again (IF NOT EXISTS).
CREATE INDEX IF NOT EXISTS "audit_log_action_created_at_idx" ON "audit_log" USING btree ("action","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_course_idx" ON "audit_log" USING btree (COALESCE(("metadata" -> 'after' ->> 'courseId'), ("metadata" -> 'before' ->> 'courseId'))) WHERE COALESCE(("audit_log"."metadata" -> 'after' ->> 'courseId'), ("audit_log"."metadata" -> 'before' ->> 'courseId')) IS NOT NULL;