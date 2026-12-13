import { z } from "zod";
import { rateLimitHit, withWorkspace } from "@/db/rls";
import { can } from "@/server/auth/permissions";
import { crossSiteRefusal, jsonError, readTextCapped } from "@/server/api-response";
import { log } from "@/server/log";
import { planPrd, type PipelineEvent } from "@/server/prd/pipeline";
import { ServiceError } from "@/server/result";
import { getPrdDocument, prdDocFromText, savePrdDraft } from "@/server/services/prd-import";
import { getWorkspaceAccess } from "@/server/session";

/** Claude can take a few minutes on a long PRD. */
export const maxDuration = 300;

/** Each plan can cost up to AI_MAX_COST_USD_PER_IMPORT; this bounds the spend per person (review R2). */
const PRD_PLAN_LIMIT = { limit: 20, windowSeconds: 3600 } as const;
/** The body is `{ "mode": ... }`; anything near this size is not a plan request. */
const PLAN_BODY_LIMIT_BYTES = 16 * 1024;

const bodySchema = z.object({ mode: z.enum(["auto", "rules"]).default("auto") }).default({ mode: "auto" });

/** Lines the client reads, one JSON object per line (application/x-ndjson). */
export type PlanStreamLine = PipelineEvent | { type: "saved"; savedAt: string } | { type: "error"; message: string };

/**
 * POST /api/prd/{docId}/plan. Streams progress as NDJSON while the plan is generated (Claude when a
 * key is set, else the rule-based parser), verified and merged with the person's task list, then
 * saves the draft on the document so a refresh does not lose it. Body: `{ "mode": "auto" | "rules" }`.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/prd/[docId]/plan">): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const access = await getWorkspaceAccess();
  if (!access) return jsonError(401, "Sign in to plan a PRD.");
  // Checked before any planning: the draft save checks it too, but only after the AI has been paid for.
  if (!can(access.role, "project.create")) return jsonError(403, "Your role does not allow you to create projects.");
  const { docId } = await ctx.params;
  if (!z.uuid().safeParse(docId).success) return jsonError(404, "PRD was not found.");

  let raw: unknown = undefined;
  const text = await readTextCapped(request, PLAN_BODY_LIMIT_BYTES);
  if (text === null) return jsonError(413, "The request body is too large.");
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      return jsonError(400, "The body must be JSON.");
    }
  }
  const body = bodySchema.safeParse(raw);
  if (!body.success) return jsonError(400, "mode must be \"auto\" or \"rules\".");

  const scope = { workspaceId: access.workspaceId, userId: access.userId };
  let doc;
  try {
    doc = await withWorkspace(scope, (tx) => getPrdDocument(tx, access, docId), { readOnly: true });
  } catch (err) {
    if (err instanceof ServiceError) return jsonError(err.code === "not_found" ? 404 : 400, err.message);
    throw err;
  }
  if (doc.projectId) return jsonError(409, "This PRD has already been turned into a project.");
  let allowed = true;
  try {
    allowed = await rateLimitHit(`prdplan:${access.userId}`, PRD_PLAN_LIMIT.limit, PRD_PLAN_LIMIT.windowSeconds);
  } catch (err) {
    log.warn("rate limiter unavailable, plan allowed", { err });
  }
  if (!allowed) {
    return Response.json(
      { error: "You have planned a lot of PRDs in the last hour. Wait a while, then try again." },
      { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": String(PRD_PLAN_LIMIT.windowSeconds) } },
    );
  }

  const encoder = new TextEncoder();
  const signal = request.signal;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: PlanStreamLine) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        } catch {
          // The client went away; keep going so the draft is still saved.
        }
      };
      try {
        const prd = prdDocFromText(doc.text);
        for await (const ev of planPrd(
          prd,
          {
            title: doc.context.projectName ?? doc.title,
            startDate: doc.context.startDate,
            targetDate: doc.context.targetDate,
            team: doc.context.team,
            userTasks: doc.context.userTasks,
          },
          { mode: body.data.mode, signal },
        )) {
          if (ev.type === "draft") {
            send({ type: "stage", stage: "saving", message: "Saving the draft." });
            const { savedAt } = await withWorkspace(scope, (tx) => savePrdDraft(tx, access, docId, ev.draft));
            send(ev);
            send({ type: "saved", savedAt });
          } else send(ev);
        }
      } catch (err) {
        log.error("prd plan failed", { workspaceId: access.workspaceId, docId, err });
        send({ type: "error", message: err instanceof ServiceError ? err.message : "Planning failed on our side. Try again." });
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      // Ask proxies not to buffer the stream.
      "X-Accel-Buffering": "no",
    },
  });
}
