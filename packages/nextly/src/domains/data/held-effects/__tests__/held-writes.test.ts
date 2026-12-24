/**
 * What a run's writes hold, kept and read back: one row per document, merged
 * when a document is written twice; counted per collection and Single; and
 * its cached reads as one intent.
 */
import { describe, expect, it } from "vitest";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import {
  heldCounts,
  heldExpiries,
  holdWrite,
  mergeIntents,
  type HeldReadDb,
} from "../held-writes";

/** An in-memory stand-in for the table, answering the statements the module makes. */
function memoryTable() {
  const rows: Array<Record<string, unknown>> = [];
  const keyOf = (where: {
    and: readonly { column: string; value?: unknown }[];
  }) => Object.fromEntries(where.and.map(c => [c.column, c.value]));
  const matches = (
    row: Record<string, unknown>,
    key: Record<string, unknown>
  ) => Object.entries(key).every(([column, value]) => row[column] === value);
  const tx = {
    selectOne: async (_table: string, options: { where: never }) =>
      rows.find(row => matches(row, keyOf(options.where))) ?? null,
    insert: async (_table: string, data: Record<string, unknown>) => {
      rows.push({
        runId: data.run_id,
        scopeKind: data.scope_kind,
        scopeSlug: data.scope_slug,
        entryId: data.entry_id,
        action: data.action,
        expires: data.expires,
      });
    },
    update: async (
      _table: string,
      data: Record<string, unknown>,
      where: never
    ) => {
      for (const row of rows.filter(r => matches(r, keyOf(where)))) {
        row.expires = data.expires;
      }
      return [];
    },
  } as unknown as Pick<TransactionContext, "selectOne" | "insert" | "update">;
  const db: HeldReadDb = {
    select: async <T>(
      _table: string,
      options?: { where?: never; limit?: number; offset?: number }
    ) => {
      const key = options?.where ? keyOf(options.where) : {};
      const offset = options?.offset ?? 0;
      return rows
        .filter(row => matches(row, key))
        .slice(offset, offset + (options?.limit ?? rows.length)) as T[];
    },
  };
  return { rows, tx, db };
}

