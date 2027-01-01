/**
 * A bulk delete takes a collection only where its address still names the one a person selected.
 * The Builder derives a collection's id from its slug, so one made again under the address has the
 * same id, and the time it was created tells the two apart. Judged here on rows alone; what the
 * delete then does is the integration test's.
 */
import { describe, expect, it, vi } from "vitest";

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
    moved: () => Promise.resolve([]),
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
    ).toBe("replaced");
  });

  it("leaves one with another id created at the same time", async () => {
    expect(await judged({ id: "b", createdAt: made })).toBe("replaced");
  });

  it("leaves one whose creation time can't be read", async () => {
    expect(await judged({ id: "a", createdAt: null })).toBe("replaced");
  });
});

describe("what an answer may name to the person deleting", () => {
  /** `people`, which a field of `salaries` and one of `teams` point at. */
  const pointedAt = (slug: string) => ({
    entityType: "collection" as const,
    entitySlug: slug,
    fields: [
      {
        name: "person",
        type: "relationship",
        options: { target: "people", relationType: "manyToOne" },
      },
    ],
  });

  /** The answer about one collection, `people` unless said, to one who may read `readable`. */
  async function answered(readable: readonly string[], slug = "people") {
    const load = vi.fn(() =>
      Promise.resolve({ id: "a", createdAt: SELECTED.createdAt })
    );
    const { staying } = await collectionsThatCanGo({
      chosen: [{ ...SELECTED, slug }],
      load,
      tablesOf: () => [`dc_${slug}`],
      sources: {
        ...nothing,
        fieldOwners: () =>
          Promise.resolve([pointedAt("salaries"), pointedAt("teams")]),
      },
      moved: () => Promise.resolve([]),
      readable: { collection: readable },
    });
    const [{ outcome, reason }] = staying;
    return { outcome, says: reason.publicMessage, loaded: load.mock.calls };
  }

  it("names every use to one who may read them all", async () => {
    const { outcome, says } = await answered(["people", "salaries", "teams"]);
    expect(outcome).toBe("kept");
    expect(says).toContain(
      "Fields that point at it: salaries.person, teams.person."
    );
  });

  it("counts a use by a collection they may not read, and does not name it", async () => {
    const { outcome, says } = await answered(["people", "teams"]);
    expect(outcome).toBe("kept");
    expect(says).toContain(
      "Fields that point at it: teams.person, and 1 more you can't see."
    );
    expect(says).not.toContain("salaries");
  });

  it("still keeps it, and says so, where they may read none of them", async () => {
    const { outcome, says } = await answered(["people"]);
    expect(outcome).toBe("kept");
    expect(says).toContain("Fields that point at it: 2 you can't see.");
    expect(says).toContain("Remove those fields");
  });

  it("answers about a collection they may not read as about one that is not there", async () => {
    expect(await answered(["people"], "salaries")).toEqual({
      outcome: "not-found",
      says: '"salaries" is not there, or you may not see it.',
      loaded: [],
    });
  });

  /** The refusal of `people` for a key the app declares on a table named after `salaries`. */
  async function keyRefusal(readable?: { collection: string[] }) {
    const { staying } = await collectionsThatCanGo({
      chosen: [{ ...SELECTED, slug: "people" }],
      load: () => Promise.resolve({ id: "a", createdAt: SELECTED.createdAt }),
      tablesOf: () => ["dc_people"],
      sources: {
        ...nothing,
        recordedElements: () =>
          Promise.resolve([
            {
              kind: "index" as const,
              name: "dc_people_salaries_idx",
              table: "dc_people",
              owner: { kind: "plugin" as const, id: "payroll" },
            },
          ]),
      },
      moved: () => Promise.resolve([]),
      ...(readable === undefined ? {} : { readable }),
    });
    return staying[0].reason.publicMessage;
  }

  it("names whose an added part is, and not the part, to one who may not read everything", async () => {
    expect(await keyRefusal()).toContain("dc_people_salaries_idx");

    const limited = await keyRefusal({ collection: ["people"] });
    expect(limited).toContain(
      'What other owners added to its tables: from plugin "payroll".'
    );
    expect(limited).not.toContain("salaries");
  });
});
