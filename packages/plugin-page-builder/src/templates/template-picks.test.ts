/**
 * An entry's pick of an alternate, and the picks kept in step with deletes,
 * over an in-memory stand-in for the plugin's own reads and writes. That a
 * pick and a delete take turns under concurrent writes is the database's
 * row locks, proved on every dialect by
 * `__tests__/template-alternates.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import {
  keepPicksInStep,
  writePick,
  type PickServices,
} from "./template-picks";

const TX = Symbol("tx");
type Tx = typeof TX;

/** The stand-in: rows per slug, entries that exist, and what was written. */
function standIn(seed: {
  readonly templates?: readonly Record<string, unknown>[];
  readonly picks?: readonly Record<string, unknown>[];
  readonly entries?: readonly string[];
}) {
  const rows: Record<string, Record<string, unknown>[]> = {
    templates: [...(seed.templates ?? [])],
    "template-picks": [...(seed.picks ?? [])],
  };
  const entries = new Set(seed.entries ?? ["posts/p1"]);
  const held: string[] = [];
  /** Each pick deleted, and whether as a cascade. */
  const deletes: [string, boolean][] = [];
  let next = 1;
  const matches = (
    where: Record<string, unknown>,
    row: Record<string, unknown>
  ) =>
    Object.entries(where).every(([field, test]) => {
      const { equals } = test as { equals?: unknown };
      return row[field] === equals;
    });
  const services: PickServices<Tx> = {
    picks: "template-picks",
    templates: "templates",
    listForUpdate: async (_tx, slug, options) => ({
      data: (rows[slug] ?? [])
        .filter(row => matches(options.where, row))
        .slice(0, options.pagination.limit),
    }),
    list: async (_tx, slug, options) => ({
      data: (rows[slug] ?? [])
        .filter(row => matches(options.where, row))
        .slice(0, options.pagination.limit),
    }),
    create: async (_tx, data) => {
      rows["template-picks"]?.push({ id: `pick-${String(next++)}`, ...data });
    },
    update: async (_tx, id, data) => {
      const row = rows["template-picks"]?.find(each => each.id === id);
      if (row !== undefined) Object.assign(row, data);
    },
    delete: async (_tx, id, cascade) => {
      deletes.push([id, cascade === true]);
      rows["template-picks"] = (rows["template-picks"] ?? []).filter(
        row => row.id !== id
      );
    },
    hold: async (_tx, collection, id) => {
      held.push(`${collection}/${id}`);
      return collection === "templates"
        ? (rows.templates ?? []).some(row => row.id === id)
        : entries.has(`${collection}/${id}`);
    },
  };
  return { services, rows, held, deletes };
}

const DEFAULT = { id: "t1", collection: "posts" };
const FEATURED = { id: "a1", alternateOf: "posts" };
const EVENTS_ALTERNATE = { id: "e1", alternateOf: "events" };

async function refusalOf(run: () => Promise<unknown>): Promise<NextlyError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("not refused");
}

describe("an entry's pick", () => {
  it("records the alternate picked, holding the entry and then the alternate", async () => {
    const { services, rows, held } = standIn({
      templates: [DEFAULT, FEATURED],
    });
    await writePick(services, TX, {
      collection: "posts",
      entry: "p1",
      template: "a1",
    });
    expect(rows["template-picks"]).toEqual([
      {
        id: "pick-1",
        entry: "posts/p1",
        entryCollection: "posts",
        entryId: "p1",
        template: "a1",
      },
    ]);
    expect(held).toEqual(["posts/p1", "templates/a1"]);
  });

  it("changes the entry's one pick rather than adding a second", async () => {
    const { services, rows } = standIn({
      templates: [DEFAULT, FEATURED, { id: "a2", alternateOf: "posts" }],
      picks: [{ id: "k1", entry: "posts/p1", template: "a1" }],
    });
    await writePick(services, TX, {
      collection: "posts",
      entry: "p1",
      template: "a2",
    });
    // Written over what is stored, as a pick has no versions to be stale
    // against.
    expect(rows["template-picks"]).toEqual([
      { id: "k1", entry: "posts/p1", template: "a2", _overwrite: true },
    ]);
  });

  it("picks the default as no pick at all", async () => {
    const { services, rows } = standIn({
      templates: [DEFAULT, FEATURED],
      picks: [{ id: "k1", entry: "posts/p1", template: "a1" }],
    });
    await writePick(services, TX, {
      collection: "posts",
      entry: "p1",
      template: null,
    });
    expect(rows["template-picks"]).toEqual([]);
  });

  it("is refused for the default by id, an own design, another collection's template or one gone", async () => {
    for (const template of ["t1", "e1", "gone"]) {
      const { services, rows } = standIn({
        templates: [DEFAULT, FEATURED, EVENTS_ALTERNATE],
      });
      const refused = await refusalOf(() =>
        writePick(services, TX, { collection: "posts", entry: "p1", template })
      );
      expect(refused.code).toBe("VALIDATION_ERROR");
      expect(rows["template-picks"]).toEqual([]);
    }
  });

  it("is refused as not found once its entry is gone", async () => {
    const { services, rows } = standIn({
      templates: [DEFAULT, FEATURED],
      entries: [],
    });
    const refused = await refusalOf(() =>
      writePick(services, TX, {
        collection: "posts",
        entry: "p1",
        template: "a1",
      })
    );
    expect(refused.code).toBe("NOT_FOUND");
    expect(rows["template-picks"]).toEqual([]);
  });
});

