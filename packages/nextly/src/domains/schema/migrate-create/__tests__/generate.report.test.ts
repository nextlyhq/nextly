/**
 * What the report of a migration says the file does, held to the statements the file holds: a
 * table or column the file drops is named, whatever wrote the drop, and so is an older unique
 * index.
 *
 * The drops are read from the file's own text here, by a pattern of this test's, not by the judge
 * the report reads them with, so a drop that judge misses is missing from the report and not from
 * what the report is compared with.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSqlSections } from "../../migrate/sql-sections";
import {
  generateMigration,
  type GenerateArgs,
  type GenerateResult,
  type MinimalConfigEntity,
  type MinimalConfigField,
} from "../generate";

const FIRST = new Date("2026-11-12T12:00:00.000Z");
const SECOND = new Date("2026-11-12T12:00:01.000Z");

/** An entity with its declaration, as the snapshot records it, under `source`. */
function entity(
  slug: string,
  tableName: string,
  fields: MinimalConfigField[],
  more: { localized?: boolean; source?: string } = {}
): MinimalConfigEntity {
  const { source, ...settings } = more;
  return {
    slug,
    tableName,
    fields,
    ...settings,
    settings: {
      source: "code",
      settings: {
        slug,
        fields,
        ...settings,
        ...(source === undefined ? {} : { source }),
      } as never,
    },
  };
}

const translatedTitle = { name: "title", type: "text", localized: true };
const manyToTags = {
  name: "labels",
  type: "relationship",
  options: { relationType: "manyToMany", target: "tags" },
};
const TAGS = entity("tags", "dc_tags", [{ name: "rank", type: "number" }]);
const POSTS = (fields: MinimalConfigField[]) =>
  entity("posts", "dc_posts", fields);

let migrationsDir: string;

beforeEach(async () => {
  migrationsDir = await mkdtemp(join(tmpdir(), "nextly-generate-report-"));
});

afterEach(async () => {
  await rm(migrationsDir, { recursive: true, force: true });
});

/** The migration taking a project from `before` to `after`. */
async function change(
  dialect: SupportedDialect,
  before: Partial<GenerateArgs>,
  after: Partial<GenerateArgs>
): Promise<GenerateResult> {
  const base = {
    dialect,
    migrationsDir,
    collections: [],
    singles: [],
    components: [],
    defaultLocale: "en",
    nonInteractive: true,
  };
  await generateMigration({ ...base, name: "first", now: FIRST, ...before });
  const result = await generateMigration({
    ...base,
    name: "second",
    now: SECOND,
    ...after,
  });
  return result!;
}

/** What the report says the main file does, by heading. */
function reported(result: GenerateResult): Record<string, string[]> {
  const main = result.written.find(file => file.path === result.sqlPath);
  return Object.fromEntries(
    (main?.captures ?? []).map(({ heading, lines }) => [heading, lines])
  );
}

/** Every table the file's UP drops for good, and every column, as its statements spell them. */
function dropsIn(result: GenerateResult): string[] {
  const { upSql } = parseSqlSections(result.sqlContent);
  const tables = [
    ...upSql.matchAll(/DROP TABLE (?:IF EXISTS )?["`]([^"`]+)["`]/g),
  ].map(([, table]) => table);
  // SQLite rebuilds a table by dropping it and giving its copy the name: the table stands after.
  const rebuilt = new Set(
    [...upSql.matchAll(/RENAME TO ["`]([^"`]+)["`]/g)].map(([, table]) => table)
  );
  const columns = [
    ...upSql.matchAll(
      /ALTER TABLE ["`]([^"`]+)["`] DROP COLUMN (?:IF EXISTS )?["`]([^"`]+)["`]/g
    ),
  ].map(([, table, column]) => `${table}.${column}`);
  return [
    ...tables
      .filter(table => !rebuilt.has(table))
      .map(table => `- drop_table ${table}`),
    ...columns.map(column => `- drop_column ${column}`),
  ].sort();
}

describe.each(["postgresql", "mysql", "sqlite"] as const)(
  "what the report names of what a migration drops (%s)",
  dialect => {
    it("is every table and column the file drops, each under the entity it belonged to", async () => {
      const result = await change(
        dialect,
        {
          collections: [
            POSTS([
              { name: "rank", type: "number" },
              { name: "views", type: "number" },
            ]),
            TAGS,
            entity("events", "dc_events", [translatedTitle, manyToTags], {
              localized: true,
            }),
            // A plugin's, which no consent naming another table reaches; its tables are its own all
            // the same.
            entity("orders", "dc_orders", [translatedTitle, manyToTags], {
              localized: true,
              source: "plugin:shop",
            }),
          ],
          singles: [
            entity("home", "single_home", [translatedTitle, manyToTags], {
              localized: true,
            }),
          ],
          components: [
            entity("seo", "comp_seo", [translatedTitle], { localized: true }),
          ],
        },
        {
          collections: [POSTS([{ name: "rank", type: "number" }]), TAGS],
        }
      );

      const groups = reported(result);
      const drops = (heading: string) =>
        (groups[heading] ?? []).filter(line => line.startsWith("- ")).sort();
      expect(drops("posts (collection)")).toEqual([
        "- drop_column dc_posts.views",
      ]);
      expect(drops("events (collection)")).toEqual([
        "- drop_table dc_events",
        "- drop_table dc_events_dc_tags_labels",
        "- drop_table dc_events_locales",
      ]);
      expect(drops("orders (collection)")).toEqual([
        "- drop_table dc_orders",
        "- drop_table dc_orders_dc_tags_labels",
        "- drop_table dc_orders_locales",
      ]);
      expect(drops("home (single)")).toEqual([
        "- drop_table dc_tags_single_home_labels",
        "- drop_table single_home",
        "- drop_table single_home_locales",
      ]);
      expect(drops("seo (field group)")).toEqual([
        "- drop_table comp_seo",
        "- drop_table comp_seo_locales",
      ]);
      expect(groups).not.toHaveProperty("other tables");
      // And the same ones are what the file holds, none more and none fewer.
      expect(
        Object.values(groups)
          .flat()
          .filter(line => line.startsWith("- "))
          .sort()
      ).toEqual(dropsIn(result));
    });

    // Statements a caller hands in are described by no table change and no plan of the run's.
    it("is a table dropped by statements no plan describes", async () => {
      const result = await change(
        dialect,
        { collections: [TAGS] },
        {
          collections: [TAGS],
          appendedStatements: {
            up: {
              first: [
                dialect === "mysql"
                  ? "DROP TABLE `old_links`"
                  : 'DROP TABLE "old_links"',
              ],
              last: [],
            },
            down: { first: [], last: [] },
          },
          valuesMovedIn: ["dc_tags"],
        }
      );

      expect(dropsIn(result)).toEqual(["- drop_table old_links"]);
      expect(reported(result)["other tables"]).toEqual([
        "- drop_table old_links",
      ]);
    });

    it("is an older unique index the file drops beside Nextly's own", async () => {
      const result = await change(
        dialect,
        {
          collections: [
            POSTS([{ name: "rank", type: "number", unique: true }]),
          ],
        },
        {
          collections: [POSTS([{ name: "rank", type: "number" }])],
          liveUniqueIndexes: async () =>
            new Map([["rank", ["posts_rank_key"]]]),
        }
      );

      expect(result.sqlContent).toContain("posts_rank_key");
      expect(reported(result)["posts (collection)"]).toContain(
        "- drop_index posts_rank_key on dc_posts"
      );
    });
  }
);
