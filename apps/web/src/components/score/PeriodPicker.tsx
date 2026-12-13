"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";

export interface PeriodOption {
  value: string;
  label: string;
}

/** Month picker with a custom range. Navigates by search params so a period is a link. */
export function PeriodPicker({
  options,
  month,
  start,
  end,
  basePath = "/score",
}: {
  /** The page the period links go to, e.g. "/team/scores/<personId>". */
  basePath?: string;
  options: PeriodOption[];
  /** Selected month key, or null for a custom range. */
  month: string | null;
  start: string;
  end: string;
}) {
  const router = useRouter();
  const [custom, setCustom] = useState(month === null);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end);
  const invalid = !from || !to || from > to;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select
        aria-label="Period"
        value={custom ? "custom" : (month ?? "custom")}
        onValueChange={(v) => {
          if (v === "custom") {
            setCustom(true);
            return;
          }
          setCustom(false);
          router.push(`${basePath}?month=${v}`);
        }}
        options={[...options, { value: "custom", label: "Custom range" }]}
        className="min-w-44"
      />
      {custom ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) router.push(`${basePath}?start=${from}&end=${to}`);
          }}
        >
          <Input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto" />
          <span className="text-ink-3" aria-hidden>
            to
          </span>
          <Input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className="w-auto" />
          <Button type="submit" variant="secondary" disabled={invalid}>
            Show
          </Button>
        </form>
      ) : null}
    </div>
  );
}
