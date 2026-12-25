/**
 * When `nextly migrate` trusts a migration file on SQLite to drop, before its column, an index of a
 * plugin no longer in the configuration that goes with the column the file removes: only where the
 * file is the generator's own text, unedited, and the history before it records the index or the
 * file holds the generator's exact drop. Judged from the hash and the snapshots: the file's SQL is
 * never read for order, so a file with the drop late or missing is trusted on its history alone,
 * and one with the drop first is refused when it is not the generator's text. PostgreSQL and MySQL
 * drop the index with its column, and nothing is asked there.
 *
 * The files `migrate:create` really writes are read back in the last block, so the generator's
 * text and this check cannot drift apart.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import { parseSqlSections } from "../../migrate/sql-sections";
import { splitSqlStatements } from "../../migrate/split-sql";
import {
  generateMigration,
  type MinimalConfigEntity,
} from "../../migrate-create/generate";
import { guardedIndexDropStatements } from "../../migrate-create/leftover-unique-indexes";
import { computeMigrationHash } from "../../migrate-create/snapshot-io";
import type { NextlySchemaSnapshot } from "../../pipeline/diff/types";
import {
  holdsGeneratedDrop,
  isGeneratedText,
  refuseMisplacedGoingIndexDrops,
  refuseUnhandledGoingIndexes,
  runFileHistories,
  unhandledGoingIndexes,
  type FileHistory,
  type GoingWithColumn,
  type StandingIndex,
} from "../going-indexes";

const TABLE = "dc_posts";
const INDEX = "idx_code";
const GOING: GoingWithColumn = {
  table: TABLE,
  name: INDEX,
  plugin: "@t/indexer",
  columns: ["code"],
  unique: false,
};
const DROP_COLUMN = `ALTER TABLE "${TABLE}" DROP COLUMN "code"`;
const GENERATED_DROP = `DROP INDEX IF EXISTS "${INDEX}"`;

/** A snapshot of `posts`, with the plugin's index recorded on it where asked. */
const snapshot = (recordsIndex: boolean): NextlySchemaSnapshot => ({
  tables: [
    {
      name: TABLE,
      columns: [
        { name: "id", type: "text", nullable: false },
        { name: "code", type: "integer", nullable: true },
      ],
      indexes: recordsIndex
        ? [{ name: INDEX, columns: ["code"], unique: false }]
        : [],
    },
  ],
});

const history = (generated: boolean, recordsIndex = false): FileHistory => ({
  generated,
  before: snapshot(recordsIndex),
});

const unhandled = (
  statements: string[],
  fileHistory: FileHistory | undefined,
  dialect: SupportedDialect = "sqlite"
) =>
  unhandledGoingIndexes({
    dialect,
    going: [GOING],
    statements,
    history: fileHistory,
  }).map(index => index.name);

describe("unhandledGoingIndexes: SQLite trusts only the generator's unedited file", () => {
  it("handles the index where the generator's file follows a history that records it, whatever its statements say", () => {
    // No drop at all, or the column first: the history before the file records the index, so the
    // generated statements drop it; the order of the file's SQL is not consulted.
    expect(unhandled([DROP_COLUMN], history(true, true))).toEqual([]);
    expect(
      unhandled([DROP_COLUMN, GENERATED_DROP], history(true, true))
    ).toEqual([]);
  });

  it("handles the index where the generator's file holds its exact drop, the history not recording it", () => {
    expect(
      unhandled([GENERATED_DROP, DROP_COLUMN], history(true, false))
    ).toEqual([]);
  });

  it("refuses the generator's file that neither follows a history recording the index nor drops it", () => {
    // As a file written where no database holding the index could be read.
    expect(unhandled([DROP_COLUMN], history(true, false))).toEqual([INDEX]);
  });

  it("refuses a file that is not the generator's text, even one dropping the index first or whose history records it", () => {
    expect(
      unhandled([GENERATED_DROP, DROP_COLUMN], history(false, false))
    ).toEqual([INDEX]);
    expect(unhandled([DROP_COLUMN], history(false, true))).toEqual([INDEX]);
    // A file nothing in the history describes is trusted with nothing.
    expect(unhandled([GENERATED_DROP, DROP_COLUMN], undefined)).toEqual([
      INDEX,
    ]);
  });

  it("refuses a drop of the index written any other way than the generator writes it", () => {
    for (const handWritten of [
      `DROP INDEX "${INDEX}"`,
      `drop index if exists "${INDEX}"`,
      `DROP INDEX IF EXISTS ${INDEX}`,
      `/* first */ ${GENERATED_DROP}`,
    ]) {
      expect(
        unhandled([handWritten, DROP_COLUMN], history(true, false)),
        handWritten
      ).toEqual([INDEX]);
    }
  });

  it.each<SupportedDialect>(["postgresql", "mysql"])(
    "refuses nothing on %s, which drops the index with its column",
    dialect => {
      expect(unhandled([DROP_COLUMN], undefined, dialect)).toEqual([]);
      expect(unhandled([DROP_COLUMN], history(false), dialect)).toEqual([]);
    }
  );
});

