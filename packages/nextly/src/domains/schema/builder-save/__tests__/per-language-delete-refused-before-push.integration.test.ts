/**
 * A schema save that answers a required field kept per language with its rows' delete, and changes
 * another column beside it, is refused at the delete threshold before its first statement: the main
 * table, the translations table and every row are as they were, and the refusal says in plain words
 * how many rows it is about, in which field and language. Held for each road whose push settles such
 * an answer: a collection's, a Single's and a field group's dialog save.
 *
 * Every save refused here changes `views` from a number to text as well, a value its push carries
 * rather than its migration file, so the push applies it and there is another change to leave
 * half-applied. The saves under the threshold add a column beside the answer instead: it is there
 * once the push has applied the rest of the save.
 *
 * The rows are counted when the save is prepared, again before the push's first statement, and once
 * more before the delete itself. An editor emptying a row between two counts is played by a write
 * run straight after the chosen one (`counted.then`), so each count is met on its own. A write that
 * lands while the push runs is met by the last one alone: the push has been applied by then, so the
 * refusal says so, and no row is deleted.
 */
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import { describeEachDialect } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import type { ServiceContainer } from "../../../../services";
import { introspectLiveSnapshot } from "../../pipeline/diff/introspect-live";
import { formatEventId } from "../../pipeline/resolution/types";
import { applyCollectionSchemaChange } from "../../services/collection-schema-apply";

/** The counts of rows with no default-language value run so far, and what to run after one. */
const counted = vi.hoisted(() => ({
  runs: 0,
  then: new Map<number, () => Promise<void>>(),
}));

vi.mock("../../pipeline/classifier/count-helpers", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../pipeline/classifier/count-helpers")
    >();
  return {
    ...actual,
    countEntriesWithoutDefaultLanguageValue: async (
      ...args: Parameters<typeof actual.countEntriesWithoutDefaultLanguageValue>
    ) => {
      const rows = await actual.countEntriesWithoutDefaultLanguageValue(
        ...args
      );
      counted.runs += 1;
      await counted.then.get(counted.runs)?.();
      return rows;
    },
  };
});

perLanguageStorageSuite();

type Field = Record<string, unknown> & { name: string; type: string };

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

const BEFORE: Field[] = [
  { name: "note", type: "text" },
  { name: "views", type: "number", localized: false },
];
/** `note` made required, and `views` turned to text beside it. */
const AFTER: Field[] = [
  { name: "note", type: "text", required: true },
  { name: "views", type: "text", localized: false },
];

/** `note` made required, and a column added beside it. */
const AFTER_ADDING: Field[] = [
  { name: "note", type: "text", required: true },
  { name: "views", type: "number", localized: false },
  { name: "extra", type: "text", localized: false },
];

const exec = <R>(t: TestNextly, statement: string) =>
  (
    t.adapter as unknown as { executeQuery<T>(sql: string): Promise<T[]> }
  ).executeQuery<R>(statement);

const versionOf = async (t: TestNextly, registry: string, slug: string) => {
  const [row] = await exec<{ version: number | string | null }>(
    t,
    `SELECT schema_version AS version FROM ${registry} WHERE slug = '${slug}'`
  );
  return Number(row?.version ?? 1);
};

/** What every save here sends: its fields, and the answer for `note`'s rows. */
interface SaveBody {
  fields: Field[];
  confirmed: true;
  eventResolutions: { kind: "delete_nonconforming"; eventId: string }[];
}

/** `kind`'s dialog save as it runs outside development, where its push applies every change. */
const outsideDevelopment = (
  kind: Pick<Kind, "save">,
  t: TestNextly,
  body: SaveBody
) => {
  vi.stubEnv("NODE_ENV", "production");
  return { saved: kind.save(t, body), counts: 3 };
};

/** One kind of entity whose push settles the answer, and the rows its case starts from. */
interface Kind {
  name: string;
  table: string;
  /** How many rows the case holds, one of which has a note in English; the threshold is the same. */
  rows: number;
  create(): Promise<unknown>;
  seed(t: TestNextly): Promise<void>;
  save(t: TestNextly, body: SaveBody): Promise<unknown>;
  /**
   * A save of an added column applied by the push, and how many times it counts the rows. A Single's
   * and a field group's dialog save takes the push for it outside development; a collection's takes
   * it in no environment, so its push is applied straight, without the count its save makes first.
   */
  pushAdding(
    t: TestNextly,
    body: SaveBody
  ): { saved: Promise<unknown>; counts: number };
}

