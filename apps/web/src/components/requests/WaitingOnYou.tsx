"use client";

import Link from "next/link";
import { startTransition, useEffect, useState } from "react";
import { TimeAgo } from "@/components/notion/TimeAgo";
import { cx } from "@/components/ui/cx";
import { SectionHead } from "@/components/ui/Stat";
import { notificationHref } from "@/components/app/NotificationBell";
import { listMyOpenRequests } from "@/server/actions/requests";
import type { TaskRequestDTO } from "@/server/services/dto";
import { KIND } from "./Requests";

/** Dashboard: open blockers and requests that tag the signed-in person. Renders nothing when there are none. */
export function WaitingOnYou({ projectName }: { projectName: (id: string) => string | null }) {
  const [items, setItems] = useState<TaskRequestDTO[] | null>(null);
  useEffect(() => {
    startTransition(async () => {
      const r = await listMyOpenRequests().catch(() => null);
      setItems(r?.ok ? r.data : []);
    });
  }, []);
  if (!items?.length) return null;
  return (
    <section aria-labelledby="waiting-on-you" className="enter mb-8 flex flex-col">
      <SectionHead id="waiting-on-you" title="Waiting on you" count={items.length} />
      <ul className="flex flex-col border-t border-line">
        {items.slice(0, 6).map((r) => {
          const K = KIND[r.kind];
          const blocker = r.kind === "blocker";
          return (
            <li key={r.id} className="border-b border-line">
              <Link
                href={notificationHref({ projectId: r.projectId, taskId: r.taskId, requestId: r.id }) ?? "/projects"}
                className="press group grid h-10 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 text-sm transition-shadow [--press-scale:0.995] hover:shadow-[inset_2px_0_0_var(--line-strong)] min-[768px]:grid-cols-[16px_88px_minmax(0,1fr)_minmax(0,14rem)_auto]"
              >
                <span className={cx("flex", blocker ? "text-off-track-ink" : "text-ink-2")}>
                  <K.icon size={15} />
                </span>
                <span className={cx("hidden min-[768px]:block", blocker ? "font-medium text-off-track-ink" : "text-ink-2")}>{K.label}</span>
                <span className="truncate text-ink decoration-line-input underline-offset-4 group-hover:underline" title={r.title}>
                  {r.title}
                </span>
                <span className="num hidden truncate text-ink-3 min-[768px]:block">
                  {projectName(r.projectId) ?? "Project"}
                  {r.taskKey ? ` ${r.taskKey}` : ""}
                </span>
                <span className="num text-xs whitespace-nowrap text-ink-3">
                  {r.createdByName || "Someone"}, <TimeAgo iso={r.createdAt} />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {items.length > 6 ? <p className="num pt-2 text-xs text-ink-3">{items.length - 6} more in notifications</p> : null}
    </section>
  );
}
