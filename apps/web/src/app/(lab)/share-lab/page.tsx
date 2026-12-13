import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { eq } from "drizzle-orm";
import { withWorkspace } from "@/db/rls";
import { projects } from "@/db/schema";
import { ShareDialog } from "@/components/share";
import { listPendingInvites, listProjectMembers, listShareLinks } from "@/server/services/sharing";
import { requireWorkspace } from "@/server/session";

export const metadata: Metadata = { title: "Share lab", robots: { index: false, follow: false } };

/** Dev-only: mounts the share dialog on the signed-in user's first project, until the project page does. */
export default function ShareLabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <main className="mx-auto max-w-2xl px-5 py-10">
      <Suspense fallback={<p className="text-ink-2">Loading</p>}>
        <Lab />
      </Suspense>
    </main>
  );
}

async function Lab() {
  const ctx = await requireWorkspace();
  const data = await withWorkspace({ workspaceId: ctx.workspaceId, userId: ctx.userId }, async (tx) => {
    const [p] = await tx.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.workspaceId, ctx.workspaceId)).limit(1);
    if (!p) return null;
    return {
      project: p,
      links: await listShareLinks(tx, ctx, p.id),
      members: await listProjectMembers(tx, ctx, p.id),
      invites: await listPendingInvites(tx, ctx, p.id),
    };
  }, { readOnly: true });
  if (!data) return <p className="text-base text-ink-2">No projects in this workspace.</p>;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-ink">{data.project.name}</h1>
      <div><ShareDialog projectId={data.project.id} projectName={data.project.name} links={data.links} members={data.members} invites={data.invites} /></div>
    </div>
  );
}
