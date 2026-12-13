import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { HowCalculated } from "@/components/ui/Popover";
import { Table, Td, Th, THead, Tr, TRowHead } from "@/components/ui/Table";
import type { ContributorDTO } from "@/server/services/project-view";
import { formatStamp } from "./format";

/** "24.0" → "24", "12.5" stays. Display only; the exact value is in the DTO. */
const pts = (s: string) => s.replace(/\.0$/, "");

/**
 * Open work and load (MATH_SPEC §17), in the shared table system. Load is open work at the person's
 * own recent pace in this project, in working days, never compared across projects; the full
 * sentence is the cell's tooltip. Phones stack each row (`table-stack`).
 */
export function ContributorsSection({ contributors, asOf }: { contributors: ContributorDTO[]; asOf: string }) {
  if (contributors.length === 0) return <EmptyState compact title="No one is assigned yet" />;
  const W = contributors[0]?.load.windowDays ?? 30;
  return (
    <Table stack data-testid="contributors-table">
      <caption className="sr-only">Contributors</caption>
      <THead>
        <tr>
          <Th>Person</Th>
          <Th numeric>Open</Th>
          <Th numeric>Done</Th>
          <Th numeric>Overdue</Th>
          <Th numeric>Points delivered</Th>
          <Th numeric>Open points</Th>
          <Th numeric>
            <span className="inline-flex items-center gap-0.5">
              Load, days
              <HowCalculated
                triggerLabel="How is load worked out?"
                title="Load"
                formula={`Open points assigned to the person, divided by the points they finished per working day in this project over the last ${W} working days. Shared tasks are split equally.`}
                method="Whole working days, rounded half to even. Never compared across projects"
                asOf={asOf}
              />
            </span>
          </Th>
          <Th>Last activity</Th>
        </tr>
      </THead>
      <tbody>
        {contributors.map((c) => (
          <Tr key={c.personId}>
            <TRowHead>
              <span className="flex items-center gap-2">
                <Avatar name={c.displayName} size="sm" />
                <span className="truncate">{c.displayName}</span>
                {c.isUser ? null : <span className="text-xs font-normal text-ink-3">No account</span>}
              </span>
            </TRowHead>
            <Td numeric data-label="Open">{c.assigned}</Td>
            <Td numeric data-label="Done">{c.done}</Td>
            <Td numeric data-label="Overdue" className={c.overdue > 0 ? "text-off-track-ink!" : "text-ink-3!"}>
              {c.overdue}
            </Td>
            <Td numeric data-label="Points delivered">{pts(c.pointsDelivered)}</Td>
            <Td numeric data-label="Open points">{pts(c.openPoints)}</Td>
            <Td numeric data-label="Load, days" title={c.load.text}>
              {c.load.display ?? <span className="text-ink-3">–</span>}
            </Td>
            <Td data-label="Last activity" className="whitespace-nowrap">
              {c.lastActivity ? formatStamp(c.lastActivity) : "–"}
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}
