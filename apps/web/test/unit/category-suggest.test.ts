import { describe, expect, it } from "vitest";
import { categoryKey, defaultCategoryName, suggestCategory } from "../../src/server/services/category-defaults";

describe("suggestCategory (PRD planner, MATH_SPEC 21)", () => {
  it("reads the kind of work from the words, in a fixed order, defaulting to build", () => {
    expect(suggestCategory("Fix the crash on login")).toBe("fix");
    expect(suggestCategory("Investigate payment providers")).toBe("research");
    expect(suggestCategory("Wireframes for the onboarding flow")).toBe("design");
    expect(suggestCategory("Write the help centre documentation")).toBe("write");
    expect(suggestCategory("QA the checkout")).toBe("review");
    expect(suggestCategory("Deploy to the EU region")).toBe("operate");
    expect(suggestCategory("Customer support macros for refunds")).toBe("support");
    expect(suggestCategory("Approvers can see a list of payments")).toBe("build");
  });

  it("maps keys to the default names and compares names loosely", () => {
    expect(defaultCategoryName("build")).toBe("Build");
    expect(defaultCategoryName("Sales")).toBe("Sales");
    expect(categoryKey("  Sales   Calls ")).toBe("sales calls");
  });
});

describe("AI planner schema (MATH_SPEC 21)", () => {
  const base = {
    key: "t1",
    title: "Payment list",
    description: "List payments.",
    acceptance_criteria: [],
    size: "M",
    points: 3,
    confidence: 0.9,
    depends_on: [],
    suggested_start: null,
    suggested_due: null,
    source_section_id: "s1",
    source_quote: "Approvers must see a list of payments.",
  };

  it("takes a default category key, or none, and refuses anything else", async () => {
    const { AiTaskSchema } = await import("../../src/server/prd/plan-schema");
    expect(AiTaskSchema.parse({ ...base, category: "fix" }).category).toBe("fix");
    expect(AiTaskSchema.safeParse({ ...base, category: null }).success).toBe(true);
    expect(AiTaskSchema.safeParse(base).success).toBe(true);
    expect(AiTaskSchema.safeParse({ ...base, category: "Sales" }).success).toBe(false);
  });
});
