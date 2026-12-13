import { describe, expect, it } from "vitest";
import { encodeMentions, insertMention, mentionQuery, splitMentions } from "./mentions";
import { baselineMove, listWords, normaliseUrl } from "../tasks/tracker";

const ana = { id: "11111111-1111-4111-8111-111111111111", displayName: "Ana" };
const anaLima = { id: "22222222-2222-4222-8222-222222222222", displayName: "Ana Lima" };

describe("mentions", () => {
  it("finds the query before the caret", () => {
    expect(mentionQuery("Hi @an", 6)).toEqual({ query: "an", start: 3 });
    expect(mentionQuery("@", 1)).toEqual({ query: "", start: 0 });
    expect(mentionQuery("mail a@b", 8)).toBeNull();
    expect(mentionQuery("@Ana Li", 7)).toEqual({ query: "Ana Li", start: 0 });
    expect(mentionQuery("@ana\ndone", 9)).toBeNull();
  });

  it("inserts a mention in place of the query", () => {
    expect(insertMention("Hi @an please", 6, "Ana Lima")).toEqual({ text: "Hi @Ana Lima  please", caret: 13 });
  });

  it("encodes picked people still in the text, longest name first", () => {
    const r = encodeMentions("@Ana Lima and @Ana, see this", [ana, anaLima, { id: "x", displayName: "Gone" }]);
    expect(r.body).toBe(`@[Ana Lima](person:${anaLima.id}) and @[Ana](person:${ana.id}), see this`);
    expect(r.mentionIds.sort()).toEqual([ana.id, anaLima.id].sort());
  });

  it("round-trips through splitMentions", () => {
    const { body } = encodeMentions("Ask @Ana now", [ana]);
    expect(splitMentions(body)).toEqual([{ text: "Ask " }, { mention: "Ana", personId: ana.id }, { text: " now" }]);
  });
});

describe("tracker helpers", () => {
  it("flags a move of a set planned date, not a first setting", () => {
    expect(baselineMove({ startDate: null, dueDate: null }, { startDate: "2026-12-01", dueDate: "2026-12-10" })).toBe(false);
    expect(baselineMove({ startDate: null, dueDate: "2026-12-10" }, { startDate: "2026-12-01", dueDate: "2026-12-10" })).toBe(false);
    expect(baselineMove({ startDate: null, dueDate: "2026-12-10" }, { startDate: null, dueDate: "2026-12-12" })).toBe(true);
    expect(baselineMove({ startDate: "2026-12-01", dueDate: null }, { startDate: null, dueDate: null })).toBe(true);
  });

  it("joins words and normalises URLs", () => {
    expect(listWords(["a", "b", "c"])).toBe("a, b and c");
    expect(listWords(["a"])).toBe("a");
    expect(normaliseUrl(" example.com/x ")).toBe("https://example.com/x");
    expect(normaliseUrl("http://a.b")).toBe("http://a.b");
    expect(normaliseUrl("  ")).toBeNull();
  });
});
