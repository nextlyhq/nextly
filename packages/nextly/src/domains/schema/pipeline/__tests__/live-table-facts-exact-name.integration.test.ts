/**
 * The live table facts a schema change reads are those of the table it changes, whatever letters
 * the table's name is spelled with.
 *
 * A collection's own table may be named in code (`dbName`) with capitals. PostgreSQL folds an
 * unquoted name to lower case, so a catalog read that resolves the name unquoted asks about
 * another table, or none, and answers that the table carries no index, no foreign key and no
 * column comment, or that it cannot be read at all. Two changes act on those answers:
 *
 * - a push that removes a field asks whether another owner built something on the column it drops,
 *   and whether any key points into the table. Unreadable, it refuses every removal, even of a
 *   field nothing stands on; it must refuse only the one a plugin's index stands on, naming it.
 * - the reconcile `db:sync` and the reload run for a translated unique field drops its
 *   per-language unique index once the field stops being unique. Reading no index there, it
 *   drops none, and the field keeps refusing a value twice in a language.
 *
 * Then every read, on each dialect, by the table's stored name; on PostgreSQL also by its
 * `regclass` text, which is read as written, and beside a twin whose name differs only in case,
 * whose facts must never answer for the table's.
 *
 * What separates a sound read from a broken one: each read describing the table itself, never a
 * table whose name differs only in case, and never nothing.
 *
 * @module domains/schema/pipeline/__tests__/live-table-facts-exact-name.integration.test
 */
import { afterEach, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../../config";
import { describeEachDialect } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { companionUniqueIndexName } from "../../../i18n/migration/companion-unique-indexes";
import { ensureCompanionTable } from "../../../i18n/runtime/companion-io";
import { reconcileCompanionUniqueIndexes } from "../../../i18n/runtime/companion-unique-reconcile";
import { DrizzleStatementExecutor } from "../../services/drizzle-statement-executor";
import { liveKeysInto } from "../../ownership/removed-elements";
import { introspectLiveSnapshot } from "../diff/introspect-live";
import { applyDesiredSchema } from "../index";
import {
  readColumnExtras,
  readDependentViews,
  readForeignKeyColumns,
  readForeignKeyTargets,
  readHiddenCode,
  readIndexColumns,
  readIndexNames,
  readPgColumnCollations,
  readPgDescendants,
  readReferencingKeys,
  readReferencingTables,
  readTableIndexes,
  readUniqueColumns,
} from "../live-table-facts";

// Integration files share fixed system-table names, so this file keeps its own names.
const SLUG = "xn_posts";
/** The collection's table, named in code with capitals (`dc_` is prefixed to `dbName`). */
const TABLE = "dc_XnCase_Posts";
const PLUGIN = "@test/xn-indexer";

/** The plugin: an index on the collection's own `code` column. */
const indexer = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      extend: [
        ({ schema }) => {
          schema.extendTable(TABLE, { indexes: [{ columns: ["code"] }] });
        },
      ],
    },
  },
});

const fields = (withCode: boolean, withNote = true) => [
  text({ name: "title" }),
  ...(withCode ? [text({ name: "code" })] : []),
  ...(withNote ? [text({ name: "note" })] : []),
];

type FieldList = Parameters<
  typeof applyDesiredSchema
>[0]["collections"][string]["fields"];

let handle: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await handle?.destroy();
  handle = undefined;
  vi.unstubAllEnvs();
});

/** The collection, its table named with capitals, with the plugin's index on `code`. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  handle = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: SLUG,
        dbName: "XnCase_Posts",
        fields: fields(true),
      }),
    ],
    plugins: [indexer],
  });
  return handle;
}

/** The table's column names and the columns each of its indexes stands on. */
async function shapeOf(instance: TestNextly, dialect: TestDialect) {
  const snapshot = await introspectLiveSnapshot(
    instance.adapter.getDrizzle(),
    dialect,
    [TABLE]
  );
  const table = snapshot.tables.find(t => t.name === TABLE);
  return {
    columns: (table?.columns ?? []).map(c => c.name).sort(),
    indexes: (table?.indexes ?? [])
      .map(index => index.columns.join(","))
      .sort(),
  };
}

/**
 * The push of `fieldList` for the collection, as a restart, a reload or `db:sync` pushes it, with
 * every statement it runs recorded.
 */
