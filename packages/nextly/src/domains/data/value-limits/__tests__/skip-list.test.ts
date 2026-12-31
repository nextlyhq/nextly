/**
 * An entry with a value its target cannot store is not applied until the person chooses to skip
 * such entries; then it is skipped whole and listed, and every warning on what is applied stays in
 * the answer, so nothing is changed or left out without being named.
 */
import { describe, expect, it } from "vitest";

import type { ValueLimitFinding } from "../find-value-limits";
import { decideStorable, skipsOf, type StorableDecision } from "../skip-list";

const post = { collection: "posts", id: "a1" };
const page = { collection: "pages", id: "b2" };
const other = { collection: "posts", id: "c3" };

function finding(
  entry: { collection: string; id: string },
  severity: "error" | "warning",
  field: string,
  language?: string
): ValueLimitFinding {
  return {
    entry,
    field,
    ...(language !== undefined ? { language } : {}),
    severity,
    rule: severity === "error" ? "date-out-of-range" : "date-precision",
    given: "1965-03-01T00:00:00.000Z",
    message: `${field} ${severity}`,
  };
}

function applying(
  decision: StorableDecision
): Extract<StorableDecision, { outcome: "apply" }> {
  if (decision.outcome !== "apply")
    throw new Error(`expected apply, got ${decision.outcome}`);
  return decision;
}

describe("decideStorable", () => {
  const postDate = finding(post, "error", "publishedAt");
  const postTitleFr = finding(post, "error", "title", "fr");
  const pageDate = finding(page, "error", "publishedAt");
  const postWarning = finding(post, "warning", "updatedAt");
  const otherWarning = finding(other, "warning", "updatedAt");
  const findings = [postDate, otherWarning, postTitleFr, pageDate, postWarning];

  it("blocks every entry with an error until the person chooses to skip", () => {
    expect(decideStorable(findings, { skipEntriesWithErrors: false })).toEqual({
      outcome: "blocked",
      entries: [
        { entry: post, errors: [postDate, postTitleFr] },
        { entry: page, errors: [pageDate] },
      ],
      warnings: [otherWarning, postWarning],
    });
  });

  it("with the skip, applies the rest and lists each skipped entry with its reasons", () => {
    const decision = applying(
      decideStorable(findings, { skipEntriesWithErrors: true })
    );
    expect(decision.skipped).toEqual([
      { entry: post, errors: [postDate, postTitleFr] },
      { entry: page, errors: [pageDate] },
    ]);
    // The warning on a skipped entry describes a write that never happens, so only the applied
    // entry's warning remains.
    expect(decision.warnings).toEqual([otherWarning]);
  });

  it("skips an entry whole when one language holds the error", () => {
    const decision = applying(
      decideStorable([finding(post, "error", "title", "fr")], {
        skipEntriesWithErrors: true,
      })
    );
    const skips = skipsOf(decision);
    expect(skips(post)).toBe(true);
    expect(skips({ collection: "posts", id: "a1" })).toBe(true);
    expect(skips(other)).toBe(false);
    // The same id in another collection is another entry.
    expect(skips({ collection: "pages", id: "a1" })).toBe(false);
  });

  it("never holds an entry back for a warning, and keeps every warning in the answer", () => {
    const warnings = [postWarning, otherWarning];
    for (const skipEntriesWithErrors of [false, true]) {
      expect(decideStorable(warnings, { skipEntriesWithErrors })).toEqual({
        outcome: "apply",
        skipped: [],
        warnings,
      });
    }
  });

  it("applies everything when nothing was found", () => {
    for (const skipEntriesWithErrors of [false, true]) {
      const decision = applying(decideStorable([], { skipEntriesWithErrors }));
      expect(decision).toEqual({ outcome: "apply", skipped: [], warnings: [] });
      expect(skipsOf(decision)(post)).toBe(false);
    }
  });
});
