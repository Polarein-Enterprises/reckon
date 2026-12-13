import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cleanQuote, findDates, findQuote, normalise, normaliseWithMap, splitSentences, tokenize } from "./text";

describe("normaliseWithMap", () => {
  it("folds case, quotes, dashes, emphasis and whitespace", () => {
    expect(normalise("  The **System** “must”\n\tsend — it’s  done ")).toBe('the system "must" send - it\'s done');
  });
  it("maps every normalised character back to its source character", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        const { norm, map } = normaliseWithMap(s);
        expect(map.length).toBe(norm.length + 1);
        for (let i = 0; i < norm.length; i++) {
          expect(map[i]).toBeGreaterThanOrEqual(0);
          expect(map[i]).toBeLessThan(s.length);
          if (i > 0) expect(map[i]).toBeGreaterThanOrEqual(map[i - 1]);
        }
      }),
    );
  });
});

describe("findQuote", () => {
  const doc = "## 4.2 Inbox\n\n4.2.1 Approvers **must** see a list of payments,\nsorted by due date.\n\nAn approver can’t approve their own payment.";

  it("finds exact and reformatted quotes and returns source offsets", () => {
    const span = findQuote(doc, "Approvers must see a list of payments, sorted by due date.");
    expect(span).not.toBeNull();
    expect(doc.slice(span!.start, span!.end)).toBe("Approvers **must** see a list of payments,\nsorted by due date");
    expect(findQuote(doc, "“AN APPROVER CAN'T APPROVE their own payment”")).not.toBeNull();
  });
  it("matches ellipsis quotes fragment by fragment, in order", () => {
    expect(findQuote(doc, "Approvers must see a list ... sorted by due date")).not.toBeNull();
    expect(findQuote(doc, "sorted by due date ... Approvers must see a list")).toBeNull();
  });
  it("rejects text that is not in the document", () => {
    expect(findQuote(doc, "Approvers must see a chart of payments")).toBeNull();
    expect(findQuote(doc, "ab")).toBeNull();
  });
  it("finds any word-aligned substring of a document (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("alpha", "beta", "gamma", "delta", "Epsilon", "zeta,", "eta.", "**theta**", "“iota”"), { minLength: 3, maxLength: 40 }),
        fc.nat(),
        fc.nat(),
        (words, a, b) => {
          const text = words.join(" ");
          const i = a % words.length;
          const j = i + 1 + (b % (words.length - i));
          const quote = words.slice(i, j).join("  ");
          if (normalise(cleanQuote(quote)).length < 3) return;
          expect(findQuote(text, quote)).not.toBeNull();
        },
      ),
    );
  });
});

describe("splitSentences", () => {
  it("does not split on abbreviations or requirement numbers", () => {
    const s = splitSentences("Use e.g. CSV files. See 4.1.2 for details. Done? Yes.");
    expect(s.map((x) => x.text)).toEqual(["Use e.g. CSV files.", "See 4.1.2 for details.", "Done?", "Yes."]);
  });
  it("keeps offsets relative to the given base", () => {
    const text = "One. Two.";
    for (const s of splitSentences(text, 100)) expect(text.slice(s.start - 100, s.end - 100)).toBe(s.text);
  });
});

describe("findDates", () => {
  it("parses common explicit formats and ignores invalid dates", () => {
    const d = findDates("Beta on 15 February 2027, GA March 31, 2027 or 2027-04-01. Not 31 February 2027.");
    expect(d.map((x) => x.iso)).toEqual(["2027-02-15", "2027-03-31", "2027-04-01"]);
  });
});

describe("tokenize", () => {
  it("drops stop words and stems", () => {
    expect(tokenize("The approvers must approve payments")).toEqual(["approver", "approv", "payment"]);
  });
});