async function push(fieldList: FieldList) {
  const ran: string[] = [];
  const execute = DrizzleStatementExecutor.prototype.executeStatements;
  vi.spyOn(
    DrizzleStatementExecutor.prototype,
    "executeStatements"
  ).mockImplementation(async function (
    this: DrizzleStatementExecutor,
    tx: unknown,
    statements: string[]
  ) {
    ran.push(...statements);
    return execute.call(this, tx, statements);
  });
  const result = await applyDesiredSchema(
    {
      collections: {
        [SLUG]: { slug: SLUG, tableName: TABLE, fields: fieldList },
      },
      singles: {},
      components: {},
    },
    "code",
    { promptChannel: "terminal" }
  );
  return { result, ran };
}

describeEachDialect(
  "a push removing a field of a collection whose table is named with capitals",
  dialect => {
    it("refuses removing a field whose column a plugin's index stands on, changing nothing", async () => {
      const instance = await boot(dialect);
      const before = await shapeOf(instance, dialect);
      // The fixture's control: the plugin's index stands on `code`.
      expect(before.indexes).toContain("code");
      // The consent to delete `code`'s values, as a deploy gives it: what is refused is the index.
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.code`);

      const { result, ran } = await push(fields(false));

      expect(
        result.success,
        JSON.stringify({ result, statementsRun: ran })
      ).toBe(false);
      const message = result.success ? "" : result.error.message;
      for (const part of ["code", PLUGIN, "index", TABLE]) {
        expect(message).toContain(part);
      }
      expect(ran).toEqual([]);
      expect(await shapeOf(instance, dialect)).toEqual(before);
    });

    it("removes a field whose column nothing else stands on, keeping the plugin's index", async () => {
      // The check for keys pointing into the table resolves it by its exact name: folded, it finds
      // no relation and refuses every column removal on the table as unreadable.
      const instance = await boot(dialect);
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.note`);

      const { result, ran } = await push(fields(true, false));

      expect(
        result.success,
        JSON.stringify({ result, statementsRun: ran })
      ).toBe(true);
      const after = await shapeOf(instance, dialect);
      expect(after.columns).not.toContain("note");
      expect(after.indexes).toContain("code");
    });
  }
);

/** A translated collection whose table is named with capitals, and its translations table. */
const ARTICLES = "xn_articles";
const ARTICLES_TABLE = "dc_XnCase_Articles";
const ARTICLES_COMPANION = `${ARTICLES_TABLE}_locales`;
const HANDLE_INDEX = companionUniqueIndexName(ARTICLES_COMPANION, "handle");

describeEachDialect(
  "a translated unique field of a collection whose table is named with capitals",
  dialect => {
    /** The translated collection, `handle` kept per language. */
    async function bootArticles(): Promise<TestNextly> {
      handle = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: ARTICLES,
            dbName: "XnCase_Articles",
            localized: true,
            fields: [text({ name: "handle" })],
          }),
        ],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      // The translations table, as a start makes it where it is missing.
      await ensureCompanionTable(handle.adapter, {
        builtBy: "codeFirst",
        slug: ARTICLES,
        tableName: ARTICLES_TABLE,
        fields: [{ name: "handle", type: "text" }],
        dialect,
      });
      return handle;
    }

    /**
     * One sync of the translations table's unique indexes for `handle`, as `db:sync` and the
     * development reload run it, with the statements it ran and what it reported.
     */
    async function sync(instance: TestNextly, unique: boolean) {
      const executed = vi.spyOn(instance.adapter, "executeQuery");
      const reported: string[] = [];
      try {
        await reconcileCompanionUniqueIndexes(
          instance.adapter,
          {
            builtBy: "codeFirst",
            tableName: ARTICLES_TABLE,
            fields: [{ name: "handle", type: "text", unique }],
          },
          error =>
            reported.push(
              error instanceof Error ? error.message : String(error)
            )
        );
        return {
          reported,
          ran: executed.mock.calls.map(([statement]) => statement),
        };
      } finally {
        executed.mockRestore();
      }
    }

    /** The names of the translations table's indexes, from the live snapshot. */
    async function companionIndexes(instance: TestNextly): Promise<string[]> {
      const snapshot = await introspectLiveSnapshot(
        instance.adapter.getDrizzle(),
        dialect,
        [ARTICLES_COMPANION]
      );
      return (
        snapshot.tables.find(t => t.name === ARTICLES_COMPANION)?.indexes ?? []
      ).map(index => index.name);
    }

    async function write(instance: TestNextly, value: string) {
      return instance.nextly.create({
        collection: ARTICLES,
        data: { handle: value },
        locale: "en",
        overrideAccess: true,
      });
    }

    it("drops the per-language index when the field stops being unique, and plans nothing on a second run", async () => {
      const instance = await bootArticles();
      expect((await sync(instance, true)).reported).toEqual([]);
      // The fixture's control: the index is there, and refuses a value twice in one language.
      expect(await companionIndexes(instance)).toContain(HANDLE_INDEX);
      await write(instance, "about");
      await expect(write(instance, "about")).rejects.toThrow();

      // Soft, so a second run that plans the index again does not hide what turning it off does.
      const again = await sync(instance, true);
      expect
        .soft(again.ran.filter(statement => /INDEX/i.test(statement)))
        .toEqual([]);

      const off = await sync(instance, false);

      expect(off.reported).toEqual([]);
      expect(
        await companionIndexes(instance),
        JSON.stringify({ statementsRun: off.ran })
      ).not.toContain(HANDLE_INDEX);
      expect(await write(instance, "about")).toBeTruthy();
    });
  }
);

