/**
 * Reckon as a service on its own port. Another app sends it a task sheet and gets the report back, and its page loads
 * Reckon's drawing code from here, so no Reckon code lives in that app. It keeps nothing and calls nothing.
 *
 *   pnpm engine            http://127.0.0.1:3300
 *
 *   GET  /health           { ok, engine }
 *   POST /v1/report        a SheetInput as JSON -> the report. Server to server, never from a page
 *   GET  /ui.js  /ui.css   what a page loads to draw it
 *
 * RECKON_ENGINE_PORT, RECKON_ENGINE_HOST (default 127.0.0.1), RECKON_ENGINE_KEY (sent as "Authorization: Bearer ...";
 * required when the host is not this machine only).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { SPEC_VERSION } from "@reckon/metrics";
import { build } from "esbuild";
import { buildReport } from "../src/index";
import type { SheetInput } from "../src/types";

const MAX_BODY = 40_000_000;
const here = fileURLToPath(new URL(".", import.meta.url));

const sha = (s: string) => createHash("sha256").update(s).digest();

async function ui(): Promise<{ js: string; css: string }> {
  const out = await build({
    absWorkingDir: here,
    entryPoints: { ui: "./ui.tsx", styles: "../src/react/styles.css" },
    outdir: here,
    write: false,
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const text = (end: string) => out.outputFiles.find((f) => f.path.endsWith(end))?.text ?? "";
  return { js: text("ui.js"), css: text("styles.css") };
}

async function body(req: IncomingMessage): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const p of req) {
    size += (p as Buffer).length;
    if (size > MAX_BODY) return null;
    parts.push(p as Buffer);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** Enough to tell a sheet from something else; the engine itself copes with odd cells. */
const isSheet = (x: unknown): x is SheetInput => {
  const s = x as Partial<SheetInput> | null;
  return !!s && typeof s === "object" && typeof s.id === "string" && Array.isArray(s.columns) && Array.isArray(s.rows) && typeof s.now === "string" && typeof s.timeZone === "string" && !!s.viewer && typeof s.viewer === "object";
};

export async function engineServer({ key = "" }: { key?: string } = {}): Promise<Server> {
  const files = await ui();
  const json = (res: ServerResponse, status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(value));
  const file = (res: ServerResponse, type: string, text: string) => res.writeHead(200, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-cache", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" }).end(text);

  // ponytail: a report is worked out in this one process (10,000 rows take about a second); add worker threads if requests queue up.
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/health") return json(res, 200, { ok: true, engine: SPEC_VERSION });
    if (req.method === "GET" && path === "/ui.js") return file(res, "text/javascript", files.js);
    if (req.method === "GET" && path === "/ui.css") return file(res, "text/css", files.css);
    if (path !== "/v1/report") return json(res, 404, { error: "Not found." });
    if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
    if (key && !timingSafeEqual(sha(req.headers.authorization ?? ""), sha(`Bearer ${key}`))) return json(res, 401, { error: "The key is missing or wrong." });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "Send JSON." });
    const text = await body(req);
    if (text === null) return json(res, 413, { error: "The sheet is too large." });
    let sheet: unknown;
    try {
      sheet = JSON.parse(text);
    } catch {
      return json(res, 400, { error: "The body is not JSON." });
    }
    if (!isSheet(sheet)) return json(res, 400, { error: "This is not a sheet: id, columns, rows, now, timeZone and viewer are needed." });
    return json(res, 200, buildReport(sheet));
  };
  return createServer((req, res) => {
    answer(req, res).catch((e: unknown) => {
      console.error("report failed:", e instanceof Error ? e.message : "unknown error"); // never the sheet
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: "The report could not be worked out." });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.RECKON_ENGINE_HOST || "127.0.0.1";
  const port = Number(process.env.RECKON_ENGINE_PORT || 3300);
  const key = process.env.RECKON_ENGINE_KEY ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(host) && key.length < 16) {
    console.error("Set RECKON_ENGINE_KEY (16 characters or more): this address can be reached from other machines.");
    process.exit(1);
  }
  const server = await engineServer({ key });
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${port} is taken. Set RECKON_ENGINE_PORT to a free one.` : e.message);
    process.exit(1);
  });
  server.listen(port, host, () => console.log(`Reckon engine ${SPEC_VERSION} at http://${host}:${port}`));
}
