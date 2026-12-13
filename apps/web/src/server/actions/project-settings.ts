"use server";

import type { Result } from "../result";
import * as settings from "../services/project-settings";
import { runAction } from "./run";

/** Per-project overrides of health thresholds and the stale period. `null` restores the workspace value. */
export async function updateProjectSettings(input: unknown): Promise<Result<settings.ProjectSettingsDTO>> {
  return runAction(input, {
    schema: settings.updateProjectSettingsInput,
    handler: ({ tx, ctx, input }) => settings.updateProjectSettings(tx, ctx, input),
    // Thresholds change health, so the forecast job recomputes it.
    after: (_d, input) => ({ projectId: input.projectId, recompute: true }),
  });
}
