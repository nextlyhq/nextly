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

    // An earlier release saw no translated field in a collection whose only one sits inside a
    // group with no name, so it made no translations table at all, and kept the value on the main
    // row. The pass makes the table, seeded with the default language's text from the main row.
    it("makes the missing translations table of one whose only translated field is inside a group with no name, seeded from the main row", async () => {
      const NOTES = "dc_bnotes";
      t = await createTestNextly({
        dialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      const title = { name: "title", type: "text", localized: false };
      await t.getService("collectionService").createCollection(
        {
          name: "bnotes",
          label: "Note",
          localized: true,
          fields: [title],
        } as Parameters<CollectionService["createCollection"]>[0],
        {}
      );
      // The Builder's create refuses a group with no name; its change to the collection's fields
      // takes one in, which is how a site comes to hold one.
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "bnotes" },
        {
          fields: [
            title,
            { type: "group", fields: [{ name: "subtitle", type: "text" }] },
          ],
          confirmed: true,
          schemaVersion: 1,
        }
      );
      const created = await t.nextly.create({
        collection: "bnotes",
        locale: "en",
        data: { title: "Note", subtitle: "Kept" },
      });
      const id = (created.item as { id: string }).id;

      // As an earlier release left it: no translations table, the value on the main row.
      const run = (statement: string) => t!.adapter.executeQuery(statement);
      await run(`DROP TABLE ${q(`${NOTES}_locales`)}`);
      const [mainBefore] = await t.adapter.executeQuery<{ n: number }>(
        dialect === "sqlite"
          ? `SELECT COUNT(*) AS n FROM pragma_table_info('${NOTES}') WHERE name = 'subtitle'`
          : `SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = '${NOTES}' AND column_name = 'subtitle'`
      );
      if (Number(mainBefore?.n) === 0) {
        await run(`ALTER TABLE ${q(NOTES)} ADD COLUMN ${q("subtitle")} text`);
      }
      await run(
        `UPDATE ${q(NOTES)} SET ${q("subtitle")} = 'Kept' WHERE ${q("id")} = '${id}'`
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
        `SELECT ${q("subtitle")} AS subtitle FROM ${q(`${NOTES}_locales`)} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = 'en'`
      )) as { subtitle: unknown }[];
      expect(english?.subtitle).toBe("Kept");
      // Each language now keeps its own value.
      await t.nextly.update({
        collection: "bnotes",
        id,
        locale: "es",
        data: { subtitle: "Conservado", _overwrite: true },
      });
      const read = async (locale: string) =>
        (
          (await t!.nextly.findByID({
            collection: "bnotes",
            id,
            locale,
          })) as { subtitle?: unknown }
        ).subtitle;
      expect(await read("en")).toBe("Kept");
      expect(await read("es")).toBe("Conservado");
    }, 120_000);

    // A run that made that table stopped before its copy: the table stands, the record says
    // `enabling`, and no default-language row was copied. The next pass finishes the copy.
    it("finishes the copy into the translations table an interrupted run made for one whose only translated field is inside a group with no name", async () => {
      const NOTES = "dc_bnotes";
      t = await createTestNextly({
        dialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      const title = { name: "title", type: "text", localized: false };
      await t.getService("collectionService").createCollection(
        {
          name: "bnotes",
          label: "Note",
          localized: true,
          fields: [title],
        } as Parameters<CollectionService["createCollection"]>[0],
        {}
      );
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "bnotes" },
        {
          fields: [
            title,
            { type: "group", fields: [{ name: "subtitle", type: "text" }] },
          ],
          confirmed: true,
          schemaVersion: 1,
        }
      );
      const created = await t.nextly.create({
        collection: "bnotes",
        locale: "en",
        data: { title: "Note", subtitle: "Kept" },
      });
      const id = (created.item as { id: string }).id;

      const run = (statement: string) => t!.adapter.executeQuery(statement);
      const [mainBefore] = await t.adapter.executeQuery<{ n: number }>(
        dialect === "sqlite"
          ? `SELECT COUNT(*) AS n FROM pragma_table_info('${NOTES}') WHERE name = 'subtitle'`
          : `SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = '${NOTES}' AND column_name = 'subtitle'`
      );
      if (Number(mainBefore?.n) === 0) {
        await run(`ALTER TABLE ${q(NOTES)} ADD COLUMN ${q("subtitle")} text`);
      }
      await run(
        `UPDATE ${q(NOTES)} SET ${q("subtitle")} = 'Kept' WHERE ${q("id")} = '${id}'`
      );
      // The table made, its copy not run, and the record left at `enabling`.
      await run(`DELETE FROM ${q(`${NOTES}_locales`)}`);
      const meta = new MetaService(t.adapter as never, {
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

      await ensureLocalizedCompanions(
        defineConfig({ localization: LOCALIZATION, collections: [] }) as never,
        t.adapter as never,
        {
          logger: createLogger({ quiet: true }),
          options: {},
        } as unknown as CommandContext,
        "afterApply",
        { supervised: true }
      );

      const [english] = (await run(
        `SELECT ${q("subtitle")} AS subtitle FROM ${q(`${NOTES}_locales`)} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = 'en'`
      )) as { subtitle: unknown }[];
      expect(english?.subtitle).toBe("Kept");
      await expect(
        readI18nTransitionState(store, "collection", "bnotes")
      ).resolves.toMatchObject({ status: "seeded", sourceLocale: "en" });
    }, 120_000);
  }
);
