/**
 * The walk over what a delete takes with an entry asks the database for no more of a parent's
 * entries than prove the delete takes too many: a parent pointed at by thousands is refused on
 * the first rows past the bound, not after every one of them is read and locked. A unit test
 * over a transaction that answers the walk's reads, since the statement itself is what is
 * bounded, and no database shows from its answer how many rows it read.
 *
 * @module domains/trash/__tests__/capture-deleted-with.test
 */
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const statements: SQL[] = [];
/** How many entries the walk has read whole, as it keeps each it takes. */
let captured = 0;
/** How many rows point at the deleted entry, of which the database answers up to the bound. */
let pointing = 0;
/** The ids the rows pointing at the deleted entry have, where not `kid-<n>`. */
let pointingIds: string[] | undefined;
/** Whether roots point at roots (a self-relation), rather than kids at roots. */
let selfLinked = false;

vi.mock("../../schema/pipeline/classifier/count-helpers", async original => ({
  ...(await original<object>()),
  querySqlRows: async (_db: unknown, _dialect: unknown, statement: SQL) => {
    statements.push(statement);
    const bound = boundOf(statement);
    const ids =
      pointingIds ?? Array.from({ length: pointing }, (_, n) => `kid-${n}`);
    // Each level answers the rows once: the walk goes on from what it took.
    pointingIds = [];
    pointing = 0;
    return ids
      .slice(0, bound === undefined ? ids.length : bound)
      .map(id => ({ id }));
  },
}));

vi.mock(
  "../../collections/services/entry-still-referenced",
  async original => ({
    ...(await original<object>()),
    // Kids point at the deleted root, and nothing points at a kid; or, in a
    // self-relation, roots at roots.
    cascadingKeys: async (_db: unknown, _dialect: unknown, table: string) =>
      table !== "dc_roots"
        ? []
        : [
            selfLinked
              ? { table: "dc_roots", column: "parent_id" }
              : { table: "dc_kids", column: "root_id" },
          ],
  })
);

vi.mock("../capture-entry", () => ({
  captureEntry: async () => {
    captured += 1;
    return { tables: [], links: [], languageRevisions: [], incoming: [] };
  },
}));

const { captureDeletedWith } = await import("../capture-deleted-with");

/** The LIMIT a statement carries, as PostgreSQL is sent it; undefined where it carries none. */
function boundOf(statement: SQL): number | undefined {
  const query = new PgDialect().sqlToQuery(statement);
  const match = /\blimit \$(\d+)/i.exec(query.sql);
  return match === null
    ? undefined
    : Number(query.params[Number(match[1]) - 1]);
}

const tx = {
  getDrizzle: () => ({}),
  select: async () => [
    {
      id: "1",
      slug: "kids",
      tableName: "dc_kids",
      fields: [],
      revalidate: null,
    },
    {
      id: "2",
      slug: "roots",
      tableName: "dc_roots",
      fields: [],
      revalidate: null,
    },
  ],
};

function captureRoot(
  mayDeleteWith?: (
    collection: string,
    entryIds: readonly string[]
  ) => Promise<boolean>
) {
  return captureDeletedWith(
    tx as never,
    tx as never,
    { tableName: "dc_roots", entryId: "root-1", slug: "roots", needs: [] },
    {
      dialect: "postgresql",
      fieldGroupTables: [],
      fieldGroups: [],
      tableExists: async () => true,
      ...(mayDeleteWith === undefined ? {} : { mayDeleteWith }),
    }
  );
}

beforeEach(() => {
  statements.length = 0;
  captured = 0;
  pointingIds = undefined;
  selfLinked = false;
});

describe("reading what a delete takes with an entry", () => {
  it("asks for no more of a parent's entries than prove the delete takes too many", async () => {
    pointing = 3;
    await captureRoot();

    // The 500 the trash keeps, the entry deleted (reached already), and one more.
    expect(statements.map(boundOf)).toEqual([502]);
  });

  it("still refuses a delete taking more than the trash keeps, from the bounded rows", async () => {
    pointing = 5000;

    await expect(captureRoot()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(statements.map(boundOf)).toEqual([502]);
  });

  it("takes every entry pointing at the parent up to what the trash keeps", async () => {
    pointing = 500;

    expect((await captureRoot()).members).toHaveLength(500);
  });
});

describe("asking whether the caller may delete what a delete takes", () => {
  it("refuses before reading any entry of a collection the caller may not delete, naming none", async () => {
    pointing = 3;
    const asked: string[] = [];

    const refused = await captureRoot(async collection => {
      asked.push(collection);
      return false;
    }).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(refused).toMatchObject({ code: "FORBIDDEN" });
    // What the caller is told names no collection; the log keeps them.
    const told = refused as { publicMessage?: unknown; publicData?: unknown };
    expect(
      JSON.stringify([told.publicMessage, told.publicData ?? null])
    ).not.toContain("kids");
    expect(asked).toEqual(["kids"]);
    expect(captured).toBe(0);
  });

  it("asks each collection once, however many of its entries it takes", async () => {
    pointing = 3;
    const asked: string[] = [];

    const { members } = await captureRoot(async collection => {
      asked.push(collection);
      return true;
    });

    expect(members).toHaveLength(3);
    expect(asked).toEqual(["kids"]);
  });

  it("asks about the deleted entry's own collection where it takes other entries of it", async () => {
    // The delete was judged for the one entry it names: a rule may allow that
    // one and not the others of its collection.
    selfLinked = true;
    pointingIds = ["child-1", "child-2"];
    const asked: string[] = [];

    const refused = await captureRoot(async collection => {
      asked.push(collection);
      return false;
    }).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(refused).toMatchObject({ code: "FORBIDDEN" });
    expect(asked).toEqual(["roots"]);
    expect(captured).toBe(0);
  });

  it("asks nothing of the deleted entry's own collection where the only entry of it found is the deleted one", async () => {
    selfLinked = true;
    pointingIds = ["root-1"];
    const asked: string[] = [];

    await captureRoot(async collection => {
      asked.push(collection);
      return false;
    });

    expect(asked).toEqual([]);
  });

  it("hands the question the entries it found, so each is judged in the languages it holds", async () => {
    pointing = 3;
    const asked: [string, readonly string[]][] = [];

    await captureRoot(async (collection, entryIds) => {
      asked.push([collection, entryIds]);
      return true;
    });

    expect(asked).toEqual([["kids", ["kid-0", "kid-1", "kid-2"]]]);
  });

  it("finds which tables hold collections through the current-read view, not the transaction's snapshot", async () => {
    pointing = 1;
    const asked: string[] = [];
    // The transaction's own reads answer from a snapshot taken before the
    // kids' collection was made (MySQL at REPEATABLE READ); the current-read
    // view sees it, as the foreign-key catalogue and the entry reads do.
    const snapshot = { getDrizzle: () => ({}), select: async () => [] };

    await captureDeletedWith(
      snapshot as never,
      tx as never,
      { tableName: "dc_roots", entryId: "root-1", slug: "roots", needs: [] },
      {
        dialect: "mysql",
        fieldGroupTables: [],
        fieldGroups: [],
        tableExists: async () => true,
        mayDeleteWith: async collection => {
          asked.push(collection);
          return true;
        },
      }
    );

    expect(asked).toEqual(["kids"]);
    expect(captured).toBe(1);
  });

  it("asks nothing where the delete takes no other entry", async () => {
    pointing = 0;
    const asked: string[] = [];

    await captureRoot(async collection => {
      asked.push(collection);
      return false;
    });

    expect(asked).toEqual([]);
  });
});
