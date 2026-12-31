/**
 * The suggestions in a backup are the ones that wait. A row in another state, a
 * decided one kept from before a decision took its row away, stays out of it,
 * and neither one in a backup nor one held here stops a restore. Over a
 * stand-in database that holds rows and answers the conditions asked of it.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { suggestionsArchiveTable } from "./archive";

type Row = Record<string, unknown>;
type Holds = (row: Row) => boolean;

vi.mock("@nextlyhq/plugin-sdk/db", async original => ({
  ...(await original<Record<string, unknown>>()),
  eq:
    (column: string, value: unknown): Holds =>
    row =>
      row[column] === value,
  gt:
    (column: string, value: string): Holds =>
    row =>
      String(row[column]) > value,
  inArray:
    (column: string, values: unknown[]): Holds =>
    row =>
      values.includes(row[column]),
  and:
    (...all: Holds[]): Holds =>
    row =>
      all.every(holds => holds(row)),
  or:
    (...any: Holds[]): Holds =>
    row =>
      any.some(holds => holds(row)),
  asc: (column: string) => column,
}));

let held: Row[] = [];

/** The rows `holds` is true of, by id, at most as many as asked for. */
function selecting() {
  let where: Holds = () => true;
  let most = Infinity;
  const query = {
    where: (holds: Holds) => ((where = holds), query),
    orderBy: () => query,
    limit: (count: number) => ((most = count), query),
    all: () =>
      Promise.resolve(
        held
          .filter(where)
          .sort((a, b) => (String(a["id"]) < String(b["id"]) ? -1 : 1))
          .slice(0, most)
      ),
  };
  return query;
}

const db = {
  table: () => new Proxy({}, { get: (_table, column) => column }),
  select: selecting,
  delete: () => ({
    where: (holds: Holds) => {
      const before = held.length;
      held = held.filter(row => !holds(row));
      return Promise.resolve(before - held.length);
    },
  }),
  insert: (_table: unknown, rows: Row[]) => {
    for (const row of rows) {
      if (held.some(({ id }) => id === row["id"])) {
        return Promise.reject(new Error("UNIQUE constraint failed: id"));
      }
      held.push(row);
    }
    return Promise.resolve();
  },
  transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
};
const ctx = { db } as unknown as PluginContext;

const row = (id: string, state: string): Row => ({
  id,
  collection: "posts",
  entryId: `entry-${id}`,
  field: "summary",
  language: null,
  proposedValue: { value: "From AI" },
  contentHash: "a".repeat(64),
  readFields: [],
  state,
  reviewerId: null,
  reviewedAt: null,
  taskOwner: "@test/words",
  taskName: "suggest",
  taskVersion: 1,
  provider: "stub",
  model: "small",
  personId: "person-1",
  agentId: null,
  agentName: null,
  runId: null,
  openKey: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
});
const states = () =>
  Object.fromEntries(held.map(({ id, state }) => [String(id), state]));

/** Every page of the backup, two rows at a time. */
async function backedUp(): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: unknown = null;
  do {
    const page = await suggestionsArchiveTable.export(ctx, {
      cursor,
      limit: 2,
    } as never);
    rows.push(...(page.rows as Row[]));
    cursor = page.cursor;
  } while (cursor !== null);
  return JSON.parse(JSON.stringify(rows)) as Row[];
}
const restore = async (rows: Row[]) =>
  suggestionsArchiveTable.import?.(ctx, { rows } as never);

beforeEach(() => {
  held = [
    row("1", "accepted"),
    row("2", "waiting"),
    row("3", "accepted"),
    row("4", "waiting"),
    row("5", "waiting"),
    row("6", "accepted"),
  ];
});

describe("the suggestions in a backup", () => {
  it("are the waiting ones alone, on every page", async () => {
    expect((await backedUp()).map(({ id }) => id)).toEqual(["2", "4", "5"]);
  });

  it("are put back beside a row held in another state, and in place of one under their own id", async () => {
    const carried = await backedUp();
    held = [row("1", "accepted"), row("2", "accepted")];
    await restore(carried);
    expect(states()).toEqual({
      1: "accepted",
      2: "waiting",
      4: "waiting",
      5: "waiting",
    });
  });

  it("are put back from a backup that holds a decided one too, which stays out", async () => {
    const carried = JSON.parse(JSON.stringify(held)) as Row[];
    held = [];
    await restore(carried);
    expect(states()).toEqual({ 2: "waiting", 4: "waiting", 5: "waiting" });
  });

  it("are refused where a row isn't one of the table's", async () => {
    await expect(restore([{ id: "7" }])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});
