/**
 * The live table facts a schema change reads are those of the table it changes, whatever letters
 * the table's name is spelled with.
 *
 * A collection's own table may be named in code (`dbName`) with capitals. PostgreSQL folds an
 * unquoted name to lower case, so a catalog read that resolves the name unquoted asks about
 * another table, or none, and answers that the table carries no index, no foreign key and no
 * column comment. A push that removes a field asks exactly those reads whether another owner
 * built something on the column it drops; answered "nothing", the push drops the column and the
 * plugin's index on it goes with it, where the same change on a table named in lower case is
 * refused before anything runs.
 *
 * What separates a sound read from a broken one: on a table named with capitals, the push refused
 * (and nothing changed) where it is refused on a lower-case name; each read describing the table
 * itself, never a table whose name differs only in case.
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
import { introspectLiveSnapshot } from "../diff/introspect-live";
import { applyDesiredSchema } from "../index";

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
