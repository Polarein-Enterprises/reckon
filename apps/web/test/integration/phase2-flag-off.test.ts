import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as A from "../../src/server/services/assignments";
import { getLeaderboardView } from "../../src/server/services/leaderboard-view";
import { getTeamScores } from "../../src/server/services/team-scores";
import * as W from "../../src/server/services/workspace";
import { closeDb } from "./helpers";
import { newFixture } from "./svc-helpers";

// FEATURE_PHASE2 is not set in this file: the server flag is off, whatever the workspace setting says.
afterAll(closeDb);

async function code<T>(p: Promise<T>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : `throw:${String(e)}`;
  }
}

describe("FEATURE_PHASE2 off", () => {
  it("is not found everywhere, even with the workspace setting stored as on", async () => {
    expect(process.env.FEATURE_PHASE2).toBeUndefined();
    const f = await newFixture("ph2-flagoff");
    await f.run((tx) => tx.update(s.workspaces).set({ settings: { phase2Enabled: true } }).where(eq(s.workspaces.id, f.workspaceId)));
    expect(await f.run((tx) => W.isPhase2Active(tx, f.workspaceId))).toBe(false);
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx)))).toBe("not_found");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx)))).toBe("not_found");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx)))).toBe("not_found");
    const view = await f.run((tx, ctx) => W.getWorkspaceSettingsView(tx, ctx));
    expect(view).toMatchObject({ phase2Available: false, phase2Active: false, canTogglePhase2: false });
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { phase2Enabled: false })))).toBe("forbidden");
  });
});
