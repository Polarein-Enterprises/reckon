/**
 * Runs once when the server starts. Validates the environment so a bad deployment fails at
 * boot with a readable list of problems, not on the first request. Skipped during
 * `next build` (the build has no runtime secrets).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { getEnv } = await import("./server/env");
  getEnv();
}
