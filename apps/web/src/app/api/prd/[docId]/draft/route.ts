import { z } from "zod";
import { withWorkspace } from "@/db/rls";
import { crossSiteRefusal, jsonError, readTextCapped } from "@/server/api-response";
import { reviewDraftSchema } from "@/server/prd/draft";
import { ServiceError } from "@/server/result";
import { savePrdDraft } from "@/server/services/prd-import";
import { getWorkspaceAccess } from "@/server/session";

/** A draft for a long PRD with hundreds of tasks stays well under this. */
const DRAFT_LIMIT_BYTES = 5 * 1024 * 1024;

const bodySchema = z.object({ draft: reviewDraftSchema });

/**
 * PUT /api/prd/{docId}/draft. Saves the review draft on the document so a refresh keeps the edits.
 * A route handler rather than a Server Action: autosave must not refresh the page under the person
 * typing (an action's cache invalidation re-renders the route), and drafts can pass the 1 MB action limit.
 * Body: `{ "draft": ReviewDraft }`. Answers `{ savedAt }`.
 */
export async function PUT(request: Request, ctx: RouteContext<"/api/prd/[docId]/draft">): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const access = await getWorkspaceAccess();
  if (!access) return jsonError(401, "Sign in to save the draft.");
  const { docId } = await ctx.params;
  if (!z.uuid().safeParse(docId).success) return jsonError(404, "PRD was not found.");

  const text = await readTextCapped(request, DRAFT_LIMIT_BYTES);
  if (text === null) return jsonError(413, "The draft is too large to save.");

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return jsonError(400, "The body must be JSON.");
  }
  const body = bodySchema.safeParse(raw);
  if (!body.success) return jsonError(400, "The draft is not valid.");

  try {
    const saved = await withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) =>
      savePrdDraft(tx, access, docId, body.data.draft),
    );
    return Response.json(saved);
  } catch (err) {
    if (err instanceof ServiceError) {
      const status = err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : err.code === "forbidden" ? 403 : 400;
      return jsonError(status, err.message);
    }
    throw err;
  }
}
