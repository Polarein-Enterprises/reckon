"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { adjustPersonScore } from "@/server/actions/assignments";

/** Manual adjustment: a change in points (-100 to 100, not zero) and a reason. The reason is shown to the person and audited. */
export function AdjustScoreForm({ personId, personName, month }: { personId: string; personName: string; month: string }) {
  const toast = useToast();
  const router = useRouter();
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit() {
    const n = Number(delta);
    const next: Record<string, string> = {};
    if (!delta.trim() || !Number.isFinite(n) || n === 0 || n < -100 || n > 100) next.delta = "Enter a change between -100 and 100, not zero.";
    if (!reason.trim()) next.reason = "Give a reason. It is shown to the person and kept in the audit log.";
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    const r = await adjustPersonScore({ personId, month, delta: n, reason });
    setBusy(false);
    if (!r.ok) {
      setErrors(r.error.fields ?? {});
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `Score for ${personName} adjusted by ${n > 0 ? "+" : "−"}${Math.abs(n)}` });
    setDelta("");
    setReason("");
    router.refresh();
  }

  return (
    <form
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      aria-label="Adjust score"
    >
      <Field label="Change in points" error={errors.delta} hint="Added to the calculated score, which stays between 0 and 100.">
        {(p) => <Input type="number" step="1" value={delta} onChange={(e) => setDelta(e.target.value)} className="w-32" {...p} />}
      </Field>
      <Field label="Reason" error={errors.reason}>
        {(p) => <Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} {...p} />}
      </Field>
      <div>
        <Button type="submit" variant="secondary" disabled={busy}>
          Add adjustment
        </Button>
      </div>
    </form>
  );
}
