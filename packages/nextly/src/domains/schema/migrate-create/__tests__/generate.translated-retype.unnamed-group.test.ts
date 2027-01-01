/**
 * A translated field inside a group with no name whose type changes has its translations column's
 * change written as the `retypes` companion file, as a top-level translated field's is. The group
 * is layout only: the fields it holds are stored on the row. The plausible broken planner reads
 * the settings' top-level fields alone, so the child is paired with nothing and the file is not
 * written at all — the column keeps the old type on every database but the one the config asked
 * for.
 */
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { settingsOf } from "../entity-settings";
import { generateMigration, type MinimalConfigEntity } from "../generate";

const NOW = new Date("2026-07-09T12:00:00.000Z");

/** A translated collection whose child inside the group with no name takes `type`. */
const docs = (type: string): MinimalConfigEntity => {
  const fields = [
    { name: "headline", type: "text", localized: true },
    { type: "group", fields: [{ name: "subtitle", type, localized: true }] },
  ] as unknown as MinimalConfigEntity["fields"];
  return {
    slug: "docs",
    tableName: "dc_docs",
    localized: true,
    fields,
    // The settings the snapshot records, which the next run reads the column's old type from.
    settings: {
      source: "code",
      settings: settingsOf({ slug: "docs", localized: true, fields }, "code"),
    },
  };
};

describe("a translated field inside a group with no name retyped", () => {
  let migrationsDir: string;

  beforeEach(async () => {
    migrationsDir = await mkdtemp(join(tmpdir(), "nextly-retype-unnamed-"));
  });

  it("writes the child's retypes companion file", async () => {
    await generateMigration({
      name: "create_docs",
      dialect: "sqlite",
      migrationsDir,
      defaultLocale: "en",
      collections: [docs("text")],
      singles: [],
      components: [],
      nonInteractive: true,
      now: NOW,
    });

    const result = await generateMigration({
      name: "count_subtitles",
      dialect: "sqlite",
      migrationsDir,
      defaultLocale: "en",
      collections: [docs("number")],
      singles: [],
      components: [],
      nonInteractive: true,
      now: new Date("2026-07-10T12:00:00.000Z"),
    });

    const retypes = (result?.companionFiles ?? [])
      .map(f => f.path)
      .filter(path => path.endsWith("_retypes_localization_docs.sql"));
    expect(retypes).toHaveLength(1);
    // The file names the child's column, and the child's alone: `headline` took no change.
    expect(readFileSync(retypes[0], "utf-8")).toMatch(/"subtitle"/);
    expect(readFileSync(retypes[0], "utf-8")).not.toMatch(/"headline"/);
  });
});
