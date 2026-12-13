import "server-only";
import { notFound } from "next/navigation";
import { ServiceError } from "./result";

export type Guarded<T> = { ok: true; data: T } | { ok: false; reason: "forbidden" };

/**
 * Runs a page's data load and turns the service's expected failures into the route's own screens instead of an
 * error page: "not found" (feature off, unknown id) goes through `notFound()`; "forbidden" (role) comes back as
 * `{ ok: false }` and the page renders `<ForbiddenScreen />`. Stable APIs only: no `forbidden()` (it needs the
 * experimental `authInterrupts` flag). Anything that is not a ServiceError, Next's own control-flow errors
 * included, is rethrown unchanged.
 */
export async function guardPage<T>(load: () => Promise<T>): Promise<Guarded<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (err) {
    if (err instanceof ServiceError) {
      if (err.code === "not_found") notFound();
      if (err.code === "forbidden") return { ok: false, reason: "forbidden" };
    }
    throw err;
  }
}
