/**
 * What the comparison of the core tables names as a change, and how long a development start waits
 * for a busy table.
 *
 * The live columns are given as each server reports them, so a server this run cannot reach is
 * covered by its spelling: one that stores JSON as `longtext` and says so holds what is declared,
 * and must not read as behind at every start.
 */
import { describe, expect, it } from "vitest";

import { startBusyTableBounds } from "../core-in-development";
import { columnChangesBetween } from "../core-reconcile";

const column = (type: string, nullable = true) => ({
  name: "payload",
  type,
  nullable,
});
const tables = (type: string, nullable?: boolean) => ({
  tables: [{ name: "nextly_jobs", columns: [column(type, nullable)] }],
});

describe("columnChangesBetween", () => {
  it("names a type that differs, from and to", () => {
    expect(columnChangesBetween(tables("text"), tables("json"))).toEqual([
      "nextly_jobs.payload (type changes from text to json)",
    ]);
  });

  it("names a wider column than declared, which the reconcile narrows", () => {
    expect(columnChangesBetween(tables("longtext"), tables("text"))).toEqual([
      "nextly_jobs.payload (type changes from longtext to text)",
    ]);
  });

  it("names a column that becomes required, and none that stops being", () => {
    const optional = tables("json", true);
    const required = tables("json", false);
    expect(columnChangesBetween(optional, required)).toEqual([
      "nextly_jobs.payload (becomes required)",
    ]);
    expect(columnChangesBetween(required, optional)).toEqual([]);
  });

  it("names no change where JSON is stored and reported as longtext", () => {
    expect(columnChangesBetween(tables("longtext"), tables("json"))).toEqual(
      []
    );
  });
});

describe("startBusyTableBounds", () => {
  it.each([
    ["20 seconds in all by default", {}, 5_000, 20_000],
    ["the total given", { NEXTLY_LOCK_TIMEOUT_TOTAL: "40" }, 5_000, 40_000],
    ["one long try given alone", { NEXTLY_LOCK_TIMEOUT: "30" }, 30_000, 30_000],
  ])("waits %s", (_name, env, tryMs, totalMs) => {
    expect(startBusyTableBounds(env)).toEqual({ tryMs, totalMs });
  });
});
