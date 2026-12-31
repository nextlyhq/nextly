/**
 * Where a removed entity's retirement stands, apart from the database: the
 * rule over the evidence, and the reading of the migrations folder that
 * gathers which files drop the entity's main table.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readRemovedFromCodeStates,
  removedFromCodeState,
  type RetirementAdapter,
} from "./removed-from-code-state";

describe("removedFromCodeState", () => {
  it("names migrate:create while its tables exist and no migration drops it", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: true,
        drops: [],
      })
    ).toEqual({ state: "not-dropped" });
  });

  it("names the unapplied file that drops it while its main table exists", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: true,
        drops: [
          { file: "20261027_100000_drop_pages.sql", ledger: "pending" },
          { file: "20261028_100000_drop_again.sql", ledger: "pending" },
        ],
      })
    ).toEqual({
      state: "drop-pending",
      migration: "20261027_100000_drop_pages.sql",
    });
  });

  it("is half-retired once an applied migration dropped its main table", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: false,
        drops: [{ file: "20261027_100000_drop_pages.sql", ledger: "applied" }],
      })
    ).toEqual({ state: "half-retired" });
  });

  it("names the file whose attempt stopped part way, whatever the attempt did to the main table", () => {
    // On MySQL each drop commits as it runs, so an attempt can stop before the main table's drop
    // or after it: the step is the same, and the missing table is not a lost one.
    for (const mainTablePresent of [true, false]) {
      expect(
        removedFromCodeState({
          migrationsRead: true,
          mainTablePresent,
          drops: [
            { file: "a_pending.sql", ledger: "pending" },
            { file: "b_stopped.sql", ledger: "stopped" },
          ],
        })
      ).toEqual({
        state: "attempt-stopped",
        migration: "b_stopped.sql",
        mainTablePresent,
      });
    }
  });

  it("is a lost table when the main table is gone and no applied migration dropped it", () => {
    // An unapplied drop beside it changes nothing: applying it would fail on the missing table.
    for (const drops of [[], [{ file: "a.sql", ledger: "pending" as const }]]) {
      expect(
        removedFromCodeState({
          migrationsRead: true,
          mainTablePresent: false,
          drops,
        })
      ).toEqual({ state: "table-lost" });
    }
  });

  it("names the applied drop whose retirement is not finished, rather than calling it half-retired", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: false,
        drops: [{ file: "a.sql", ledger: "applied", retires: true }],
      })
    ).toEqual({ state: "retirement-unfinished", migration: "a.sql" });
  });

  it("names the newest applied drop, where the table was made again and dropped again", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: false,
        drops: [
          { file: "a.sql", ledger: "applied", retires: true },
          { file: "b.sql", ledger: "applied", retires: true },
        ],
      })
    ).toEqual({ state: "retirement-unfinished", migration: "b.sql" });
  });

  it("names no step for an applied drop beside a snapshot that cannot be read", () => {
    // Whether `nextly migrate` finishes it is unknown, so neither it nor prune is named.
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: false,
        drops: [{ file: "a.sql", ledger: "applied", retires: "unread" }],
      })
    ).toEqual({ state: "other" });
  });

  it("names no step for a table back after an applied drop", () => {
    expect(
      removedFromCodeState({
        migrationsRead: true,
        mainTablePresent: true,
        drops: [{ file: "a.sql", ledger: "applied" }],
      })
    ).toEqual({ state: "other" });
  });
});

describe("removedFromCodeState, where the migrations could not be read", () => {
  it("names no step, rather than one the unread files may contradict", () => {
    // A server bundle without the migrations folder (a standalone build, a
    // serverless function) reads none of its files: "no migration drops it"
    // is then a guess, and `migrate:create` would write a second drop.
    for (const mainTablePresent of [true, false]) {
      expect(
        removedFromCodeState({
          migrationsRead: false,
          mainTablePresent,
          drops: [],
        })
      ).toEqual({ state: "other" });
    }
  });
});

describe("readRemovedFromCodeStates", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "removed-state-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** An adapter whose database holds exactly `tables`, and no ledger. */
  function adapterWith(tables: string[]): RetirementAdapter {
    return {
      dialect: "sqlite",
      tableExists: async name => tables.includes(name),
      getDrizzle: () => {
        throw new Error("no ledger to read");
      },
    };
  }

  it("finds the file whose UP section drops the main table, and not one whose DOWN does", async () => {
    // The migration that created the table drops it in its DOWN, which
    // `nextly migrate` never runs forward: read as a drop, the entity would
    // be told to run a migration that already applied.
    await writeFile(
      join(dir, "20261001_000000_create_pages.sql"),
      '-- UP\nCREATE TABLE "dc_pages" ("id" text);\n\n-- DOWN\nDROP TABLE "dc_pages";\n'
    );
    await writeFile(
      join(dir, "20261027_000000_drop_pages.sql"),
      '-- UP\nDROP TABLE "dc_pages";\n\n-- DOWN\nSELECT 1;\n'
    );
    // Another entity's drop names nothing of this one.
    await writeFile(
      join(dir, "20261028_000000_drop_other.sql"),
      '-- UP\nDROP TABLE "dc_other";\n'
    );

    const states = await readRemovedFromCodeStates({
      adapter: adapterWith(["dc_pages", "single_banner"]),
      migrationsDir: dir,
      entities: [
        { kind: "collection", slug: "pages", tableName: "dc_pages" },
        { kind: "single", slug: "banner", tableName: "single_banner" },
      ],
    });

    expect(states.get("collection:pages")).toEqual({
      state: "drop-pending",
      migration: "20261027_000000_drop_pages.sql",
    });
    expect(states.get("single:banner")).toEqual({ state: "not-dropped" });
  });

  it("does not count the drop inside a SQLite rebuild, which leaves the table there", async () => {
    const rebuild = [
      'CREATE TABLE "__new_dc_pages" ("id" text);',
      'INSERT INTO "__new_dc_pages" ("id") SELECT "id" FROM "dc_pages";',
      'DROP TABLE "dc_pages";',
      'ALTER TABLE "__new_dc_pages" RENAME TO "dc_pages";',
    ];
    const file = "20261027_000000_rebuild_pages.sql";
    const pages = [
      { kind: "collection" as const, slug: "pages", tableName: "dc_pages" },
    ];
    const read = async (tables: string[]) =>
      (
        await readRemovedFromCodeStates({
          adapter: adapterWith(tables),
          migrationsDir: dir,
          entities: pages,
        })
      ).get("collection:pages");

    await writeFile(join(dir, file), ["-- UP", ...rebuild, ""].join("\n"));
    expect(await read(["dc_pages"])).toEqual({ state: "not-dropped" });
    expect(await read([])).toEqual({ state: "table-lost" });

    // The control: a drop after the rebuild, in the same file, is one.
    await writeFile(
      join(dir, file),
      ["-- UP", ...rebuild, 'DROP TABLE "dc_pages";', ""].join("\n")
    );
    expect(await read(["dc_pages"])).toEqual({
      state: "drop-pending",
      migration: file,
    });
  });

  it("names no step when the migrations folder is missing or not a folder", async () => {
    const pages = [
      { kind: "collection" as const, slug: "pages", tableName: "dc_pages" },
    ];
    await writeFile(join(dir, "not-a-folder"), "");
    for (const migrationsDir of [
      join(dir, "absent"),
      join(dir, "not-a-folder"),
    ]) {
      const states = await readRemovedFromCodeStates({
        adapter: adapterWith(["dc_pages"]),
        migrationsDir,
        entities: pages,
      });
      expect(states.get("collection:pages")).toEqual({ state: "other" });
    }
  });

  it("still names migrate:create for a folder it reads that drops nothing", async () => {
    // The control: an empty folder is read, and says no migration drops it.
    const states = await readRemovedFromCodeStates({
      adapter: adapterWith(["dc_pages"]),
      migrationsDir: dir,
      entities: [{ kind: "collection", slug: "pages", tableName: "dc_pages" }],
    });
    expect(states.get("collection:pages")).toEqual({ state: "not-dropped" });
  });

  it("reads nothing when no entity is removed", async () => {
    const states = await readRemovedFromCodeStates({
      adapter: {
        dialect: "sqlite",
        tableExists: () => {
          throw new Error("read the database with nothing to describe");
        },
        getDrizzle: () => {
          throw new Error("read the ledger with nothing to describe");
        },
      },
      migrationsDir: join(dir, "absent"),
      entities: [],
    });
    expect(states.size).toBe(0);
  });
});
