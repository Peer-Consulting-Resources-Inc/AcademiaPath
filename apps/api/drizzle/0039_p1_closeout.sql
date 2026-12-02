-- AP-P1-CLOSE: indexes on three foreign-key columns that were scanned without one, and the shared counters of the
-- sign-in and activation rate limits (keys are SHA-256 digests: no email or IP address is stored). Additive only, and
-- every statement can run again safely (IF NOT EXISTS). Plain CREATE INDEX briefly blocks writes to each table while
-- it builds (the migrator runs in one transaction, so CONCURRENTLY is not available); the tables are small.
CREATE TABLE IF NOT EXISTS "auth_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"hits" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_rate_limits_key_format_check" CHECK ("auth_rate_limits"."key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "auth_rate_limits_hits_check" CHECK ("auth_rate_limits"."hits" >= 1)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_rate_limits_expires_at_idx" ON "auth_rate_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "resource_folders_course_id_idx" ON "resource_folders" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grades_submission_id_idx" ON "grades" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_course_id_idx" ON "notifications" USING btree ("course_id");
