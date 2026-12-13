import Link from "next/link";
import { IconAtRisk, IconRefresh } from "@/components/ui/icons";
import { getNotionBadge, type NotionBadgeData } from "@/server/dal-notion";
import { TimeAgo } from "./TimeAgo";

/**
 * "Notion · synced 4 min ago" for the project header, linking to the project's Notion settings.
 * Text and an icon, no fill or box. Renders nothing for projects that are not synced from Notion.
 *
 * Server Component that loads its own data; mount it under <Suspense fallback={null}>:
 *   <Suspense fallback={null}><NotionSyncBadge projectId={id} /></Suspense>
 */
export async function NotionSyncBadge({ projectId }: { projectId: string }) {
  const data = await getNotionBadge(projectId);
  return data ? <NotionSyncBadgeView projectId={projectId} data={data} /> : null;
}

/** The badge without the read, for callers that already have the data (and for the design lab). */
export function NotionSyncBadgeView({ projectId, data }: { projectId: string; data: NotionBadgeData }) {
  const failed = Boolean(data.lastError);
  return (
    <Link
      href={`/projects/${projectId}/notion`}
      data-testid="notion-sync-badge"
      className="inline-flex h-6 items-center gap-1.5 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {failed ? <IconAtRisk size={14} className="text-off-track-ink" aria-hidden /> : <IconRefresh size={14} className={data.running ? "animate-breathe" : undefined} aria-hidden />}
      <span className="font-medium text-ink">Notion</span>
      <span aria-hidden className="text-ink-3">
        ·
      </span>
      {failed ? (
        <span className="text-off-track-ink">sync failed</span>
      ) : data.running ? (
        <span>syncing</span>
      ) : data.lastSyncedAt ? (
        <span>
          synced <TimeAgo iso={data.lastSyncedAt} />
        </span>
      ) : (
        <span>not synced yet</span>
      )}
    </Link>
  );
}
