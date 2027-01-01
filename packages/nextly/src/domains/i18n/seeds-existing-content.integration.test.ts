/**
 * Enabling localization on an entity that already has content must not hide it, on every dialect.
 *
 * The `db:sync` reproduction for this runs against SQLite only — it builds a SQLite adapter
 * directly — so the copy itself had never executed against PostgreSQL or MySQL. The statements are
 * dialect-specific in identifier quoting and in how a status column is carried across, and this is
 * a path that moves a user's content, so "the generator is unit-tested per dialect" is not the same
 * claim as "the copy works there".
 *
 * Drives `ensureCompanionTable` rather than the CLI sequence: the orchestration is already covered
 * on SQLite, and what was unproven is the seed reaching a real server.
 */
import { afterEach, expect, it } from "vitest";

import { defineCollection } from "../../collections/config/define-collection";
import { number, repeater, text } from "../../collections/fields";
import { parsedValue } from "../../shared/lib/json-column-value";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";

import { introspectLiveSnapshot } from "../schema/pipeline/diff/introspect-live";
import { buildLocalizationDownStatements } from "./migration/generate-down";
import { resolveTransitionStore } from "./migration/transition-recorder";
import {
  markI18nSeedPendingSeeded,
  readI18nSeedPending,
  recordI18nSeedPending,
} from "./migration/transition-state";
import {
  ensureCompanionTable,
  localizedColumnsOnMain,
  reconcileCompanionColumns,
} from "./runtime/companion-io";
// On the earlier storage layout, which a site with `experimental.perLanguageStorage` off still
// keeps: there an entity turning translation on holds its values on its main table, which is what
// these cases copy from. On the current layout they never are; its upgrade of such values is in
// `cli/commands/__tests__/builder-nameless-group-upgrade.integration.test.ts`.

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describeEachDialect(
  "seeding existing content into a companion (integration)",
  dialect => {
    const q = (id: string) => (dialect === "mysql" ? `\`${id}\`` : `"${id}"`);

    /**
     * Boot with the entity NOT localized, so its translatable values land on the main table the
     * way they would for content written before localization was turned on.
     */
    async function bootUnlocalized(
      fields: (ReturnType<typeof text> | ReturnType<typeof repeater>)[]
    ): Promise<TestNextly> {
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [defineCollection({ slug: "seedsrc", fields })],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      return current;
    }

    it("copies the existing values in as the recorded locale's rows", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}) ` +
          `VALUES ('row1', 'r1', 'Written before')`
      );

      const created = await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );

      expect(created).toBe(true);
      const rows = await adapter.executeQuery<{ title: string }>(
        `SELECT ${q("title")} FROM ${q("dc_seedsrc_locales")} ` +
          `WHERE ${q("_locale")} = 'en'`
      );
      expect(rows).toEqual([{ title: "Written before" }]);
    });

    it("leaves the source column in place, since unattended provisioning is additive", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}) ` +
          `VALUES ('row1', 'r1', 'Still here')`
      );

      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );

      // A dropped column is not something the next boot can put back, so the copy leaves the
      // original where it is and the schema apply removes it under its own rules.
      const main = await adapter.executeQuery<{ title: string }>(
        `SELECT ${q("title")} FROM ${q("dc_seedsrc")} WHERE ${q("id")} = 'row1'`
      );
      expect(main).toEqual([{ title: "Still here" }]);
    });

    it("creates an empty companion when the entity holds nothing", async () => {
      // Nothing to hide means nothing to defer over. This is the ordinary case for a new entity,
      // and refusing it would leave every one of them without a companion.
      const t = await bootUnlocalized([text({ name: "title" })]);

      const created = await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
        }
      );

      expect(created).toBe(true);
    });

    it("declines to create over content when the caller cannot name the language", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}) ` +
          `VALUES ('row1', 'r1', 'Do not hide me')`
      );

      const reported: unknown[] = [];
      const created = await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
        },
        error => reported.push(error)
      );

      expect(created).toBe(false);
      expect(reported).toHaveLength(1);
    });

    it("survives the whole round trip: enable, edit, disable", async () => {
      // The journey a user actually takes, which no test covered while every part of it was
      // proven separately. An edit made while localized lives only in the companion, so a disable
      // that trusts the retained main column instead of reading the companion silently reverts it.
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}) ` +
          `VALUES ('row1', 'r1', 'Before localization')`
      );

      // ENABLE — the existing value is copied in and the source column is retained.
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );

      // EDIT — a localized write touches the companion only, which is what leaves the retained
      // main column stale and is the whole reason the disable cannot trust it.
      await adapter.executeQuery(
        `UPDATE ${q("dc_seedsrc_locales")} SET ${q("title")} = 'Edited while localized' ` +
          `WHERE ${q("_parent")} = 'row1' AND ${q("_locale")} = 'en'`
      );

      // DISABLE — restore from the companion, skipping the re-add of a column already present.
      const present = await localizedColumnsOnMain(
        t.adapter as Parameters<typeof localizedColumnsOnMain>[0],
        "dc_seedsrc",
        [{ name: "title", type: "text", localized: true }]
      );
      for (const statement of buildLocalizationDownStatements(
        {
          dialect,
          collection: "seedsrc",
          kind: "collection" as const,
          mainTable: "dc_seedsrc",
          companionTable: "dc_seedsrc_locales",
          defaultLocale: "en",
          parentIdType: dialect === "mysql" ? "VARCHAR(36)" : "TEXT",
          columns: [{ name: "title", kind: "text" }],
        },
        { existingMainColumns: present.map(c => c.name) }
      )) {
        await adapter.executeQuery(statement);
      }

      const main = await adapter.executeQuery<{ title: string }>(
        `SELECT ${q("title")} FROM ${q("dc_seedsrc")} WHERE ${q("id")} = 'row1'`
      );
      expect(main).toEqual([{ title: "Edited while localized" }]);
    });

    // A repeater keeping one structure in every language: its structure stays in its main column
    // and each language's text sits in its overlay column on the translations table. Its text on
    // the main table already is the default language's: copied in as that language's overlay, so a
    // first save in another language, which writes the structure without its text, keeps it.
    const SLIDES = repeater({
      name: "slides",
      fields: [text({ name: "caption" }), number({ name: "rank" })],
    });
    const SLIDES_FIELD = {
      name: "slides",
      type: "repeater",
      fields: [
        { name: "caption", type: "text" },
        { name: "rank", type: "number" },
      ],
    };
    const STORED = [{ id: "s1", caption: "Hello", rank: 1 }];

    async function withSlides(t: TestNextly) {
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}, ${q("slides")}) ` +
          `VALUES ('row1', 'r1', 'Hi', '${JSON.stringify(STORED)}')`
      );
      return adapter;
    }

    async function defaultOverlay(adapter: {
      executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
    }) {
      const rows = await adapter.executeQuery<{ slides: unknown }>(
        `SELECT ${q("slides")} FROM ${q("dc_seedsrc_locales")} ` +
          `WHERE ${q("_parent")} = 'row1' AND ${q("_locale")} = 'en'`
      );
      return rows.map(row => parsedValue(row.slides));
    }

    it("copies a repeater's text in as the recorded locale's overlay, keeping its structure on main", async () => {
      const t = await bootUnlocalized([text({ name: "title" }), SLIDES]);
      const adapter = await withSlides(t);

      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [
            { name: "title", type: "text", localized: true },
            SLIDES_FIELD,
          ],
          dialect,
          sourceLocale: "en",
        }
      );

      expect(await defaultOverlay(adapter)).toEqual([STORED]);
      const main = await adapter.executeQuery<{ slides: unknown }>(
        `SELECT ${q("slides")} FROM ${q("dc_seedsrc")} WHERE ${q("id")} = 'row1'`
      );
      expect(main.map(row => parsedValue(row.slides))).toEqual([STORED]);
    });

    it("copies a repeater's text in as the default language's overlay when its column joins an existing translations table", async () => {
      const t = await bootUnlocalized([text({ name: "title" }), SLIDES]);
      const adapter = await withSlides(t);
      // The translations table as an earlier release made it: the translated title alone.
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );

      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [
            { name: "title", type: "text", localized: true },
            SLIDES_FIELD,
          ],
          dialect,
          defaultLocale: "en",
        }
      );

      expect(await defaultOverlay(adapter)).toEqual([STORED]);
    });

    // The column and its seed are two steps. When the column lands and the seed does not, the run
    // must say so, and the next run must seed it: left to the column's presence alone, every later
    // run sees the companion in step and the default language's text is lost at the next save in
    // another language.
    it("fails the run when the overlay's seed fails, and seeds it on the next run", async () => {
      const t = await bootUnlocalized([text({ name: "title" }), SLIDES]);
      const adapter = await withSlides(t);
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );
      const args = {
        builtBy: "codeFirst" as const,
        slug: "seedsrc",
        tableName: "dc_seedsrc",
        fields: [
          { name: "title", type: "text", localized: true },
          SLIDES_FIELD,
        ],
        dialect,
        defaultLocale: "en",
      };
      // The seed's first statement fails, as a lost connection would fail it; everything else,
      // the column's addition included, runs as it would.
      const real = t.adapter as Parameters<typeof reconcileCompanionColumns>[0];
      const failingSeed = new Proxy(real, {
        get(target, prop, receiver) {
          if (prop !== "executeQuery") {
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (sql: string) =>
            sql.startsWith(`UPDATE ${q("dc_seedsrc_locales")}`)
              ? Promise.reject(new Error("connection lost"))
              : real.executeQuery(sql);
        },
      });
      const errors: unknown[] = [];

      const first = await reconcileCompanionColumns(failingSeed, args, error =>
        errors.push(error)
      );

      expect(first).toBe(false);
      expect(errors).toHaveLength(1);
      expect(await reconcileCompanionColumns(real, args)).toBe(true);
      expect(await defaultOverlay(adapter)).toEqual([STORED]);
    });

    // The recovery reads what was owed before it seeds; a read that fails must end the run as a
    // failure. Left to the outer catch, which takes the columns' presence as success, the run
    // would report success over a seed it never even looked for.
    it("fails the run when a crashed pass's pending record cannot be read", async () => {
      const t = await bootUnlocalized([text({ name: "title" }), SLIDES]);
      const adapter = await withSlides(t);
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [{ name: "title", type: "text", localized: true }],
          dialect,
          sourceLocale: "en",
        }
      );
      // A record a crashed pass left behind, on a store this run cannot read.
      const store = await resolveTransitionStore(
        t.adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await recordI18nSeedPending(
        store,
        "collection",
        "seedsrc",
        ["slides"],
        "en"
      );
      const brokenStore = {
        ...store,
        getEntry: async () => {
          throw new Error("connection lost");
        },
      };
      const errors: unknown[] = [];

      const first = await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [
            { name: "title", type: "text", localized: true },
            SLIDES_FIELD,
          ],
          dialect,
          defaultLocale: "en",
          kind: "collection",
          transitionStore: brokenStore as Parameters<
            typeof reconcileCompanionColumns
          >[1]["transitionStore"],
        },
        error => errors.push(error)
      );

      expect(first).toBe(false);
      expect(errors).toHaveLength(1);
    });

    /** The companion's column names, read from the database. */
    async function companionColumns(adapter: {
      getDrizzle(): unknown;
    }): Promise<string[]> {
      const live = await introspectLiveSnapshot(adapter.getDrizzle(), dialect, [
        "dc_seedsrc_locales",
      ]);
      return live.tables[0]?.columns.map(c => c.name) ?? [];
    }

    /** The reconcile's arguments for the fields given, with the records' store. */
    function reconcileArgs(
      t: TestNextly,
      store: Awaited<ReturnType<typeof resolveTransitionStore>>,
      fields: { name: string; type: string }[]
    ): Parameters<typeof reconcileCompanionColumns>[1] {
      return {
        builtBy: "codeFirst" as const,
        slug: "seedsrc",
        tableName: "dc_seedsrc",
        fields,
        dialect,
        defaultLocale: "en",
        kind: "collection" as const,
        transitionStore: store,
      };
    }

    const TITLE = { name: "title", type: "text", localized: true };

    // A field the run adds that no main column ever held — a brand-new translated field, whose
    // column the desired main table omits — has nothing to seed from. Its record must still be
    // settled off all the same, or the next reconcile spends itself clearing the record and adds
    // nothing: the column the run after it owes waits one more run, and so does every later one.
    it("gives a second added field its column on the next run, though the first had nothing to seed", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
        getDrizzle: () => unknown;
      };
      const store = await resolveTransitionStore(
        t.adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [TITLE],
          dialect,
        }
      );

      // First run: `a` is added, and no main column holds its value.
      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        reconcileArgs(t, store, [
          TITLE,
          { name: "a", type: "text", localized: true },
        ])
      );
      expect(
        await readI18nSeedPending(store, "collection", "seedsrc")
      ).toBeUndefined();

      // Second run: `b` is added too, and its column must land.
      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        reconcileArgs(t, store, [
          TITLE,
          { name: "a", type: "text", localized: true },
          { name: "b", type: "text", localized: true },
        ])
      );
      expect(await companionColumns(adapter)).toContain("b");
    });

    // The same run owed more than the record it cleared: a record whose copy ran only settles
    // that copy, and the reconcile must go on to add whatever columns are still missing rather
    // than end on the clearing.
    it("goes on after clearing a record whose copy ran, and adds the column the run still owes", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        getDrizzle: () => unknown;
      };
      const store = await resolveTransitionStore(
        t.adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [TITLE],
          dialect,
        }
      );
      // `a`'s copy ran and only the clearing of its record was cut short, as a crashed pass
      // leaves it: the record says so, and `a`'s column stands.
      await recordI18nSeedPending(store, "collection", "seedsrc", ["a"], "en");
      await markI18nSeedPendingSeeded(store, "collection", "seedsrc");
      await t.adapter.executeQuery(
        `ALTER TABLE ${q("dc_seedsrc_locales")} ADD COLUMN ${q("a")} text`
      );

      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        reconcileArgs(t, store, [
          TITLE,
          { name: "a", type: "text", localized: true },
          { name: "b", type: "text", localized: true },
        ])
      );

      expect(
        await readI18nSeedPending(store, "collection", "seedsrc")
      ).toBeUndefined();
      expect(await companionColumns(adapter)).toContain("b");
    });

    // A record whose columns all moved is finished all the same: the join copied each value as it
    // dropped the main column, so nothing is owed for them. Clearing it must not end the run —
    // a field added before the restart would otherwise wait for its column until another run.
    it("goes on after clearing a record whose columns all moved, and adds the column the run still owes", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        getDrizzle: () => unknown;
      };
      const store = await resolveTransitionStore(
        t.adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [TITLE],
          dialect,
        }
      );
      // `a` was recorded while its column stood on both tables, and the move has since dropped
      // the main one: the record names `a` alone, unmarked, and no main column holds it.
      await t.adapter.executeQuery(
        `ALTER TABLE ${q("dc_seedsrc")} ADD COLUMN ${q("a")} text`
      );
      await t.adapter.executeQuery(
        `ALTER TABLE ${q("dc_seedsrc_locales")} ADD COLUMN ${q("a")} text`
      );
      await recordI18nSeedPending(store, "collection", "seedsrc", ["a"], "en");
      await t.adapter.executeQuery(
        `ALTER TABLE ${q("dc_seedsrc")} DROP COLUMN ${q("a")}`
      );

      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        reconcileArgs(t, store, [
          TITLE,
          { name: "a", type: "text", localized: true },
          { name: "b", type: "text", localized: true },
        ])
      );

      expect(
        await readI18nSeedPending(store, "collection", "seedsrc")
      ).toBeUndefined();
      expect(await companionColumns(adapter)).toContain("b");
    });

    // A run recorded `a`'s copy as owed in English and stopped before adding its column; the
    // site's default language is German by the retry. The copy is the record's: the value written
    // in English becomes the English row's, not the German one's.
    it("copies a column whose add a run stopped before in the language its record names", async () => {
      const t = await bootUnlocalized([text({ name: "title" })]);
      const adapter = t.adapter as unknown as {
        executeQuery: <T = unknown>(sql: string) => Promise<T[]>;
      };
      const store = await resolveTransitionStore(
        t.adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await adapter.executeQuery(
        `INSERT INTO ${q("dc_seedsrc")} (${q("id")}, ${q("slug")}, ${q("title")}) ` +
          `VALUES ('row1', 'r1', 'Title')`
      );
      await ensureCompanionTable(
        t.adapter as Parameters<typeof ensureCompanionTable>[0],
        {
          builtBy: "codeFirst" as const,
          slug: "seedsrc",
          tableName: "dc_seedsrc",
          fields: [TITLE],
          dialect,
          sourceLocale: "en",
        }
      );
      await adapter.executeQuery(
        `ALTER TABLE ${q("dc_seedsrc")} ADD COLUMN ${q("a")} text`
      );
      await adapter.executeQuery(
        `UPDATE ${q("dc_seedsrc")} SET ${q("a")} = 'Written in English' WHERE ${q("id")} = 'row1'`
      );
      await recordI18nSeedPending(store, "collection", "seedsrc", ["a"], "en");

      await reconcileCompanionColumns(
        t.adapter as Parameters<typeof reconcileCompanionColumns>[0],
        {
          ...reconcileArgs(t, store, [
            TITLE,
            { name: "a", type: "text", localized: true },
          ]),
          defaultLocale: "de",
        }
      );

      const rows = await adapter.executeQuery<{ locale: string; a: unknown }>(
        `SELECT ${q("_locale")} AS ${q("locale")}, ${q("a")} AS ${q("a")} FROM ${q("dc_seedsrc_locales")} WHERE ${q("_parent")} = 'row1' ORDER BY ${q("_locale")}`
      );
      expect(rows.find(r => r.locale === "en")?.a).toBe("Written in English");
      expect(rows.find(r => r.locale === "de")?.a ?? null).toBeNull();
    });
  }
);
