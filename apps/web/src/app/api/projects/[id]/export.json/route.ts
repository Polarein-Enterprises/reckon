import { projectDownload } from "@/server/api-response";
import { exportProjectJson } from "@/server/services/export";

export function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return projectDownload(params, async (tx, ctx, id) => {
    const { filename, body } = await exportProjectJson(tx, ctx, id);
    return { filename, body: JSON.stringify(body, null, 2), type: "application/json; charset=utf-8" };
  });
}
