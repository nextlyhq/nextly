/**
 * The tables a caller says something else uses, left out of a migration that removes their entity.
 *
 * Only a delete in the Schema Builder says so. What `migrate:create` writes, which never does, is
 * held here whole, both ways and on every dialect.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateMigration, type MinimalConfigEntity } from "../generate";

const LINKS = "dc_posts_dc_tags_links";
const TRANSLATIONS = "dc_posts_locales";

const entity = (
  slug: string,
  fields: Record<string, unknown>[],
  localized = false
): MinimalConfigEntity =>
  ({
    slug,
    tableName: `dc_${slug}`,
    fields,
    ...(localized ? { localized } : {}),
    settings: {
      source: "code",
      settings: { fields, ...(localized ? { localized } : {}) },
    },
  }) as unknown as MinimalConfigEntity;

const TAGS = entity("tags", [{ name: "label", type: "text" }]);
/** Translated, and linked to TAGS: it has both kinds of companion. */
const POSTS = entity(
  "posts",
  [
    { name: "body", type: "text", localized: true },
    {
      name: "links",
      type: "relationship",
      options: { target: "tags", relationType: "manyToMany" },
    },
  ],
  true
);

describe.each(["postgresql", "mysql", "sqlite"] as const)(
  "a migration that removes a collection (%s)",
  (dialect: SupportedDialect) => {
    let migrationsDir: string;
    beforeEach(async () => {
      migrationsDir = await mkdtemp(join(tmpdir(), "nextly-kept-tables-"));
    });
    afterEach(() => rm(migrationsDir, { recursive: true, force: true }));

    /** The file that removes POSTS, `keepsTables` given to the generator where it is set. */
    async function removing(
      keepsTables?: ReadonlySet<string>
    ): Promise<string> {
      const run = (
        name: string,
        collections: MinimalConfigEntity[],
        now: string
      ) =>
        generateMigration({
          name,
          dialect,
          migrationsDir,
          collections,
          singles: [],
          components: [],
          nonInteractive: true,
          now: new Date(now),
          ...(collections.length === 1 && keepsTables !== undefined
            ? { keepsTables }
            : {}),
        });
      await run("initial", [TAGS, POSTS], "2026-01-01T00:00:00.000Z");
      await run("remove_posts", [TAGS], "2026-01-02T00:00:00.000Z");
      const files = (await readdir(migrationsDir))
        .filter(name => name.includes("remove_posts"))
        .filter(name => name.endsWith(".sql"));
      expect(files).toHaveLength(1);
      return readFile(join(migrationsDir, files[0] ?? ""), "utf-8");
    }

    it("is written whole where the caller names no table to keep", async () => {
      const file = await removing();
      // The control: it does drop both.
      expect(file).toContain(LINKS);
      expect(file).toContain(TRANSLATIONS);
      expect(file).toMatchSnapshot();
    });

    it.each([
      [LINKS, TRANSLATIONS],
      [TRANSLATIONS, LINKS],
    ])(
      "names %s nowhere where it is kept, and still %s",
      async (kept, other) => {
        const file = await removing(new Set([kept]));
        expect(file).not.toContain(kept);
        expect(file).toContain(other);
      }
    );
  }
);
