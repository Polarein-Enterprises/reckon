import "server-only";
import { getWorkspaceAccess } from "./session";
import { ServiceError } from "./result";
import { log } from "./log";
import { z } from "zod";
import { withWorkspace, type Tx } from "../db/rls";
import type { Ctx } from "./services/types";
import { appUrl } from "./env";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } as const;

export function jsonError(status: number, message: string): Response {
  return Response.json({ error: message }, { status, headers: NO_STORE });
}

/**
 * Shared shape of the project export routes: session -> id check -> read-only RLS transaction ->
 * Response. These GET handlers read the session (request headers), so Next never prerenders them,
 * and the headers forbid caching because the body is private data.
 */
export async function projectDownload(
  params: Promise<{ id: string }>,
  build: (tx: Tx, ctx: Ctx, projectId: string) => Promise<{ filename: string; body: string; type: string }>,
): Promise<Response> {
  const access = await getWorkspaceAccess();
  if (!access) return jsonError(401, "Sign in to download this.");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return jsonError(404, "Project not found.");
  try {
    const out = await withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) => build(tx, access, id), { readOnly: true });
    return new Response(out.body, {
      headers: {
        ...NO_STORE,
        "Content-Type": out.type,
        "Content-Disposition": `attachment; filename="${out.filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`,
      },
    });
  } catch (err) {
    if (err instanceof ServiceError) return jsonError(err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : 400, err.message);
    log.error("export failed", { projectId: id, err });
    return jsonError(500, "The export failed. Try again.");
  }
}

/**
 * CSRF defence for route handlers that change data (ARCHITECTURE §8). Server Actions get Next's own
 * Origin check; route handlers do not. The session cookie is SameSite=Lax, which already stops
 * cross-site form posts, so this is the second layer: a request whose Origin (or Sec-Fetch-Site)
 * says it came from another site is refused. Requests without either header (non-browser clients)
 * are left to the cookie.
 */
export function crossSiteRefusal(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return jsonError(403, "This request came from another site.");
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  let own: string;
  try {
    own = new URL(appUrl()).origin;
  } catch {
    return jsonError(403, "This request came from another site.");
  }
  return origin === own ? null : jsonError(403, "This request came from another site.");
}

/**
 * Reads a request body as text, giving up (null) once it passes `max` bytes. Content-Length is
 * checked first, but a chunked request has none, so the stream itself is counted too.
 */
export async function readTextCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
