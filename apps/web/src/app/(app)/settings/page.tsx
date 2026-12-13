import type { Metadata } from "next";
import { PageHeader } from "@/components/app/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { WorkspaceSettings } from "@/components/team/WorkspaceSettings";
import { withWorkspace } from "@/db/rls";
import { getWorkspaceSettingsView } from "@/server/services/workspace";
import { requireWorkspace } from "@/server/session";
import { Suspense } from "react";
import { asc, isNull } from "drizzle-orm";
import { projects } from "@/db/schema";
import { listPeople } from "@/server/services/people";
import { GithubSettings } from "./GithubSettings";
import { SettingsNav } from "./SettingsNav";
import { SettingsPanels } from "./SettingsPanels";

export const metadata: Metadata = { title: "Settings" };

async function WorkspacePanels() {
  const access = await requireWorkspace();
  const view = await withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) => getWorkspaceSettingsView(tx, access), { readOnly: true });
  if (!view.canEdit) return null;
  return <WorkspaceSettings view={view} />;
}

async function GithubPanel() {
  const access = await requireWorkspace();
  if (access.role === "guest") return null;
  const ctx = { workspaceId: access.workspaceId, userId: access.userId };
  const { list, folks } = await withWorkspace(
    ctx,
    async (tx) => ({
      list: await tx.select({ id: projects.id, name: projects.name }).from(projects).where(isNull(projects.archivedAt)).orderBy(asc(projects.name)),
      folks: await listPeople(tx, access),
    }),
    { readOnly: true },
  );
  return <GithubSettings projects={list} people={folks} isAdmin={access.role === "founder" || access.role === "admin"} />;
}

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid grid-cols-1 gap-10 min-[900px]:grid-cols-[180px_minmax(0,1fr)]">
        <SettingsNav />
        <div id="settings-content" className="flex max-w-3xl min-w-0 flex-col gap-6">
          <SettingsPanels />
          <div className="border-t border-line pt-6">
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              <GithubPanel />
            </Suspense>
          </div>
          <Suspense fallback={<Skeleton className="h-40 w-full" />}>
            <WorkspacePanels />
          </Suspense>
        </div>
      </div>
    </>
  );
}
