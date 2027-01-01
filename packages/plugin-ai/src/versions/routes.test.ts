/**
 * What the versions route asks of the database: as many statements for an entry AI wrote many fields
 * of as for one, and none for somebody who may not change the entry.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { heldRows } from "../test-support/held-rows";

import { versionRoutes } from "./routes";

const FIELDS = Array.from({ length: 12 }, (_, at) => `field-${at}`);
const core = vi.hoisted(() => ({
  mayWrite: true,
  /** The fields of the entry its caller is shown and may change. */
  shown: [] as string[],
}));

vi.mock("@nextlyhq/plugin-sdk/db", async original => ({
  ...(await original<Record<string, unknown>>()),
  ...(await import("../test-support/held-rows")).conditions,
}));
vi.mock("@nextlyhq/plugin-sdk", async original => ({
  ...(await original<Record<string, unknown>>()),
  mayWriteEntry: () => Promise.resolve(core.mayWrite),
  aiFieldsShownTo: () => Promise.resolve(core.shown),
}));

const held = heldRows();

/** The route's answer about the entry `entry`, and the statements it took. */
async function asked(entry: string) {
  held.statements = 0;
  const response = await versionRoutes()[0]?.handler(
    new Request(`http://site.test/versions?collection=posts&entry=${entry}`),
    {
      db: held.db,
      user: { id: "ed" },
      caller: { identity: () => Promise.resolve({ user: { id: "ed" } }) },
    } as unknown as PluginRouteContext
  );
  if (response === undefined) throw new Error("the route answered nothing");
  const { items, meta } = (await response.json()) as {
    items: { field: string }[];
    meta: { total: number };
  };
  return {
    fields: items.map(({ field }) => field).sort(),
    total: meta.total,
    statements: held.statements,
  };
}

beforeEach(() => {
  core.mayWrite = true;
  core.shown = [...FIELDS];
  const record = (entryId: string, field: string) => ({
    id: `${entryId}-${field}`,
    collection: "posts",
    entryId,
    field,
    versionNo: 1,
    via: "draft",
    acceptedBy: null,
    suggestionId: null,
    taskOwner: "@test/words",
    taskName: "fill",
    taskVersion: 1,
    provider: "stub",
    model: "small",
    personId: "ed",
    agentId: null,
    agentName: null,
    runId: null,
    at: new Date("2026-12-01T00:00:00Z"),
  });
  held.rows = [
    record("one", "field-0"),
    ...FIELDS.map(field => record("many", field)),
  ];
});

describe("the versions route", () => {
  it("asks as many statements for an entry with many recorded fields as with one", async () => {
    const one = await asked("one");
    const many = await asked("many");
    expect(one).toMatchObject({ fields: ["field-0"], total: 1 });
    expect(many).toMatchObject({ fields: [...FIELDS].sort(), total: 12 });
    expect(many.statements).toBe(one.statements);
  });

  it("asks nothing of the record for somebody who may not change the entry, or is shown none of its fields", async () => {
    core.mayWrite = false;
    expect(await asked("many")).toEqual({
      fields: [],
      total: 0,
      statements: 0,
    });
    core.mayWrite = true;
    core.shown = [];
    expect(await asked("many")).toEqual({
      fields: [],
      total: 0,
      statements: 0,
    });
  });
});
