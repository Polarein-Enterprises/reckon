"use client";

import { useState } from "react";
import { Button, DialogClose } from "@/components/ui";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { changeMemberRole, removeMember } from "@/server/actions/workspace";
import type { MemberDTO } from "@/server/services/workspace";
import { ROLES, type Role } from "@/server/auth/permissions";

const ROLE_LABEL: Record<Role, string> = {
  founder: "Founder",
  admin: "Admin",
  team_lead: "Team lead",
  member: "Member",
  viewer: "Viewer",
  guest: "Guest",
};

/** Role per person with an optimistic update; removal asks first. The server refuses to drop the last founder. */
export function Members({ initial, viewerRole }: { initial: MemberDTO[]; viewerRole: Role }) {
  const toast = useToast();
  const [list, setList] = useState(initial);
  const [removing, setRemoving] = useState<MemberDTO | null>(null);
  // An admin cannot hand out or take away the founder role; the server enforces it, the list just does not offer it.
  const options = ROLES.filter((r) => viewerRole === "founder" || r !== "founder").map((r) => ({ value: r, label: ROLE_LABEL[r] }));

  async function setRole(m: MemberDTO, role: Role) {
    const before = list;
    setList(list.map((x) => (x.userId === m.userId ? { ...x, role } : x)));
    const r = await changeMemberRole({ userId: m.userId, role });
    if (!r.ok) {
      setList(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${m.name || m.email} is now ${ROLE_LABEL[role].toLowerCase()}` });
  }

  async function remove(m: MemberDTO) {
    setRemoving(null);
    const before = list;
    setList(list.filter((x) => x.userId !== m.userId));
    const r = await removeMember({ userId: m.userId });
    if (!r.ok) {
      setList(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${m.name || m.email} was removed from the workspace` });
  }

  return (
    <>
      <ul className="flex flex-col" aria-label="Members">
        {list.map((m) => {
          const locked = m.role === "founder" && viewerRole !== "founder";
          return (
            <li key={m.userId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-3">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-base text-ink">
                  {m.name || m.email}
                  {m.isYou ? <span className="text-ink-3"> (you)</span> : null}
                </span>
                <span className="truncate text-sm text-ink-3">{m.email}</span>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  aria-label={`Role for ${m.name || m.email}`}
                  value={m.role}
                  disabled={locked}
                  onValueChange={(v) => void setRole(m, v as Role)}
                  options={options.some((o) => o.value === m.role) ? options : [...options, { value: m.role, label: ROLE_LABEL[m.role] }]}
                  size="sm"
                  className="w-36"
                />
                <Button variant="ghost" size="sm" disabled={locked} onClick={() => setRemoving(m)} aria-label={`Remove ${m.name || m.email}`}>
                  Remove
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name ?? removing?.email ?? "this person"}?`}
        description="They lose access to this workspace. Their tasks, scores and history stay."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary">Keep them</Button>
            </DialogClose>
            <Button variant="danger" onClick={() => removing && void remove(removing)}>
              Remove
            </Button>
          </>
        }
      />
    </>
  );
}
