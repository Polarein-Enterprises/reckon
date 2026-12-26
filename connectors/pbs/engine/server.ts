import "server-only";
import type { ReckonReport, SheetInput } from "../contract";

/** Reckon runs as its own service on its own port. PBS holds none of its code: it sends the sheet and gets the report. */
export type ReckonEngine = { buildReport(input: SheetInput): ReckonReport | Promise<ReckonReport> };

const url = process.env.RECKON_ENGINE_URL?.replace(/\/$/, "");
const key = process.env.RECKON_ENGINE_KEY;

/** null while RECKON_ENGINE_URL is not set: the module is off. */
export const reckonEngine: ReckonEngine | null = url
  ? {
      async buildReport(input) {
        const r = await fetch(`${url}/v1/report`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify(input),
          cache: "no-store",
          signal: AbortSignal.timeout(30_000),
        });
        if (!r.ok) throw new Error(`Reckon answered ${r.status}`);
        return (await r.json()) as ReckonReport;
      },
    }
  : null;
