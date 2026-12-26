import { describe, expect, it } from "vitest";
import type { ProjectHeaderDTO } from "@/server/services/project-view";
import { healthExplain } from "./explain";

const header = (prediction: "ml" | "classic", days: [number | null, number | null, number | null]) =>
  ({
    done: false,
    prediction,
    health: { idleWorkingDays: 1, lastActivity: "2026-12-10" },
    explain: { health: { sentence: "s", spi_t_display: "0.90", p50_overrun_days: days[0], p70_overrun_days: days[1], p85_overrun_days: days[2], thresholds: { p85_overrun_at_risk: "1/10", spi_on_track: "0.95", spi_at_risk: "0.85", stale_days: 5 } } },
  }) as never as ProjectHeaderDTO;
const words = (h: ProjectHeaderDTO) => JSON.stringify(healthExplain(h, "11 Dec"));

describe("how the health level is explained", () => {
  it("follows the prediction setting, also when there is no date", () => {
    expect(words(header("ml", [2, 9, 40]))).toContain("7 chances in 10");
    const none = words(header("ml", [null, null, null]));
    expect(none).toContain("There is no finish date to compare");
    expect(none).not.toContain("85% forecast");
    expect(words(header("classic", [null, null, 3]))).toContain("85% forecast");
  });
});
