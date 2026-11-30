/**
 * How many documents place each component, for the component library: the
 * index's answer for each id, read a group of ids at a time.
 *
 * @module plugin-definition/usage.test
 */
import { describe, expect, it, vi } from "vitest";

import type { DocumentsUsing } from "../usage-count";

import { COMPONENT_USAGE_GROUP, componentUsageCounts } from "./usage";

/** The index's answer for one id: documents by collection, and whether whole. */
const using = (
  documents: Record<string, readonly (string | null)[]>,
  complete = true
): DocumentsUsing => ({
  collections: Object.entries(documents).map(([collection, ids]) => ({
    collection,
    documents: ids,
  })),
  complete,
});

describe("each component's usage count", () => {
  it("counts the documents placing each component, and says whether each count is whole", async () => {
    const counts = await componentUsageCounts(
      ["hero", "card"],
      async group =>
        new Map(
          group.map(id => [
            id,
            id === "hero"
              ? using({ pages: ["p1", "p2"], components: ["c1"] })
              : using({ pages: ["p3"] }, false),
          ])
        )
    );
    expect(counts.get("hero")).toEqual({ count: 3, complete: true });
    expect(counts.get("card")).toEqual({ count: 1, complete: false });
  });

  it("reads a group of ids at a time, every id once, however many are asked", async () => {
    const ids = Array.from(
      { length: COMPONENT_USAGE_GROUP * 2 + 5 },
      (_, n) => `c${String(n)}`
    );
    const readGroup = vi.fn(
      async (group: readonly string[]) =>
        new Map(group.map(id => [id, using({ pages: [] })]))
    );
    // Asked twice for one id: read once.
    const counts = await componentUsageCounts([...ids, "c0"], readGroup);
    expect(readGroup).toHaveBeenCalledTimes(3);
    expect(readGroup.mock.calls.map(([group]) => group.length)).toEqual([
      COMPONENT_USAGE_GROUP,
      COMPONENT_USAGE_GROUP,
      5,
    ]);
    expect(counts.size).toBe(ids.length);
    expect(counts.get("c0")).toEqual({ count: 0, complete: true });
  });

  it("asks nothing for no components", async () => {
    const readGroup = vi.fn();
    expect(await componentUsageCounts([], readGroup)).toEqual(new Map());
    expect(readGroup).not.toHaveBeenCalled();
  });
});
