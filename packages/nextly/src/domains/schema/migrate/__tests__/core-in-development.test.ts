/**
 * What the comparison of the core tables names as a change, and how long a development start waits
 * for a busy table.
 *
 * The live columns are given as each server reports them, so a server this run cannot reach is
 * covered by its spelling: one that stores JSON as `longtext` and says so holds what is declared,
 * and must not read as behind at every start.
 */
import { describe, expect, it } from "vitest";

import type {
  ColumnSpec,
  NextlySchemaSnapshot,
} from "../../pipeline/diff/types";
import { startBusyTableBounds } from "../core-in-development";
import { columnChangesBetween, riskyChangesBetween } from "../core-reconcile";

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

describe("riskyChangesBetween", () => {
  const id = { name: "id", type: "text", nullable: false, primaryKey: true };
  const shaped = (
    columns: ColumnSpec[],
    unique: string[][] = []
  ): NextlySchemaSnapshot => ({
    tables: [
      {
        name: "nextly_jobs",
        columns: [id, ...columns],
        indexes: unique.map(of => ({
          name: `uq_${of.join("_")}`,
          columns: of,
          unique: true,
        })),
      },
    ],
  });
  const slug = { name: "slug", type: "text", nullable: true };
  const kind = { name: "kind", type: "text", nullable: true };

  it.each<[string, ColumnSpec, string[]]>([
    ["starts empty", kind, []],
    ["has a default", { ...kind, nullable: false, default: "'a'" }, []],
    [
      "a write must fill",
      { ...kind, nullable: false },
      ["nextly_jobs.kind (new, and required without a default)"],
    ],
  ])("judges a new column that %s", (_name, added, risky) => {
    expect(riskyChangesBetween(shaped([slug]), shaped([slug, added]))).toEqual(
      risky
    );
  });

  it("names a unique index over columns that are there, and none over a new one that starts empty", () => {
    expect(
      riskyChangesBetween(shaped([slug]), shaped([slug], [["slug"]]))
    ).toEqual(["nextly_jobs (slug becomes unique)"]);
    expect(
      riskyChangesBetween(shaped([slug]), shaped([slug, kind], [["kind"]]))
    ).toEqual([]);
    // A default gives every old row the same value, whether or not the column may be empty.
    for (const nullable of [false, true]) {
      expect(
        riskyChangesBetween(
          shaped([slug]),
          shaped([slug, { ...kind, nullable, default: "'a'" }], [["kind"]])
        ),
        `nullable: ${nullable}`
      ).toEqual(["nextly_jobs (kind becomes unique)"]);
    }
  });

  it("names a change of type too, and nothing for a new table", () => {
    const later = { ...slug, type: "json" };
    const fresh: NextlySchemaSnapshot = {
      tables: [{ name: "nextly_later", columns: [id], indexes: [] }],
    };
    expect(riskyChangesBetween(shaped([slug]), shaped([later]))).toEqual([
      "nextly_jobs.slug (type changes from text to json)",
    ]);
    expect(riskyChangesBetween({ tables: [] }, fresh)).toEqual([]);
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
