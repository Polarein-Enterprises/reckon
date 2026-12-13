"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/Select";

export interface MonthOption {
  value: string;
  label: string;
}

/** Month picker that navigates to `${basePath}?month=…`, so a month is a link. */
export function MonthSelect({ basePath, value, options, label = "Month" }: { basePath: string; value: string; options: MonthOption[]; label?: string }) {
  const router = useRouter();
  const opts = options.some((o) => o.value === value) ? options : [...options, { value, label: value }];
  return <Select aria-label={label} value={value} onValueChange={(v) => router.push(`${basePath}?month=${v}`)} options={opts} className="min-w-44" />;
}
