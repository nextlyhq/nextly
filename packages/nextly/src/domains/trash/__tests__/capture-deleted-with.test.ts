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
/** How many rows point at the deleted entry, of which the database answers up to the bound. */
let pointing = 0;

vi.mock("../../schema/pipeline/classifier/count-helpers", async original => ({
  ...(await original<object>()),
  querySqlRows: async (_db: unknown, _dialect: unknown, statement: SQL) => {
    statements.push(statement);
    const bound = boundOf(statement);
    return Array.from(
      { length: bound === undefined ? pointing : Math.min(bound, pointing) },
      (_, n) => ({ id: `kid-${n}` })
    );
  },
}));

vi.mock(
  "../../collections/services/entry-still-referenced",
  async original => ({
    ...(await original<object>()),
    // Kids point at the deleted root, and nothing points at a kid.
    cascadingKeys: async (_db: unknown, _dialect: unknown, table: string) =>
      table === "dc_roots" ? [{ table: "dc_kids", column: "root_id" }] : [],
  })
);

vi.mock("../capture-entry", () => ({
  captureEntry: async () => ({
    tables: [],
    links: [],
    languageRevisions: [],
    incoming: [],
  }),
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
  ],
};

function captureRoot() {
  return captureDeletedWith(
    tx as never,
    tx as never,
    { tableName: "dc_roots", entryId: "root-1", slug: "roots", needs: [] },
    {
      dialect: "postgresql",
      fieldGroupTables: [],
      fieldGroups: [],
      tableExists: async () => true,
    }
  );
}

beforeEach(() => {
  statements.length = 0;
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
