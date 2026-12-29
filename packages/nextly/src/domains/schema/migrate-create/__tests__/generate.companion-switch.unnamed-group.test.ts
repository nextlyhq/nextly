/**
 * A translated relationship inside a group with no name whose storage shape changes has its
 * translations column converted by the migration `migrate:create` writes, as a top-level
 * translated relationship's is. The group is layout only: the fields it holds are stored on the
 * row, and the relationship's values live on the translations table. The planner that reads the
 * change from the previous snapshot's record of the fields reads the top-level fields alone, so
 * the child is paired with nothing and the file carries no conversion — the stored scalar keeps
 * its one id while the new definition reads a list of them.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { settingsOf } from "../entity-settings";
import { generateMigration, type MinimalConfigEntity } from "../generate";

const NOW = new Date("2026-07-09T12:00:00.000Z");

/** A translated collection whose relationship inside the group with no name holds `hasMany`. */
const docs = (hasMany: boolean): MinimalConfigEntity => {
  const fields = [
    { name: "headline", type: "text", localized: true },
    {
      type: "group",
      fields: [
        {
          name: "author",
          type: "relationship",
          relationTo: "authors",
          localized: true,
          hasMany,
        },
      ],
    },
  ] as unknown as MinimalConfigEntity["fields"];
  return {
    slug: "docs",
    tableName: "dc_docs",
    localized: true,
    fields,
    // The settings the snapshot records, which the next run reads the old shape from.
    settings: {
      source: "code",
      settings: settingsOf({ slug: "docs", localized: true, fields }, "code"),
    },
  };
};

describe("a translated relationship inside a group with no name switching shape", () => {
  let migrationsDir: string;

  beforeEach(async () => {
    migrationsDir = await mkdtemp(join(tmpdir(), "nextly-switch-unnamed-"));
  });

  it("writes the child's conversion on the translations table", async () => {
    await generateMigration({
      name: "create_docs",
      dialect: "sqlite",
      migrationsDir,
      defaultLocale: "en",
      collections: [docs(false)],
      singles: [],
      components: [],
      nonInteractive: true,
      now: NOW,
    });

    const result = await generateMigration({
      name: "authors_become_many",
      dialect: "sqlite",
      migrationsDir,
      defaultLocale: "en",
      collections: [docs(true)],
      singles: [],
      components: [],
      nonInteractive: true,
      now: new Date("2026-07-10T12:00:00.000Z"),
    });

    // The conversion is carried in the migration itself: the column is the translations table's,
    // which the main tables' diff does not reach. `headline` took no change.
    const sql = result?.sqlContent ?? "";
    expect(sql).toMatch(/UPDATE "dc_docs_locales" SET "author"/);
    expect(sql).not.toMatch(/"headline"/);
  });
});
