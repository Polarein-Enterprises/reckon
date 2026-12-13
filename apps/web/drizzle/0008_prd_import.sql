-- A2 PRD import: upload metadata, server-side review draft, and section offsets/ids/roles.
ALTER TABLE "prd_documents" ADD COLUMN "mime_type" text;--> statement-breakpoint
ALTER TABLE "prd_documents" ADD COLUMN "byte_size" integer;--> statement-breakpoint
ALTER TABLE "prd_documents" ADD COLUMN "context" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_documents" ADD COLUMN "proposal_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "stable_id" text;--> statement-breakpoint
-- Hand-edited: rows written before this migration get a placeholder id so NOT NULL holds.
UPDATE "prd_sections" SET "stable_id" = 'legacy_' || "id"::text WHERE "stable_id" IS NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ALTER COLUMN "stable_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "path" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "kind" text DEFAULT 'atx' NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "role" text DEFAULT 'work' NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "start_offset" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "body_start" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "own_end" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD COLUMN "end_offset" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prd_sections" ADD CONSTRAINT "prd_sections_doc_stable_key" UNIQUE("prd_document_id","stable_id");