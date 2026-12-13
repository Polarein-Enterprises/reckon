-- Frozen score entries are append-only: a recomputation writes a new version, never overwrites.
ALTER TABLE "score_entries" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "score_entries" DROP CONSTRAINT "score_entries_period_person_project_key";--> statement-breakpoint
ALTER TABLE "score_entries" ADD CONSTRAINT "score_entries_period_person_project_version_key" UNIQUE NULLS NOT DISTINCT("score_period_id","person_id","project_id","version");
