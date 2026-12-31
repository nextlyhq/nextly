/**
 * A bulk delete takes a collection only where its address still names the one a person selected.
 * The Builder derives a collection's id from its slug, so one made again under the address has the
 * same id, and the time it was created tells the two apart. Judged here on rows alone; what the
 * delete then does is the integration test's.
 */
import { describe, expect, it } from "vitest";

import type { DependentsSources } from "./collection-dependents";
import { collectionsThatCanGo } from "./collections-that-can-go";

/** Nothing depends on anything. */
const nothing: DependentsSources = {
  fieldOwners: () => Promise.resolve([]),
  extensionSchema: () => Promise.resolve(null),
  recordedElements: () => Promise.resolve([]),
};

const SELECTED = {
  slug: "posts",
  id: "a",
  createdAt: "2026-01-01T10:00:00.000Z",
};

/** What becomes of the selected collection where its address names `row` now. */
async function judged(
  row: { id: string; createdAt: unknown },
  selected = SELECTED
): Promise<string> {
  const { going, staying } = await collectionsThatCanGo({
    chosen: [selected],
    load: () => Promise.resolve(row),
    tablesOf: () => ["dc_posts"],
    sources: nothing,
  });
  return going.length === 1 ? "goes" : staying[0].outcome;
}

describe("whether an address still names the collection that was selected", () => {
  const made = new Date(SELECTED.createdAt);

  it("takes the one selected", async () => {
    expect(await judged({ id: "a", createdAt: made })).toBe("goes");
  });

  it("takes it where the list showed the time in the site's own time zone", async () => {
    expect(
      await judged(
        { id: "a", createdAt: made },
        { ...SELECTED, createdAt: "2026-01-01T15:30:00.000+05:30" }
      )
    ).toBe("goes");
  });

  it("takes it where the database kept a finer time than the list showed", async () => {
    expect(
      await judged({ id: "a", createdAt: new Date(made.getTime() + 400) })
    ).toBe("goes");
  });

  it("leaves one with the same id created a second later", async () => {
    expect(
      await judged({ id: "a", createdAt: new Date(made.getTime() + 1_000) })
    ).toBe("kept");
  });

  it("leaves one with another id created at the same time", async () => {
    expect(await judged({ id: "b", createdAt: made })).toBe("kept");
  });

  it("leaves one whose creation time can't be read", async () => {
    expect(await judged({ id: "a", createdAt: null })).toBe("kept");
  });
});
