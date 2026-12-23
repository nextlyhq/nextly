/**
 * The Builder's Unique switch on the title of a TRANSLATED collection that has never stored its
 * title, on per-language storage as every installation runs it.
 *
 * Such a title is sent as the default row with `localized: false`, which keeps it where it is: a
 * shared column on the collection's own table. What separates a correct save from a plausibly
 * broken one is where the titles are afterwards: a save that read the newly declared `title` as a
 * translatable field would move its values into the per-language table, or drop them, and the
 * titles would no longer be read from the main table in every language. So each step reads the
 * titles back from the main table and in both languages.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";

perLanguageStorageSuite();

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const SLUG = "btul_posts";
const TABLE = "dc_btul_posts";

/** A field as the Builder's save converts it (`convertToFieldDefinition`). */
const asSent = (
  name: string,
  extra: { required?: boolean; unique?: boolean; localized?: boolean } = {}
) => ({
  name,
  label: name,
  type: "text",
  required: extra.required ?? false,
  unique: extra.unique ?? false,
  index: false,
  ...(extra.localized === undefined ? {} : { localized: extra.localized }),
});
/** The built-in title row as the Builder sends one never stored: shared, with the Unique set. */
const title = (unique: boolean) =>
  asSent("title", { required: true, unique, localized: false });
const BODY = asSent("body");

for (const dialect of getConfiguredTestDialects()) {
  describe(`the Builder's title Unique on a translated collection (${dialect})`, () => {
    let t: TestNextly;
    let basePath: string;

    beforeEach(async () => {
      basePath = await mkdtemp(join(tmpdir(), "nextly-title-unique-lang-"));
      // The Builder's save runs its change in development only.
      vi.stubEnv("NODE_ENV", "development");
      t = await createTestNextly({
        dialect: dialect as TestDialect,
        basePath,
        db: DB,
        localization: LOCALIZATION,
      });
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: SLUG,
          label: "Post",
          localized: true,
          fields: [{ name: "body", type: "text" }],
        }
      );
    });

    afterEach(async () => {
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(basePath, { recursive: true, force: true });
    });

    const exec = <T>(statement: string) =>
      (
        t.adapter as unknown as {
          executeQuery<R>(sql: string): Promise<R[]>;
        }
      ).executeQuery<T>(statement);

    async function save(fields: unknown[]): Promise<void> {
      const [row] = await exec<{ version: number | string | null }>(
        `SELECT schema_version AS version FROM dynamic_collections WHERE slug = '${SLUG}'`
      );
      await dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: SLUG },
        { fields, confirmed: true, schemaVersion: Number(row?.version ?? 1) }
      );
      clearRegistryRowCache();
    }

    const create = (postTitle: string, body: string) =>
      t.nextly.create({
        collection: SLUG,
        data: { title: postTitle, body },
      } as never);

    /** The titles as the main table holds them, and as each language reads them. */
    async function titles() {
      const stored = (
        await exec<{ title: string | null }>(`SELECT title FROM ${TABLE}`)
      )
        .map(row => row.title)
        .sort();
      const read = async (locale: string) =>
        (
          await t.nextly.find({
            collection: SLUG,
            locale,
            status: "all",
            limit: 10,
          } as never)
        ).items
          .map(item => (item as { title?: unknown }).title)
          .sort();
      return { stored, en: await read("en"), es: await read("es") };
    }

    it("keeps every title on the main table, read alike in each language, as Unique goes on and off", async () => {
      await create("One", "a");
      await create("Two", "b");
      const expected = {
        stored: ["One", "Two"],
        en: ["One", "Two"],
        es: ["One", "Two"],
      };
      // The control: before any save the titles are where the assertions look.
      expect(await titles()).toEqual(expected);

      await save([title(true), BODY]);
      expect(await titles()).toEqual(expected);
      // Unique now: an entry repeating a title is refused.
      // Refused as a repeat, not for any other reason.
      await expect(create("One", "c")).rejects.toMatchObject({
        code: "DUPLICATE",
      });

      await save([title(false), BODY]);
      expect(await titles()).toEqual(expected);
      await expect(create("One", "c")).resolves.toBeDefined();
    }, 120_000);
  });
}
