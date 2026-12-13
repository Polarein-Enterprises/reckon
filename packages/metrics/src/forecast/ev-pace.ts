/**
 * Earned-value pace forecast, Lipke's IEAC(t) (MATH_SPEC.md section 7.7).
 */
import { dayNum, isoDate } from "../calendar";
import { Project } from "../project";
import { Rational, int } from "../rational";
import type { EvPaceResult, ScheduleReport, Unavailable } from "../types";

/** D = PD x AT / ES working days from the baseline start; finish = date_of_index(start, ceil(D)). */
export function forecastEvPace(pr: Project, sched: ScheduleReport): EvPaceResult | Unavailable {
  if (!sched.available) return { available: false, reason: sched.reason };
  const es = Rational.from(sched.es_days);
  const at = sched.actual_days;
  const pd = sched.planned_duration_days;
  if (at <= 0 || es.le(0)) return { available: false, reason: "no_earned_schedule_yet" };
  const dur = Rational.of(pd).mul(at).div(es);
  const kExact = dur.ceil();
  if (kExact - BigInt(at) > BigInt(pr.settings.mc.horizon)) {
    // Beyond the forecast horizon (7.7): no finish index, days or date.
    return {
      available: true,
      forecast_duration_days: dur.toString(),
      finish_index: null,
      days: null,
      date: null,
      pace_display: sched.spi_t_display,
    };
  }
  const k = int(kExact);
  const start = dayNum(sched.baseline_start);
  return {
    available: true,
    forecast_duration_days: dur.toString(),
    finish_index: k,
    days: Math.max(k - at, 0),
    date: isoDate(pr.cal.dateOfIndex(start, k)),
    pace_display: sched.spi_t_display,
  };
}