const KINDS: Kind[] = [
  {
    name: "a collection",
    table: "dc_pldr_posts",
    rows: 2,
    create: () =>
      dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: "pldr_posts", label: "Posts", fields: BEFORE }
      ),
    seed: async t => {
      for (const data of [
        { title: "Kept", note: "kept", views: 1 },
        { title: "Empty", views: 2 },
      ]) {
        await t.nextly.create({ collection: "pldr_posts", data } as never);
      }
    },
    save: async (t, body) =>
      dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "pldr_posts" },
        {
          ...body,
          schemaVersion: await versionOf(
            t,
            "dynamic_collections",
            "pldr_posts"
          ),
        }
      ),
    pushAdding: (_t, { fields, eventResolutions }) => ({
      saved: applyCollectionSchemaChange({
        slug: "pldr_posts",
        collection: { tableName: "dc_pldr_posts", fields: BEFORE },
        fields: fields as unknown as FieldDefinition[],
        wasLocalized: false,
        isLocalized: false,
        status: false,
        wasStatus: false,
        renameResolutions: [],
        eventResolutions,
      }),
      counts: 2,
    }),
  },
  {
    name: "a Single",
    table: "single_pldr_site",
    rows: 1,
    create: () =>
      dispatchSingles(
        "createSingle",
        {},
        { slug: "pldr_site", label: "Site", fields: BEFORE }
      ),
    seed: async t => {
      await t.nextly.updateSingle({
        slug: "pldr_site",
        data: { note: "kept", views: 1, _overwrite: true },
      } as never);
    },
    save: async (t, body) =>
      dispatchSingles(
        "applySingleSchemaChanges",
        { slug: "pldr_site" },
        {
          ...body,
          schemaVersion: await versionOf(t, "dynamic_singles", "pldr_site"),
        }
      ),
    pushAdding(t, body) {
      return outsideDevelopment(this, t, body);
    },
  },
  {
    name: "a field group",
    table: "fg_pldr_card",
    rows: 2,
    create: () =>
      dispatchComponents(
        "createComponent",
        {},
        { slug: "pldr_card", label: "Card", fields: BEFORE }
      ),
    // Two instances of the group, each placed in an entry of some parent, as a parent's save stores
    // them, with their English rows.
    seed: async t => {
      for (const [id, note, views] of [
        ["kept", "'kept'", 1],
        ["empty", "NULL", 2],
      ]) {
        await exec(
          t,
          `INSERT INTO fg_pldr_card (id, _parent_id, _parent_table, _parent_field, _order, views) VALUES ('${id}', 'parent-1', 'dc_parent', 'card', ${views}, ${views})`
        );
        await exec(
          t,
          `INSERT INTO fg_pldr_card_locales (_parent, _locale, note) VALUES ('${id}', 'en', ${note})`
        );
      }
    },
    save: async (t, body) =>
      dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "pldr_card" },
        {
          ...body,
          schemaVersion: await versionOf(
            t,
            "dynamic_field_groups",
            "pldr_card"
          ),
        }
      ),
    pushAdding(t, body) {
      return outsideDevelopment(this, t, body);
    },
  },
];

