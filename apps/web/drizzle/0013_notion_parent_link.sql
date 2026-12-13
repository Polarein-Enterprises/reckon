-- NPAR: remember which Notion page a synced row names as its parent, so a parent imported after
-- its child is still linked when it arrives (src/server/notion/sync.ts, linkParents).
ALTER TABLE "sync_mappings" ADD COLUMN "external_parent_id" text;
