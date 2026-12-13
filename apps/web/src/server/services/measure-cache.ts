import "server-only";
import { METRICS_VERSION, SPEC_VERSION } from "@reckon/metrics";
import { canonicalJson, sha256 } from "./metrics-input";

/**
 * Cache for heavy, pure engine calls (MATH_SPEC 18.1 score interval, 19.3 milestone Monte Carlo). The key is built
 * exactly like the project metrics cache key (`inputHash`): sha256 of the canonical input plus the engine and spec
 * versions, so equal keys mean equal outputs and a spec bump invalidates everything.
 *
 * Two layers:
 * - project measures are stored in `project_forecasts.measures` under the project's own input hash (project-measures.ts);
 * - this module adds a bounded in-process layer for requests that cannot write (pages run read-only transactions) and
 *   for the score interval, which has no project row. Entries are keyed by the full input hash, so a hit is only
 *   possible with the identical input: nothing can be read that the caller could not compute itself.
 */

export function measureKey(kind: string, input: unknown): string {
  return sha256(canonicalJson({ engine: METRICS_VERSION, spec: SPEC_VERSION, kind, input }));
}

/** Least recently used map with a fixed capacity. */
export class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly capacity: number) {}

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

const memory = new Lru<unknown>(512);

/** `compute()` once per key; later calls with an equal input return the stored result. */
export function memoized<T>(kind: string, input: unknown, compute: () => T, key = measureKey(kind, input)): { value: T; key: string; hit: boolean } {
  const hit = memory.get(key);
  if (hit !== undefined) return { value: hit as T, key, hit: true };
  const value = compute();
  memory.set(key, value);
  return { value, key, hit: false };
}

/** Read or fill the in-process layer directly (project measures use their own key). */
export const memoryCache = {
  get: <T>(key: string) => memory.get(key) as T | undefined,
  set: <T>(key: string, value: T) => memory.set(key, value),
  /** Tests: start from an empty cache. */
  clear: () => memory.clear(),
};
