/**
 * The store's reads list every row, however many pages core answers them
 * in: core caps a page whatever is asked, so a read that took the first
 * page for the whole list would leave an owner's instructions out of the
 * screen. The collection service here caps a page at three rows, as core
 * caps one at its own limit.
 */
import { describe, expect, it } from "vitest";

import { instructionKey } from "./rules";
import { instructionsStore, type InstructionsSite } from "./store";

/** The most rows the stand-in answers on one page, whatever is asked. */
const CAP = 3;

/** A stored row as core answers it. */
function entry(partKey: string, index: number): Record<string, unknown> {
  return {
    id: `row-${String(index)}`,
    partKey,
    kind: "instruction",
    contentType: "posts",
    field: partKey.split(":")[2] ?? null,
    text: `Rule ${String(index)}.`,
    terms: null,
  };
}

/**
 * A site whose collection service holds `rows`, answers a read by key, by
 * page, sorted by key, at most {@link CAP} rows a page, and counts its
 * reads.
 */
function siteHolding(rows: readonly Record<string, unknown>[]): {
  site: InstructionsSite;
  reads: number[];
} {
  const reads: number[] = [];
  const listEntries = (
    _slug: string,
    query: {
      where?: { partKey?: { in?: string[] } };
      pagination?: { limit?: number; page?: number };
    }
  ) => {
    const wanted = query.where?.partKey?.in;
    const matching = rows
      .filter(
        row => wanted === undefined || wanted.includes(String(row["partKey"]))
      )
      .sort((a, b) => String(a["partKey"]).localeCompare(String(b["partKey"])));
    const limit = Math.min(query.pagination?.limit ?? CAP, CAP);
    const page = query.pagination?.page ?? 1;
    const offset = (page - 1) * limit;
    reads.push(page);
    return Promise.resolve({
      data: matching.slice(offset, offset + limit),
      pagination: {
        total: matching.length,
        limit,
        offset,
        hasMore: offset + limit < matching.length,
      },
    });
  };
  const site = {
    services: { collections: { listEntries } },
    self: { collections: {} },
  } as unknown as InstructionsSite;
  return { site, reads };
}

const FIELDS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const ROWS = FIELDS.map((field, index) =>
  entry(instructionKey({ collection: "posts", field }), index)
);

describe("the instructions store's reads", () => {
  it("lists every row across the pages core answers, ordered by key", async () => {
    const { site, reads } = siteHolding([...ROWS].reverse());
    const all = await instructionsStore(site).readAll();

    expect(all.map(row => row.field)).toEqual(FIELDS);
    // Eight rows at three a page: three pages, and no read past the last.
    expect(reads).toEqual([1, 2, 3]);
  });

  it("reads every row under the keys asked for, across pages too", async () => {
    const { site } = siteHolding(ROWS);
    const keys = ["b", "c", "d", "e", "h"].map(field =>
      instructionKey({ collection: "posts", field })
    );

    const found = await instructionsStore(site).readKeys(keys);
    expect(found.map(row => row.field)).toEqual(["b", "c", "d", "e", "h"]);
  });

  it("reads one page for a list that fits on it", async () => {
    const { site, reads } = siteHolding(ROWS.slice(0, 2));

    expect(await instructionsStore(site).readAll()).toHaveLength(2);
    expect(reads).toEqual([1]);
  });
});

describe("making the instructions store", () => {
  it("reads nothing of the site, and its services when first used", async () => {
    // A start's context may not carry the services yet: making the store
    // touches none of it, and a read takes what the site holds by then.
    const site: Partial<{
      -readonly [K in keyof InstructionsSite]: InstructionsSite[K];
    }> = {};
    const store = instructionsStore(site as unknown as InstructionsSite);
    const { site: holding, reads } = siteHolding(ROWS.slice(0, 2));
    Object.assign(site, holding);

    expect(await store.readAll()).toHaveLength(2);
    expect(reads).toEqual([1]);
  });
});
