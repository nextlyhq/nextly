/**
 * A request's one line: counts of one kind added up, and each kind's unit in
 * the form its total takes, so the same unit reads "1 post" and "4 posts".
 */
import { describe, expect, it } from "vitest";

import { summaryOf } from "../summary";
import type { ApprovalItem } from "../types";

const POST = { one: "post", other: "posts" } as const;

/** An item whose plan says `action` to `count` of `unit`. */
function item(
  action: string,
  count: number,
  unit: { one: string; other: string } = POST
): ApprovalItem {
  return {
    operation: "posts.update",
    command: ["posts", "update"],
    input: null,
    planId: `plan-${action}-${count}`,
    fingerprint: "f",
    level: "critical",
    cannotBeUndone: false,
    group: null,
    steps: null,
    summary: { action, count, unit },
  };
}

describe("an approval request's summary", () => {
  it("names one of a kind in its form for one", () => {
    expect(summaryOf([item("Delete", 1)]).title).toBe("Delete 1 post");
  });

  it("names several in the form for several, the counts of one kind added up", () => {
    // Two items of one each: the total, not either plan, picks the form.
    const summary = summaryOf([item("Delete", 1), item("Delete", 1)]);
    expect(summary.title).toBe("Delete 2 posts");
    expect(summary.counts).toEqual([
      { action: "Delete", count: 2, unit: POST },
    ]);
  });

  it("names each kind in the order it first appears", () => {
    const summary = summaryOf([
      item("Publish", 2),
      item("Delete", 1),
      item("Publish", 1),
    ]);
    expect(summary.title).toBe("Publish 3 posts, delete 1 post");
  });

  it("names none in the form for several", () => {
    expect(summaryOf([item("Delete", 0)]).title).toBe("Delete 0 posts");
  });

  it("keeps two units with the same word for several apart", () => {
    // The same plural, different words for one: not the same kind.
    const summary = summaryOf([
      item("Move", 1, { one: "sheep", other: "sheep" }),
      item("Move", 1, { one: "sheeps", other: "sheep" }),
    ]);
    expect(summary.counts).toHaveLength(2);
  });

  it("names an item without a plan summary by its command", () => {
    const summary = summaryOf([{ ...item("Delete", 1), summary: null }]);
    expect(summary.title).toBe("Run `nextly posts update`");
    expect(summary.counts).toEqual([
      { action: "Run `nextly posts update`", count: 0, unit: null },
    ]);
  });
});
