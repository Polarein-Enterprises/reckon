import postgres from "postgres";
import { beforeAll } from "vitest";

// Runs before every integration test file. rate_limits has no workspace_id, so the cascade in
// global-setup misses it between files; shared buckets (one per route when the client address is
// unknown, Better Auth's per-path counters) would otherwise carry hits from one file into the next.
beforeAll(async () => {
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    await owner`truncate table rate_limits`;
  } finally {
    await owner.end({ timeout: 5 });
  }
});
