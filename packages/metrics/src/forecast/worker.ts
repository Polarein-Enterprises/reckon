/**
 * Web Worker entry for the engine (MATH_SPEC.md section 15: run 10,000 simulations in a Web Worker or on the server).
 *
 * Usage in the browser:
 *   const w = new Worker(new URL("@reckon/metrics/worker", import.meta.url), { type: "module" });
 *   w.postMessage({ id: 1, kind: "analyze", input });            // -> { id: 1, ok: true, result: ProjectMetrics }
 *   w.postMessage({ id: 2, kind: "simulate", params });          // -> { id: 2, ok: true, result: number[] }
 *
 * The module only installs a message handler when it runs inside a worker scope, so importing it elsewhere (tests,
 * server) is harmless. No DOM or Node APIs are used.
 */
import { handleWorkerRequest, type WorkerRequest } from "./worker-handler";

export type { WorkerRequest, WorkerResponse } from "./worker-handler";
export { handleWorkerRequest };

interface WorkerScopeLike {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", fn: (ev: { data: WorkerRequest }) => void): void;
  importScripts?: unknown;
}

/** Install the handler on a worker global scope. Returns false when not in a worker. */
export function installWorker(scope: unknown = globalThis): boolean {
  const s = scope as Partial<WorkerScopeLike> & { document?: unknown; WorkerGlobalScope?: unknown };
  const inWorker =
    typeof s.postMessage === "function" &&
    typeof s.addEventListener === "function" &&
    s.document === undefined &&
    (typeof s.importScripts === "function" || s.WorkerGlobalScope !== undefined);
  if (!inWorker) return false;
  const ws = s as WorkerScopeLike;
  ws.addEventListener("message", (ev) => ws.postMessage(handleWorkerRequest(ev.data)));
  return true;
}

installWorker();
