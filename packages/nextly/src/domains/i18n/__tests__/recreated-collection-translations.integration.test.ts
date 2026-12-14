/**
 * A collection deleted in the Schema Builder and made again under the same slug starts with no
 * translations table, as a collection never made before does: the save that gives it its
 * translated fields creates that table, and its entries hold a value per language.
 *
 * Saves run as a development server runs them, the Builder writing the app's migrations into a
 * folder of the test's own, as the admin's calls make them: the collection made with no fields of
 * its own, then a schema apply of its fields, a text field translated by default.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { clearServices } from "../../../di/register";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { clearCachedSnapshot } from "../../../init/schema-snapshot-cache";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { _resetApplyDesiredSchemaForTests } from "../../schema/pipeline/index";

const SLUG = "rct_pages";

/** A text field as the Builder stores one, its flags written out; translated unless it says not. */
const plain = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  type: "text",
  label: name,
  required: false,
  unique: false,
  index: false,
  ...more,
});
/**
 * Shared and translated text, and a group and a repeater keeping text inside, whose translations
 * table columns a save adds beside the ones it makes the table with.
 */
const FIELDS = [
  plain("summary_a", { localized: false }),
  plain("summary"),
  plain("half_left", { admin: { width: "50%" } }),
  plain("half_right", { admin: { width: "50%" } }),
  {
    ...plain("meta"),
    type: "group",
    fields: [plain("headline"), plain("caption")],
  },
  { ...plain("sections"), type: "repeater", fields: [plain("heading")] },
];

// Every translatable field kept per language, as every installation keeps it.
perLanguageStorageSuite();

describeEachDialect(
  "a collection made again under a deleted collection's slug",
  dialect => {
    let current: TestNextly | undefined;
    let projectRoot: string;

    beforeEach(async () => {
      // The Builder writes the app's migrations; they go to a folder of the test's own.
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-recreated-"));
      vi.spyOn(process, "cwd").mockReturnValue(projectRoot);
      clearCachedSnapshot();
      _resetApplyDesiredSchemaForTests();
      current = await createTestNextly({
        dialect,
        basePath: projectRoot,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await current?.destroy();
      current = undefined;
      clearServices();
      clearCachedSnapshot();
      vi.unstubAllEnvs();
      await rm(projectRoot, { recursive: true, force: true });
    });

    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** One Builder call as a development server runs it; a refusal is thrown with its message. */
    async function builder(
      method: string,
      params: object,
      body: unknown
    ): Promise<void> {
      vi.stubEnv("NODE_ENV", "development");
      let result: unknown;
      try {
        result = await dispatchCollections(
          {} as ServiceContainer,
          method,
          params as never,
          body
        );
      } finally {
        vi.unstubAllEnvs();
        clearRegistryRowCache();
      }
      const answer = result as { success?: boolean; message?: string } | null;
      if (answer?.success === false) {
        throw new Error(`${method}: ${answer.message ?? "refused"}`);
      }
    }

    async function schemaVersion(t: TestNextly): Promise<number> {
      const [row] = await t.adapter.executeQuery<{ v: unknown }>(
        `SELECT ${q("schema_version")} AS v FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${SLUG}'`
      );
      return Number(row?.v ?? 1);
    }

    /** The collection made as the admin makes it: no fields of its own, then an apply of them. */
    async function make(t: TestNextly): Promise<void> {
      await builder(
        "createCollection",
        {},
        {
          name: SLUG,
          labels: { singular: "Page", plural: "Pages" },
          fields: [],
        }
      );
      await builder(
        "applySchemaChanges",
        { collectionName: SLUG },
        {
          fields: FIELDS,
          confirmed: true,
          schemaVersion: await schemaVersion(t),
        }
      );
    }

    /** A page whose summary is written in English and in German, read back in each. */
    async function summariesPerLanguage(
      t: TestNextly
    ): Promise<Record<string, unknown>> {
      const page = await t.nextly.create({
        collection: SLUG,
        data: { title: "Hello", summary: "Hello" },
        locale: "en",
      });
      const id = (page.item as { id: string }).id;
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: { summary: "Hallo", _overwrite: true },
      });
      const read = async (locale: string) =>
        (
          (await t.nextly.findByID({
            collection: SLUG,
            id,
            locale,
            depth: 0,
          })) as Record<string, unknown> | null
        )?.summary;
      return { en: await read("en"), de: await read("de") };
    }

    /** The migration files that make the collection's translations table, oldest first. */
    async function companionCreates(): Promise<string[]> {
      return (await readdir(join(projectRoot, "src/db/migrations")))
        .filter(file => file.endsWith(`_create_localization_${SLUG}.sql`))
        .sort();
    }

    it("creates its translations table when its fields are saved", async () => {
      const t = current as TestNextly;
      await make(t);
      // A Builder save of the collection between, as a person reorders its fields.
      await builder(
        "updateCollection",
        { collectionName: SLUG },
        { fields: [FIELDS[1], FIELDS[0], ...FIELDS.slice(2)] }
      );
      await builder("deleteCollection", { collectionName: SLUG }, undefined);
      expect(await companionCreates()).toHaveLength(1);

      // Planned against the deleted collection's translations table, this save added its group
      // and repeater columns to a table the delete had dropped: "no such table".
      await make(t);

      // Its own migration makes the table, as `nextly migrate` will make it on a deployed site.
      expect(await companionCreates()).toHaveLength(2);
      expect(await summariesPerLanguage(t)).toEqual({
        en: "Hello",
        de: "Hallo",
      });
    }, 120_000);
  }
);
