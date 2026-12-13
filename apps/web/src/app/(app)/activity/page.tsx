import type { Metadata } from "next";
import { PageHeader } from "@/components/app/PageHeader";
import { Empty } from "@/components/app/Empty";

export const metadata: Metadata = { title: "Activity" };

export default function ActivityPage() {
  return (
    <>
      <PageHeader title="Activity" />
      <Empty title="No activity yet" />
    </>
  );
}
