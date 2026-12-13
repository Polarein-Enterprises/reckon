"use server";

import type { Result } from "../result";
import * as csv from "../services/csv";
import { csvCommitInput, csvInput } from "../services/schemas";
import { runAction } from "./run";

/** Parses and checks a CSV against the project without changing anything. */
export async function previewTaskCsv(input: unknown): Promise<Result<csv.CsvPreview>> {
  return runAction(input, {
    schema: csvInput,
    handler: ({ tx, ctx, input }) => csv.previewTaskCsv(tx, ctx, input),
  });
}

/** Imports the CSV. The file is parsed again on the server; `onError: "abort"` imports nothing if any row is bad. */
export async function importTaskCsv(input: unknown): Promise<Result<csv.CsvCommitResult>> {
  return runAction(input, {
    schema: csvCommitInput,
    handler: ({ tx, ctx, input }) => csv.commitTaskCsv(tx, ctx, input),
    after: (_d, input) => ({ projectId: input.projectId, recompute: true }),
  });
}
