/**
 * The Schema Builder on a visual project made from the blog template. Its migrations folder holds
 * the template's hand-written migration and, beside it, an older-format snapshot that lists the
 * template's entities with no tables and no migration hash. A Builder save reads the newest
 * snapshot more than once, and on such a project that is the template's: read as a snapshot of
 * the current format, it is refused or has no tables, so a first save failed before its change
 * reached the database. A new collection, field group or Single failed as the save ran its file;
 * an edit of a template collection failed in its preview, with an internal error.
 *
 * Each case saves through the dispatcher, as the Builder's requests reach it, on every configured
 * dialect. A create writes a migration that holds its own table alone, with none of the
 * template's tables made again or removed. A change to a template collection is refused, naming
 * the template: its migration makes the table with more than Nextly declares for it (a status
 * column on every collection, its own defaults, fewer indexes), so no history describes the table
 * as it stands, and nothing is written.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import { BuilderProject, type Kind } from "./helpers/builder-project";

vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => {
    const config = (
      await import("./helpers/builder-project")
    ).builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

/** Every table the blog template's migration makes for its own entities. */
const TEMPLATE_TABLES = [
  "dc_posts",
  "dc_categories",
  "dc_tags",
  "dc_authors",
  "single_site_settings",
  "single_navigation",
  "single_homepage",
];

/** A statement that names `table`, quoted as any dialect quotes it or bare. */
const names = (sql: string, table: string) =>
  new RegExp(`[\`"\\s(.]${table}[\`"\\s(;_]`).test(sql);

const FIELDS = [{ name: "note", type: "text", label: "Note" }];

/** Each kind's create as the new-entity dialog sends it. */
const CREATED: Record<Kind, Record<string, unknown>> = {
  collection: {
    labels: { singular: "Thing", plural: "Things" },
    fields: FIELDS,
  },
  single: { label: "Thing", fields: FIELDS },
  fieldGroup: { label: "Thing", fields: FIELDS },
};

describe.each(getConfiguredTestDialects())(
  "a visual blog project's first Schema Builder save, on %s",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.fromTemplate(dialect, "blog");
    }, 180_000);
    afterEach(() => project?.close(), 180_000);

    /** What the migrations the save wrote run forward, each file's statements in turn. */
    const writtenSince = (before: readonly string[]) => {
      const written = project
        .migrationFiles()
        .filter(name => !before.includes(name));
      return {
        written,
        sql: written.map(name => project.upSql(name)).join("\n"),
      };
    };

    /** The refusal of a change to the template's collection at `slug`, by what it says. */
    const templateRefusal = (slug: string, table: string) => ({
      code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
      message: expect.stringMatching(
        new RegExp(
          `^Collection '${slug}' came with the project's template, whose migration made its table ${table} differently from how Nextly declares it: .+\\. The Schema Builder cannot save a change to it yet, so nothing was changed\\.$`
        )
      ),
    });

    it("refuses a field added to a template collection, naming the template, and changes nothing", async () => {
      const before = project.migrationFiles();
      const fields = await project.registeredFields("collection", "tags");

      const refused = await project
        .saveFieldsAt("collection", "tags", [
          ...fields,
          { name: "colour", type: "text", label: "Colour" },
        ])
        .then(
          () => undefined,
          (error: unknown) => error
        );

      expect(refused).toMatchObject(templateRefusal("tags", "dc_tags"));
      // Each difference is named: here, the status column the template gives every collection.
      expect((refused as Error).message).toContain(
        "dc_tags.status present in DB"
      );
      expect(project.migrationFiles()).toEqual(before);
      expect(
        (await project.registeredFields("collection", "tags")).map(
          field => field.name
        )
      ).toEqual(fields.map(field => field.name));
    });

    it.each(["collection", "fieldGroup", "single"] as const)(
      "creates a %s beside the template's entities, in a migration that makes its table alone",
      async kind => {
        const before = project.migrationFiles();

        await project.create(kind, CREATED[kind]);

        const { written, sql } = writtenSince(before);
        expect(written.length, sql).toBeGreaterThan(0);
        expect(sql).toMatch(/CREATE TABLE/i);
        expect(sql).not.toMatch(/\bDROP\b/i);
        for (const table of TEMPLATE_TABLES) {
          expect(names(sql, table), `${table} in:\n${sql}`).toBe(false);
        }
        expect(project.listed(kind)).toContain("thing");
      }
    );
  }
);
