"use client";

import { useFormStatus } from "react-dom";
import { submitSharePassword } from "@/app/s/[token]/actions";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" size="lg" disabled={pending} aria-busy={pending}>
      {pending ? "Checking" : "View project"}
    </Button>
  );
}

const ERRORS = {
  wrong: "That password didn’t match. Check it and try again.",
  rate: "Too many attempts. Wait a minute and try again.",
} as const;

/** One field. The password is checked on the server; a right answer sets a cookie for this link only. */
export function SharePasswordForm({ token, error }: { token: string; error?: keyof typeof ERRORS }) {
  return (
    <form action={submitSharePassword} className="flex max-w-sm flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-xl font-semibold text-ink">This project needs a password</h1>
        <p className="text-base text-ink-2">The person who shared it with you set one. It was sent separately from the link.</p>
      </div>
      <input type="hidden" name="token" value={token} />
      <Field label="Password" error={error ? ERRORS[error] : undefined}>
        {(p) => <Input {...p} name="password" type="password" autoComplete="off" required autoFocus />}
      </Field>
      <div>
        <Submit />
      </div>
    </form>
  );
}
