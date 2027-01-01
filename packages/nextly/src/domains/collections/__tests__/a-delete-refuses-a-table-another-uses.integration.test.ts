/**
 * A collection whose own table also holds what another collection stores is not deleted, on every
 * configured dialect.
 *
 * `posts` keeps its translations in `dc_posts_locales`, which is also the table a collection
 * `posts_locales` would have. Making such a pair is refused, but a database from before that can
 * hold one: one table, two records. Deleting `posts_locales` dropped the table, with every
 * translation of `posts`, where no migration records it. Where one does, it left the list and then
 * stopped at its drop file, whose history does not match the table, and `nextly migrate` stops there
 * too. It is refused before anything changes, told by the columns the table really has, so a
 * collection that only has such a name still goes.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { BuilderProject } from "../../schema/builder-save/__tests__/helpers/builder-project";

/** What the request's reader may read; everything unless a test says otherwise. */
const readable = vi.hoisted(() => ({
  slugs: {} as { collection?: string[]; single?: string[] },
}));
vi.mock(
  "../../../dispatcher/helpers/readable-field-owners",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../dispatcher/helpers/readable-field-owners")
    >()),
    readableOwners: () => Promise.resolve(readable.slugs),
  })
);
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => {
    const config = (
      await import(
        "../../schema/builder-save/__tests__/helpers/builder-project"
      )
    ).builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

/** The collection whose own table is where POSTS keeps its translations. */
const TWIN = "posts_locales";
const TABLE = "dc_posts_locales";
const NOTE = { name: "note", type: "text", label: "Note" };

/** A definition file or a snapshot without anything it says of the collection `older`. */
function withoutOlder(value: unknown): unknown {
  const isOlder = (each: unknown) =>
    typeof each === "object" &&
    each !== null &&
    ["older", "dc_older"].includes(
      String(
        (each as { slug?: unknown }).slug ?? (each as { name?: unknown }).name
      )
    );
  if (Array.isArray(value)) {
    return value.filter(each => !isOlder(each)).map(withoutOlder);
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "older")
      .map(([key, each]) => [key, withoutOlder(each)])
  );
}

describe.each(getConfiguredTestDialects())(
  "deleting a collection whose table another uses (%s)",
  dialect => {
    let project: BuilderProject;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    const make = (name: string, localized = false) =>
      project.create("collection", {
        name,
        label: name,
        localized,
        fields: [{ ...NOTE, ...(localized ? { localized: true } : {}) }],
      });

    async function rowsIn(table: string): Promise<number | null> {
      if (!(await project.tableExists(table))) return null;
      const [row] = await project.adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${q(table)}`
      );
      return Number(row?.n);
    }

    /**
     * Makes TWIN, the collection whose own table TABLE is, recorded in the registry and, unless it
     * is `unrecorded`, in the definition file and the migrations' snapshots as well.
     */
    async function makeTwin(
      table: "shared" | "its own",
      unrecorded = false
    ): Promise<void> {
      await make("older");
      await project.adapter.executeQuery(
        table === "shared"
          ? `DROP TABLE ${q("dc_older")}`
          : `ALTER TABLE ${q("dc_older")} RENAME TO ${q(TABLE)}`
      );
      await project.adapter.update(
        "dynamic_collections",
        { slug: TWIN, table_name: TABLE },
        { and: [{ column: "slug", op: "=", value: "older" }] }
      );
      clearRegistryRowCache();
      const meta = join(project.root, "database", "history", "meta");
      for (const path of [
        join(project.root, "schema", "builder.json"),
        ...readdirSync(meta).map(name => join(meta, name)),
      ]) {
        const text = readFileSync(path, "utf-8");
        writeFileSync(
          path,
          unrecorded
            ? JSON.stringify(withoutOlder(JSON.parse(text)), null, 2)
            : text
                .replaceAll('"dc_older"', `"${TABLE}"`)
                .replaceAll('"older"', `"${TWIN}"`)
        );
      }
    }

    const listed = async () => {
      clearRegistryRowCache();
      return (await project.listedInBuilder()).map(({ slug }) => slug).sort();
    };

    const refusalOf = async (work: Promise<unknown>): Promise<string> => {
      const error: unknown = await work.then(
        () => undefined,
        (reason: unknown) => reason
      );
      return NextlyError.is(error) ? error.publicMessage : "not refused";
    };

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(async () => {
      readable.slugs = {};
      await project.close();
    }, 180_000);

    describe("that is where a live collection keeps its translations", () => {
      let translations: number | null;

      beforeEach(async () => {
        await make("posts", true);
        await project.nextly.create({
          collection: "posts",
          locale: "de",
          data: { title: "Hallo", note: "n" },
        });
        translations = await rowsIn(TABLE);
        expect(translations).toBeGreaterThan(0);
      }, 120_000);

      it("keeps every translation where no migration records the collection, whose delete dropped the table", async () => {
        await makeTwin("shared", true);

        const refused = await refusalOf(project.deleteCollections([TWIN]));

        expect(await rowsIn(TABLE)).toBe(translations);
        expect(refused).toContain("also holds the translations");
      }, 120_000);

      it("refuses the delete before anything changes, and says whose translations would be lost", async () => {
        await makeTwin("shared");
        const files = project.migrationFiles();

        const refused = await refusalOf(project.deleteCollections([TWIN]));

        expect(await rowsIn(TABLE)).toBe(translations);
        expect(await listed()).toEqual(["posts", TWIN]);
        expect(project.listed("collection")).toContain(TWIN);
        expect(project.migrationFiles()).toEqual(files);
        expect(refused).toBe(
          `"${TWIN}" can't be deleted: its table "${TABLE}" also holds the translations of the collection "posts", which would be lost.`
        );
      }, 120_000);

      it("keeps it in a bulk delete, with the reason, and deletes the rest", async () => {
        await makeTwin("shared");
        await make("tags");
        const rows = await project.listedInBuilder();
        const chosen = [TWIN, "tags"].map(slug => {
          const row = rows.find(each => each.slug === slug);
          if (row === undefined) throw new Error(`${slug} is not listed`);
          return { slug, id: row.id, createdAt: row.createdAt };
        });

        const { items, errors } = await project.deleteWhatCanGo(chosen);

        expect(await rowsIn(TABLE)).toBe(translations);
        expect(items.map(({ slug }) => slug)).toEqual(["tags"]);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({ slug: TWIN, outcome: "kept" });
        expect(errors[0].message).toContain(
          'the translations of the collection "posts"'
        );
        expect(await listed()).toEqual(["posts", TWIN]);
      }, 120_000);

      it("does not name what the person may not see", async () => {
        await makeTwin("shared");
        readable.slugs = { collection: [TWIN], single: [] };

        const refused = await refusalOf(project.deleteCollections([TWIN]));

        expect(refused).toContain(
          "also holds the translations of something you can't see"
        );
        expect(refused).not.toContain('"posts"');
      }, 120_000);
    });

    it("deletes a collection that only has the name such a table would have", async () => {
      await make("posts");
      await makeTwin("its own");

      await project.deleteCollections([TWIN]);

      expect(await rowsIn(TABLE)).toBeNull();
      expect(await rowsIn("dc_posts")).toBe(0);
      expect(await listed()).toEqual(["posts"]);
    }, 120_000);
  }
);
