"use client";

import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/Button";
import { acceptInvitationForm } from "./actions";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" size="lg" disabled={pending} aria-busy={pending}>
      {pending ? "Accepting" : "Accept invitation"}
    </Button>
  );
}

export function AcceptInviteForm({ token }: { token: string }) {
  return (
    <form action={acceptInvitationForm}>
      <input type="hidden" name="token" value={token} />
      <Submit />
    </form>
  );
}
