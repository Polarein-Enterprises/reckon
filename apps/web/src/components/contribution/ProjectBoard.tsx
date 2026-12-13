"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { SectionHead } from "@/components/ui/Stat";
import { monthLabel } from "@/components/score/format";
import { BoardTable } from "./BoardTable";
import { addMonths } from "./format";
import { useProjectBoard } from "./useContribution";

/**
 * Project board (MATH_SPEC 26.5), founders and the project's leads: the organisation board's numbers for the people
 * with a counted task on this project, ranked among them. Default period: this month.
 */
export function ProjectBoard({ projectId, projectName, thisMonth }: { projectId: string; projectName: string; thisMonth: string }) {
  const [month, setMonth] = useState(thisMonth);
  const b = useProjectBoard(projectId, month === thisMonth ? null : month, true);
  const options = Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(thisMonth, -i);
    return { value: m, label: i === 0 ? `${monthLabel(m)} so far` : monthLabel(m) };
  });
  return (
    <div className="flex flex-col gap-2" data-testid="project-board">
      <SectionHead title="Leaderboard" actions={<Select aria-label="Period" size="sm" value={month} onValueChange={setMonth} options={options} className="w-auto! min-w-44" />} />
      {b.data && b.data.projectId === projectId ? (
        <BoardTable board={b.data} caption={`Project board for ${projectName}`} />
      ) : b.error ? (
        <EmptyState
          tone="error"
          title="Couldn’t load the project board"
          action={
            <Button variant="secondary" onClick={b.reload}>
              Try again
            </Button>
          }
        >
          {b.error}
        </EmptyState>
      ) : (
        <div aria-busy="true" role="status" aria-label="Loading the project board" className="flex flex-col gap-3">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
    </div>
  );
}
