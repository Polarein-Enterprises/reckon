import { describe, expect, it } from "vitest";
import { canEditTask, canSetRework, draftTask, type PersonDTO, type TaskDTO } from "./model";

const me: PersonDTO = {
  id: "p-me",
  displayName: "Me",
  avatarUrl: null,
  userId: "u-me",
};
const other: PersonDTO = {
  id: "p-o",
  displayName: "Other",
  avatarUrl: null,
  userId: "u-o",
};
const task = (f: Partial<TaskDTO>) => draftTask("proj", { title: "T", ...f }, 1);
const member = { userId: "u-me", isLead: false };

describe("canEditTask (OWN1)", () => {
  it("leads edit everything", () => {
    expect(canEditTask(task({}), { ...member, isLead: true })).toBe(true);
  });
  it("members edit only what they created or are on", () => {
    expect(canEditTask(task({ createdByUserId: "u-me" }), member)).toBe(true);
    expect(canEditTask(task({ assignees: [me] }), member)).toBe(true);
    expect(canEditTask(task({ createdByUserId: "u-o", assignees: [other] }), member)).toBe(false);
    expect(canEditTask(task({}), { ...member, userId: null })).toBe(false);
  });
});

describe("canSetRework", () => {
  const people = [me, other];
  it("the reviewer who is not an assignee, or a lead", () => {
    expect(canSetRework(task({ reviewerPersonId: "p-me", assignees: [other] }), member, people)).toBe(true);
    expect(canSetRework(task({ reviewerPersonId: "p-me", assignees: [me] }), member, people)).toBe(false);
    expect(canSetRework(task({ reviewerPersonId: "p-o" }), member, people)).toBe(false);
    expect(canSetRework(task({ reviewerPersonId: "p-o", assignees: [me] }), { ...member, isLead: true }, people)).toBe(true);
  });
});
