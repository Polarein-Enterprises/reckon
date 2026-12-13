import { projectDownload } from "@/server/api-response";
import { exportProjectCsv } from "@/server/services/export";

// Reads the session, so it is dynamic (never prerendered or cached).
export function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return projectDownload(params, async (tx, ctx, id) => {
    const { filename, csv } = await exportProjectCsv(tx, ctx, id);
    return { filename, body: csv, type: "text/csv; charset=utf-8" };
  });
}
