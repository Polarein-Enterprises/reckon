/**
 * Message handler for the engine's Web Worker (see `worker.ts`). Pure: no globals touched.
 */
import { computeProjectMetrics } from "../analyze";
import type { ProjectInput } from "../types";
import { simulate, type SimulateParams } from "./montecarlo";

export type WorkerRequest =
  | { id: number | string; kind: "analyze"; input: ProjectInput }
  | { id: number | string; kind: "simulate"; params: SimulateParams };

export type WorkerResponse =
  | { id: number | string; ok: true; result: unknown }
  | { id: number | string; ok: false; error: string };

/** Pure request handler (what the worker runs for each message). */
export function handleWorkerRequest(req: WorkerRequest): WorkerResponse {
  try {
    if (req.kind === "analyze") return { id: req.id, ok: true, result: computeProjectMetrics(req.input) };
    if (req.kind === "simulate") return { id: req.id, ok: true, result: Array.from(simulate(req.params)) };
    return { id: (req as { id: number | string }).id, ok: false, error: "unknown request kind" };
  } catch (e) {
    return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
