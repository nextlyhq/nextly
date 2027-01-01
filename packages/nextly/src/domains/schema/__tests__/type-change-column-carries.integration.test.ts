/**
 * A Schema Builder save that changes a field's type judges, before any statement runs and on each
 * database, what the column carries besides its values: its unique index, its collation and the
 * field's default. A change the new type cannot keep one of these under is refused, naming it, and
 * changes nothing; one that keeps them goes ahead with them kept.
 *
 * - **A unique text becoming JSON:** MySQL's JSON column takes no plain index, and SQLite keeps JSON
 *   as text, which would compare each value's writing where the old column compared the value, so
 *   both refuse it naming the unique index. PostgreSQL's `jsonb` compares what a value parses to,
 *   so the uniqueness is kept there: `{"b":2,"a":1}` is refused beside `{"a":1,"b":2}`.
 * - **A unique text under a nondeterministic collation becoming JSON** (PostgreSQL): the collation
 *   treats different characters as equal and `jsonb` compares strings exactly, so it is refused
 *   naming the collation.
 * - **A unique text on MySQL:** becoming an email keeps its collation's equality, so `Café@x.io` is
 *   still refused beside `cafe@x.io`; becoming a long text, whose column takes a unique index only
 *   on a prefix, is refused naming the unique index.
 * - **A field becoming a list:** only the plain index Nextly gave the field goes with the change.
 *   MySQL's JSON column takes no index, so an index made by hand or a plugin's, on a relationship
 *   coming to keep several entries or on a text becoming chips, and a unique text's own index are
 *   refused naming them, while the relationship's foreign key still stands. No other check knows an
 *   index made by hand. PostgreSQL keeps one made by hand and refuses over a plugin's, in the check
 *   of what another owner built. SQLite's column stays as it is, and a plugin's index with it.
 * - **Unique turned off and the type changed in one save:** refused where the new type cannot keep
 *   the index the column still has, saying to turn off Unique first; the two saves go ahead.
 * - **A default:** converted by the pair's rule, so a text default that is no number refuses a text
 *   becoming a number, naming the default.
 *
 * What separates the right answer from plausible wrong ones:
 * - a judgement of the values alone passes every one of these, since no value is lost: the
 *   property goes, silently or at a statement part-way through;
 * - a refusal that names no property leaves the person no way to tell which to change.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { SchemaOwnersRepository } from "../ownership/schema-owners-repository";
import { introspectLiveSnapshot } from "../pipeline/diff/introspect-live";
import { uniqueIndexNameForColumn } from "../services/index-name";

// Integration files share fixed system-table names, so this file keeps its own collection slug.
const SLUG = "tcarry_posts";
const TABLE = `dc_${SLUG}`;
const TARGET = "tcarry_authors";

let instance: TestNextly | undefined;
/** The project folder a review case's saves write their migrations in, removed after it. */
let project: string | undefined;

afterEach(async () => {
  await instance?.destroy();
  instance = undefined;
  if (project !== undefined) {
    await rm(project, { recursive: true, force: true });
  }
  project = undefined;
  vi.unstubAllEnvs();
});

/** A type change of field `v` refused, its message matching each of `says`. */
function refusedSaying(...says: RegExp[]) {
  return {
    code: "VALIDATION_ERROR",
    publicData: {
      errors: [
        expect.objectContaining({
          path: "fields.v",
          code: "TYPE_CHANGE_BLOCKED",
          message: expect.stringMatching(
            new RegExp(says.map(s => `(?=[\\s\\S]*${s.source})`).join(""))
          ),
        }),
      ],
    },
  };
}

/** Every message a refusal carries: its own and each of its errors'. */
function wordsOf(refusal: unknown): string {
  const error = refusal as {
    message?: string;
    publicData?: { errors?: { message?: string }[] };
  };
  return [
    error?.message ?? "",
    ...(error?.publicData?.errors ?? []).map(e => e.message ?? ""),
  ].join(" ");
}

// Each dialect on both storage layouts: every installation keeps its text fields per language, in
// the entity's `_locales` table, and earlier ones kept them on the entity's own table.
const RUNS = getConfiguredTestDialects().flatMap(dialect => [
  [dialect, false] as const,
  [dialect, true] as const,
]);