describeEachDialect(
  "a save whose delete of rows with no default-language value reaches the threshold",
  dialect => {
    let t: TestNextly;
    let basePath: string;

    beforeEach(async () => {
      basePath = await mkdtemp(join(tmpdir(), "nextly-delete-refused-"));
      vi.stubEnv("NODE_ENV", "development");
      counted.runs = 0;
      counted.then.clear();
      t = await createTestNextly({
        dialect: dialect as TestDialect,
        basePath,
        db: DB,
        localization: { locales: ["en", "es"], defaultLocale: "en" },
      });
    });

    afterEach(async () => {
      counted.then.clear();
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(basePath, { recursive: true, force: true });
    });

    /**
     * Both tables of an entity as the database describes them, and every row they hold; no
     * languages where the translations table is not there, as before its first field joins it.
     */
    const stateOf = async (table: string) => {
      const adapter = t.adapter as unknown as DrizzleAdapter;
      const companion = `${table}_locales`;
      const sorted = async (from: string) =>
        (await exec<Record<string, unknown>>(t, `SELECT * FROM ${from}`))
          .map(row => JSON.stringify(row))
          .sort();
      return {
        schema: await introspectLiveSnapshot(
          adapter.getDrizzle(),
          adapter.getCapabilities().dialect,
          [table, companion]
        ),
        main: await sorted(table),
        languages: (await adapter.tableExists(companion))
          ? await sorted(companion)
          : undefined,
      };
    };

    const rowCount = async (table: string) =>
      (await exec(t, `SELECT id FROM ${table}`)).length;

    /** The migration files the save's writer keeps. */
    const files = () => {
      const dir = join(basePath, "migrations");
      return existsSync(dir)
        ? readdirSync(dir)
            .filter(name => name.endsWith(".sql"))
            .sort()
        : [];
    };

    /** The code and message a save is refused with, thrown or answered; undefined where it saves. */
    const refusalOf = async (
      save: Promise<unknown>
    ): Promise<{ code: unknown; message: string } | undefined> => {
      try {
        const answer = await save;
        if (!(answer instanceof Response) || answer.ok) return undefined;
        const { error } = (await answer.json()) as {
          error: { code: string; message: string };
        };
        return error;
      } catch (error) {
        return NextlyError.is(error)
          ? { code: error.code, message: error.publicMessage }
          : { code: undefined, message: String(error) };
      }
    };

    describe.each(KINDS)("$name", kind => {
      /** Every row's note in every language emptied, as an editor clearing them leaves it. */
      const emptied = async () => {
        await exec(t, `UPDATE ${kind.table}_locales SET note = NULL`);
      };

      beforeEach(async () => {
        await kind.create();
        await kind.seed(t);
        vi.stubEnv("NEXTLY_DELETE_THRESHOLD", String(kind.rows));
        expect(await rowCount(kind.table)).toBe(kind.rows);
        counted.runs = 0;
      });

      const bodyOf = (fields: Field[]): SaveBody => ({
        fields,
        confirmed: true,
        eventResolutions: [
          {
            kind: "delete_nonconforming",
            eventId: formatEventId(
              "add_not_null_with_nulls",
              kind.table,
              "note"
            ),
          },
        ],
      });
      const saved = () => refusalOf(kind.save(t, bodyOf(AFTER)));

      const rows = `${kind.rows} ${kind.rows === 1 ? "row" : "rows"}`;
      const REFUSED = {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        message:
          `Nothing was changed. This save would delete ${rows} with no value for "note" in the ` +
          `default language ("en"), and deleting ${kind.rows} or more at once is not allowed. ` +
          `Give those rows a value first, or fill them with one instead of deleting them, then save again.`,
      };

      it("is refused in plain words where the save counts them, and changes nothing", async () => {
        await emptied();
        const before = await stateOf(kind.table);
        const written = files();

        const refused = await saved();

        expect(await stateOf(kind.table)).toEqual(before);
        expect(files()).toEqual(written);
        expect(refused).toEqual(REFUSED);
      }, 60_000);

      it("is refused before the push's first statement where rows were emptied after that count, and changes nothing", async () => {
        let before: Awaited<ReturnType<typeof stateOf>> | undefined;
        counted.then.set(1, async () => {
          await emptied();
          before = await stateOf(kind.table);
        });
        const written = files();

        const refused = await saved();

        expect(before).toBeDefined();
        expect(await stateOf(kind.table)).toEqual(before);
        expect(files()).toEqual(written);
        expect(refused).toEqual(REFUSED);
      }, 60_000);

      it("deletes no row where they were emptied while the push ran, and says the rest was applied", async () => {
        counted.then.set(2, emptied);

        const refused = await saved();

        expect(refused?.code).toBe("NEXTLY_MIGRATION_APPLY_FAILED");
        expect(refused?.message).toContain(
          `No row was deleted: there are now ${rows} with no value for "note" in the default ` +
            `language ("en"), and deleting ${kind.rows} or more at once is not allowed. The rest ` +
            `of this change was applied.`
        );
        expect(await rowCount(kind.table)).toBe(kind.rows);
      }, 60_000);

      it("deletes them and applies the rest where they are under the threshold", async () => {
        const { saved, counts } = kind.pushAdding(t, bodyOf(AFTER_ADDING));

        expect(await refusalOf(saved)).toBeUndefined();

        // The row with a note stays, beside the column the save adds.
        const left = await exec<Record<string, unknown>>(
          t,
          `SELECT views, extra FROM ${kind.table}`
        );
        expect(left.map(row => [Number(row.views), row.extra])).toEqual([
          [1, null],
        ]);
        expect(counted.runs).toBe(counts);
      }, 60_000);
    });

    // What the count before the push reads where the translations table does not hold the field under
    // its new name yet: the push applied straight, over three entries, two of them with no note.
    describe("the count before the push", () => {
      const TABLE = "dc_pldr_notes";

      const start = async (fields: Field[]) => {
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          { name: "pldr_notes", label: "Notes", fields }
        );
        for (const data of [
          { title: "Kept", note: "kept" },
          { title: "Empty" },
          { title: "Bare" },
        ]) {
          await t.nextly.create({ collection: "pldr_notes", data } as never);
        }
      };

      const pushed = (
        before: Field[],
        after: Field[],
        column: string,
        renames: { from: string; to: string }[] = []
      ) =>
        refusalOf(
          applyCollectionSchemaChange({
            slug: "pldr_notes",
            collection: { tableName: TABLE, fields: before },
            fields: after as unknown as FieldDefinition[],
            wasLocalized: false,
            isLocalized: false,
            status: false,
            wasStatus: false,
            renameResolutions: renames.map(rename => ({
              tableName: `${TABLE}_locales`,
              fromColumn: rename.from,
              toColumn: rename.to,
              choice: "rename" as const,
            })),
            eventResolutions: [
              {
                kind: "delete_nonconforming",
                eventId: formatEventId(
                  "add_not_null_with_nulls",
                  TABLE,
                  column
                ),
              },
            ],
          })
        );

      const note: Field = { name: "note", type: "text" };
      const CASES = [
        {
          what: "every entry for a field the save adds",
          before: [note],
          after: [note, { name: "summary", type: "text", required: true }],
          column: "summary",
          without: 3,
        },
        {
          what: "the entries a renamed field leaves empty under its old name",
          before: [note],
          after: [{ name: "remark", type: "text", required: true }],
          column: "remark",
          renames: [{ from: "note", to: "remark" }],
          without: 2,
        },
        {
          what: "the entries with no shared value for a field joining the translations table",
          before: [{ ...note, localized: false }],
          after: [{ ...note, required: true }],
          column: "note",
          without: 2,
        },
      ];

      it.each(CASES)(
        "is $what, refused at the threshold with nothing changed",
        async ({ before, after, column, renames, without }) => {
          await start(before);
          const state = await stateOf(TABLE);
          vi.stubEnv("NEXTLY_DELETE_THRESHOLD", String(without));

          const refused = await pushed(before, after, column, renames);

          expect(await stateOf(TABLE)).toEqual(state);
          expect(refused?.message).toContain(
            `Nothing was changed. This save would delete ${without} rows with no value for "${column}"`
          );
        },
        60_000
      );

      it.each(CASES)(
        "is $what, deleted one below the threshold",
        async ({ before, after, column, renames, without }) => {
          await start(before);
          vi.stubEnv("NEXTLY_DELETE_THRESHOLD", String(without + 1));

          expect(await pushed(before, after, column, renames)).toBeUndefined();

          expect(await rowCount(TABLE)).toBe(3 - without);
        },
        60_000
      );

      // A field kept once for every language is answered on the main table, by the same save: its
      // count refuses in the same words, naming no language.
      it("refuses a shared field's delete at the threshold in the same words, with nothing changed", async () => {
        await start([{ ...note, localized: false }]);
        const state = await stateOf(TABLE);
        vi.stubEnv("NEXTLY_DELETE_THRESHOLD", "2");

        const refused = await refusalOf(
          dispatchCollections(
            {} as ServiceContainer,
            "applySchemaChanges",
            { collectionName: "pldr_notes" },
            {
              fields: [{ ...note, localized: false, required: true }],
              confirmed: true,
              schemaVersion: await versionOf(
                t,
                "dynamic_collections",
                "pldr_notes"
              ),
              eventResolutions: [
                {
                  kind: "delete_nonconforming",
                  eventId: formatEventId(
                    "add_not_null_with_nulls",
                    TABLE,
                    "note"
                  ),
                },
              ],
            }
          )
        );

        expect(await stateOf(TABLE)).toEqual(state);
        expect(refused).toEqual({
          code: "NEXTLY_MIGRATION_APPLY_FAILED",
          message:
            'Nothing was changed. This save would delete 2 rows with no value for "note", and ' +
            "deleting 2 or more at once is not allowed. Give those rows a value first, or fill " +
            "them with one instead of deleting them, then save again.",
        });
      }, 60_000);
    });
  }
);