describe("held writes", () => {
  it("keeps one row per document a run writes, with the first action and both writes' expiries", async () => {
    const { rows, tx } = memoryTable();
    const doc = {
      scopeKind: "collection",
      scopeSlug: "posts",
      entryId: "p1",
    } as const;
    await holdWrite(tx, "run-1", {
      ...doc,
      action: "created",
      expires: { tags: ["nextly:posts", "nextly:posts:slug:old"] },
    });
    await holdWrite(tx, "run-1", {
      ...doc,
      action: "updated",
      expires: { tags: ["nextly:posts", "nextly:posts:slug:new"] },
    });
    // Another run's write of the same document is its own.
    await holdWrite(tx, "run-2", {
      ...doc,
      action: "updated",
      expires: undefined,
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ runId: "run-1", action: "created" });
    expect(JSON.parse(String(rows[0]?.expires))).toEqual({
      tags: ["nextly:posts", "nextly:posts:slug:old", "nextly:posts:slug:new"],
    });
    expect(rows[1]).toMatchObject({ runId: "run-2", expires: null });
  });

  it("counts a run's documents per collection and per Single, and only its own", async () => {
    const { tx, db } = memoryTable();
    const hold = (
      runId: string,
      scopeKind: "collection" | "single",
      scopeSlug: string,
      entryId: string,
      action: "created" | "updated"
    ) =>
      holdWrite(tx, runId, {
        scopeKind,
        scopeSlug,
        entryId,
        action,
        expires: undefined,
      });
    await hold("run-1", "collection", "posts", "p1", "created");
    await hold("run-1", "collection", "posts", "p2", "updated");
    await hold("run-1", "collection", "posts", "p3", "created");
    await hold("run-1", "collection", "pages", "g1", "updated");
    await hold("run-1", "single", "home", "h1", "updated");
    await hold("run-2", "collection", "posts", "p4", "created");

    expect(await heldCounts(db, "run-1")).toEqual({
      collections: {
        posts: { created: 2, updated: 1 },
        pages: { created: 0, updated: 1 },
      },
      singles: { home: { created: 0, updated: 1 } },
    });
  });

  it("counts a slug that names a property every object has as its own", async () => {
    const { tx, db } = memoryTable();
    for (const scopeSlug of ["constructor", "toString", "hasOwnProperty"]) {
      await holdWrite(tx, "run-1", {
        scopeKind: "collection",
        scopeSlug,
        entryId: "e1",
        action: "created",
        expires: undefined,
      });
    }
    const counts = await heldCounts(db, "run-1");
    expect(counts.collections).toEqual({
      constructor: { created: 1, updated: 0 },
      toString: { created: 1, updated: 0 },
      hasOwnProperty: { created: 1, updated: 0 },
    });
    expect(Object.keys(counts.collections)).toHaveLength(3);
  });

  it("reads every page of a run's expiries back as one intent, past one page", async () => {
    const { tx, db } = memoryTable();
    for (let n = 0; n < 1_200; n += 1) {
      await holdWrite(tx, "run-1", {
        scopeKind: "collection",
        scopeSlug: "posts",
        entryId: `p${n}`,
        action: "created",
        expires: { tags: ["nextly:posts", `nextly:posts:id:p${n}`] },
      });
    }
    const intent = await heldExpiries(db, "run-1");
    expect(intent?.tags).toHaveLength(1_201);
    expect(intent?.tags).toContain("nextly:posts:id:p1199");
  });

  it("reads a stored intent handed back as an object or as text, and one that is not an intent as none", async () => {
    const db: HeldReadDb = {
      select: async <T>(_table: string, options?: { offset?: number }) =>
        ((options?.offset ?? 0) > 0
          ? []
          : [
              { expires: { tags: ["a"] } },
              {
                expires: JSON.stringify({
                  tags: ["b"],
                  paths: [{ path: "/b" }],
                }),
              },
              { expires: "not json" },
              { expires: { tags: "c" } },
              { expires: null },
            ]) as T[],
    };
    expect(await heldExpiries(db, "run-1")).toEqual({
      tags: ["a", "b"],
      paths: [{ path: "/b" }],
    });
  });

  it("merges intents: each tag and path once, in the order first named, and none from nothing", () => {
    expect(
      mergeIntents([
        { tags: ["a", "b"], paths: [{ path: "/x", type: "page" }] },
        undefined,
        {
          tags: ["b", "c"],
          paths: [
            { path: "/x", type: "page" },
            { path: "/x", type: "layout" },
          ],
        },
      ])
    ).toEqual({
      tags: ["a", "b", "c"],
      paths: [
        { path: "/x", type: "page" },
        { path: "/x", type: "layout" },
      ],
    });
    expect(mergeIntents([undefined, { tags: [] }])).toBeUndefined();
  });

  describe("an entry left unpublished by its write", () => {
    const draft = (collection: string, id: string) => ({
      tags: [`nextly:${collection}:id:${id}`],
      unpublished: {
        collection,
        id,
        collectionTag: `nextly:${collection}`,
      },
    });

    it("names none where no intent carries one", () => {
      const merged = mergeIntents([
        { tags: ["a"] },
        { tags: ["b"], paths: [{ path: "/b" }] },
      ]);
      expect(merged).toEqual({ tags: ["a", "b"], paths: [{ path: "/b" }] });
      expect(merged).not.toHaveProperty("unpublished");
    });

    it("keeps the one an intent carries, with its collection tag still left out, so a due release is still asked", () => {
      expect(
        mergeIntents([
          draft("posts", "p1"),
          undefined,
          { tags: ["nextly:books", "nextly:books:id:b1"] },
        ])
      ).toEqual({
        tags: ["nextly:posts:id:p1", "nextly:books", "nextly:books:id:b1"],
        unpublished: {
          collection: "posts",
          id: "p1",
          collectionTag: "nextly:posts",
        },
      });
    });

    it("drops the one an intent carries where another already expires its collection tag", () => {
      expect(
        mergeIntents([
          draft("posts", "p1"),
          { tags: ["nextly:posts", "nextly:posts:id:p2"] },
        ])
      ).toEqual({
        tags: ["nextly:posts:id:p1", "nextly:posts", "nextly:posts:id:p2"],
      });
    });

    it("puts back each one's collection tag where several intents carry one, as an intent asks about one entry only", () => {
      expect(
        mergeIntents([
          draft("posts", "p1"),
          draft("books", "b1"),
          draft("posts", "p2"),
        ])
      ).toEqual({
        tags: [
          "nextly:posts:id:p1",
          "nextly:books:id:b1",
          "nextly:posts:id:p2",
          "nextly:posts",
          "nextly:books",
        ],
      });
    });
  });
});
