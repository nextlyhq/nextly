/**
 * Where a migration file drops an older unique index left holding a column whose field stops being
 * unique: before the rows are filled. A field made required and no longer unique in one change has
 * its existing NULLs filled with the one value the person gave; while the older index stands, the
 * second row filled breaks it and the migration fails.
 *
 * And what the file's snapshot records of such drops: every one, or an empty list where a column
 * stops being held unique and nothing else held it, so a reader never has to work it out.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection } from "../../../../collections/config/define-collection";
import { text } from "../../../../collections/fields/helpers";
import { parseSqlSections } from "../../migrate/sql-sections";
import { splitSqlStatements } from "../../migrate/split-sql";
import { resolveCollectionTableName } from "../../utils/resolve-table-name";
import { toMinimalEntities } from "../config-entities";
import { generateMigration } from "../generate";

const TABLE = "dc_lbf_posts";
const LEGACY = "lbf_posts_code_key";

function posts(...fields: ReturnType<typeof text>[]) {
  return toMinimalEntities(
    [
      defineCollection({
        slug: "lbf_posts",
        fields: [text({ name: "title" }), ...fields],
      }),
    ],
    e => resolveCollectionTableName(e.slug, e.dbName)
  );
}

let migrationsDir: string;

beforeEach(async () => {
  migrationsDir = await mkdtemp(join(tmpdir(), "nextly-leftover-before-fill-"));
});

afterEach(async () => {
  await rm(migrationsDir, { recursive: true, force: true });
});

describe.each(["postgresql", "mysql", "sqlite"] as const)(
  "an older unique index on a field made required and not unique (%s)",
  dialect => {
    it("is dropped before the rows are filled", async () => {
      const base = {
        dialect,
        migrationsDir,
        singles: [],
        components: [],
        nonInteractive: true,
      };
      await generateMigration({
        ...base,
        name: "create",
        collections: posts(text({ name: "code", unique: true, maxLength: 64 })),
        now: new Date("2026-11-20T10:00:00.000Z"),
      });
      const result = await generateMigration({
        ...base,
        name: "required_not_unique",
        collections: posts(
          text({ name: "code", required: true, maxLength: 64 })
        ),
        now: new Date("2026-11-20T10:00:01.000Z"),
        resolutions: [
          { tableName: TABLE, columnName: "code", kind: "fill", value: "same" },
        ],
        liveUniqueIndexes: async () => new Map([["code", [LEGACY]]]),
      });
      // What runs, in order: the file's header names the index too, and must not pass for its drop.
      const up = splitSqlStatements(
        parseSqlSections(result!.sqlContent).upSql,
        dialect
      ).map(statement => statement.replace(/^\s*--.*$/gm, ""));
      // The last one: PostgreSQL drops it as a constraint, then as an index.
      const named = up
        .map(
          statement =>
            statement.includes(LEGACY) &&
            /\bDROP (?:INDEX|CONSTRAINT)\b/.test(statement)
        )
        .lastIndexOf(true);
      // MySQL's drop is prepared by the statement that names it, and runs with the EXECUTE after it.
      const drop =
        dialect === "mysql" ? up.indexOf("EXECUTE nextly_ddl", named) : named;
      const fill = up.findIndex(statement =>
        /^UPDATE [`"]dc_lbf_posts[`"] SET [`"]code[`"]/.test(statement)
      );
      expect(named, up.join(";\n")).toBeGreaterThan(-1);
      expect(drop, up.join(";\n")).toBeGreaterThan(-1);
      expect(fill, up.join(";\n")).toBeGreaterThan(-1);
      expect(drop, up.join(";\n")).toBeLessThan(fill);
    });

    it("records what the file drops wherever a column stops being held unique, an empty list where it drops none, and nothing in any other file", async () => {
      const base = {
        dialect,
        migrationsDir,
        singles: [],
        components: [],
        nonInteractive: true,
      };
      let second = 0;
      /** What the snapshot of the next file, bringing `code` to `field`, records of its drops. */
      const recorded = async (
        field: ReturnType<typeof text>[],
        liveUniqueIndexes?: Parameters<
          typeof generateMigration
        >[0]["liveUniqueIndexes"]
      ) => {
        second += 1;
        const result = await generateMigration({
          ...base,
          name: `step_${String(second)}`,
          collections: posts(...field),
          now: new Date(Date.UTC(2026, 10, 20, 10, 0, second)),
          ...(liveUniqueIndexes === undefined ? {} : { liveUniqueIndexes }),
        });
        return (
          JSON.parse(await readFile(result!.snapshotPath, "utf-8")) as {
            leftoverUniqueDrops?: unknown;
          }
        ).leftoverUniqueDrops;
      };
      const code = (unique: boolean) => [
        text({ name: "code", unique, maxLength: 64 }),
      ];
      const holding = async () => new Map([["code", [LEGACY]]]);

      expect(await recorded(code(true))).toBeUndefined();
      expect(await recorded(code(false), holding)).toEqual([
        { table: TABLE, index: LEGACY, column: "code" },
      ]);
      expect(await recorded(code(true))).toBeUndefined();
      // No older index there, no database to ask, or a table that could not be read.
      expect(await recorded(code(false), async () => new Map())).toEqual([]);
      await recorded(code(true));
      expect(await recorded(code(false))).toEqual([]);
      await recorded(code(true));
      expect(await recorded(code(false), async () => undefined)).toEqual([]);
      // The column goes with its field: it stops being held unique too.
      await recorded(code(true));
      expect(await recorded([])).toEqual([]);
      expect(
        await recorded([text({ name: "note", maxLength: 64 })])
      ).toBeUndefined();
    });
  }
);
