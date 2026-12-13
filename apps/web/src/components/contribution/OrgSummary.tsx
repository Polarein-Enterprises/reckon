import { HowCalculated } from "@/components/ui/Popover";
import { formatDay, sentenceCase } from "@/components/projects/format";
import { Stat } from "@/components/ui/Stat";
import { withWorkspace } from "@/db/rls";
import { getMyOrgStanding, getOrgBoard } from "@/server/actions/contribution";
import { isPhase2Active } from "@/server/services/workspace";
import { requireWorkspace } from "@/server/session";
import { OutputExplain, ScoreExplain } from "./explain";
import { NOT_RANKED } from "./format";

/**
 * Dashboard stat tiles for Slice 13 (UI1: tiles, not a sentence). Founders: people ranked this month and
 * the median of their scores (both from `board.summary`), linking to the organisation board when Phase 2
 * is on. Members: their own score, rank and output. Server component; renders nothing for guests or when
 * the read fails, so the dashboard never waits on an error. Rendered inside the dashboard's StatRow.
 */
export async function OrgSummary({ offTrack }: { offTrack: number }) {
  const access = await requireWorkspace();
  if (access.role === "guest") return null;
  if (access.role === "founder") {
    const [r, phase2] = await Promise.all([
      getOrgBoard({}),
      withWorkspace(access, (tx) => isPhase2Active(tx, access.workspaceId), {
        readOnly: true,
      }).catch(() => false),
    ]);
    if (!r.ok) return null;
    const b = r.data;
    const explain = (
      <HowCalculated
        triggerLabel="How are these counted?"
        title="Organisation summary"
        formula="People ranked: those with at least 5 counted tasks and 10 available days this month; the board shows once 5 people qualify. Median score: the middle of their board scores (two middles are averaged, half to even). Off track: active projects whose 85% forecast is more than 10% of the schedule past the target."
        steps={[
          { label: "People with enough data", value: b.eligible },
          { label: "Ranked", value: b.summary.ranked },
          { label: "Projects off track", value: offTrack },
        ]}
        method="Reckon method, MATH_SPEC §26.4, §9 and §17"
        asOf={formatDay(b.asOf)}
      />
    );
    return (
      <>
        <Stat
          testId="org-summary"
          label="People ranked"
          explain={explain}
          value={b.visible ? b.summary.ranked : <span className="text-ink-3">–</span>}
          sub={phase2 ? (b.visible ? "Leaderboard" : `${b.eligible} of 5 needed`) : b.visible ? undefined : `${b.eligible} of 5 needed`}
          subHref={phase2 ? "/leaderboard" : undefined}
        />
        <Stat label="Median score" value={b.summary.medianScore ?? <span className="text-ink-3">–</span>} />
      </>
    );
  }
  const r = await getMyOrgStanding({});
  if (!r.ok || !r.data.row) return null;
  const s = r.data.row;
  const ranked = s.rank !== null && s.scoreDisplay !== null;
  return (
    <>
      <Stat
        testId="my-standing-line"
        label="My score"
        explain={<ScoreExplain row={s} />}
        value={ranked ? s.scoreDisplay : <span className="text-ink-3">–</span>}
        sub={
          ranked && s.interval.available ? (
            <span className="forecast">
              likely {s.interval.lo_display}–{s.interval.hi_display}
            </span>
          ) : !ranked ? (
            s.reason ? sentenceCase(NOT_RANKED[s.reason]) : "Not ranked yet"
          ) : undefined
        }
      />
      <Stat
        label="Rank"
        value={ranked ? `${s.rank} of ${r.data.eligible}` : <span className="text-ink-3">–</span>}
        sub="My score"
        subHref="/score"
      />
      <Stat label="Units a day" explain={<OutputExplain row={s} />} value={s.outputDisplay ?? "–"} />
    </>
  );
}
