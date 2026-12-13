import { describe, expect, it } from "vitest";
import { badgeText, dayGroup, describeNotification, shortAgo } from "./notification-text";

describe("notification text", () => {
  it("splits the three stored title shapes", () => {
    const t = describeNotification("Demo: Member tagged you on a blocker: Analytics access: read only");
    expect(t.actor).toBe("Demo: Member");
    expect(t.runs.map((r) => r.text).join("")).toBe("Demo: Member tagged you on a blocker: Analytics access: read only");
    expect(t.runs.filter((r) => r.strong).map((r) => r.text)).toEqual(["Demo: Member", "Analytics access: read only"]);

    const c = describeNotification("New request on RK-2 Audit pages: Need logins");
    expect(c.actor).toBeNull();
    expect(c.runs.filter((r) => r.strong).map((r) => r.text)).toEqual(["RK-2 Audit pages", "Need logins"]);

    expect(describeNotification("Ben Ito resolved: Need logins").actor).toBe("Ben Ito");
    expect(describeNotification("Something else")).toEqual({ actor: null, runs: [{ text: "Something else" }] });
  });

  it("formats time, day groups and the badge", () => {
    const now = new Date(2026, 11, 13, 10, 0).getTime();
    expect(shortAgo(new Date(now - 20_000).toISOString(), now)).toBe("now");
    expect(shortAgo(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5m");
    expect(shortAgo(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe("3h");
    expect(shortAgo(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe("2d");
    expect(dayGroup(new Date(2026, 11, 13, 0, 1).toISOString(), new Date(now))).toBe("Today");
    expect(dayGroup(new Date(2026, 11, 12, 23, 59).toISOString(), new Date(now))).toBe("Yesterday");
    expect(dayGroup(new Date(2026, 11, 11, 23, 59).toISOString(), new Date(now))).toBe("Earlier");
    expect([badgeText(1), badgeText(9), badgeText(10)]).toEqual(["1", "9", "9+"]);
  });
});
