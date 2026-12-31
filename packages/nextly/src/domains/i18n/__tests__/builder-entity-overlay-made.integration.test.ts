/**
 * The overlay column of a Schema Builder entity's container, made where it is missing.
 *
 * A site an earlier release built keeps a Builder collection's repeater whole on its main row,
 * with no overlay column on its translations table. Upgraded, the repeater keeps its text per
 * language in that column, so reads in every language need it there. The pass `nextly migrate`
 * and a production start run (`ensureLocalizedCompanions`) makes it, and seeds the default
 * language's text from the main row, for the entities in code and in the registries alike. Made
 * only for the entities in code, a Builder collection's reads failed in every language, while
 * `nextly migrate` said there was nothing to migrate.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { ensureLocalizedCompanions } from "../../../cli/commands/dev-build";
import type { CommandContext } from "../../../cli/program";
import { createLogger } from "../../../cli/utils/logger";
import { defineConfig } from "../../../config";
import { MetaService } from "../../meta/services/meta-service";
import {
  beginI18nTransition,
  readI18nTransitionState,
} from "../migration/transition-state";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { liveColumnsOf } from "../runtime/companion-io";
import type { CollectionService } from "../../collections/services/collection-service";

perLanguageStorageSuite();

const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const TABLE = "dc_bshows";

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

let t: TestNextly | undefined;
let basePath: string;
beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-builder-overlay-"));
  // As the Builder runs: each save is applied here.
  vi.stubEnv("NODE_ENV", "development");
});
afterEach(async () => {
  await t?.destroy();
  t = undefined;
  vi.unstubAllEnvs();
  await rm(basePath, { recursive: true, force: true });
});

describe.each(getConfiguredTestDialects())(
  "a Builder collection's container overlay missing (%s)",
  dialect => {
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    it("is made and seeded by the pass nextly migrate runs, and each language reads its text", async () => {
      t = await createTestNextly({
        dialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      await t.getService("collectionService").createCollection(
        {
          name: "bshows",
          label: "Show",
          localized: true,
          fields: [
            { name: "title", type: "text" },
            {
              name: "slides",
              type: "repeater",
              fields: [
                { name: "caption", type: "text" },
                { name: "rank", type: "number" },
              ],
            },
          ],
        } as Parameters<CollectionService["createCollection"]>[0],
        {}
      );
      const created = await t.nextly.create({
        collection: "bshows",
        locale: "en",
        data: { title: "Show", slides: [{ caption: "Hello", rank: 1 }] },
      });
      const id = (created.item as { id: string }).id;
      const [row] = (
        (await t.nextly.findByID({
          collection: "bshows",
          id,
          locale: "en",
        })) as {
          slides: { id: string }[];
        }
      ).slides;

      // As an earlier release left it: the repeater whole on the main row, no overlay column.
      const run = (statement: string) => t!.adapter.executeQuery(statement);
      await run(
        `ALTER TABLE ${q(`${TABLE}_locales`)} DROP COLUMN ${q("slides")}`
      );
      await run(
        `UPDATE ${q(TABLE)} SET ${q("slides")} = '${JSON.stringify([{ id: row!.id, caption: "Hello", rank: 1 }])}' WHERE ${q("id")} = '${id}'`
      );

      const logger = createLogger({ quiet: true });
      await ensureLocalizedCompanions(
        defineConfig({ localization: LOCALIZATION, collections: [] }) as never,
        t.adapter as never,
        { logger, options: {} } as unknown as CommandContext,
        "afterApply",
        { supervised: true }
      );

      const [english] = (await run(
        `SELECT ${q("slides")} AS slides FROM ${q(`${TABLE}_locales`)} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = 'en'`
      )) as { slides: unknown }[];
      expect(JSON.stringify(parsedValue(english?.slides))).toContain("Hello");
    }, 120_000);

    // A Builder collection `bnotes` whose only translated field, `subtitle`, sits inside a group
    // with no name, as an earlier release left it: the value "Kept" on the main row.
    const NOTES = "dc_bnotes";
    const run = (statement: string) => t!.adapter.executeQuery(statement);
    const title = { name: "title", type: "text", localized: false };
    const notesFields = [
      title,
      { type: "group", fields: [{ name: "subtitle", type: "text" }] },
    ];
    const legacyNotes = async (): Promise<string> => {
      t = await createTestNextly({
        dialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      await t.getService("collectionService").createCollection(
        {
          name: "bnotes",
          label: "Note",
          localized: true,
          fields: [title],
        } as Parameters<CollectionService["createCollection"]>[0],
        {}
      );
      // The Builder's change to the collection's fields, which is how a site comes to hold a
      // group with no name: its create refuses one.
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "bnotes" },
        { fields: notesFields, confirmed: true, schemaVersion: 1 }
      );
      const created = await t.nextly.create({
        collection: "bnotes",
        locale: "en",
        data: { title: "Note", subtitle: "Kept" },
      });
      const id = (created.item as { id: string }).id;
      const [onMain] = await t.adapter.executeQuery<{ n: number }>(
        dialect === "sqlite"
          ? `SELECT COUNT(*) AS n FROM pragma_table_info('${NOTES}') WHERE name = 'subtitle'`
          : `SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = '${NOTES}' AND column_name = 'subtitle'`
      );
      if (Number(onMain?.n) === 0) {
        await run(`ALTER TABLE ${q(NOTES)} ADD COLUMN ${q("subtitle")} text`);
      }
      await run(
        `UPDATE ${q(NOTES)} SET ${q("subtitle")} = 'Kept' WHERE ${q("id")} = '${id}'`
      );
      return id;
    };
    // `nextly migrate` runs it supervised; a start runs it unattended.
    const migratePass = (supervised = true) =>
      ensureLocalizedCompanions(
        defineConfig({ localization: LOCALIZATION, collections: [] }) as never,
        t!.adapter as never,
        {
          logger: createLogger({ quiet: true }),
          options: {},
        } as unknown as CommandContext,
        "afterApply",
        { supervised }
      );
    const englishRow = async (id: string) =>
      (
        (await run(
          `SELECT ${q("subtitle")} AS subtitle FROM ${q(`${NOTES}_locales`)} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = 'en'`
        )) as { subtitle: unknown }[]
      )[0]?.subtitle;
    const read = async (id: string, locale: string) =>
      (
        (await t!.nextly.findByID({
          collection: "bnotes",
          id,
          locale,
        })) as { subtitle?: unknown }
      ).subtitle;

    // An earlier release saw no translated field in such a collection, so it made no translations
    // table at all. The pass makes the table, seeded with the default language's text from main.
    it("makes the missing translations table of one whose only translated field is inside a group with no name, seeded from the main row", async () => {
      const id = await legacyNotes();
      await run(`DROP TABLE ${q(`${NOTES}_locales`)}`);

      await migratePass();

      expect(await englishRow(id)).toBe("Kept");
      // Each language now keeps its own value.
      await t!.nextly.update({
        collection: "bnotes",
        id,
        locale: "es",
        data: { subtitle: "Conservado", _overwrite: true },
      });
      expect(await read(id, "en")).toBe("Kept");
      expect(await read(id, "es")).toBe("Conservado");
    }, 120_000);

    // A run that made that table stopped before its copy: the table stands, the record says
    // `enabling`, and no default-language row was copied. The next pass finishes the copy.
    it("finishes the copy into the translations table an interrupted run made for one whose only translated field is inside a group with no name", async () => {
      const id = await legacyNotes();
      // The table made, its copy not run, and the record left at `enabling`.
      await run(`DELETE FROM ${q(`${NOTES}_locales`)}`);
      const meta = new MetaService(t!.adapter as never, {
        info: () => {},
        warn: () => {},
        error: () => {},
        debug: () => {},
      });
      const store: Parameters<typeof readI18nTransitionState>[0] = {
        getEntry: key => meta.getEntry(key),
        set: (key, v) => meta.set(key, v),
        insertIfAbsent: (key, v) => meta.insertIfAbsent(key, v),
        compareAndSet: (key, expected, next) =>
          meta.compareAndSet(key, expected, next),
        delete: key => meta.delete(key),
      };
      await beginI18nTransition(store, {
        kind: "collection",
        slug: "bnotes",
        sourceLocale: "en",
      });

      await migratePass();

      expect(await englishRow(id)).toBe("Kept");
      await expect(
        readI18nTransitionState(store, "collection", "bnotes")
      ).resolves.toMatchObject({ status: "seeded", sourceLocale: "en" });
    }, 120_000);

    // The table made from the main row while the main column still stands: the default
    // language's value is the translations table's from then on. An edit made before the save
    // that drops the main column survives the move that save runs (`planJoiningMovesForApply`).
    it("keeps an edit to the default language's value through the move that drops the main column the table was made from", async () => {
      const id = await legacyNotes();
      await run(`DROP TABLE ${q(`${NOTES}_locales`)}`);
      await migratePass();
      await t!.nextly.update({
        collection: "bnotes",
        id,
        locale: "en",
        data: { subtitle: "Edited", _overwrite: true },
      });

      const { planJoiningMovesForApply } = await import(
        "../migration/field-joins-translation"
      );
      type Desired = Parameters<typeof planJoiningMovesForApply>[0]["desired"];
      const planned = await planJoiningMovesForApply({
        desired: {
          collections: {
            bnotes: {
              slug: "bnotes",
              tableName: NOTES,
              fields: notesFields as Desired["collections"][string]["fields"],
              localized: true,
              builderOwned: true,
            },
          },
          singles: {},
          components: {},
        },
        operations: [
          { type: "drop_column", tableName: NOTES, columnName: "subtitle" },
        ],
        db: t!.adapter.getDrizzle(),
        dialect,
        defaultLocale: "en",
      });
      for (const statement of planned.statements) await run(statement);

      expect(await englishRow(id)).toBe("Edited");
    }, 120_000);

    // A Builder collection `breq` with a translations table already, whose required field
    // `subtitle` sits inside a group with no name: an earlier release kept it on the main row,
    // NOT NULL, with the value "Kept". The pass adds and seeds its translation column.
    const REQ = "dc_breq";
    const requiredOnMain = async () =>
      (await liveColumnsOf(t!.adapter as never, REQ)).find(
        c => c.name === "subtitle"
      );
    const englishSubtitle = async (id: string) =>
      (
        (await run(
          `SELECT ${q("subtitle")} AS subtitle FROM ${q(`${REQ}_locales`)} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = 'en'`
        )) as { subtitle: unknown }[]
      )[0]?.subtitle;
    const legacyRequired = async (): Promise<string> => {
      t = await createTestNextly({
        dialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      const shared = [
        { name: "title", type: "text", localized: false },
        { name: "subtitle", type: "text", required: true, localized: false },
      ];
      // As an earlier release stored it: `subtitle` shared and required on the main row.
      await t.getService("collectionService").createCollection(
        {
          name: "breq",
          label: "Required",
          localized: true,
          fields: shared,
        } as Parameters<CollectionService["createCollection"]>[0],
        {}
      );
      const created = await t.nextly.create({
        collection: "breq",
        locale: "en",
        data: { title: "One", subtitle: "Kept" },
      });
      // A Builder save makes `title` translated, which makes its translations table; `subtitle`
      // stays shared and required.
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "breq" },
        {
          fields: [{ name: "title", type: "text" }, shared[1]],
          confirmed: true,
          schemaVersion: 1,
        }
      );
      expect(
        (await liveColumnsOf(t.adapter as never, `${REQ}_locales`)).map(
          c => c.name
        )
      ).not.toContain("subtitle");
      expect((await requiredOnMain())?.nullable).toBe(false);
      // The field as the registry holds it: inside a group with no name, so it is translated now.
      await run(
        `UPDATE ${q("dynamic_collections")} SET ${q("fields")} = '${JSON.stringify(
          [
            { name: "title", type: "text", localized: true },
            {
              type: "group",
              fields: [{ name: "subtitle", type: "text", required: true }],
            },
          ]
        )}' WHERE ${q("slug")} = 'breq'`
      );
      return (created.item as { id: string }).id;
    };

    // The main column must stop being required, or every create fails: the value is written to
    // the translations table and the main insert leaves the column out.
    it("leaves a required field inside a group with no name writable when the translations table it joins already stands", async () => {
      const id = await legacyRequired();

      // As a start runs it, unattended, which leaves the main column standing.
      await migratePass(false);

      expect(await englishSubtitle(id)).toBe("Kept");
      // Gone from the main row, or no longer required there: a create that leaves it out is taken.
      const after = await requiredOnMain();
      expect(after === undefined || after.nullable !== false).toBe(true);
    }, 120_000);

    // The copy ran and the main column was released, then marking the copy done failed. The
    // translation column holds the value, which on SQLite is its only copy now, so the failure
    // must not take that column back out: the next pass keeps the value readable.
    it("keeps the copied value of a required field inside a group with no name when marking its copy done fails", async () => {
      const id = await legacyRequired();
      const set = MetaService.prototype.set;
      const failing = vi
        .spyOn(MetaService.prototype, "set")
        .mockImplementation(function (this: MetaService, key, value) {
          if (
            value !== null &&
            typeof value === "object" &&
            (value as { seeded?: unknown }).seeded === true
          ) {
            return Promise.reject(new Error("meta write failed"));
          }
          return set.call(this, key, value);
        });
      try {
        await migratePass(false);
      } catch {
        // The pass reports the failure; what matters is what it leaves behind.
      } finally {
        failing.mockRestore();
      }

      await migratePass(false);

      expect(await englishSubtitle(id)).toBe("Kept");
    }, 120_000);
  }
);
