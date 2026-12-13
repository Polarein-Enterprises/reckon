import { projectDownload } from "@/server/api-response";
import { exportMilestonesIcs } from "@/server/services/export";

export function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return projectDownload(params, async (tx, ctx, id) => {
    const { filename, ics } = await exportMilestonesIcs(tx, ctx, id);
    return { filename, body: ics, type: "text/calendar; charset=utf-8" };
  });
}