describe("the picks a delete takes", () => {
  const noSettle = async () => {};
  const own = () => new Set(["pages", "templates", "template-picks"]);
  const deleting = (collection: string, id: string, data: unknown) => ({
    collection,
    operation: "delete" as const,
    id,
    transaction: TX,
    data,
  });

  it("deletes the entry's pick with the entry, and no other", async () => {
    const { services, rows } = standIn({
      picks: [
        { id: "k1", entry: "posts/p1", template: "a1" },
        { id: "k2", entry: "posts/p2", template: "a1" },
      ],
    });
    await keepPicksInStep(deleting("posts", "p1", { id: "p1" }), {
      services,
      ownCollections: own,
      settleEntries: noSettle,
    });
    expect(rows["template-picks"]?.map(row => row.id)).toEqual(["k2"]);
  });

  it("deletes every pick naming a deleted alternate as a cascade, and settles their entries together", async () => {
    const { services, rows, deletes } = standIn({
      picks: [
        { id: "k1", entry: "posts/p1", entryId: "p1", template: "a1" },
        { id: "k2", entry: "posts/p2", entryId: "p2", template: "a1" },
        { id: "k3", entry: "posts/p3", entryId: "p3", template: "a2" },
      ],
    });
    const settled: [string, readonly string[]][] = [];
    await keepPicksInStep(deleting("templates", "a1", FEATURED), {
      services,
      ownCollections: own,
      settleEntries: async (_tx, collection, ids) => {
        settled.push([collection, ids]);
      },
    });
    expect(rows["template-picks"]?.map(row => row.id)).toEqual(["k3"]);
    expect(deletes).toEqual([
      ["k1", true],
      ["k2", true],
    ]);
    expect(settled).toEqual([["posts", ["p1", "p2"]]]);
  });

  it("refuses a default's delete while its collection has an alternate, and lets it go once it has none", async () => {
    const { services } = standIn({ templates: [FEATURED] });
    const refused = await refusalOf(() =>
      keepPicksInStep(deleting("templates", "t1", DEFAULT), {
        services,
        ownCollections: own,
        settleEntries: noSettle,
      })
    );
    expect(refused.code).toBe("CONFLICT");
    expect(refused.publicMessage).toContain("default template");
    const alone = standIn({ templates: [] });
    await keepPicksInStep(deleting("templates", "t1", DEFAULT), {
      services: alone.services,
      ownCollections: own,
      settleEntries: noSettle,
    });
  });

  it("takes nothing for a page builder document, or for a write that deletes nothing", async () => {
    const { services, rows } = standIn({
      picks: [{ id: "k1", entry: "pages/p1", template: "a1" }],
    });
    await keepPicksInStep(deleting("pages", "p1", { id: "p1" }), {
      services,
      ownCollections: own,
      settleEntries: noSettle,
    });
    await keepPicksInStep(
      { ...deleting("posts", "p1", {}), operation: "update" },
      { services, ownCollections: own, settleEntries: noSettle }
    );
    expect(rows["template-picks"]?.map(row => row.id)).toEqual(["k1"]);
  });
});