describe("refuseUnhandledGoingIndexes", () => {
  const refusal = (fileHistory: FileHistory | undefined): NextlyError => {
    try {
      refuseUnhandledGoingIndexes({
        dialect: "sqlite",
        entity: "Migration 20261224_remove_code.sql",
        going: [GOING],
        statements: [DROP_COLUMN],
        history: fileHistory,
      });
    } catch (error) {
      if (error instanceof NextlyError) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  it("names the file, the index, its plugin and both ways out, as a refusal over another owner's element", () => {
    const error = refusal(history(false));
    expect(error.publicMessage).toContain("Migration 20261224_remove_code.sql");
    expect(error.publicMessage).toContain(
      `the index "${INDEX}" that the plugin "@t/indexer" added to ${TABLE}`
    );
    expect(error.publicMessage).toContain("not the text its snapshot recorded");
    expect(error.publicMessage).toMatch(
      /Write the file again with `nextly migrate:create`[^.]*, or restore it to the text `nextly migrate:create` wrote\.$/
    );
    expect(error.logContext).toMatchObject({
      reason: "field-change-removes-others-elements",
      indexes: [{ table: TABLE, name: INDEX, plugin: "@t/indexer" }],
    });
  });

  it("says why the generator's own file is refused: it does not drop the index", () => {
    expect(refusal(history(true)).publicMessage).toContain(
      "this file does not drop it"
    );
  });

  it("refuses nothing where every index is handled", () => {
    expect(() =>
      refuseUnhandledGoingIndexes({
        dialect: "sqlite",
        entity: "Migration x.sql",
        going: [GOING],
        statements: [GENERATED_DROP, DROP_COLUMN],
        history: history(true),
      })
    ).not.toThrow();
  });
});

describe("refuseMisplacedGoingIndexDrops: on SQLite, a recorded drop reaches only the index it was written for", () => {
  const DROP = { table: TABLE, index: INDEX, column: "code" };

  /** The check of a file recording `DROP`, where `found` is what stands under the index's name. */
  async function checked(
    found: StandingIndex | undefined,
    dialect: SupportedDialect = "sqlite",
    drops = [DROP]
  ): Promise<{ error: NextlyError | undefined; read: string[] }> {
    const read: string[] = [];
    try {
      await refuseMisplacedGoingIndexDrops({
        dialect,
        entity: "Migration 20261224_remove_code.sql",
        drops,
        standing: name => {
          read.push(name);
          return Promise.resolve(found);
        },
      });
      return { error: undefined, read };
    } catch (error) {
      if (error instanceof NextlyError) return { error, read };
      throw error;
    }
  }

  it("lets the file run where no index of that name stands, or it stands on that table and that one column alone", async () => {
    expect((await checked(undefined)).error).toBeUndefined();
    expect(
      (await checked({ table: TABLE, name: INDEX, columns: ["code"] })).error
    ).toBeUndefined();
    // Names compared as SQLite compares them, without regard to case.
    expect(
      (
        await checked({
          table: TABLE.toUpperCase(),
          name: INDEX.toUpperCase(),
          columns: ["Code"],
        })
      ).error
    ).toBeUndefined();
  });

  it.each<[string, StandingIndex]>([
    [
      "another column of the table",
      { table: TABLE, name: INDEX, columns: ["title"] },
    ],
    ["another table", { table: "dc_pages", name: INDEX, columns: ["code"] }],
    [
      "that column and another",
      { table: TABLE, name: INDEX, columns: ["code", "title"] },
    ],
    [
      "more than whole columns",
      { table: TABLE, name: INDEX, columns: undefined },
    ],
  ])(
    "refuses, before anything runs, where the index of that name stands on %s",
    async (_, found) => {
      const { error } = await checked(found);
      expect(error?.publicMessage).toContain(
        "Migration 20261224_remove_code.sql"
      );
      expect(error?.publicMessage).toContain(`"${INDEX}"`);
      expect(error?.publicMessage).toContain(`${TABLE}.code`);
      expect(error?.publicMessage).toContain(found.table);
      expect(error?.publicMessage).toContain("nothing was changed");
      expect(error?.publicMessage).toMatch(
        /Give that index another name on this database, then run `nextly migrate` again\.$/
      );
      // A refusal over an element the change would take that is not its own.
      expect(error?.logContext).toMatchObject({
        reason: "field-change-removes-others-elements",
        indexes: [{ table: found.table, name: INDEX }],
      });
    }
  );

  it("reads nothing on PostgreSQL or MySQL, which write no such drop, nor for a file that records none", async () => {
    const elsewhere = { table: "dc_pages", name: INDEX, columns: ["code"] };
    for (const dialect of ["postgresql", "mysql"] as const) {
      expect(await checked(elsewhere, dialect)).toEqual({
        error: undefined,
        read: [],
      });
    }
    expect(await checked(elsewhere, "sqlite", [])).toEqual({
      error: undefined,
      read: [],
    });
  });
});

describe("runFileHistories: what the history says of each file of a run", () => {
  type File = { name: string; content: string };
  const file = (name: string, content = `-- ${name}`): File => ({
    name,
    content,
  });

  it("gives each pending file the newest snapshot before it, an applied one's or a pending one's, and whether it is the generator's text", async () => {
    const applied = file("a_applied");
    const leaving = file("b_drops_index");
    const removing = file("c_remove_code", "-- edited by hand");
    const snapshots: Record<
      string,
      { snapshot: NextlySchemaSnapshot; migrationHash: string } | null
    > = {
      a_applied: {
        snapshot: snapshot(true),
        migrationHash: computeMigrationHash(applied.content),
      },
      // The earlier pending file's snapshot no longer records the index.
      b_drops_index: {
        snapshot: snapshot(false),
        migrationHash: computeMigrationHash(leaving.content),
      },
      c_remove_code: {
        snapshot: snapshot(false),
        migrationHash: computeMigrationHash("-- as written"),
      },
    };

    const histories = await runFileHistories(
      [applied, leaving, removing],
      new Set([leaving, removing]),
      name => Promise.resolve(snapshots[name] ?? null)
    );

    expect(histories.has(applied)).toBe(false);
    expect(histories.get(leaving)).toEqual({
      generated: true,
      before: snapshot(true),
    });
    expect(histories.get(removing)).toEqual({
      generated: false,
      before: snapshot(false),
    });
  });

  it("does not count an earlier pending file that drops the index: the later file is judged on its own history", async () => {
    // `b` is the generator's file whose snapshots show the index leaving, and it has not run. `c`
    // removes the column, generated where no database holding the index could be read.
    const leaving = file("b_drops_index");
    const removing = file("c_remove_code");
    const snapshots = {
      a: { snapshot: snapshot(true), migrationHash: "applied" },
      b_drops_index: {
        snapshot: snapshot(false),
        migrationHash: computeMigrationHash(leaving.content),
      },
      c_remove_code: {
        snapshot: snapshot(false),
        migrationHash: computeMigrationHash(removing.content),
      },
    } as const;
    const histories = await runFileHistories(
      [file("a"), leaving, removing],
      new Set([leaving, removing]),
      name =>
        Promise.resolve(
          (snapshots as Record<string, (typeof snapshots)["a"]>)[name] ?? null
        )
    );

    expect(unhandled([DROP_COLUMN], histories.get(removing))).toEqual([INDEX]);
  });

  it("keeps the last snapshot across a file that has none", async () => {
    const plain = file("b_plain");
    const histories = await runFileHistories(
      [file("a"), plain],
      new Set([plain]),
      name =>
        Promise.resolve(
          name === "a" ? { snapshot: snapshot(true), migrationHash: "x" } : null
        )
    );
    expect(histories.get(plain)).toEqual({
      generated: false,
      before: snapshot(true),
    });
  });

  it("counts, for a later file, an earlier pending file that is the generator's text and records the drop, as a companion file the generator writes after its main file", async () => {
    // `b` is the generator's main file, which records the drop; `c`, written beside it with no
    // snapshot of its own, drops the column.
    const main = file("b_translate");
    const companion = file("c_translate_enable");
    const drops = [{ table: TABLE, index: INDEX, column: "code" }];
    const snapshots: Record<
      string,
      {
        snapshot: NextlySchemaSnapshot;
        migrationHash: string;
        goingIndexDrops?: typeof drops;
      } | null
    > = {
      a: { snapshot: snapshot(false), migrationHash: "applied" },
      b_translate: {
        snapshot: snapshot(false),
        migrationHash: computeMigrationHash(main.content),
        goingIndexDrops: drops,
      },
      c_translate_enable: null,
    };
    const histories = await runFileHistories(
      [file("a"), main, companion],
      new Set([main, companion]),
      name => Promise.resolve(snapshots[name] ?? null)
    );

    expect(unhandled([DROP_COLUMN], histories.get(companion))).toEqual([]);
    // The main file is judged on its own, as before.
    expect(histories.get(main)?.droppedEarlier).toBeUndefined();
  });

  it("does not count an earlier pending file's recorded drop where that file is not the generator's text", async () => {
    const main = file("b_translate", "-- edited by hand");
    const companion = file("c_translate_enable");
    const histories = await runFileHistories(
      [main, companion],
      new Set([main, companion]),
      name =>
        Promise.resolve(
          name === "b_translate"
            ? {
                snapshot: snapshot(false),
                migrationHash: computeMigrationHash("-- as written"),
                goingIndexDrops: [
                  { table: TABLE, index: INDEX, column: "code" },
                ],
              }
            : null
        )
    );

    expect(unhandled([DROP_COLUMN], histories.get(companion))).toEqual([INDEX]);
  });

  it("does not count an earlier recorded drop of another index, or of that index on another column", async () => {
    for (const drop of [
      { table: TABLE, index: "idx_other", column: "code" },
      { table: TABLE, index: INDEX, column: "title" },
    ]) {
      expect(
        unhandled([DROP_COLUMN], {
          generated: false,
          before: snapshot(false),
          droppedEarlier: [drop],
        })
      ).toEqual([INDEX]);
    }
  });

  it("carries the indexes each pending file's own snapshot records it drops before their column", async () => {
    const removing = file("b_remove_code");
    const drops = [{ table: TABLE, index: INDEX, column: "code" }];
    const histories = await runFileHistories(
      [file("a"), removing],
      new Set([removing]),
      name =>
        Promise.resolve(
          name === "a"
            ? { snapshot: snapshot(true), migrationHash: "x" }
            : {
                snapshot: snapshot(false),
                migrationHash: "y",
                goingIndexDrops: drops,
              }
        )
    );
    expect(histories.get(removing)?.drops).toEqual(drops);
  });
});

describe("isGeneratedText and holdsGeneratedDrop", () => {
  it("matches a file's text with its recorded hash, line endings aside, and nothing without one", () => {
    const text = "-- UP\nSELECT 1;\n";
    const hash = computeMigrationHash(text);
    expect(isGeneratedText(text, hash)).toBe(true);
    expect(isGeneratedText(text.replace(/\n/g, "\r\n"), hash)).toBe(true);
    expect(isGeneratedText(`${text}-- one more line\n`, hash)).toBe(false);
    expect(isGeneratedText(text, undefined)).toBe(false);
  });

  it.each<SupportedDialect>(["postgresql", "mysql", "sqlite"])(
    "holds every statement of the generator's drop, split as the run splits a file, unique or not (%s)",
    dialect => {
      for (const unique of [false, true]) {
        // What `goingIndexStatements` writes, read back from text as the run reads a file.
        const statements = splitSqlStatements(
          `${dropText(dialect, unique)}\n${DROP_COLUMN};`,
          dialect
        );
        expect(
          holdsGeneratedDrop(statements, dialect, TABLE, GOING),
          statements.join("\n")
        ).toBe(true);
        expect(holdsGeneratedDrop([DROP_COLUMN], dialect, TABLE, GOING)).toBe(
          false
        );
      }
    }
  );
});

/**
 * The generator's drop of the index as a file holds it: each statement ended with `;`, one after
 * another, as `formatMigrationFile` writes what `goingIndexStatements` gives it.
 */
function dropText(dialect: SupportedDialect, unique: boolean): string {
  return guardedIndexDropStatements(dialect, TABLE, {
    name: INDEX,
    columns: ["code"],
    unique,
  })
    .map(statement => `${statement};`)
    .join("\n\n");
}

describe.each<SupportedDialect>(["sqlite", "postgresql", "mysql"])(
  "the files migrate:create writes, read back (%s)",
  dialect => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-going-trust-"));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const posts = (withCode: boolean, unique = false): MinimalConfigEntity => {
      const fields = [
        { name: "title", type: "text" },
        ...(withCode ? [{ name: "code", type: "number", unique }] : []),
      ] as MinimalConfigEntity["fields"];
      return {
        slug: "gt_posts",
        tableName: "dc_gt_posts",
        fields,
        settings: {
          source: "builder",
          settings: { slug: "gt_posts", fields } as never,
        },
      };
    };

    /** The file of `step` and its snapshot, the judge answering with `answer`. */
    async function written(
      step: number,
      withCode: boolean,
      answer: GoingWithColumn[] = [],
      unique = false
    ) {
      const result = await generateMigration({
        name: `step_${step}`,
        dialect,
        migrationsDir: dir,
        collections: [posts(withCode, unique)],
        singles: [],
        components: [],
        nonInteractive: true,
        judgeDeletions: () => Promise.resolve(answer),
        now: new Date(Date.UTC(2026, 11, 24, 12, step)),
      });
      const content = await readFile(result!.sqlPath, "utf-8");
      const recorded = JSON.parse(
        await readFile(result!.snapshotPath, "utf-8")
      ) as { migrationHash: string; snapshot: NextlySchemaSnapshot };
      return {
        content,
        recorded,
        statements: splitSqlStatements(
          parseSqlSections(content).upSql,
          dialect
        ),
      };
    }

    const going = (name: string, unique = false): GoingWithColumn => ({
      table: "dc_gt_posts",
      name,
      plugin: "@test/gt",
      columns: ["code"],
      unique,
    });

    it.each([false, true])(
      "trusts the file the generator writes with its drop of an index its history does not record, unique: %s",
      async unique => {
        const first = await written(1, true);
        const index = going("idx_gt_code", unique);
        const second = await written(2, false, [index]);
        const fileHistory: FileHistory = {
          generated: isGeneratedText(
            second.content,
            second.recorded.migrationHash
          ),
          before: first.recorded.snapshot,
        };

        expect(fileHistory.generated).toBe(true);
        expect(
          unhandledGoingIndexes({
            dialect,
            going: [index],
            statements: second.statements,
            history: fileHistory,
          })
        ).toEqual([]);
        // The same statements in a file edited since: the trust is the generator's text, unedited.
        const edited = `${second.content}-- reviewed\n`;
        expect(
          unhandledGoingIndexes({
            dialect,
            going: [index],
            statements: second.statements,
            history: {
              ...fileHistory,
              generated: isGeneratedText(edited, second.recorded.migrationHash),
            },
          }).length
        ).toBe(dialect === "sqlite" ? 1 : 0);
      }
    );

    it("trusts the file the generator writes after a history that records the index", async () => {
      // The history records a unique index on `code`, under the name Nextly gave it.
      const first = await written(1, true, [], true);
      const name = first.recorded.snapshot.tables
        .find(table => table.name === "dc_gt_posts")
        ?.indexes?.find(index => index.columns.includes("code"))?.name;
      expect(name).toBeDefined();
      const index = going(name ?? "", true);
      const second = await written(2, false, [index]);

      expect(
        unhandledGoingIndexes({
          dialect,
          going: [index],
          statements: second.statements,
          history: {
            generated: isGeneratedText(
              second.content,
              second.recorded.migrationHash
            ),
            before: first.recorded.snapshot,
          },
        })
      ).toEqual([]);
    });
  }
);
