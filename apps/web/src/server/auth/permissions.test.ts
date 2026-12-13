import { describe, expect, it } from "vitest";
import { can, PERMISSIONS, permissionsFor, ROLES, type Permission, type Role } from "./permissions";

const expected: Record<Role, Permission[]> = {
  founder: [...PERMISSIONS],
  admin: PERMISSIONS.filter((p) => p !== "score.viewOthers"),
  team_lead: ["project.create", "project.edit", "project.share", "task.edit", "checkin.create", "leaderboard.view"],
  member: ["project.create", "task.edit", "checkin.create", "leaderboard.view"],
  viewer: ["leaderboard.view"],
  guest: [],
};

describe("permission matrix", () => {
  for (const role of ROLES) {
    it(`${role} gets exactly its set`, () => {
      expect(permissionsFor(role).sort()).toEqual([...expected[role]].sort());
    });
  }

  it("only founder and admin can delete projects or change workspace settings", () => {
    for (const role of ROLES) {
      const high = role === "founder" || role === "admin";
      expect(can(role, "project.delete")).toBe(high);
      expect(can(role, "workspace.settings")).toBe(high);
    }
  });

  it("only founders see other people's scores", () => {
    for (const role of ROLES) expect(can(role, "score.viewOthers")).toBe(role === "founder");
  });

  it("no project override grants score.viewOthers", () => {
    for (const role of ROLES) {
      if (role === "founder") continue;
      for (const ctx of [{ projectRole: "editor" as const }, { projectRole: "viewer" as const }, { isOwner: true }]) {
        expect(can(role, "score.viewOthers", ctx)).toBe(false);
      }
    }
  });
});

describe("project_members overrides", () => {
  it("an editor grant lets a viewer or guest edit that project, but not delete or share it", () => {
    for (const role of ["viewer", "guest"] as const) {
      const ctx = { projectRole: "editor" as const };
      expect(can(role, "task.edit", ctx)).toBe(true);
      expect(can(role, "checkin.create", ctx)).toBe(true);
      expect(can(role, "project.edit", ctx)).toBe(true);
      expect(can(role, "project.delete", ctx)).toBe(false);
      expect(can(role, "project.share", ctx)).toBe(false);
      expect(can(role, "project.create", ctx)).toBe(false);
    }
  });

  it("a viewer override makes a member or team lead read-only on that project", () => {
    for (const role of ["member", "team_lead"] as const) {
      const ctx = { projectRole: "viewer" as const };
      expect(can(role, "task.edit", ctx)).toBe(false);
      expect(can(role, "project.edit", ctx)).toBe(false);
      expect(can(role, "checkin.create", ctx)).toBe(false);
    }
  });

  it("a viewer override never locks out founder or admin", () => {
    for (const role of ["founder", "admin"] as const) {
      expect(can(role, "task.edit", { projectRole: "viewer" })).toBe(true);
      expect(can(role, "project.delete", { projectRole: "viewer" })).toBe(true);
    }
  });

  it("the project owner can edit it even as a member, unless overridden to viewer", () => {
    expect(can("member", "project.edit", { isOwner: true })).toBe(true);
    expect(can("member", "project.edit", { isOwner: true, projectRole: "viewer" })).toBe(false);
    expect(can("member", "project.delete", { isOwner: true })).toBe(false);
    expect(can("viewer", "project.edit", { isOwner: true })).toBe(true);
  });
});
