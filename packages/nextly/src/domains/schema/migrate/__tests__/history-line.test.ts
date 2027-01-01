/**
 * A project's migration history read as a line: each snapshot names the
 * migration it was written from. Migrations written without each other are
 * refused, with the files named, until a migration written after them
 * records the merge. Snapshots that name no parent of their own are never
 * refused.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import {
  BLANK_FILE_LINE,
  HISTORY_FORKED_REASON,
  MIGRATION_PLACE_STATED_TWICE_REASON,
  blankLineHeader,
  blankLineIn,
  blankMigrationNames,
  blankMigrationsWrittenFrom,
  forkedHistoryError,
  isBlankMigration,
  mergedBy,
  nothingToRecordNotice,
  refuseForkedHistory,
  refuseUnrecordableMerge,
  unrecordedMerges,
} from "../history-line";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-history-line-"));
  mkdirSync(join(dir, "meta"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A written migration: its file and its snapshot, recording `parent` where
 * one is given, and the branch ends it `merges`. `"none"` writes a snapshot
 * from before parents were recorded; `copiedFrom` one copied by hand from
 * that migration's.
 */
function migration(
  base: string,
  parent: string | null | "none",
  copiedFrom?: string,
  merges: string[] = [],
  tables: Record<string, string[]> = {}
): void {
  writeFileSync(join(dir, `${base}.sql`), "");
  writeFileSync(
    join(dir, "meta", `${base}.snapshot.json`),
    JSON.stringify({
      version: 1,
      snapshot: {
        tables: Object.entries(tables).map(([name, columns]) => ({
          name,
          columns: columns.map(column => ({ name: column, type: "text" })),
        })),
      },
      ...(parent === "none"
        ? {}
        : {
            parent,
            migration: copiedFrom ?? base,
            ...(merges.length > 0 ? { merges } : {}),
          }),
    })
  );
}

/** A blank migration: a `.sql` file alone, stating its place in its header. */
function blank(
  base: string,
  parent: string | null,
  merges: string[] = []
): void {
  writeFileSync(
    join(dir, `${base}.sql`),
    `-- Migration: ${base}\n${blankLineHeader({ parent, merges })}--\n-- UP\n`
  );
}

