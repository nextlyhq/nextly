/**
 * The suggestions in a backup are the ones that wait. A row in another state, a
 * decided one kept from before a decision took its row away, stays out of it,
 * and neither one in a backup nor one held here stops a restore. Over a
 * stand-in database that holds rows and answers the conditions asked of it.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { heldRows, type HeldRow as Row } from "../test-support/held-rows";

import { suggestionsArchiveTable } from "./archive";

vi.mock("@nextlyhq/plugin-sdk/db", async original => ({
  ...(await original<Record<string, unknown>>()),
  ...(await import("../test-support/held-rows")).conditions,
}));

const held = heldRows();
const ctx = { db: held.db } as unknown as PluginContext;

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
  jobId: null,
  openKey: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
});
const states = () =>
  Object.fromEntries(held.rows.map(({ id, state }) => [String(id), state]));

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
  held.rows = [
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
    held.rows = [row("1", "accepted"), row("2", "accepted")];
    await restore(carried);
    expect(states()).toEqual({
      1: "accepted",
      2: "waiting",
      4: "waiting",
      5: "waiting",
    });
  });

  it("are put back from a backup that holds a decided one too, which stays out", async () => {
    const carried = JSON.parse(JSON.stringify(held.rows)) as Row[];
    held.rows = [];
    await restore(carried);
    expect(states()).toEqual({ 2: "waiting", 4: "waiting", 5: "waiting" });
  });

  it("keep the job they are of, and name none where the backup was made before they did", async () => {
    held.rows = [
      { ...row("2", "waiting"), jobId: "job-1" },
      row("4", "waiting"),
    ];
    const [named, older] = await backedUp();
    const before: Row = { ...older };
    delete before["jobId"];
    held.rows = [];
    await restore([{ ...named }, before]);
    expect(held.rows.map(({ id, jobId }) => [id, jobId])).toEqual([
      ["2", "job-1"],
      ["4", null],
    ]);
  });

  it("are refused where a row isn't one of the table's", async () => {
    await expect(restore([{ id: "7" }])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});
