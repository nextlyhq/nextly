/**
 * A Schema Builder save of a collection on per-language storage, the layout every installation
 * runs, where a site with languages keeps each translatable field in the collection's
 * translations table: each save writes its migration and its snapshot into the migrations folder,
 * the commands that read the project find nothing left to do, and the folder builds the same
 * collection, its translations table included, on another database. Through a create, a field
 * added, a field renamed, and a delete.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import { BuilderProject } from "./helpers/builder-project";

vi.mock("../../../../cli/utils/config-loader", async original => ({
  ...(await original<typeof import("../../../../cli/utils/config-loader")>()),
  loadConfig: async () => {
    const { builderProjectConfig } = await import("./helpers/builder-project");
    const config = builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

perLanguageStorageSuite();

const text = (name: string) => ({ name, type: "text", label: name });
/** The collection's main table, and the translations table its text fields live in. */
const TABLE = "dc_thing";
const TRANSLATIONS = "dc_thing_locales";

describe.each(getConfiguredTestDialects())(
  "a Builder save of a collection on per-language storage (%s)",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect, true);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    /** The snapshots the migrations folder holds, by name. */
    const snapshots = () => {
      const meta = join(project.root, "database", "history", "meta");
      return existsSync(meta)
        ? readdirSync(meta).filter(name => name.endsWith(".snapshot.json"))
        : [];
    };

    /** The migration files, none before the first save makes the folder. */
    const filesNow = () =>
      existsSync(join(project.root, "database", "history"))
        ? project.migrationFiles()
        : [];

    /**
     * What a save must leave, given the migrations `before` it: one more migration of the
     * collection's own, with its snapshot beside it, and the file of its translations table where
     * the save changes that table too (named `_localization_`); `migrate:check` passing;
     * `migrate:create` writing nothing; and `nextly migrate` over the development database, which
     * the save changed, finding nothing to apply.
     */
    async function savedWhole(before: readonly string[]): Promise<void> {
      const files = project.migrationFiles();
      const written = files.filter(name => !before.includes(name));
      const own = written.filter(name => !name.includes("_localization_"));
      expect(own, written.join(", ")).toHaveLength(1);
      expect(snapshots()).toContain(
        own[0]!.replace(/\.sql$/, ".snapshot.json")
      );

      const checked = await project.check();
      expect(checked.code, checked.said).toBe(0);

      const created = await project.migrateCreate("after");
      expect(created.code, created.said).toBe(0);
      expect(project.migrationFiles(), created.said).toEqual(files);

      const migrated = await project.migrate(project.developmentDatabase());
      expect(migrated.code, migrated.said).toBe(0);
      expect(project.migrationFiles()).toEqual(files);
    }

    it("writes a migration with its snapshot for each save, and leaves nothing for the commands", async () => {
      let before = filesNow();
      await project.create("collection", {
        label: "Thing",
        fields: [text("headline")],
      });
      expect(await project.tableExists(TRANSLATIONS)).toBe(true);
      await savedWhole(before);

      before = project.migrationFiles();
      await project.saveFields("collection", [
        text("headline"),
        text("teaser"),
      ]);
      await savedWhole(before);

      before = project.migrationFiles();
      await project.saveFields(
        "collection",
        [text("title_line"), text("teaser")],
        {
          renameResolutions: [
            {
              // The column a translatable field keeps on this layout.
              tableName: TRANSLATIONS,
              fromColumn: "headline",
              toColumn: "title_line",
              choice: "rename",
            },
          ],
        }
      );
      await savedWhole(before);
    }, 300_000);

    it("builds the same collection, its translations table included, on another database", async () => {
      await project.create("collection", {
        label: "Thing",
        fields: [text("headline")],
      });
      await project.saveFields("collection", [
        text("headline"),
        text("teaser"),
      ]);

      const url = await project.database();
      const ran = await project.migrate(url);
      expect(ran.code, ran.said).toBe(0);
      expect(await project.tableExists(TABLE, url)).toBe(true);
      expect(await project.tableExists(TRANSLATIONS, url)).toBe(true);
      expect(await project.row("collection", url)).toEqual(
        await project.row("collection")
      );
    }, 300_000);

    it("deletes the collection through its own applied drop file, its translations table with it", async () => {
      await project.create("collection", {
        label: "Thing",
        fields: [text("headline")],
      });
      const before = project.migrationFiles();
      await project.deleteCollections(["thing"]);

      expect(await project.tableExists(TABLE)).toBe(false);
      expect(await project.tableExists(TRANSLATIONS)).toBe(false);
      expect(project.listed("collection")).not.toContain("thing");
      await savedWhole(before);

      // The folder, deployed whole to a database that never held it, leaves nothing of it.
      const url = await project.database();
      const ran = await project.migrate(url);
      expect(ran.code, ran.said).toBe(0);
      expect(await project.tableExists(TABLE, url)).toBe(false);
      expect(await project.tableExists(TRANSLATIONS, url)).toBe(false);
    }, 300_000);
  }
);
