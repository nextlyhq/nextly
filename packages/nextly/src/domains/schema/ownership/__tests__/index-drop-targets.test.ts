/**
 * Which drops by name a migration file makes (`indexDropTargets`), and what each may reach on the
 * database the file runs on (`judgeIndexDrops`): nothing, or the index it was written for. What
 * stands is given here; `standing-objects.ts` reads it, which the integration tests of
 * `nextly migrate` run against each database.
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it } from "vitest";

import { splitSqlStatements } from "../../migrate/split-sql";
import { guardedIndexDropStatements } from "../../migrate-create/leftover-unique-indexes";
import type { NextlySchemaSnapshot } from "../../pipeline/diff/types";
import type { StandingObject } from "../../pipeline/standing-objects";
import {
  indexDropTargets,
  judgeIndexDrops,
  type IndexDropTarget,
} from "../index-drop-targets";

const TABLE = "dc_posts";
const NAME = "posts_code_key";
const DIALECTS = ["postgresql", "mysql", "sqlite"] as const;

const LEFTOVER: IndexDropTarget = {
  kind: "leftover",
  table: TABLE,
  index: NAME,
  column: "code",
};
const GOING: IndexDropTarget = { ...LEFTOVER, kind: "going" };

/** The index the file was written for, with what a case changes of it. */
const index = (change: Partial<StandingObject> = {}): StandingObject =>
  ({
    kind: "index",
    table: TABLE,
    name: NAME,
    columns: ["code"],
    unique: true,
    neededBy: [],
    ...change,
  }) as StandingObject;

const judged = (
  target: IndexDropTarget,
  standing: StandingObject[],
  dialect: SupportedDialect = "postgresql"
) =>
  judgeIndexDrops({
    db: undefined,
    dialect,
    entity: "Migration 0002_code_not_unique.sql",
    drops: [target],
    read: () => Promise.resolve(standing),
  });

describe("judgeIndexDrops: a drop by name reaches only the index it was written for", () => {
  it("runs, saying nothing, where nothing has the name", async () => {
    expect(await judged(LEFTOVER, [])).toEqual({ notices: [] });
  });

  it("runs where the index holds that one column unique, and names it, the table, the column and what changes", async () => {
    const { refusal, notices } = await judged(LEFTOVER, [index()]);
    expect(refusal).toBeUndefined();
    expect(notices).toEqual([
      `drops the unique index ${NAME} on ${TABLE} (code), which Nextly did not name. Values in ${TABLE}.code will no longer have to be unique`,
    ]);
  });

  it.each([
    ["on a table of another case", index({ table: "dc_Posts" })],
    ["on a column of another case", index({ columns: ["Code"] })],
  ])(
    "takes the index %s for another on PostgreSQL, and for the same on MySQL and SQLite",
    async (_, found) => {
      const { refusal } = await judged(LEFTOVER, [found]);
      expect(refusal?.publicMessage).toContain("no migration file ran");
      for (const dialect of ["mysql", "sqlite"] as const) {
        expect(
          (await judged(LEFTOVER, [found], dialect)).refusal
        ).toBeUndefined();
      }
    }
  );

  it("runs for a table and a column whose own names have capitals", async () => {
    const target = { ...LEFTOVER, table: "Posts", column: "Code" };
    const found = index({ table: "Posts", columns: ["Code"] });
    expect((await judged(target, [found])).refusal).toBeUndefined();
  });

  it("names no departed plugin's index here: the data-loss consent does", async () => {
    expect(await judged(GOING, [index({ unique: false })])).toEqual({
      notices: [],
    });
  });

  it.each<[string, StandingObject, string]>([
    [
      "another column",
      index({ columns: ["title"] }),
      `a unique index on ${TABLE} (title)`,
    ],
    ["another table", index({ table: "dc_pages" }), "dc_pages (code)"],
    [
      "that column and another",
      index({ columns: ["code", "tenant"] }),
      "(code, tenant)",
    ],
    [
      "more than whole columns",
      index({ columns: undefined }),
      "over more than its whole columns",
    ],
    [
      "the column, not unique",
      index({ unique: false }),
      "an index that is not unique",
    ],
    [
      "something that is not an index",
      { kind: "other", what: `a CHECK constraint on ${TABLE}` },
      `a CHECK constraint on ${TABLE}`,
    ],
  ])("refuses the run where the name is %s", async (_, found, said) => {
    const { refusal, notices } = await judged(LEFTOVER, [found]);
    expect(notices).toEqual([]);
    const message = refusal?.publicMessage ?? "";
    expect(message).toContain("Migration 0002_code_not_unique.sql");
    expect(message).toContain(said);
    expect(message).toContain(`${TABLE} (code)`);
    expect(message).toContain("no migration file ran");
    expect(message).toContain("--step 1");
    // SQLite has no statement that renames an index.
    expect(message).toContain("drop it and make it again under another name");
    expect(message).toContain("take its drop out of the file");
    expect(refusal?.logContext).toMatchObject({
      reason: "field-change-removes-others-elements",
      indexes: [{ table: TABLE, name: NAME }],
    });
  });

  it("refuses where the right index stands beside something else of the name", async () => {
    const { refusal } = await judged(LEFTOVER, [
      index(),
      { kind: "other", what: `a CHECK constraint on ${TABLE}` },
    ]);
    expect(refusal?.publicMessage).toContain("a CHECK constraint");
  });

  it("refuses the right index where a foreign key needs it, naming the key", async () => {
    const { refusal } = await judged(LEFTOVER, [
      index({ neededBy: ["the foreign key c_code_fkey of comments"] }),
    ]);
    expect(refusal?.publicMessage).toContain(
      "the foreign key c_code_fkey of comments"
    );
    expect(refusal?.publicMessage).toContain("no migration file ran");
    expect(refusal?.publicMessage).toContain("--step 1");
  });

  it("runs on MySQL where the file itself makes the index the key can use, and there alone", async () => {
    const needed = index({ neededBy: ["the foreign key a_fk of posts"] });
    const target = { ...LEFTOVER, indexedAfter: true };
    expect((await judged(target, [needed], "mysql")).refusal).toBeUndefined();
    for (const dialect of ["postgresql", "sqlite"] as const) {
      expect((await judged(target, [needed], dialect)).refusal).toBeDefined();
    }
  });

  it("refuses anything of the name where the file's column is not certain, and runs where nothing has it", async () => {
    const uncertain = { ...LEFTOVER, column: undefined };
    const { refusal } = await judged(uncertain, [index()]);
    expect(refusal?.publicMessage).toContain("does not say for certain");
    expect(refusal?.publicMessage).toContain("drop it by hand");
    expect((await judged(uncertain, [])).refusal).toBeUndefined();
  });
});