describe.each(RUNS)(
  "a Builder save changing a field's type judges what its column carries (%s, kept per language: %s)",
  (dialect, perLanguage) => {
    const q = (n: string) => (dialect === "mysql" ? `\`${n}\`` : `"${n}"`);
    // The table a text field's value is kept in: per language, its entity's translations table.
    const valueTable = perLanguage ? `${TABLE}_locales` : TABLE;

    async function boot(
      fields: Record<string, unknown>[],
      options: { writes?: boolean } = {}
    ): Promise<TestNextly> {
      vi.stubEnv("NODE_ENV", "development");
      // A save that writes its migrations, as a Builder project's does, and whose review names
      // what each change does beside it.
      if (options.writes === true) {
        project = await mkdtemp(join(tmpdir(), "type-change-carries-"));
      }
      const t = await createTestNextly({
        dialect,
        perLanguageStorage: perLanguage,
        ...(options.writes === true
          ? {
              basePath: project,
              db: {
                migrationsDir: "./database/history",
                uiSchemaFile: "./schema/builder.json",
              },
            }
          : {}),
      });
      instance = t;
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: SLUG, label: "Post", fields }
      );
      return t;
    }

    async function sql<R>(t: TestNextly, statement: string): Promise<R[]> {
      return (
        t.adapter as unknown as {
          executeQuery<T>(statement: string): Promise<T[]>;
        }
      ).executeQuery<R>(statement);
    }

    async function schemaVersion(t: TestNextly): Promise<number> {
      const [row] = await sql<{ v: number | string | null }>(
        t,
        `SELECT ${q("schema_version")} AS v FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${SLUG}'`
      );
      return Number(row?.v ?? 1);
    }

    /** The schema dialog's save of `fields`: undefined where it goes ahead, its refusal otherwise. */
    async function save(
      t: TestNextly,
      fields: Record<string, unknown>[]
    ): Promise<unknown> {
      return dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: SLUG },
        { fields, confirmed: true, schemaVersion: await schemaVersion(t) }
      ).then(
        () => undefined,
        (error: unknown) => error
      );
    }

    /** The lines the schema dialog's review of `fields` gives beside the change. */
    async function reviewNotices(
      fields: Record<string, unknown>[]
    ): Promise<string[]> {
      const response = (await dispatchCollections(
        {} as ServiceContainer,
        "previewSchemaChanges",
        { collectionName: SLUG },
        { fields }
      )) as Response;
      const body = (await response.json()) as { notices?: string[] };
      return body.notices ?? [];
    }

    /** An entry written through the Direct API: undefined where it is stored, its refusal otherwise. */
    async function write(
      t: TestNextly,
      title: string,
      data: Record<string, unknown>
    ): Promise<unknown> {
      return t.nextly
        .create({ collection: SLUG, data: { title, ...data } } as never)
        .then(
          () => undefined,
          (error: unknown) => error
        );
    }

    /** `v` of each entry, by title, read through the Direct API. */
    async function read(t: TestNextly): Promise<Record<string, unknown>> {
      const found = (await t.nextly.find({
        collection: SLUG,
        limit: 100,
      } as never)) as { items: Array<Record<string, unknown>> };
      return Object.fromEntries(
        found.items.map(item => [String(item.title), item.v ?? null])
      );
    }

    const uniqueIndex = uniqueIndexNameForColumn(valueTable, "v");

    /**
     * An index on `v` of `table` made by hand, which no record names. `prefix` keys that many
     * characters, as MySQL has to on a text column.
     */
    async function addIndex(
      t: TestNextly,
      name: string,
      table: string,
      prefix?: number
    ): Promise<void> {
      const keyed =
        prefix !== undefined && dialect === "mysql"
          ? `${q("v")}(${prefix})`
          : q("v");
      await sql(t, `CREATE INDEX ${name} ON ${q(table)} (${keyed})`);
    }

    /**
     * A plugin's index on `v` of `table`, recorded as its install records an element it adds to
     * another owner's table.
     */
    async function addPluginIndex(
      t: TestNextly,
      table: string,
      prefix?: number
    ): Promise<void> {
      await addIndex(t, "tcarry_seo_v", table, prefix);
      await new SchemaOwnersRepository(t.adapter.getDrizzle(), dialect).upsert([
        {
          tableName: table,
          elementKind: "index",
          elementName: "tcarry_seo_v",
          ownerKind: "plugin",
          ownerId: "seo-kit",
          migratedBy: "plugin:seo-kit",
          ownerVersion: null,
          schemaVersion: null,
          state: "active",
        } as never,
      ]);
    }

    /** The entity's table as the database holds it. */
    async function liveTable(t: TestNextly) {
      const live = await introspectLiveSnapshot(
        t.adapter.getDrizzle(),
        dialect,
        [TABLE]
      );
      return live.tables[0];
    }

    if (perLanguage) {
      // JSON is kept on the entity's own table, never per language: a text becoming JSON stops
      // being kept per language in the same change, which is refused before anything runs, the
      // two to be made one save at a time; the second is the earlier layout's case below. Which
      // refusal meets it first (the type change's, naming what its translations column carries,
      // or the one for a field leaving translation) the order of the save's checks decides.
      it("refuses a text becoming JSON as a change that stops it being kept per language, and changes nothing", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);
        await write(t, "a", { v: "x" });
        const before = await schemaVersion(t);

        expect(
          await save(t, [{ name: "v", type: "json", unique: true }])
        ).toMatchObject({
          code: "VALIDATION_ERROR",
          publicData: {
            errors: [
              expect.objectContaining({
                path: "fields.v",
                code: expect.stringMatching(
                  /^(TYPE_CHANGE_BLOCKED|RESHAPED_FIELD_LEAVES_TRANSLATION)$/
                ),
              }),
            ],
          },
        });

        expect(await schemaVersion(t)).toBe(before);
        expect(await read(t)).toEqual({ a: "x" });
      });
    } else if (dialect === "postgresql") {
      it("keeps a unique text's uniqueness becoming JSON, comparing what each value parses to", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);

        expect(
          await save(t, [{ name: "v", type: "json", unique: true }])
        ).toBeUndefined();

        expect(await write(t, "a", { v: { a: 1, b: 2 } })).toBeUndefined();
        expect(await write(t, "b", { v: { b: 2, a: 1 } })).toBeDefined();
        expect(Object.keys(await read(t))).toEqual(["a"]);
      });

      it("refuses a unique text under a nondeterministic collation becoming JSON, naming the collation", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);
        await sql(
          t,
          `CREATE COLLATION IF NOT EXISTS tcarry_ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false)`
        );
        const [column] = await sql<{ type: string }>(
          t,
          `SELECT format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = '"${valueTable}"'::regclass AND a.attname = 'v'`
        );
        await sql(
          t,
          `ALTER TABLE "${valueTable}" ALTER COLUMN "v" TYPE ${column.type} COLLATE tcarry_ci`
        );
        // An empty value, which every pair keeps, so only the collation can block the change.
        await write(t, "a", {});
        const before = await schemaVersion(t);

        expect(
          await save(t, [{ name: "v", type: "json", unique: true }])
        ).toMatchObject(refusedSaying(/tcarry_ci/, /unique index/));

        expect(await schemaVersion(t)).toBe(before);
        expect(await read(t)).toEqual({ a: null });
      });
    } else {
      it("refuses a unique text becoming JSON, naming the unique index, and changes nothing", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);
        // An empty value, which every pair keeps: no value can block the change, so only the
        // column's unique index can.
        await write(t, "a", {});
        const before = await schemaVersion(t);

        expect(
          await save(t, [{ name: "v", type: "json", unique: true }])
        ).toMatchObject(refusedSaying(new RegExp(uniqueIndex), /unique index/));

        expect(await schemaVersion(t)).toBe(before);
        expect(await read(t)).toEqual({ a: null });
      });

      // Judged on the index the column has, which this save would only drop: two saves, each of
      // which says what it does, rather than one that drops the uniqueness on the way.
      it("refuses a unique text becoming JSON as Unique is turned off, saying to turn it off first, and then goes ahead", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);
        await write(t, "a", {});
        const before = await schemaVersion(t);

        expect(await save(t, [{ name: "v", type: "json" }])).toMatchObject(
          refusedSaying(new RegExp(uniqueIndex), /turn off Unique first/)
        );
        expect(await schemaVersion(t)).toBe(before);

        expect(await save(t, [{ name: "v", type: "text" }])).toBeUndefined();
        expect(await save(t, [{ name: "v", type: "json" }])).toBeUndefined();
      });
    }

    if (dialect === "mysql" && !perLanguage) {
      it("refuses a unique text becoming a unique list, naming the unique index, and changes nothing", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);
        await write(t, "a", {});
        const before = await schemaVersion(t);

        expect(
          await save(t, [{ name: "v", type: "chips", unique: true }])
        ).toMatchObject(refusedSaying(new RegExp(uniqueIndex), /unique index/));

        expect(await schemaVersion(t)).toBe(before);
        expect(
          (await liveTable(t))?.indexes?.some(i => i.name === uniqueIndex)
        ).toBe(true);
      });
    }

    // Dropping the relationship's key rebuilds a SQLite table, which puts back the indexes Nextly
    // knows of (`index-restore.ts`): what a rebuild does to one made by hand is not judged here.
    for (const index of dialect === "sqlite"
      ? ["tcarry_seo_v"]
      : ["tcarry_by_hand_v", "tcarry_seo_v"]) {
      const byHand = index === "tcarry_by_hand_v";
      const refused =
        dialect === "mysql" || (dialect === "postgresql" && !byHand);
      const whose = byHand ? "an index made by hand" : "a plugin's index";
      it(
        refused
          ? `refuses a relationship with ${whose} coming to keep several entries, naming it, before its key is dropped`
          : `keeps ${whose} on a relationship coming to keep several entries`,
        async () => {
          const t = await boot([]);
          await dispatchCollections(
            {} as ServiceContainer,
            "createCollection",
            {},
            { name: TARGET, label: "Author", fields: [] }
          );
          const one = { name: "v", type: "relationship", relationTo: TARGET };
          expect(await save(t, [one])).toBeUndefined();
          if (byHand) await addIndex(t, index, TABLE);
          else await addPluginIndex(t, TABLE);
          const author = await t.nextly.create({
            collection: TARGET,
            data: { title: "ada" },
          } as never);
          expect(await write(t, "a", { v: author.item.id })).toBeUndefined();
          const before = await schemaVersion(t);
          const standing = async () => {
            const table = await liveTable(t);
            return {
              key: table?.foreignKeys?.some(fk => fk.columns.includes("v")),
              index: table?.indexes?.some(i => i.name === index),
            };
          };
          // The control: both stand before the save.
          expect(await standing()).toEqual({ key: true, index: true });

          const refusal = await save(t, [{ ...one, hasMany: true }]);

          // Nothing ran where it is refused: the relationship's own key would have gone first.
          expect(await standing()).toEqual({ key: refused, index: true });
          if (refused) {
            expect(wordsOf(refusal)).toMatch(new RegExp(index));
            if (dialect === "mysql") {
              expect(refusal).toMatchObject(
                refusedSaying(
                  new RegExp(index),
                  byHand ? /no owner Nextly records/ : /seo-kit/
                )
              );
            }
            expect(await schemaVersion(t)).toBe(before);
          } else {
            expect(refusal).toBeUndefined();
          }
        }
      );
    }

    if (dialect === "mysql" && !perLanguage) {
      it("refuses a text with an index made by hand becoming chips, naming it, and changes nothing", async () => {
        const t = await boot([{ name: "v", type: "text" }]);
        await addIndex(t, "tcarry_by_hand_v", TABLE, 50);
        await write(t, "a", {});
        const before = await schemaVersion(t);

        expect(await save(t, [{ name: "v", type: "chips" }])).toMatchObject(
          refusedSaying(/tcarry_by_hand_v/, /no owner Nextly records/)
        );

        expect(await schemaVersion(t)).toBe(before);
        expect(await read(t)).toEqual({ a: null });
      });
    }

    if (dialect === "mysql") {
      it("keeps a unique text's collation becoming an email, so a value it held equal is still refused", async () => {
        const t = await boot([{ name: "v", type: "text", unique: true }]);

        expect(
          await save(t, [{ name: "v", type: "email", unique: true }])
        ).toBeUndefined();

        expect(await write(t, "a", { v: "Café@x.io" })).toBeUndefined();
        expect(await write(t, "b", { v: "cafe@x.io" })).toBeDefined();
      });

      if (perLanguage) {
        // Per language, a unique text is keyed by a hash of its whole value in each language
        // (`companionUniqueIndexStatements`), which a long text keeps as it is.
        it("keeps a unique text's uniqueness per language becoming a long text, by the hash its index keys", async () => {
          const t = await boot([{ name: "v", type: "text", unique: true }]);
          await write(t, "a", { v: "x" });

          expect(
            await save(t, [{ name: "v", type: "textarea", unique: true }])
          ).toBeUndefined();

          expect(await write(t, "b", { v: "x" })).toBeDefined();
          expect(await read(t)).toEqual({ a: "x" });
        });
      } else {
        it("refuses a unique text becoming a long text, naming the unique index, and changes nothing", async () => {
          const t = await boot([{ name: "v", type: "text", unique: true }]);
          await write(t, "a", { v: "x" });
          const before = await schemaVersion(t);

          expect(
            await save(t, [{ name: "v", type: "textarea", unique: true }])
          ).toMatchObject(
            refusedSaying(new RegExp(uniqueIndex), /unique index/)
          );

          expect(await schemaVersion(t)).toBe(before);
          expect(await read(t)).toEqual({ a: "x" });
        });
      }
    }

    it("names a relationship's foreign key as removed with the change when it comes to point at several collections, and goes ahead", async () => {
      const t = await boot([], { writes: true });
      // The relationship's target, a collection the registry holds, so its column is keyed.
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: TARGET, label: "Author", fields: [] }
      );
      expect(
        await save(t, [{ name: "v", type: "relationship", relationTo: TARGET }])
      ).toBeUndefined();
      // The control: the key is there to be removed.
      const live = await introspectLiveSnapshot(
        t.adapter.getDrizzle(),
        dialect,
        [TABLE]
      );
      expect(
        live.tables[0]?.foreignKeys?.some(fk => fk.columns.includes("v"))
      ).toBe(true);
      const several = [
        { name: "v", type: "relationship", relationTo: [TARGET, SLUG] },
      ];

      expect(await reviewNotices(several)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /Field 'v': its key '[^']+' is removed with the change\./
          ),
        ])
      );
      expect(await save(t, several)).toBeUndefined();
    });

    // Per language a text becoming JSON is refused first, as above.
    if (!perLanguage && dialect !== "sqlite") {
      it("names a text's own collation as not carried when it becomes JSON, and goes ahead", async () => {
        const t = await boot([{ name: "v", type: "text" }], { writes: true });
        const collation = dialect === "mysql" ? "utf8mb4_bin" : "C";
        if (dialect === "mysql") {
          const [column] = await sql<{ type: string }>(
            t,
            `SELECT COLUMN_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${valueTable}' AND COLUMN_NAME = 'v'`
          );
          await sql(
            t,
            `ALTER TABLE \`${valueTable}\` MODIFY \`v\` ${column.type} COLLATE ${collation}`
          );
        } else {
          const [column] = await sql<{ type: string }>(
            t,
            `SELECT format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = '"${valueTable}"'::regclass AND a.attname = 'v'`
          );
          await sql(
            t,
            `ALTER TABLE "${valueTable}" ALTER COLUMN "v" TYPE ${column.type} COLLATE "${collation}"`
          );
        }
        const json = [{ name: "v", type: "json" }];

        expect(await reviewNotices(json)).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              new RegExp(
                `Field 'v': its collation '${collation}' is not carried\\.`
              )
            ),
          ])
        );
        expect(await save(t, json)).toBeUndefined();
      });
    }

    // Per language a text becoming JSON or a list is refused first, as above.
    for (const type of perLanguage ? [] : ["json", "chips"]) {
      it(
        dialect === "sqlite"
          ? `keeps a plugin's index on a text becoming ${type}, which keeps the column as it is`
          : `refuses a text a plugin has an index on becoming ${type}, naming the index and the plugin`,
        async () => {
          const t = await boot([{ name: "v", type: "text" }]);
          await addPluginIndex(t, valueTable, 50);
          await write(t, "a", {});
          const before = await schemaVersion(t);

          const refusal = await save(t, [{ name: "v", type }]);

          if (dialect === "sqlite") {
            expect(refusal).toBeUndefined();
          } else {
            // Refused before anything runs, naming both, by whichever check meets it first: on
            // MySQL the type change's (a JSON column takes no index), on PostgreSQL the check of what
            // another owner built, as the push makes the column anew.
            expect(wordsOf(refusal)).toMatch(
              /tcarry_seo_v[\s\S]*seo-kit|seo-kit[\s\S]*tcarry_seo_v/
            );
            expect(await schemaVersion(t)).toBe(before);
          }
        }
      );
    }

    // The definition's own check refuses a number field's text default before the type change is
    // judged, naming it: the change is refused before anything runs, in that check's words.
    it("refuses a text with a default that is no number becoming a number, naming the default", async () => {
      const t = await boot([{ name: "v", type: "text", defaultValue: "abc" }]);
      await write(t, "a", { v: "12" });
      const before = await schemaVersion(t);

      expect(
        await save(t, [{ name: "v", type: "number", defaultValue: "abc" }])
      ).toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringMatching(/default/i),
            }),
          ],
        },
      });

      expect(await schemaVersion(t)).toBe(before);
      expect(await read(t)).toEqual({ a: "12" });
    });

    // A default the definition's own check takes, but the pair's rule would lose: it is converted
    // as a stored value would be, so the change is refused naming it.
    it("refuses a text whose default is no address becoming an email, naming the default", async () => {
      const t = await boot([{ name: "v", type: "text", defaultValue: "nope" }]);
      await write(t, "a", { v: "a@x.io" });
      const before = await schemaVersion(t);

      expect(
        await save(t, [{ name: "v", type: "email", defaultValue: "nope" }])
      ).toMatchObject(refusedSaying(/default/, /nope/));

      expect(await schemaVersion(t)).toBe(before);
      expect(await read(t)).toEqual({ a: "a@x.io" });
    });
  }
);
