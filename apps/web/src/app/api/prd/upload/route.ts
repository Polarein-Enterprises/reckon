import { withWorkspace } from "@/db/rls";
import { crossSiteRefusal, jsonError } from "@/server/api-response";
import { log } from "@/server/log";
import { extractText, PrdExtractError } from "@/server/prd/extract";
import { parseTeam, parseUserTasks } from "@/server/prd/extras";
import { parsePrdUploadForm, PRD_UPLOAD_LIMIT_BYTES, readLimitedForm, UploadRejected } from "@/server/prd/upload";
import { ServiceError } from "@/server/result";
import { storePrdUpload } from "@/server/services/prd-import";
import { getWorkspaceAccess } from "@/server/session";

/**
 * POST /api/prd/upload (multipart/form-data). A route handler rather than a Server Action because
 * files can be up to 10 MB (actions are capped at 1 MB). Fields: `file` (PDF, DOCX, Markdown or text)
 * or `text` (pasted), and optional `title`, `startDate`, `targetDate`, `team`, `taskList`, `tasksCsv`.
 * Answers 401 without a session, 413 over the size limit, 415 for other file types, 400 for bad fields.
 */
export async function POST(request: Request): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const access = await getWorkspaceAccess();
  if (!access) return jsonError(401, "Sign in to upload a PRD.");

  let form: FormData;
  try {
    form = await readLimitedForm(request, PRD_UPLOAD_LIMIT_BYTES);
  } catch (err) {
    if (err instanceof UploadRejected) return jsonError(err.status, err.message);
    return jsonError(400, "Send the PRD as multipart/form-data.");
  }

  let parsed: Awaited<ReturnType<typeof parsePrdUploadForm>>;
  try {
    parsed = await parsePrdUploadForm(form);
  } catch (err) {
    if (err instanceof UploadRejected) return jsonError(err.status, err.message);
    throw err;
  }

  let extracted;
  try {
    extracted = await extractText({ data: parsed.data, filename: parsed.fileName ?? undefined, mimeType: parsed.mimeType ?? undefined });
  } catch (err) {
    if (err instanceof PrdExtractError) return jsonError(err.code === "unsupported_format" ? 415 : 422, err.message);
    log.error("prd extract failed", { workspaceId: access.workspaceId, err });
    return jsonError(422, "Could not read this document.");
  }

  const { tasks: userTasks, warnings: taskWarnings } = parseUserTasks(parsed.fields.taskList ?? null, parsed.tasksCsv);
  const title = parsed.fields.title ?? parsed.fileName?.replace(/\.[a-z0-9]+$/i, "") ?? firstHeading(extracted.text) ?? "Pasted PRD";
  try {
    const result = await withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) =>
      storePrdUpload(tx, access, {
        title,
        fileName: parsed.fileName,
        mimeType: parsed.mimeType,
        sourceType: extracted.format,
        byteSize: parsed.byteSize,
        text: extracted.text,
        context: {
          projectName: parsed.fields.title ?? null,
          startDate: parsed.fields.startDate ?? null,
          targetDate: parsed.fields.targetDate ?? null,
          team: parseTeam(parsed.fields.team ?? null),
          userTasks,
          warnings: [...extracted.warnings, ...taskWarnings],
        },
      }),
    );
    return Response.json(result, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof ServiceError) return jsonError(err.code === "forbidden" ? 403 : 400, err.message);
    // PRD text is never logged.
    log.error("prd upload failed", { workspaceId: access.workspaceId, err });
    return jsonError(500, "The upload failed on our side. Nothing was saved. Try again.");
  }
}

function firstHeading(text: string): string | null {
  const m = /^\s*#{1,3}\s+(.+)$/m.exec(text);
  return m ? m[1].trim().slice(0, 200) : null;
}
