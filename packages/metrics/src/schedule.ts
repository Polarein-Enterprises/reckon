/**
 * Earned value, classic SPI, earned schedule and SPI(t) (MATH_SPEC.md sections 4.2-4.3).
 */
import { isoDate } from "./calendar";
import { planCurve, type PlanCurve } from "./planned";
import { Project } from "./project";
import { Rational, daysText, fmt2, frac, percentDisplay, roundHalfEven } from "./rational";
import type { ScheduleReport } from "./types";

/**
 * ES = AT clamped into the interval {t : PV(t) = EV} (Lipke's formula gives its upper end); ES = PD once EV >= BAC;
 * ES = 0 when PV(0) > EV.
 */
export function earnedSchedule(pc: PlanCurve, ev: Rational, at: number): Rational {
  if (ev.ge(pc.bac)) return Rational.of(pc.pd);
  if (pc.pv(0).gt(ev)) return Rational.ZERO;
  let c = -1;
  for (let k = 0; k <= pc.pd; k++) if (pc.pv(k).le(ev)) c = k;
  const hi = ev // Lipke: C + (EV - PV(C)) / (PV(C+1) - PV(C))
    .sub(pc.pv(c))
    .div(pc.pv(c + 1).sub(pc.pv(c)))
    .add(c);
  let k0 = -1;
  for (let k = 0; k <= pc.pd; k++) {
    if (pc.pv(k).ge(ev)) {
      k0 = k;
      break;
    }
  }
  const lo =
    k0 === 0 || pc.pv(k0).eq(ev)
      ? Rational.of(k0)
      : ev
          .sub(pc.pv(k0 - 1))
          .div(pc.pv(k0).sub(pc.pv(k0 - 1)))
          .add(k0 - 1);
  const atR = Rational.of(at);
  const clampedLow = atR.lt(lo) ? lo : atR;
  return clampedLow.gt(hi) ? hi : clampedLow;
}

/** Earned value: frozen baseline points x current credit (partial subtask credit counts). */
export function earnedValue(pr: Project, pc: PlanCurve): Rational {
  let ev = Rational.ZERO;
  for (const part of pc.parts) {
    const t = pr.byId.get(part.taskId);
    if (!t) continue;
    const c = pr.credit(t);
    if (!c.isZero()) ev = ev.add(c.mul(part.pointsC));
  }
  return ev;
}

/** Actual time: index(start, as_of), frozen at the last completion once every work item is done. */
export function actualTime(pr: Project, pc: PlanCurve): number {
  const start = pc.start as number;
  const last = pr.lastCompletion();
  const atDate = pr.allDone() && last !== null ? last : pr.asOf;
  return Math.max(pr.cal.index(start, atDate), 0);
}

export function computeSchedule(pr: Project, pc: PlanCurve = planCurve(pr)): ScheduleReport {
  if (!pc.ok || pc.reason !== null) return { available: false, reason: pc.reason ?? "no_baseline" };
  const cal = pr.cal;
  const start = pc.start as number;
  const at = actualTime(pr, pc);
  const ev = earnedValue(pr, pc);
  const pvAt = pc.pv(at);
  const planned = pvAt.div(pc.bac);
  const es = earnedSchedule(pc, ev, at);
  const spi = pvAt.gt(0) ? ev.div(pvAt) : null;
  const spiT = at > 0 ? es.div(at) : null;
  const ahead = at > 0 ? es.sub(at) : null;
  const aheadRounded = ahead === null ? null : roundHalfEven(ahead);
  return {
    available: true,
    baseline_start: isoDate(start),
    bac_c: pc.bac,
    planned_duration_days: pc.pd,
    planned_finish: pc.pd > 0 ? isoDate(cal.dateOfIndex(start, pc.pd)) : isoDate(start),
    actual_days: at,
    pv_c: pvAt.toString(),
    ev_c: ev.toString(),
    planned_progress: planned.toString(),
    planned_progress_display: percentDisplay(planned),
    spi: frac(spi),
    spi_display: spi === null ? null : fmt2(spi),
    es_days: es.toString(),
    spi_t: frac(spiT),
    spi_t_display: spiT === null ? null : fmt2(spiT),
    days_ahead: frac(ahead),
    days_ahead_display: aheadRounded,
    days_ahead_text: aheadRounded === null ? null : daysText(aheadRounded),
    descoped_baseline_items: pc.descopedIds.length,
    unplannable_baseline_items: pc.unplannableIds.length,
  };
}
