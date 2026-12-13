import { EmptyState } from "@/components/ui/EmptyState";
import { IconAtRisk, IconBlocked, IconCalendar, IconClock, IconInfo, IconOffTrack, IconStale, type IconProps } from "@/components/ui/icons";
import type { Risk, RiskKind, RiskSeverity } from "@/server/services/risks";
import type { ComponentType } from "react";
import { humanizeDates } from "./format";

const KIND_ICON: Record<RiskKind, ComponentType<IconProps>> = {
  overdue: IconClock,
  blocked_chain: IconBlocked,
  scope_growth: IconAtRisk,
  throughput_drop: IconAtRisk,
  stale: IconStale,
  unestimated: IconInfo,
  forecast_past_target: IconCalendar,
};

const SEVERITY: Record<RiskSeverity, { word: string; ink: string; Icon: ComponentType<IconProps> }> = {
  high: { word: "High", ink: "var(--health-off-track-ink)", Icon: IconOffTrack },
  medium: { word: "Medium", ink: "var(--health-at-risk-ink)", Icon: IconAtRisk },
  low: { word: "Low", ink: "var(--ink-2)", Icon: IconInfo },
};

/**
 * Risks and signals from `getRisks` (B4), most severe first: an icon, the one-line explanation and
 * the tasks behind it. "Nothing looks risky" only when the list is truly empty.
 */
export function RisksSection({ risks, titles, onShowTask }: { risks: Risk[]; titles: ReadonlyMap<string, string>; onShowTask?: (taskId: string) => void }) {
  if (risks.length === 0) {
    return <EmptyState compact title="No risks" />;
  }
  return (
    <ul className="flex flex-col border-t border-line" data-testid="risks-list">
      {risks.map((r, i) => {
        const KindIcon = KIND_ICON[r.kind];
        const sev = SEVERITY[r.severity];
        const tasks = r.taskIds.map((id) => ({ id, title: titles.get(id) })).filter((t): t is { id: string; title: string } => !!t.title);
        return (
          <li key={`${r.kind}-${i}`} className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 gap-y-1 border-b border-line py-4 min-[768px]:grid-cols-[20px_minmax(0,1fr)_88px]">
            <KindIcon size={18} className="mt-0.5 text-ink-2" aria-hidden />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-base font-medium text-ink">{humanizeDates(r.title)}</p>
              <p className="max-w-prose text-sm text-ink-2">{humanizeDates(r.explanation)}</p>
              {tasks.length ? (
                <ul className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-sm" aria-label="Tasks behind this">
                  {tasks.slice(0, 6).map((t) => (
                    <li key={t.id}>
                      {onShowTask ? (
                        <button type="button" onClick={() => onShowTask(t.id)} className="text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink">
                          {t.title}
                        </button>
                      ) : (
                        <span className="text-ink">{t.title}</span>
                      )}
                    </li>
                  ))}
                  {tasks.length > 6 ? <li className="text-ink-3">and {tasks.length - 6} more</li> : null}
                </ul>
              ) : null}
            </div>
            <span className="col-start-2 inline-flex items-center gap-1.5 text-sm font-medium min-[768px]:col-start-3 min-[768px]:justify-end" style={{ color: sev.ink }}>
              <sev.Icon size={14} strokeWidth={1.6} />
              {sev.word}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
