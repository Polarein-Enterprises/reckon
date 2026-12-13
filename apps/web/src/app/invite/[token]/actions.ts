"use server";

import { redirect } from "next/navigation";
import { acceptInvitation } from "@/server/actions/sharing";

/** Accepts the invitation, then reloads the page with the outcome (the token is in the path). */
export async function acceptInvitationForm(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const res = await acceptInvitation({ token });
  if (res.ok) redirect(res.data.projectId ? `/projects/${res.data.projectId}` : "/projects");
  redirect(`/invite/${encodeURIComponent(token)}?e=${res.error.code}`);
}