describe("the merges a migration history does not record", () => {
  it("finds none in a line, each migration written from the one before", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    migration("0003_c", "0002_b");

    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(await mergedBy(dir, "0003_c")).toEqual([]);
    await refuseForkedHistory(dir);
  });

  it("finds two migrations written from one parent, in file order", async () => {
    migration("0001_a", null);
    migration("0003_c", "0001_a");
    migration("0002_b", "0001_a");

    expect(await unrecordedMerges(dir)).toEqual([
      {
        parent: "0001_a",
        migrations: ["0002_b", "0003_c"],
        members: ["0002_b", "0003_c"],
        branches: [["0002_b"], ["0003_c"]],
        newest: ["0003_c"],
        overlap: [],
        blank: false,
      },
    ]);
  });

  it("finds two written each as the project's first, and three from one parent", async () => {
    migration("0001_a", null);
    migration("0002_b", null);
    expect((await unrecordedMerges(dir))[0]).toMatchObject({
      parent: null,
      migrations: ["0001_a", "0002_b"],
    });

    migration("0002_b", "0001_a");
    migration("0003_c", "0001_a");
    migration("0004_d", "0001_a");
    expect((await unrecordedMerges(dir))[0]).toMatchObject({
      parent: "0001_a",
      migrations: ["0002_b", "0003_c", "0004_d"],
      newest: ["0004_d"],
    });
  });

  it("is not settled by a migration that only follows one of the branches", async () => {
    migration("0001_p", null);
    migration("0002_a", "0001_p");
    migration("0003_b", "0001_p");
    // Written on `b`'s branch, without `a`: it follows `b` and records no merge.
    migration("0004_c", "0003_b");

    expect(await unrecordedMerges(dir)).toEqual([
      {
        parent: "0001_p",
        migrations: ["0002_a", "0003_b"],
        members: ["0002_a", "0003_b", "0004_c"],
        branches: [["0002_a"], ["0003_b", "0004_c"]],
        newest: ["0003_b", "0004_c"],
        overlap: [],
        blank: false,
      },
    ]);
  });

  it("names what both branches change: a column each touched, or a table each added", async () => {
    const posts = (...columns: string[]) => ({ dc_posts: ["id", ...columns] });
    migration("0001_p", null, undefined, [], posts("x"));
    // One branch renames `x` to `title`; the other drops `x`.
    migration("0002_a", "0001_p", undefined, [], posts("title"));
    migration("0003_b", "0001_p", undefined, [], posts());
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_posts.x"]);

    // Each adds a column of its own: nothing both change.
    migration("0002_a", "0001_p", undefined, [], posts("x", "color"));
    migration("0003_b", "0001_p", undefined, [], posts("x", "size"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);

    // Each adds the same table: the same change, written twice.
    migration("0002_a", "0001_p", undefined, [], {
      ...posts("x"),
      dc_tags: ["id"],
    });
    migration("0003_b", "0001_p", undefined, [], {
      ...posts("x"),
      dc_tags: ["id"],
    });
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_tags"]);
  });

  it.each([
    { first: "the drop", dropped: "0002_a", changed: "0003_b" },
    { first: "the change", dropped: "0003_b", changed: "0002_a" },
  ])(
    "names a table one branch drops and another changes, $first named first",
    async ({ dropped, changed }) => {
      const posts = { dc_posts: ["id"] };
      migration("0001_p", null, undefined, [], { ...posts, dc_tags: ["id"] });
      migration(dropped, "0001_p", undefined, [], posts);
      migration(changed, "0001_p", undefined, [], {
        ...posts,
        dc_tags: ["id", "rank"],
      });

      expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_tags"]);
      await expect(refuseUnrecordableMerge(dir)).rejects.toThrow(
        /0002_a\.sql and 0003_b\.sql.*They both change dc_tags/s
      );

      // A change to another table, one whose name begins the same included, is not to this one.
      migration(changed, "0001_p", undefined, [], {
        dc_posts: ["id", "size"],
        dc_tags: ["id"],
        dc_tags_x: ["id"],
      });
      expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
    }
  );

  it("names a field group one branch adds under its legacy name where another moves them all to the current names", async () => {
    const write = (
      base: string,
      parent: string | null,
      tables: Record<string, string[]>,
      names?: "current"
    ) => {
      writeFileSync(join(dir, `${base}.sql`), "");
      writeFileSync(
        join(dir, "meta", `${base}.snapshot.json`),
        JSON.stringify({
          snapshot: {
            tables: Object.entries(tables).map(([name, columns]) => ({
              name,
              columns: columns.map(column => ({ name: column, type: "text" })),
            })),
          },
          ...(names === undefined ? {} : { fieldGroupStorage: names }),
          parent,
          migration: base,
        })
      );
    };
    const legacy = { comp_card: ["id", "_component_type"] };
    const moved = { fg_card: ["id", "_field_group_type"] };
    write("0001_p", null, legacy);
    write("0002_a", "0001_p", moved, "current");
    write("0003_b", "0001_p", {
      ...legacy,
      comp_hero: ["id", "_component_type"],
    });
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["comp_hero"]);

    // One it already had and changes is changed by both: the move renames its table.
    write("0003_b", "0001_p", {
      comp_card: ["id", "_component_type", "caption"],
    });
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["comp_card"]);

    // A table that is no field group's is not moved.
    write("0003_b", "0001_p", { ...legacy, dc_tags: ["id"] });
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
  });

  it("names a field both branches translate, though the table lists it by its name alone", async () => {
    const write = (
      base: string,
      parent: string | null,
      translated: string[]
    ) => {
      writeFileSync(join(dir, `${base}.sql`), "");
      writeFileSync(
        join(dir, "meta", `${base}.snapshot.json`),
        JSON.stringify({
          snapshot: {
            tables: [
              {
                name: "dc_posts",
                columns: [{ name: "id", type: "text" }],
                localizedColumns: translated,
              },
            ],
          },
          parent,
          migration: base,
        })
      );
    };
    write("0001_p", null, ["title"]);
    write("0002_a", "0001_p", ["subtitle", "title"]);
    write("0003_b", "0001_p", ["summary", "subtitle", "title"]);
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([
      "dc_posts.subtitle",
    ]);

    // Each translates a field of its own.
    write("0003_b", "0001_p", ["summary", "title"]);
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
  });

  it("compares branches that started from different migrations from what both have", async () => {
    const posts = (...columns: string[]) => ({ dc_posts: ["id", ...columns] });
    migration("0001_p", null, undefined, [], posts());
    migration("0002_a", "0001_p", undefined, [], posts("color"));
    migration("0003_main", "0001_p", undefined, [], posts("height"));
    migration("0004_b", "0003_main", undefined, [], posts("height", "color"));
    const [merge] = await unrecordedMerges(dir);
    expect(merge.migrations).toEqual(["0002_a", "0003_main"]);
    expect(merge.overlap).toEqual(["dc_posts.color"]);

    // What the main line gained since is no change of the other branch's.
    migration("0004_b", "0003_main", undefined, [], posts("height", "size"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);

    // Three branches, no two of them from one migration.
    migration("0005_c", "0004_b", undefined, [], posts("height", "size", "x"));
    migration("0006_d", "0003_main", undefined, [], posts("height", "x"));
    const three = (await unrecordedMerges(dir))[0];
    expect(three.parent).toBeUndefined();
    expect(three.overlap).toEqual(["dc_posts.x"]);
    await expect(refuseUnrecordableMerge(dir)).rejects.toThrow(
      /They both change dc_posts\.x/
    );
  });

  it("takes as a branch's own change only what neither of two earlier branches both merged has", async () => {
    const posts = (...columns: string[]) => ({ dc_posts: ["id", ...columns] });
    migration("0001_p", null, undefined, [], posts());
    migration("0002_a", "0001_p", undefined, [], posts("a"));
    migration("0003_b", "0001_p", undefined, [], posts("b"));
    // Each records the merge for itself, and adds a column.
    migration("0004_c", "0003_b", undefined, ["0002_a"], posts("a", "b", "c"));
    migration("0005_d", "0003_b", undefined, ["0002_a"], posts("a", "b", "d"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);

    migration("0005_d", "0003_b", undefined, ["0002_a"], posts("a", "b", "c"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_posts.c"]);
  });

  it("finds a change both make to a table only one of two earlier branches had", async () => {
    const base = { dc_tags: ["id"] };
    migration("0001_p", null, undefined, [], base);
    const posts = (...columns: string[]) => ({
      dc_tags: ["id", "label"],
      dc_posts: ["id", ...columns],
    });
    migration("0002_a", "0001_p", undefined, [], { ...base, dc_posts: ["id"] });
    migration("0003_b", "0001_p", undefined, [], { dc_tags: ["id", "label"] });
    migration("0004_c", "0003_b", undefined, ["0002_a"], posts("color"));
    migration("0005_d", "0003_b", undefined, ["0002_a"], posts("color"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([
      "dc_posts.color",
    ]);

    migration("0005_d", "0003_b", undefined, ["0002_a"], posts("size"));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
  });

  it("names every file of a branch to delete, the translation files written with it among them", async () => {
    const posts = (...columns: string[]) => ({ dc_posts: ["id", ...columns] });
    const at = (seconds: string, name: string) =>
      `20270101_1000${seconds}_${name}`;
    const base = at("00_000", "base");
    migration(base, null, undefined, [], posts());
    const [first, second] = [at("01_000", "color"), at("02_000", "shade")];
    migration(first, base, undefined, [], posts("color"));
    migration(second, first, undefined, [], posts("color", "shade"));
    const other = at("03_000", "color_too");
    migration(other, base, undefined, [], posts("color"));
    const translations = [
      at("02_999", "shared_localization_posts"),
      at("03_001", "adds_localization_posts"),
      at("03_002", "unique_localization_posts"),
    ];
    for (const name of translations) {
      writeFileSync(
        join(dir, `${name}.sql`),
        `-- Migration: ${name}\n-- Localization: {"version":1}\n\n-- UP\n`
      );
    }
    // By hand, or of another run: no part of the branch.
    writeFileSync(join(dir, `${at("03_003", "by_hand")}.sql`), "-- UP\n");
    writeFileSync(
      join(dir, `${at("05_000", "adds_localization_tags")}.sql`),
      '-- Localization: {"version":1}\n-- UP\n'
    );

    const merges = await unrecordedMerges(dir);

    const ofOther = `${translations[0]}.sql, ${other}.sql, ${translations[1]}.sql and ${translations[2]}.sql`;
    expect(forkedHistoryError(merges)?.publicMessage).toContain(
      "They both change dc_posts.color, so they cannot both stay: " +
        `delete every file of one branch, with its snapshots (${first}.sql and ${second}.sql; or ${ofOther}), then run`
    );
    // Applied on one side, the other is the one to delete, whole.
    expect(
      forkedHistoryError(merges, new Set([base, first, second]))?.publicMessage
    ).toContain(`delete ${ofOther}, with their snapshots, then run`);
  });

  // A template's snapshot lists its collections and not its tables.
  it("says that nothing tells what branches change where their parent records no tables, and refuses", async () => {
    migration("0000_template", "none");
    writeFileSync(
      join(dir, "meta", "0000_template.snapshot.json"),
      JSON.stringify({ collections: [{ slug: "posts" }], singles: [] })
    );
    const both = { dc_posts: ["id"], dc_tags: ["id"] };
    migration("0001_a", "0000_template", undefined, [], {
      ...both,
      dc_posts: ["id", "size"],
    });
    migration("0002_b", "0000_template", undefined, [], {
      ...both,
      dc_tags: ["id", "rank"],
    });

    const said = await refuseUnrecordableMerge(dir).then(
      () => "recorded",
      (error: NextlyError) => error.publicMessage
    );

    expect(said).toContain(
      "The snapshot of 0000_template.sql records no tables, as a project template's does not, " +
        "so nothing says whether they change the same thing: delete one of them, with its snapshot, then run"
    );
    expect(said).not.toContain("both change");
  });

  it("names a table one branch's file makes again, as SQLite changes a column, where the other changes it", async () => {
    const rebuild = [
      "-- UP",
      'CREATE TABLE "__new_dc_posts" ("id" text PRIMARY KEY, "rank" integer NOT NULL);',
      'INSERT INTO "__new_dc_posts" ("id", "rank") SELECT "id", "rank" FROM "dc_posts";',
      'DROP TABLE "dc_posts";',
      'ALTER TABLE "__new_dc_posts" RENAME TO "dc_posts";',
    ].join("\n");
    migration("0001_p", null, undefined, [], { dc_posts: ["id", "rank"] });
    migration("0002_a", "0001_p", undefined, [], {
      dc_posts: ["id", "rank", "color"],
    });
    migration("0003_b", "0001_p", undefined, [], { dc_posts: ["id", "rank"] });
    writeFileSync(join(dir, "0003_b.sql"), rebuild);
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_posts"]);

    // In a dialect's own file too.
    writeFileSync(join(dir, "0003_b.sql"), "-- UP\nSELECT 1;");
    writeFileSync(join(dir, "0003_b.sqlite.sql"), rebuild);
    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_posts"]);

    // Made again only as it is rolled back, both apply.
    writeFileSync(
      join(dir, "0003_b.sqlite.sql"),
      `-- UP\nSELECT 1;\n-- DOWN\n${rebuild.slice(6)}`
    );
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
  });

  it("counts an index on a column as a change to that column", async () => {
    const posts = (columns: string[], indexed: string[]) => ({
      version: 1,
      snapshot: {
        tables: [
          {
            name: "dc_posts",
            columns: columns.map(name => ({ name, type: "text" })),
            indexes: indexed.map(column => ({
              name: `idx_${column}`,
              columns: [column],
            })),
          },
        ],
      },
    });
    const write = (base: string, parent: string | null, file: object) => {
      writeFileSync(join(dir, `${base}.sql`), "");
      writeFileSync(
        join(dir, "meta", `${base}.snapshot.json`),
        JSON.stringify({ ...file, parent, migration: base })
      );
    };
    write("0001_p", null, posts(["id", "x"], []));
    // One branch drops `x`; the other adds an index on it.
    write("0002_a", "0001_p", posts(["id"], []));
    write("0003_b", "0001_p", posts(["id", "x"], ["x"]));

    expect((await unrecordedMerges(dir))[0].overlap).toEqual(["dc_posts.x"]);

    // An index on another column is no change to `x`.
    write("0003_b", "0001_p", posts(["id", "x"], ["id"]));
    expect((await unrecordedMerges(dir))[0].overlap).toEqual([]);
  });

  it("keeps two migrations written from the same parent apart where that parent was removed", async () => {
    migration("0001_a", null);
    migration("0003_b", "0002_removed");
    migration("0004_c", "0002_removed");

    expect((await unrecordedMerges(dir))[0]).toMatchObject({
      parent: "0002_removed",
      migrations: ["0003_b", "0004_c"],
      // Nothing to compare them from: the parent's snapshot is gone.
      overlap: undefined,
    });
  });

  it("places a blank migration by its header: two written from the same history are a fork, and a blank written with both records them", async () => {
    migration("0001_a", null);
    expect(await blankLineIn(dir)).toEqual({ parent: "0001_a", merges: [] });
    blank("0002_seed", "0001_a");
    blank("0003_backfill", "0001_a");

    const [merge] = await unrecordedMerges(dir);
    expect(merge).toMatchObject({
      parent: "0001_a",
      migrations: ["0002_seed", "0003_backfill"],
      blank: true,
      overlap: undefined,
    });
    expect(forkedHistoryError([merge])?.publicMessage).toContain(
      "Run `nextly migrate:create --blank --name record_merge` to record that they apply in this order; if they change the same thing, delete one of them, with its snapshot"
    );

    // Written now, a blank migration stands after the newest and names the other end.
    expect(await blankLineIn(dir)).toEqual({
      parent: "0003_backfill",
      merges: ["0002_seed"],
    });
    blank("0004_record_merge", "0003_backfill", ["0002_seed"]);
    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("counts a blank migration that states no place as no part of the line, and one after a migration as accounted for by the next", async () => {
    migration("0001_a", null);
    writeFileSync(join(dir, "0002_old_blank.sql"), "-- Migration: old\n");
    blank("0003_seed", "0001_a");
    // The next generated migration is written from the newest snapshot and
    // names the blank one as the other end it was written with.
    expect(await mergedBy(dir, "0001_a")).toEqual(["0003_seed"]);
    migration("0004_b", "0001_a", undefined, ["0003_seed"]);

    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  // The one reading migrate:check judges a blank file by (`isBlankMigration`): the lines below
  // the runner's UP line are statements and their comments, so a Parent line there places
  // nothing, and migrate:check refuses the file until its author moves the line up.
  it("reads a blank migration's place in its header only, never from a Parent line below UP", async () => {
    migration("0001_a", null);
    blank("0002_seed", "0001_a");
    const below =
      "-- Migration: backfill\n-- UP\n-- Parent: 0001_a\nSELECT 1;\n";
    writeFileSync(join(dir, "0003_backfill.sql"), below);

    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(await blankLineIn(dir)).toEqual({ parent: "0002_seed", merges: [] });
    const withSnapshot = new Set(["0001_a"]);
    expect(
      Object.fromEntries(await blankMigrationsWrittenFrom(dir, withSnapshot))
    ).toEqual({ "0002_seed": ["0001_a"] });
    expect(isBlankMigration(below)).toBe(false);
    // Above UP, the same line places the file, for every reader alike.
    const above =
      "-- Migration: backfill\n-- Parent: 0001_a\n--\n-- UP\nSELECT 1;\n";
    writeFileSync(join(dir, "0003_backfill.sql"), above);
    expect(
      Object.fromEntries(await blankMigrationsWrittenFrom(dir, withSnapshot))
    ).toEqual({ "0002_seed": ["0001_a"], "0003_backfill": ["0001_a"] });
    expect(isBlankMigration(above)).toBe(true);
  });

  // A dialect's variant (`<base>.mysql.sql`) is the same migration as its base, as the runner
  // groups them: read once per group, a blank migration's variant is no second branch, and one
  // beside a snapshot is placed by that snapshot alone.
  it("reads one file per migration: a dialect's variant is no branch of its own", async () => {
    migration("0001_a", null);
    blank("0002_seed", "0001_a");
    writeFileSync(
      join(dir, "0002_seed.mysql.sql"),
      `-- Migration: 0002_seed\n${blankLineHeader({ parent: "0001_a", merges: [] })}--\n-- UP\n`
    );
    migration("0003_b", "0002_seed");
    writeFileSync(
      join(dir, "0003_b.mysql.sql"),
      `-- Migration: 0003_b\n${blankLineHeader({ parent: "0001_a", merges: [] })}--\n-- UP\n`
    );
    // A blank migration written only as a variant stands in the line by its group's name.
    writeFileSync(
      join(dir, "0004_tune.sqlite.sql"),
      `-- Migration: 0004_tune\n${blankLineHeader({ parent: "0003_b", merges: [] })}--\n-- UP\n`
    );

    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(await blankLineIn(dir)).toEqual({ parent: "0004_tune", merges: [] });
  });

  // A migration states its place once, in any of its files: a base file that states none (one
  // written before blank files stated a place) follows its variant's Parent line.
  it("places a blank migration by a Parent line only its dialect's variant states", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    writeFileSync(
      join(dir, "0003_seed.sql"),
      `-- Migration: 0003_seed\n${BLANK_FILE_LINE}\n--\n-- UP\n`
    );
    writeFileSync(
      join(dir, "0003_seed.mysql.sql"),
      `-- Migration: 0003_seed\n${blankLineHeader({ parent: "0001_a", merges: [] })}--\n-- UP\n`
    );

    const [merge] = await unrecordedMerges(dir);
    expect(merge).toMatchObject({
      parent: "0001_a",
      migrations: ["0002_b", "0003_seed"],
      blank: true,
    });
  });

  // Two files of one migration that state different places leave no one place to read: every
  // reader of the line refuses, naming both files and what each states, rather than following
  // either.
  it("refuses a migration whose base and variant state different places, naming both", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    blank("0003_seed", "0002_b");
    writeFileSync(
      join(dir, "0003_seed.mysql.sql"),
      `-- Migration: 0003_seed\n${blankLineHeader({ parent: "0001_a", merges: ["0002_b"] })}--\n-- UP\n`
    );

    const refusal = await unrecordedMerges(dir).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(refusal).toBeInstanceOf(NextlyError);
    expect(refusal).toMatchObject({
      code: "CONFLICT",
      logContext: { reason: MIGRATION_PLACE_STATED_TWICE_REASON },
    });
    const message = (refusal as NextlyError).publicMessage;
    expect(message).toContain(
      "`0003_seed.sql` states `-- Parent: 0002_b`, and `0003_seed.mysql.sql` states `-- Parent: 0001_a` `-- Merges: 0002_b`."
    );
    // `migrate:create` reads the same line for the place it writes from.
    await expect(blankLineIn(dir)).rejects.toMatchObject({
      logContext: { reason: MIGRATION_PLACE_STATED_TWICE_REASON },
    });
    await expect(mergedBy(dir, "0002_b")).rejects.toMatchObject({
      logContext: { reason: MIGRATION_PLACE_STATED_TWICE_REASON },
    });

    // Stated alike, or in one file only, the place is the migration's.
    writeFileSync(
      join(dir, "0003_seed.mysql.sql"),
      `-- Migration: 0003_seed\n${blankLineHeader({ parent: "0002_b", merges: [] })}--\n-- UP\n`
    );
    writeFileSync(join(dir, "0003_seed.sqlite.sql"), "-- UP\nSELECT 1;\n");
    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("takes the branch of the folder's newest snapshot as the newest, whichever end sorts last", async () => {
    migration("0001_p", null);
    migration("0005_a", "0001_p");
    // Written from `0005_a` on a machine whose clock was behind.
    migration("0002_c", "0005_a");
    migration("0004_b", "0001_p");

    expect((await unrecordedMerges(dir))[0]).toMatchObject({
      members: ["0002_c", "0004_b", "0005_a"],
      newest: ["0002_c", "0005_a"],
    });
  });

  it("finds none once a migration written with both in the folder records the merge", async () => {
    migration("0001_p", null);
    migration("0002_a", "0001_p");
    migration("0003_b", "0001_p");
    // What `migrate:create` records, written from the newest with the other there.
    expect(await mergedBy(dir, "0003_b")).toEqual(["0002_a"]);
    migration("0004_record_merge", "0003_b", undefined, ["0002_a"]);

    expect(await unrecordedMerges(dir)).toEqual([]);

    // And one written after it from `b`, without the record or what it
    // merged, is found against both.
    migration("0005_e", "0003_b");
    expect((await unrecordedMerges(dir))[0]).toMatchObject({
      members: ["0002_a", "0004_record_merge", "0005_e"],
      newest: ["0005_e"],
    });
  });

  it("trusts snapshots written before parents were recorded, in their file order", async () => {
    migration("0001_a", "none");
    migration("0002_b", "none");
    migration("0003_c", "none");
    // The first written since: it starts the chain.
    migration("0004_d", "0003_c");

    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("trusts a snapshot copied by hand for a hand-written migration", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    // `0002_b`'s snapshot under another name: it says nothing of this one's parent.
    migration("0003_data_only", "0001_a", "0002_b");
    migration("0004_c", "0003_data_only");

    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("does not count a migration against the one it was written from, though it is named before it", async () => {
    migration("0001_a", null);
    migration("0003_c", "0001_a");
    // Written from `0003_c`, on a machine whose clock was behind.
    migration("0002_b", "0003_c");

    expect(await unrecordedMerges(dir)).toEqual([]);
    // The next migration is written from the newest by name, and records
    // the one named before it.
    expect(await mergedBy(dir, "0003_c")).toEqual(["0002_b"]);
  });

  it("refuses nothing over a parent that is no longer in the folder", async () => {
    migration("0001_a", null);
    migration("0003_c", "0002_removed");

    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("counts no snapshot whose migration file was never written, and none in an empty folder", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    // A snapshot alone, as a writer stopped between its two files leaves it.
    writeFileSync(
      join(dir, "meta", "0003_c.snapshot.json"),
      JSON.stringify({
        version: 1,
        snapshot: { tables: [] },
        parent: "0001_a",
        migration: "0003_c",
      })
    );
    expect(await unrecordedMerges(dir)).toEqual([]);

    rmSync(join(dir, "meta"), { recursive: true });
    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(await mergedBy(dir, null)).toEqual([]);
  });
});

// The readers beside the line (`migrate:check`'s snapshot pairing, a left Builder save's settle)
// read a blank migration as the line does: once, with its dialect variants.
describe("the blank migrations of a folder, read once per migration with its variants", () => {
  it("marks a migration blank where any of its files carries the mark", async () => {
    writeFileSync(
      join(dir, "0001_seed.sql"),
      `-- Migration: seed\n${BLANK_FILE_LINE}\n-- UP\n`
    );
    writeFileSync(join(dir, "0001_seed.mysql.sql"), "-- UP\nSELECT 1;\n");
    writeFileSync(join(dir, "0002_tune.sql"), "-- UP\nSELECT 1;\n");
    writeFileSync(
      join(dir, "0002_tune.sqlite.sql"),
      `-- Migration: tune\n${blankLineHeader({ parent: null, merges: [] })}-- UP\n`
    );
    writeFileSync(join(dir, "0003_generated.sql"), "-- UP\nSELECT 1;\n");

    expect([...(await blankMigrationNames(dir, new Set()))].sort()).toEqual([
      "0001_seed",
      "0002_tune",
    ]);
  });

  // A settle must remove nothing a migration was written from, so where its files disagree it
  // takes every migration any of them names, and refuses nothing.
  it("names each by its migration, with every migration any of its files was written from", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    blank("0003_seed", "0002_b");
    writeFileSync(
      join(dir, "0003_seed.mysql.sql"),
      `-- Migration: 0003_seed\n${blankLineHeader({ parent: "0001_a", merges: [] })}-- UP\n`
    );
    // A migration with a snapshot is placed by it alone, whatever its variant's header says.
    migration("0004_c", "0002_b");
    writeFileSync(
      join(dir, "0004_c.mysql.sql"),
      `-- Migration: 0004_c\n${blankLineHeader({ parent: "0003_seed", merges: [] })}-- UP\n`
    );

    const writtenFrom = await blankMigrationsWrittenFrom(
      dir,
      new Set(["0001_a", "0002_b", "0004_c"])
    );
    expect([...writtenFrom.keys()]).toEqual(["0003_seed"]);
    expect(writtenFrom.get("0003_seed")?.slice().sort()).toEqual([
      "0001_a",
      "0002_b",
    ]);
  });
});

// A file removed between the folder's listing and its reading (a writer taking its own files
// back) is no file of the folder: every reader passes over it rather than failing. A link to
// nothing is listed and cannot be read, as such a file is.
describe("a migration file gone by the time it is read", () => {
  it("is passed over by the line, the blank marks and what blank migrations were written from", async () => {
    migration("0001_a", null);
    blank("0002_seed", "0001_a");
    symlinkSync(join(dir, "gone.sql"), join(dir, "0002_seed.mysql.sql"));

    expect(await unrecordedMerges(dir)).toEqual([]);
    expect([...(await blankMigrationNames(dir, new Set()))]).toEqual([
      "0002_seed",
    ]);
    expect(
      Object.fromEntries(await blankMigrationsWrittenFrom(dir, new Set()))
    ).toEqual({ "0002_seed": ["0001_a"] });
  });
});

describe("the refusal of a merge nothing records", () => {
  const merge = {
    parent: "0001_a",
    migrations: ["0002_b", "0003_c"],
    members: ["0002_b", "0003_c"],
    branches: [["0002_b"], ["0003_c"]],
    newest: ["0003_c"],
    overlap: [] as string[] | undefined,
    blank: false,
  };

  it("names both files and how to record the merge, where no database says which is applied", () => {
    const refusal = forkedHistoryError([merge]);

    expect(refusal?.logContext?.reason).toBe(HISTORY_FORKED_REASON);
    expect(refusal?.publicMessage).toBe(
      "Two migrations were written from 0001_a.sql: 0002_b.sql and 0003_c.sql. " +
        "Each was written without the others' changes, so none of them was applied: " +
        "nothing yet records them together. " +
        "Run `nextly migrate:create --name record_merge` to record the merge."
    );
  });

  it("says to delete one and write it again where both change the same thing, and never to record that", () => {
    const refusal = forkedHistoryError([{ ...merge, overlap: ["dc_posts.x"] }]);

    expect(refusal?.publicMessage).toContain(
      "They both change dc_posts.x, so they cannot both stay: " +
        "delete one of them, with its snapshot, then run `nextly migrate:create` " +
        "again so its change is written after the other."
    );
    // Of three, one stays.
    expect(
      forkedHistoryError([
        {
          ...merge,
          migrations: ["0002_b", "0003_c", "0004_d"],
          members: ["0002_b", "0003_c", "0004_d"],
          branches: [["0002_b"], ["0003_c"], ["0004_d"]],
          overlap: ["dc_posts.x"],
        },
      ])?.publicMessage
    ).toContain(
      "so they cannot all stay: delete all but one of them, with their snapshots, then run"
    );
    expect(refusal?.publicMessage).not.toContain("record_merge");

    // With one applied on the database read, the other is the one to delete.
    expect(
      forkedHistoryError(
        [{ ...merge, overlap: ["dc_posts.x"] }],
        new Set(["0003_c"])
      )?.publicMessage
    ).toContain("delete 0002_b.sql, with its snapshot, then run");
  });

  it("offers both where the branches share no parent to compare them from", () => {
    expect(
      forkedHistoryError([{ ...merge, parent: undefined, overlap: undefined }])
        ?.publicMessage
    ).toContain(
      "to record the merge; if they change the same thing, delete one of them, with its snapshot, instead, then run"
    );
  });

  it("names the one not applied, where the other is applied on the database read", () => {
    const refusal = forkedHistoryError([merge], new Set(["0001_a", "0003_c"]));

    expect(refusal?.publicMessage).toBe(
      "Two migrations were written from 0001_a.sql: 0002_b.sql and 0003_c.sql. " +
        "0003_c.sql is applied on this database, and 0002_b.sql was written without its " +
        "changes, so it was not applied. " +
        "Run `nextly migrate:create --name record_merge` to record the merge."
    );
  });

  it("refuses while a later migration of a branch is not applied, though each first one is", () => {
    const refusal = forkedHistoryError(
      [
        {
          ...merge,
          members: ["0002_b", "0003_c", "0004_d"],
          branches: [["0002_b"], ["0003_c", "0004_d"]],
        },
      ],
      new Set(["0002_b", "0003_c"])
    );

    expect(refusal?.publicMessage).toContain(
      "0002_b.sql and 0003_c.sql are applied on this database, and 0004_d.sql was written without their changes"
    );
  });

  it("refuses nothing where every one of them is already applied, or where there is none", () => {
    expect(
      forkedHistoryError([merge], new Set(["0001_a", "0002_b", "0003_c"]))
    ).toBeUndefined();
    expect(forkedHistoryError([])).toBeUndefined();
  });

  it("says they were written without each other where they do not share a parent", () => {
    expect(
      forkedHistoryError([{ ...merge, parent: undefined }])?.publicMessage
    ).toMatch(/^0002_b\.sql and 0003_c\.sql were written without each other\./);
  });
});

describe("what migrate:create refuses to record", () => {
  it("refuses branches that change the same thing, and lets through ones that do not", async () => {
    const posts = (...columns: string[]) => ({ dc_posts: ["id", ...columns] });
    migration("0001_p", null, undefined, [], posts("x"));
    migration("0002_a", "0001_p", undefined, [], posts("x", "color"));
    migration("0003_b", "0001_p", undefined, [], posts("x", "size"));
    await refuseUnrecordableMerge(dir);

    migration("0003_b", "0001_p", undefined, [], posts());
    migration("0002_a", "0001_p", undefined, [], posts("title"));
    await expect(refuseUnrecordableMerge(dir)).rejects.toMatchObject({
      publicMessage: expect.stringContaining(
        "They both change dc_posts.x"
      ) as unknown,
    });
  });
});

describe("what migrate:create says where it finds nothing to record", () => {
  it("names the migrations written without the newest where one of them is blank, since nothing says what it changes", async () => {
    migration("0001_a", null);
    blank("0002_b", "0001_a");
    migration("0003_c", "0001_a");

    expect(await nothingToRecordNotice(dir)).toBe(
      "Two migrations were written from 0001_a.sql: 0002_b.sql and 0003_c.sql. " +
        "The configuration is what 0003_c.sql records, so there is no merge to write. " +
        "0002_b.sql was written without it: if its change is the same, or no longer wanted, " +
        "delete it and its snapshot; if it is wanted, make the change in the configuration " +
        "and run `nextly migrate:create` again. To record that the blank migrations among " +
        "them apply in this order, run `nextly migrate:create --blank --name record_merge`."
    );
  });

  it("says nothing where every migration of the merge has a snapshot: the run records it", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");
    migration("0003_c", "0001_a");

    expect(await nothingToRecordNotice(dir)).toBeUndefined();
  });

  it("says nothing where the history is one line", async () => {
    migration("0001_a", null);
    migration("0002_b", "0001_a");

    expect(await nothingToRecordNotice(dir)).toBeUndefined();
  });
});
