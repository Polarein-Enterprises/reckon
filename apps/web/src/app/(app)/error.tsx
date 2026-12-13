"use client";

import { ErrorPanel } from "@/components/app/ErrorPanel";

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} />;
}
