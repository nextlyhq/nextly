/**
 * How many documents place each component, for the component library: the
 * index's answer for each id, read a group of ids at a time.
 *
 * @module plugin-definition/usage.test
 */
import { describe, expect, it, vi } from "vitest";

import type { DocumentsUsing } from "../usage-count";

import { COMPONENT_USAGE_GROUP, componentUsageCounts, pagesIn } from "./usage";

/** The index's answer for one id: documents by collection, and whether whole. */
const using = (
  documents: Record<string, readonly (string | null)[]>,
  complete = true,
  singles: readonly string[] = []
): DocumentsUsing => ({
  collections: Object.entries(documents).map(([collection, ids]) => ({
    collection,
    documents: ids,
    ...(singles.includes(collection) ? { single: true as const } : {}),
  })),
  complete,
});

/** The composition stores, under the names a host gave two of them. */
const isPage = pagesIn(["site-components", "patterns", "site-layouts"], {
  templates: "site-templates",
});

/** The counts for `ids` over a whole index, every read answered by `answer`. */
const countsOf = (
  ids: readonly string[],
  readGroup: (group: readonly string[]) => Promise<Map<string, DocumentsUsing>>
) => componentUsageCounts({ ids, whole: true, isPage, readGroup });

describe("each component's usage count", () => {
  it("counts the pages placing each component, and says whether each count is whole", async () => {
    const counts = await countsOf(
      ["hero", "card"],
      async group =>
        new Map(
          group.map(id => [
            id,
            id === "hero"
              ? using({ pages: ["p1", "p2"], "site-components": ["c1"] })
              : using({ pages: ["p3"] }, false),
          ])
        )
    );
    expect(counts.get("hero")).toEqual({ count: 2, complete: true });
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
    const counts = await countsOf([...ids, "c0"], readGroup);
    expect(readGroup).toHaveBeenCalledTimes(3);
    expect(readGroup.mock.calls.map(([group]) => group.length)).toEqual([
      COMPONENT_USAGE_GROUP,
      COMPONENT_USAGE_GROUP,
      5,
    ]);
    expect(counts.size).toBe(ids.length);
    expect(counts.get("c0")).toEqual({ count: 0, complete: true });
    // Every id asked once, in order, across the groups.
    expect(readGroup.mock.calls.flatMap(([group]) => [...group])).toEqual(ids);
  });

  it("asks nothing for no components", async () => {
    const readGroup = vi.fn();
    expect(await countsOf([], readGroup)).toEqual(new Map());
    expect(readGroup).not.toHaveBeenCalled();
  });

  it("counts pages and Singles only, not the components, patterns and Layouts placing it", async () => {
    const counts = await countsOf(
      ["hero"],
      async () =>
        new Map([
          [
            "hero",
            using(
              {
                pages: ["p1"],
                posts: ["a1", "a2"],
                home: [null],
                "site-components": ["c1"],
                patterns: ["t1", "t2"],
                "site-layouts": ["l1"],
              },
              true,
              ["home"]
            ),
          ],
        ])
    );
    expect(counts.get("hero")).toEqual({ count: 4, complete: true });
  });

  it("counts a component placed only in a collection template on no page", async () => {
    // The template draws its collection's entries and is none of them: its
    // reach is the banner's to say, not this count's.
    const counts = await countsOf(
      ["card"],
      async () => new Map([["card", using({ "site-templates": ["tpl-1"] })]])
    );
    expect(counts.get("card")).toEqual({ count: 0, complete: true });
  });

  it("leaves out the templates collection under its default name too", async () => {
    const byDefault = pagesIn([], {});
    expect(byDefault({ collection: "templates", documents: ["t"] })).toBe(
      false
    );
    expect(byDefault({ collection: "pages", documents: ["p"] })).toBe(true);
  });

  it("counts a component placed only in patterns on no page", async () => {
    const counts = await countsOf(
      ["card"],
      async () => new Map([["card", using({ patterns: ["t1", "t2", "t3"] })]])
    );
    expect(counts.get("card")).toEqual({ count: 0, complete: true });
  });

  it("reads nothing while the index is not whole, since no count could be shown", async () => {
    const readGroup = vi.fn(
      async (group: readonly string[]) =>
        new Map(group.map(id => [id, using({ pages: ["p1"] })]))
    );
    const counts = await componentUsageCounts({
      ids: ["hero", "card"],
      whole: false,
      isPage,
      readGroup,
    });
    expect(counts).toEqual(new Map());
    expect(readGroup).not.toHaveBeenCalled();
  });
});
