import { Chip } from "@/components/ui/Chip";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * "Demo data" flag for the top bar. Show it whenever the workspace holds seeded demo projects so
 * made-up numbers are never mistaken for real ones. Pass it to `AppFrame` as `demoBadge`.
 */
export function DemoBadge() {
  return (
    <Tooltip content="Projects, tasks and scores in this workspace are made-up examples.">
      <span tabIndex={0} className="inline-flex">
        <Chip tone="outline">Demo data</Chip>
      </span>
    </Tooltip>
  );
}
