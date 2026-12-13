-- Hand-written. Owner decision "No explanatory copy and no needless options" (DECISIONS.md, 13 Dec): Reckon always
-- computes progress from difficulty-weighted effort, so every project moves to the default. Recompute runs in app code.
UPDATE "projects" SET "progress_method" = 'weighted_effort', "updated_at" = now() WHERE "progress_method" <> 'weighted_effort';
