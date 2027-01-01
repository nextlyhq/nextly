import type { SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Deletion } from "../data-loss-consent";
import { deletionsDone, deletionsDoneLines } from "../deletions-done";

const posts = {
  of: { kind: "collection" as const, slug: "posts" },
  owner: "dc_posts",
};
const rowsIn = (table: string, count?: number): Deletion => ({
  kind: "rows",
  table,
  ...posts,
  reason: "its rows",
  ...(count === undefined ? {} : { count }),
});
const listedUnder = (label: string, ...deletions: Deletion[]) =>
  new Map(deletions.map(deletion => [deletion, label]));
const applied = () => Promise.resolve(true);

/**
 * A SQLite connection holding `tables`, each count of one answered by `count`, which is given the
 * values the count looks for too: the kind, then the slug.
 */
function connection(
  tables: readonly string[],
  count: (table: string, params: readonly unknown[]) => number
) {
  const sqlite = new SQLiteDialect();
  return {
    all: (query: SQL) => {
      const { sql: text, params } = sqlite.sqlToQuery(query);
      if (text.includes("sqlite_master")) {
        return tables
          .filter(name => params.includes(name))
          .map(name => ({ name }));
      }
      return [{ n: count(/FROM "([^"]+)"/.exec(text)?.[1] ?? "", params) }];
    },
  };
}

/** The adapter of a command that reads no field-group values for the entity but those in `comp_seo`. */
function adapterHolding(rows: number) {
  return {
    dialect: "sqlite" as const,
    listTables: vi.fn().mockResolvedValue(["comp_seo"]),
    tableExists: vi.fn().mockResolvedValue(false),
    delete: vi.fn(),
    getDrizzle: vi.fn(() => ({
      all: () =>
        ["id", "_parent_id", "_parent_table"].map((name, cid) => ({
          tbl: "comp_seo",
          cid,
          name,
          type: "TEXT",
          notnull: 0,
          dflt_value: null,
          pk: 0,
        })),
    })),
    executeQuery: vi.fn().mockResolvedValue([{ n: rows }]),
    // No schema registers `comp_seo`, so what is nested below it cannot be read.
    select: vi.fn((table: string) =>
      table === "comp_seo"
        ? Promise.reject(new Error("not found in schema registry"))
        : Promise.resolve([])
    ),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("what a run's log says of the rows an entity had in shared tables", () => {
  it("says rows nobody could count were not checked, not that they are still there", async () => {
    const judged = listedUnder(
      "0002_retired.sql",
      rowsIn("nextly_version_pins", 3),
      rowsIn("nextly_version_views", 2),
      rowsIn("nextly_media_usage", 1)
    );

    const done = await deletionsDone(judged, {
      db: connection(
        ["nextly_version_pins", "nextly_version_views", "nextly_media_usage"],
        table => {
          if (table === "nextly_version_pins") throw new Error("timed out");
          return table === "nextly_version_views" ? 2 : 0;
        }
      ),
      dialect: "sqlite",
      adapter: adapterHolding(0),
      ran: applied,
    });

    expect(done.deleted).toEqual([rowsIn("nextly_media_usage", 1)]);
    expect(done.kept).toMatchObject([
      { table: "nextly_version_views", count: 2 },
    ]);
    // Without the count it had before the run, which says nothing of what is there now.
    expect(done.unchecked).toEqual([rowsIn("nextly_version_pins")]);
    const lines = deletionsDoneLines(done, each => judged.get(each));
    const at = lines.findIndex(line => line.startsWith("Could not be checked"));
    expect(lines[at]).toBe(
      "Could not be checked, so they may still be in the database (1 item):"
    );
    expect(lines.slice(at + 1).join("\n")).toContain("nextly_version_pins");
    expect(lines.slice(0, at).join("\n")).not.toContain("nextly_version_pins");
  });

  it("says archived translations were not checked where one names no kind of entity", async () => {
    const judged = listedUnder(
      "0002_retired.sql",
      rowsIn("nextly_i18n_archive", 4)
    );

    const done = await deletionsDone(judged, {
      db: connection(["nextly_i18n_archive"], (_table, params) =>
        params.includes("unknown") ? 1 : 0
      ),
      dialect: "sqlite",
      adapter: adapterHolding(0),
      ran: applied,
    });

    expect(done).toEqual({
      deleted: [],
      kept: [],
      unchecked: [rowsIn("nextly_i18n_archive")],
    });
  });

  it("says field-group values nested in ones still there are there too, uncounted", async () => {
    const judged = listedUnder("0002_retired.sql", rowsIn("comp_seo", 2));

    const done = await deletionsDone(judged, {
      db: connection([], () => 0),
      dialect: "sqlite",
      adapter: adapterHolding(2),
      ran: applied,
    });

    expect(done.deleted).toEqual([]);
    expect(done.unchecked).toEqual([]);
    expect(done.kept).toMatchObject([
      { table: "comp_seo", count: 2 },
      { reason: "the field-group values nested in them" },
    ]);
  });

  it("names nothing twice that it could not check, and nothing the run did not list", async () => {
    const judged = listedUnder(
      "0002_retired.sql",
      rowsIn("nextly_version_pins", 3),
      rowsIn("nextly_version_views", 2)
    );

    // No table can be looked for, so every count of every shared table fails.
    const done = await deletionsDone(judged, {
      db: {
        all: () => {
          throw new Error("connection lost");
        },
      },
      dialect: "sqlite",
      adapter: undefined,
      ran: applied,
    });

    expect(done).toEqual({
      deleted: [],
      kept: [],
      unchecked: [
        rowsIn("nextly_version_pins"),
        rowsIn("nextly_version_views"),
      ],
    });
  });
});

describe("how long a run's log waits for a database that does not answer", () => {
  it("waits five seconds in all, however many entities the run retired", async () => {
    vi.useFakeTimers();
    const never = () => new Promise<never>(() => undefined);
    const judged = new Map<Deletion, string>();
    for (let n = 0; n < 10; n += 1) {
      const slug = `posts_${String(n)}`;
      judged.set(
        {
          kind: "rows",
          table: "nextly_version_pins",
          owner: `dc_${slug}`,
          of: { kind: "collection", slug },
          count: 1,
        },
        "0002_retired.sql"
      );
      judged.set({ kind: "table", table: `dc_${slug}` }, "0002_retired.sql");
    }
    const ran = vi.fn(never);
    const settled = vi.fn();

    void deletionsDone(judged, {
      db: { execute: never, transaction: never },
      dialect: "postgresql",
      adapter: undefined,
      ran,
    }).then(settled);

    await vi.advanceTimersByTimeAsync(4_900);
    // CONTROL: it does wait, so the time below is a limit and not a read that never started.
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toHaveBeenCalledTimes(1);
    const [done] = settled.mock.calls[0] as [
      Awaited<ReturnType<typeof deletionsDone>>,
    ];
    expect(done.deleted).toEqual([]);
    expect(done.kept).toEqual([]);
    expect(done.unchecked).toHaveLength(20);
  });
});

describe("what a run's log says of a table", () => {
  const gone: Deletion = { kind: "table", table: "dc_posts" };
  const read = (tables: string[], ran: boolean) =>
    deletionsDone(listedUnder("0002_retired.sql", gone), {
      db: connection(tables, () => 0),
      dialect: "sqlite",
      adapter: undefined,
      ran: () => Promise.resolve(ran),
    });

  it("looks for it where its file did not run to its end", async () => {
    expect(await read([], true)).toMatchObject({ deleted: [gone] });
    expect(await read([], false)).toMatchObject({ deleted: [gone], kept: [] });
    expect(await read(["dc_posts"], false)).toEqual({
      deleted: [],
      kept: [gone],
      unchecked: [],
    });
  });
});