/** `posts` and `pages`, holding each of `unique` unique by Nextly's own index. */
const snapshot = (
  unique: readonly string[],
  columns: readonly string[] = ["code", "title"]
): NextlySchemaSnapshot => ({
  tables: [TABLE, "dc_pages"].map(name => ({
    name,
    columns: columns.map(column => ({
      name: column,
      type: "text",
      nullable: true,
    })),
    indexes: unique
      .filter(() => name === TABLE)
      .map(column => ({
        name: `uq_${name}_${column}`,
        columns: [column],
        unique: true,
      })),
  })),
});

/** The generator's drop as a file holds it; `columns` empty is MySQL's text before it named one. */
const dropOf = (
  dialect: SupportedDialect,
  name: string,
  columns: string[] = [],
  table = TABLE
) =>
  splitSqlStatements(
    guardedIndexDropStatements(dialect, table, { name, columns, unique: true })
      .map(statement => `${statement};`)
      .join("\n"),
    dialect
  );

describe.each(DIALECTS)(
  "indexDropTargets: a file whose snapshot records no leftover drop (%s)",
  dialect => {
    const targets = (
      change: Partial<Parameters<typeof indexDropTargets>[0]> = {}
    ) =>
      indexDropTargets({
        dialect,
        generated: true,
        before: snapshot(["code"]),
        snapshot: { snapshot: snapshot([]) },
        statements: [
          ...dropOf(dialect, `uq_${TABLE}_code`),
          ...dropOf(dialect, NAME),
        ],
        ...change,
      });

    it("works the column out where one column alone stops being unique, for the name no snapshot records", () => {
      expect(targets()).toEqual([LEFTOVER]);
      // The same file as it is written now, were its record lost.
      expect(targets({ statements: dropOf(dialect, NAME, ["code"]) })).toEqual([
        LEFTOVER,
      ]);
    });

    it("says where the file leaves another index that starts with the column", () => {
      const after = snapshot([]);
      after.tables[0].indexes = [
        { name: "idx_dc_posts_code", columns: ["code"], unique: false },
      ];
      expect(targets({ snapshot: { snapshot: after } })).toEqual([
        { ...LEFTOVER, indexedAfter: true },
      ]);
    });

    it("leaves the column uncertain in an edited file, where two stop being unique, or where the column leaves its name", () => {
      const uncertain = [{ ...LEFTOVER, column: undefined }];
      expect(targets({ generated: false })).toEqual(uncertain);
      expect(targets({ before: snapshot(["code", "title"]) })).toEqual(
        uncertain
      );
      expect(
        targets({ snapshot: { snapshot: snapshot([], ["ref", "title"]) } })
      ).toEqual(uncertain);
    });

    it("leaves a drop alone where no column stops being unique: it is the person's own", () => {
      for (const unique of [[], ["code"]]) {
        expect(
          targets({
            generated: false,
            before: snapshot(unique),
            snapshot: { snapshot: snapshot(unique) },
          })
        ).toEqual([]);
      }
    });

    it("reads the record where there is one, once, and trusts it in an edited file", () => {
      const recorded = {
        snapshot: snapshot([]),
        leftoverUniqueDrops: [{ table: TABLE, index: NAME, column: "code" }],
      };
      expect(targets({ snapshot: recorded })).toEqual([LEFTOVER]);
      expect(targets({ snapshot: recorded, generated: false })).toEqual([
        LEFTOVER,
      ]);
    });

    it("counts a recorded drop only while a statement names the index, however it is written", () => {
      const recorded = {
        snapshot: snapshot([]),
        leftoverUniqueDrops: [{ table: TABLE, index: NAME, column: "code" }],
      };
      const of = (...statements: string[]) =>
        targets({ snapshot: recorded, generated: false, statements });
      const own = dropOf(dialect, `uq_${TABLE}_code`);
      // Taken out: nothing runs for it. Nor does a comment, or a longer name that holds it.
      expect(of(...own)).toEqual([]);
      expect(of(...own, `SELECT 1 /* DROP INDEX ${NAME} */`)).toEqual([]);
      expect(of(`SELECT 1 -- DROP INDEX ${NAME}`)).toEqual([]);
      expect(of(`DROP INDEX old_${NAME}`, `DROP INDEX ${NAME}_2`)).toEqual([]);
      // Nor does a statement that names it and drops nothing, as where it has a column's name.
      expect(of(...own, `CREATE INDEX idx_2 ON ${TABLE} (${NAME})`)).toEqual(
        []
      );
      expect(
        of(...own, `CREATE INDEX i ON t (${NAME}) /* DROP INDEX i */`)
      ).toEqual([]);
      // Rewritten: unquoted, in another case, or inside a string.
      for (const rewritten of [
        `DROP INDEX ${NAME}`,
        `DROP INDEX IF EXISTS "public"."${NAME.toUpperCase()}"`,
        `SELECT 'DROP INDEX ${NAME}'`,
      ]) {
        expect(of(...own, rewritten), rewritten).toEqual([LEFTOVER]);
      }
    });

    it("takes a recorded list, even an empty one, for the whole answer: any other drop is the person's own", () => {
      const mine = dropOf(dialect, "old_search_idx");
      for (const leftoverUniqueDrops of [
        [],
        [{ table: TABLE, index: NAME, column: "code" }],
      ]) {
        const found = targets({
          generated: false,
          snapshot: { snapshot: snapshot([]), leftoverUniqueDrops },
          statements: [...dropOf(dialect, NAME, ["code"]), ...mine],
        });
        expect(found.map(each => each.index)).toEqual(
          leftoverUniqueDrops.map(each => each.index)
        );
      }
    });

    it("reads past a hand-written drop of a qualified name", () => {
      expect(
        targets({
          generated: false,
          statements: [
            'DROP INDEX IF EXISTS "main"."theirs"',
            'ALTER TABLE "public"."t" DROP CONSTRAINT IF EXISTS "theirs"',
          ],
        })
      ).toEqual([]);
    });

    it("reads an older drop of Nextly's own name in capitals: another index on PostgreSQL alone", () => {
      const legacy = `UQ_${TABLE}_code`.toUpperCase();
      expect(
        targets({
          statements: [
            ...dropOf(dialect, `uq_${TABLE}_code`),
            ...dropOf(dialect, legacy),
          ],
        })
      ).toEqual(
        dialect === "postgresql" ? [{ ...LEFTOVER, index: legacy }] : []
      );
    });

    it("reads nothing from a file with no snapshot of its own", () => {
      expect(targets({ snapshot: null })).toEqual([]);
    });
  }
);

it.each(["postgresql", "mysql"] as const)(
  "leaves a drop on a table none of whose columns stops being unique (%s)",
  dialect => {
    expect(
      indexDropTargets({
        dialect,
        generated: true,
        before: snapshot(["code"]),
        snapshot: { snapshot: snapshot([]) },
        statements: dropOf(dialect, NAME, [], "dc_pages"),
      })
    ).toEqual([]);
  }
);
