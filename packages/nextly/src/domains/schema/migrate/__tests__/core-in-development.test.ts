/**
 * What the comparison of the core tables names as a change, and how long a development start waits
 * for a busy table.
 *
 * The live columns are given as each server reports them, so a server this run cannot reach is
 * covered by its spelling: one that stores JSON as `longtext` and says so holds what is declared,
 * and must not read as behind at every start.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import type { DeclaredUnique } from "../../../../schemas/_internal/drizzle-to-tablespec";
import { getCoreSchema } from "../../../../schemas/core-schema";
import type {
  ColumnSpec,
  IndexSpec,
  NextlySchemaSnapshot,
} from "../../pipeline/diff/types";
import { deleteRulesBehind } from "../core-delete-rules";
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
  const slug = { name: "slug", type: "text", nullable: true };
  const kind = { name: "kind", type: "text", nullable: true };
  /** The table with `columns`, and the unique indexes the database holds on it. */
  const shaped = (
    columns: ColumnSpec[],
    held: Partial<IndexSpec>[] = []
  ): NextlySchemaSnapshot => ({
    tables: [
      {
        name: "nextly_jobs",
        columns: [id, ...columns],
        indexes: held.map(index => ({
          name: "held",
          columns: [],
          unique: true,
          ...index,
        })),
      },
    ],
  });
  const declares = (...uniques: Partial<DeclaredUnique>[]) =>
    new Map([
      [
        "nextly_jobs",
        uniques.map(unique => ({
          name: undefined,
          columns: [],
          partial: false,
          ...unique,
        })),
      ],
    ]);
  const nothing = declares();

  it.each<[string, ColumnSpec, string[]]>([
    ["starts empty", kind, []],
    ["has a default", { ...kind, nullable: false, default: "'a'" }, []],
    [
      "a write must fill",
      { ...kind, nullable: false },
      ["nextly_jobs.kind (new, and required without a default)"],
    ],
  ])("judges a new column that %s", (_name, added, risky) => {
    expect(
      riskyChangesBetween(shaped([slug]), shaped([slug, added]), nothing)
    ).toEqual(risky);
  });

  it("names what becomes unique over columns that are there, and nothing over a new one that starts empty", () => {
    expect(
      riskyChangesBetween(
        shaped([slug]),
        shaped([slug]),
        declares({ columns: ["slug"] })
      )
    ).toEqual(["nextly_jobs (slug becomes unique)"]);
    const onKind = declares({ columns: ["kind"] });
    expect(
      riskyChangesBetween(shaped([slug]), shaped([slug, kind]), onKind)
    ).toEqual([]);
    // A default gives every old row the same value, whether or not the column may be empty.
    for (const nullable of [false, true]) {
      expect(
        riskyChangesBetween(
          shaped([slug]),
          shaped([slug, { ...kind, nullable, default: "'a'" }]),
          onKind
        ),
        `nullable: ${nullable}`
      ).toEqual(["nextly_jobs (kind becomes unique)"]);
    }
  });

  it("takes a constraint for held where any index over its columns is, whatever its name", () => {
    const both = declares({ name: "uq_slug_kind", columns: ["slug", "kind"] });
    const table = shaped([slug, kind]);
    expect(
      riskyChangesBetween(
        shaped([slug, kind], [{ columns: ["kind", "slug"] }]),
        table,
        both
      )
    ).toEqual([]);
    expect(
      riskyChangesBetween(
        shaped([slug, kind], [{ columns: ["slug"] }]),
        table,
        both
      )
    ).toEqual(["nextly_jobs (slug, kind becomes unique)"]);
  });

  it("tells an index over some rows by its name, and not by its name alone", () => {
    const some = declares({
      name: "uq_open_slug",
      columns: ["slug"],
      partial: true,
    });
    const other = { name: "uq_done_slug", columns: ["slug"], where: "done" };
    expect(
      riskyChangesBetween(shaped([slug], [other]), shaped([slug]), some)
    ).toEqual(["nextly_jobs (slug becomes unique)"]);
    expect(
      riskyChangesBetween(
        shaped([slug], [other, { ...other, name: "uq_open_slug" }]),
        shaped([slug]),
        some
      )
    ).toEqual([]);
    // Its name on other columns, or on every row, is another index, which the push replaces.
    for (const another of [
      { ...other, name: "uq_open_slug", columns: ["id"] },
      { name: "uq_open_slug", columns: ["slug"] },
    ]) {
      expect(
        riskyChangesBetween(shaped([slug], [another]), shaped([slug]), some),
        JSON.stringify(another)
      ).toEqual(["nextly_jobs (slug becomes unique)"]);
    }
    // Nor does an index over some rows hold what covers them all.
    expect(
      riskyChangesBetween(
        shaped([slug], [other]),
        shaped([slug]),
        declares({ columns: ["slug"] })
      )
    ).toEqual(["nextly_jobs (slug becomes unique)"]);
  });

  it("names a change of type too, and nothing for a new table", () => {
    const later = { ...slug, type: "json" };
    expect(
      riskyChangesBetween(shaped([slug]), shaped([later]), nothing)
    ).toEqual(["nextly_jobs.slug (type changes from text to json)"]);
    expect(
      riskyChangesBetween(
        { tables: [] },
        shaped([slug]),
        declares({ columns: ["slug"] })
      )
    ).toEqual([]);
  });
});

describe("deleteRulesBehind", () => {
  let desired: NextlySchemaSnapshot;
  // The declarations are read for one dialect at a time, once loaded.
  beforeAll(async () => {
    await loadDialectTables("mysql");
    desired = getCoreSchema("mysql", {});
  });
  /** The folders table as declared, its creator's key under `onDelete` and the creator as given. */
  const live = (onDelete: string, nullable: boolean): NextlySchemaSnapshot => ({
    tables: desired.tables
      .filter(table => table.name === "media_folders")
      .map(table => ({
        ...table,
        columns: table.columns.map(each =>
          each.name === "created_by" ? { ...each, nullable } : each
        ),
        foreignKeys: [
          {
            name: "media_folders_created_by_users_id_fk",
            columns: ["created_by"],
            referencesTable: "users",
            referencesColumns: ["id"],
            onDelete,
            onUpdate: "no action",
          },
        ],
      })) as NextlySchemaSnapshot["tables"],
  });

  it.each<[string, string, boolean, string[]]>([
    ["is as declared", "set null", true, []],
    [
      "has the earlier rule",
      "cascade",
      false,
      [
        "media_folders.created_by (deleting its user empties it and keeps the row)",
      ],
    ],
    // As an upgrade stopped between the two leaves it.
    [
      "has the new rule and still refuses to be empty",
      "set null",
      false,
      ["media_folders.created_by (may be empty)"],
    ],
  ])("judges a creator that %s", (_name, onDelete, nullable, behind) => {
    expect(
      deleteRulesBehind(live(onDelete, nullable), desired, "mysql")
    ).toEqual(behind);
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
