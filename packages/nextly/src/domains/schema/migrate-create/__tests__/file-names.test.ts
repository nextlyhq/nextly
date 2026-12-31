/**
 * Every file the migration commands write is named in one style: the UTC
 * time, `YYYYMMDD_HHMMSS_mmm`, then the name in lower case with words joined
 * by single underscores, whatever the typed name or the entity's slug looks
 * like. A companion file named from a hyphenated slug used to keep the hyphen
 * (`create_localization_site-settings.sql`) beside a migration named in
 * underscores.
 *
 * The expected names are written out rather than built by the function that
 * builds them, so a writer that drifts from the style cannot agree with
 * itself. The clock is past 19:00 UTC on purpose: a writer naming the file in
 * a zone ahead of UTC would name it for the next day.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CompanionMigrationSpec } from "../../../i18n/migration/types";
import { writeLocalizationMigrationFile } from "../../../i18n/migration/write-migration-file";
import { migrationBaseName } from "../format-file";
import { generateMigration, type MinimalConfigEntity } from "../generate";
import {
  buildBlankPluginMigration,
  buildPluginMigration,
} from "../generate-plugin";

const NOW = new Date("2026-07-09T21:04:05.006Z");
const STAMP = "20260709_210405_006";

/** One style: the stamp, then lower-case words joined by single underscores. */
const ONE_STYLE = /^\d{8}_\d{6}_\d{3}_[a-z0-9]+(?:_[a-z0-9]+)*$/;

let migrationsDir: string;

beforeEach(async () => {
  migrationsDir = await mkdtemp(join(tmpdir(), "nextly-file-names-"));
});

afterEach(async () => {
  await rm(migrationsDir, { recursive: true, force: true });
});

/** Every file under the migrations folder, by its path there, with `/` between folders. */
async function filesOnDisk(): Promise<string[]> {
  const entries = await readdir(migrationsDir, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(entry => entry.isFile())
    .map(entry =>
      join(entry.parentPath, entry.name)
        .slice(migrationsDir.length + 1)
        .replaceAll("\\", "/")
    )
    .sort();
}

/** A file's name without its folder or its extension. */
const baseOf = (path: string): string =>
  (path.split("/").pop() ?? path).replace(/\.(sql|snapshot\.json)$/, "");

const localized = (slug: string): MinimalConfigEntity => ({
  slug,
  tableName: `dc_${slug.replace(/-/g, "_")}`,
  localized: true,
  fields: [
    { name: "body", type: "longText", localized: true },
    { name: "price", type: "number" },
  ],
});

describe("slugs with hyphens, underscores and capitals", () => {
  it("one name: the UTC time, then lower-case words joined by underscores", () => {
    expect(migrationBaseName(NOW, "Add Site-Settings")).toBe(
      `${STAMP}_add_site_settings`
    );
    expect(migrationBaseName(NOW, "page_blocks")).toBe(`${STAMP}_page_blocks`);
    expect(migrationBaseName(NOW, "AddExcerpt")).toBe(`${STAMP}_addexcerpt`);
    expect(migrationBaseName(NOW, "--Seed  the__Data--")).toBe(
      `${STAMP}_seed_the_data`
    );
  });

  it("every file one migrate:create run writes, companion files included", async () => {
    const result = await generateMigration({
      name: "Add Site-Settings",
      dialect: "sqlite",
      migrationsDir,
      defaultLocale: "en",
      collections: [localized("site-settings"), localized("page_blocks")],
      singles: [],
      components: [],
      nonInteractive: true,
      now: NOW,
    });
    expect(result).not.toBeNull();

    const written = await filesOnDisk();
    // Each companion is stamped a millisecond after the file before it, in
    // the order the run writes them.
    expect(written).toEqual([
      "20260709_210405_006_add_site_settings.sql",
      "20260709_210405_007_create_localization_site_settings.sql",
      "20260709_210405_008_create_localization_page_blocks.sql",
      "meta/20260709_210405_006_add_site_settings.snapshot.json",
    ]);
    for (const path of written) expect(baseOf(path)).toMatch(ONE_STYLE);
  });

  it("the localization writer's file, for a hyphenated slug", () => {
    const spec: CompanionMigrationSpec = {
      dialect: "sqlite",
      collection: "site-settings",
      kind: "collection",
      mainTable: "dc_site_settings",
      companionTable: "dc_site_settings_locales",
      defaultLocale: "en",
      parentIdType: "TEXT",
      columns: [{ name: "tagline", kind: "text" }],
    };
    const path = writeLocalizationMigrationFile(migrationsDir, spec, {
      direction: "enable",
      now: NOW,
    });
    expect(path.slice(migrationsDir.length + 1)).toBe(
      `${STAMP}_enable_localization_site_settings.sql`
    );
  });

  it("a plugin's modules, generated and blank", () => {
    const noTables = { postgresql: [], mysql: [], sqlite: [] };
    const generated = buildPluginMigration({
      pluginName: "fixture",
      schemaVersion: 1,
      name: "Create SEO-Tables",
      now: NOW,
      existing: [],
      tablesByDialect: {
        postgresql: [
          {
            name: "fixture_items",
            columns: [
              {
                name: "id",
                type: "varchar(36)",
                nullable: false,
                primaryKey: true,
              },
            ],
          },
        ],
        mysql: [
          {
            name: "fixture_items",
            columns: [
              {
                name: "id",
                type: "varchar(36)",
                nullable: false,
                primaryKey: true,
              },
            ],
          },
        ],
        sqlite: [
          {
            name: "fixture_items",
            columns: [
              { name: "id", type: "text", nullable: false, primaryKey: true },
            ],
          },
        ],
      },
    });
    expect(generated?.module.name).toBe(`${STAMP}_create_seo_tables`);

    const blank = buildBlankPluginMigration({
      pluginName: "fixture",
      schemaVersion: 1,
      name: "Backfill Meta_Titles",
      now: NOW,
      existing: [],
      tablesByDialect: noTables,
    });
    expect(blank.name).toBe(`${STAMP}_backfill_meta_titles`);
  });
});