/** Tables of the read checks below, made by the test's own DDL; their names carry capitals. */
const PARENT = "Xn_Parent";
const CHILD = "Xn_Child";
const CHILD_INDEX = "Xn_Child_parent_idx";

describeEachDialect(
  "the catalog reads of a table named with capitals",
  dialect => {
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /**
     * A parent and a child named with capitals: a unique `code`, a key from the child's
     * `parent_id` with an index on it, and a commented `note`. On PostgreSQL also a view over the
     * parent, a trigger on it and a table inheriting from it, and a twin of each table whose name
     * differs only in case and carries none of that, which a read folding the name would describe.
     */
    async function build(): Promise<TestNextly> {
      const instance = await createTestNextly({ dialect });
      handle = instance;
      const run = (statement: string) =>
        instance.adapter.executeQuery(statement);
      const note =
        dialect === "postgresql"
          ? `VARCHAR(64) COLLATE "C"`
          : dialect === "mysql"
            ? `VARCHAR(64) COMMENT 'kept'`
            : "VARCHAR(64)";
      await run(
        `CREATE TABLE ${q(PARENT)} (${q("id")} INT PRIMARY KEY, ${q("code")} VARCHAR(32) UNIQUE)`
      );
      await run(
        `CREATE TABLE ${q(CHILD)} (${q("id")} INT PRIMARY KEY, ${q("parent_id")} INT, ${q("note")} ${note}, ` +
          `CONSTRAINT ${q("xn_child_parent_fk")} FOREIGN KEY (${q("parent_id")}) REFERENCES ${q(PARENT)} (${q("id")}) ON DELETE CASCADE)`
      );
      await run(
        `CREATE INDEX ${q(CHILD_INDEX)} ON ${q(CHILD)} (${q("parent_id")})`
      );
      if (dialect === "postgresql") {
        await run(`COMMENT ON COLUMN ${q(CHILD)}.${q("note")} IS 'kept'`);
        await run(
          `CREATE VIEW ${q("Xn_Parent_view")} AS SELECT ${q("id")} FROM ${q(PARENT)}`
        );
        await run(`CREATE TABLE ${q("Xn_Heir")} () INHERITS (${q(PARENT)})`);
        await run(
          `CREATE FUNCTION ${q("Xn_touch")}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`
        );
        await run(
          `CREATE TRIGGER ${q("Xn_touch")} BEFORE UPDATE ON ${q(PARENT)} FOR EACH ROW EXECUTE FUNCTION ${q("Xn_touch")}()`
        );
        await run(`CREATE TABLE xn_parent (id INT PRIMARY KEY)`);
        await run(
          `CREATE TABLE xn_child (id INT PRIMARY KEY, parent_id INT, note TEXT)`
        );
      }
      return instance;
    }

    it("describes the table itself, by its exact name", async () => {
      const instance = await build();
      const db = instance.adapter.getDrizzle();

      expect([...(await readIndexNames(db, dialect, CHILD))]).toContain(
        CHILD_INDEX
      );
      expect(
        (await readIndexColumns(db, dialect, CHILD)).get(CHILD_INDEX)
      ).toEqual(["parent_id"]);
      expect(
        (await readTableIndexes(db, dialect, CHILD)).map(index => index.name)
      ).toContain(CHILD_INDEX);
      expect((await readUniqueColumns(db, dialect, PARENT)).has("code")).toBe(
        true
      );
      expect(
        (await readForeignKeyColumns(db, dialect, CHILD)).get("parent_id")
      ).toEqual(dialect === "sqlite" ? [] : ["xn_child_parent_fk"]);
      expect(
        (await readForeignKeyTargets(db, dialect, CHILD)).get("parent_id")
      ).toEqual([
        dialect === "postgresql"
          ? `"${PARENT}"`
          : dialect === "mysql"
            ? PARENT
            : PARENT.toLowerCase(),
      ]);
      expect(await readReferencingTables(db, dialect, PARENT)).toEqual([CHILD]);
      expect(
        (await readColumnExtras(db, dialect, CHILD, ["note"])).get("note")
          ?.comment
      ).toBe(dialect === "sqlite" ? null : "kept");
      expect(
        (await liveKeysInto(db, dialect, PARENT)).map(key => ({
          table: key.table,
          columns: key.columns,
        }))
      ).toEqual([{ table: CHILD, columns: ["parent_id"] }]);
    });

    it.runIf(dialect === "postgresql")(
      "reads PostgreSQL's own facts of the table, by its stored name or its regclass text, and never its lower-case twin's",
      async () => {
        const instance = await build();
        const db = instance.adapter.getDrizzle();
        const [{ parent, child }] = await instance.adapter.executeQuery<{
          parent: string;
          child: string;
        }>(
          `SELECT format('%I.%I', current_schema(), '${PARENT}') AS parent, format('%I.%I', current_schema(), '${CHILD}') AS child`
        );

        expect(
          (await readPgColumnCollations(db, CHILD)).get("note")?.name
        ).toBe("C");
        expect(await readDependentViews(db, dialect, PARENT)).toEqual([
          "Xn_Parent_view",
        ]);
        expect(await readPgDescendants(db, PARENT)).toEqual([`"Xn_Heir"`]);
        expect(await readHiddenCode(db, dialect, PARENT)).toEqual({
          rows: true,
          rewrite: false,
        });
        const keys = await readReferencingKeys(db, "postgresql", {
          table: PARENT,
        });
        expect(
          keys.map(key => ({ child: key.child, ref: key.ref, name: key.name }))
        ).toEqual([
          {
            child: `"${CHILD}"`,
            ref: { regclass: `"${CHILD}"` },
            name: "xn_child_parent_fk",
          },
        ]);

        // Regclass text, schema-qualified, is read as written and finds the same table.
        expect(
          await readReferencingKeys(db, "postgresql", { regclass: parent })
        ).toEqual(keys);
        expect(
          (await readForeignKeyTargets(db, dialect, { regclass: child })).get(
            "parent_id"
          )
        ).toEqual([`"${PARENT}"`]);
        expect(await readHiddenCode(db, dialect, { regclass: parent })).toEqual(
          { rows: true, rewrite: false }
        );
        expect(await readPgDescendants(db, { regclass: parent })).toEqual([
          `"Xn_Heir"`,
        ]);

        // The twins carry none of it, and are not read in place of the tables.
        expect([
          ...(await readIndexNames(db, dialect, "xn_child")),
        ]).not.toContain(CHILD_INDEX);
        expect(
          (await readForeignKeyColumns(db, dialect, "xn_child")).size
        ).toBe(0);
        expect(await readHiddenCode(db, dialect, "xn_parent")).toEqual({
          rows: false,
          rewrite: false,
        });
        expect(await readReferencingTables(db, dialect, "xn_parent")).toEqual(
          []
        );
      }
    );

    it.runIf(dialect !== "postgresql")(
      "refuses PostgreSQL regclass text rather than read it as a table name",
      async () => {
        const instance = await build();
        const db = instance.adapter.getDrizzle();

        await expect(
          readForeignKeyTargets(db, dialect, { regclass: `"${CHILD}"` })
        ).rejects.toThrow();
        await expect(
          readHiddenCode(db, dialect, { regclass: `"${PARENT}"` })
        ).rejects.toThrow();
      }
    );
  }
);
