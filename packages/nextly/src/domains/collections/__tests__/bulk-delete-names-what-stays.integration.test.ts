/**
 * A bulk delete of collections takes those that can go and names each that can't, with why, on
 * every configured dialect.
 *
 * A person selects collections in the Schema Builder's list and confirms later, and meanwhile one
 * may have been deleted, replaced by another of the same address, moved into code, or put to use by
 * a collection that stays. One such collection used to stop the whole set. Each now stays, untouched
 * and named, and the rest go in one operation: their tables, their registry rows, a migration for
 * each, and their entries in the definition file, and nothing else's.
 *
 * The control is the delete without this: asked for the same set, it is refused whole.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { DynamicCollectionService } from "../../dynamic-collections/services/dynamic-collection-service";
import { BuilderProject } from "../../schema/builder-save/__tests__/helpers/builder-project";

import { dropOf, failStatements } from "./helpers/fail-statements";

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

const NOTE = { name: "note", type: "text", label: "Note" };
/** A field pointing at `target`, as the Builder sends one. */
const pointsAt = (target: string) => ({
  name: "linked",
  type: "relationship",
  label: "Linked",
  relationTo: target,
  options: { target, relationType: "manyToOne" },
});

type Chosen = { slug: string; id: string; createdAt: string };
const MADE = "2026-01-01T00:00:00.000Z";
/** How the answer names one. */
const named = ({ slug, id }: Chosen) => ({ slug, id });

describe.each(getConfiguredTestDialects())(
  "a bulk delete of collections (%s)",
  dialect => {
    let project: BuilderProject;

    /** Makes a collection in the Builder, with a note field and `more`. */
    const make = (name: string, more: readonly object[] = []) =>
      project.create("collection", {
        name,
        label: name,
        icon: "Link",
        fields: [NOTE, ...more],
      });

    /** `slugs` as the Schema Builder's list shows them when a person selects them. */
    async function chosen(...slugs: string[]): Promise<Chosen[]> {
      const rows = await project.listedInBuilder();
      return slugs.map(slug => {
        const row = rows.find(each => each.slug === slug);
        if (row === undefined) throw new Error(`${slug} is not listed`);
        return { slug, id: row.id, createdAt: row.createdAt };
      });
    }

    /** Whether each of `slugs` still has its table and its entry in the definition file. */
    async function standing(...slugs: string[]) {
      const listed = project.listed("collection");
      return Object.fromEntries(
        await Promise.all(
          slugs.map(async slug => [
            slug,
            {
              table: await project.tableExists(`dc_${slug}`),
              listed: listed.includes(slug),
            },
          ])
        )
      ) as Record<string, { table: boolean; listed: boolean }>;
    }
    const STANDS = { table: true, listed: true };
    const GONE = { table: false, listed: false };

    /** Every deleted collection has its migration, and the project has nothing left to write. */
    async function written(deleted: number, filesBefore: number) {
      expect(project.migrationFiles()).toHaveLength(filesBefore + deleted);
      const checked = await project.check();
      expect(checked.code, checked.said).toBe(0);
    }

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    it("deletes the rest where one was deleted already, and names it", async () => {
      for (const name of ["posts", "tags", "notes"]) await make(name);
      const set = await chosen("posts", "tags", "notes");
      await project.deleteCollections(["posts"]);
      const files = project.migrationFiles().length;

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(items).toEqual([set[1], set[2]].map(named));
      expect(errors).toEqual([
        {
          ...named(set[0]),
          outcome: "already-deleted",
          code: "NOT_FOUND",
          message: '"posts" had been deleted already.',
        },
      ]);
      expect(await standing("tags", "notes")).toEqual({
        tags: GONE,
        notes: GONE,
      });
      await written(2, files);
    }, 300_000);

    it("leaves another collection made since under the same address, and names it", async () => {
      for (const name of ["posts", "tags"]) await make(name);
      const set = await chosen("posts", "tags");
      await project.deleteCollections(["posts"]);
      // More than a second after the first was created, so never in the same one: MySQL and SQLite
      // keep a creation time in whole seconds, and two made in one second would be taken for one.
      await new Promise(resolve => setTimeout(resolve, 1_100));
      await make("posts");
      // The Builder gives it the same id, so the id alone would not tell the two apart.
      expect((await chosen("posts"))[0].id).toBe(set[0].id);
      const files = project.migrationFiles().length;

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(items).toEqual([named(set[1])]);
      expect(errors).toEqual([
        {
          ...named(set[0]),
          outcome: "kept",
          code: "CONFLICT",
          message:
            '"posts" is no longer the collection that was selected: another may have been made under its address. It stays as it is. Select it again to delete it.',
        },
      ]);
      expect(await standing("posts", "tags")).toEqual({
        posts: STANDS,
        tags: GONE,
      });
      await written(1, files);
    }, 300_000);

    it("leaves a collection that is defined in code by now, and names it", async () => {
      for (const name of ["posts", "tags"]) await make(name);
      const set = await chosen("posts", "tags");
      await project.adapter.update(
        "dynamic_collections",
        { locked: dialect === "postgresql" ? true : 1 },
        { and: [{ column: "slug", op: "=", value: "posts" }] }
      );
      clearRegistryRowCache();

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(items).toEqual([named(set[1])]);
      expect(errors).toEqual([
        {
          ...named(set[0]),
          outcome: "kept",
          code: "FORBIDDEN",
          message: '"posts" is defined in code, so it can\'t be deleted here.',
        },
      ]);
      expect(await standing("posts", "tags")).toEqual({
        posts: STANDS,
        tags: GONE,
      });
    }, 300_000);

    it("leaves a collection that one outside the selection uses, naming the use, and what that one uses in turn", async () => {
      // `kept` points at `posts`, which points at `tags`: with `posts` staying, `tags` is in use too.
      await make("tags");
      await make("posts", [pointsAt("tags")]);
      await make("kept", [pointsAt("posts")]);
      await make("notes");
      const set = await chosen("tags", "posts", "notes");
      const files = project.migrationFiles().length;

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(items).toEqual([named(set[2])]);
      expect(
        errors.map(({ slug, outcome, code }) => ({ slug, outcome, code }))
      ).toEqual([
        { slug: "tags", outcome: "kept", code: "CONFLICT" },
        { slug: "posts", outcome: "kept", code: "CONFLICT" },
      ]);
      expect(errors[0].message).toContain(
        "Fields that point at it: posts.linked."
      );
      expect(errors[1].message).toContain(
        "Fields that point at it: kept.linked."
      );
      expect(await standing("tags", "posts", "kept", "notes")).toEqual({
        tags: STANDS,
        posts: STANDS,
        kept: STANDS,
        notes: GONE,
      });
      await written(1, files);
    }, 300_000);

    it("deletes a collection together with the selected one that uses it", async () => {
      await make("tags");
      await make("posts", [pointsAt("tags")]);
      const set = await chosen("tags", "posts");

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(errors).toEqual([]);
      expect(items).toEqual(set.map(named));
      expect(await standing("tags", "posts")).toEqual({
        tags: GONE,
        posts: GONE,
      });
    }, 300_000);

    it("changes nothing where none can go", async () => {
      await make("tags");
      await make("kept", [pointsAt("tags")]);
      const set = await chosen("tags");
      const files = project.migrationFiles();

      const { items, errors } = await project.deleteWhatCanGo(set);

      expect(items).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(project.migrationFiles()).toEqual(files);
      expect(await standing("tags", "kept")).toEqual({
        tags: STANDS,
        kept: STANDS,
      });
    }, 300_000);

    it("leaves a collection whose entries are no longer the number confirmed, and names it", async () => {
      for (const name of ["posts", "tags"]) await make(name);
      const set = await chosen("posts", "tags");
      await project.nextly.create({
        collection: "posts",
        data: { title: "Written since" },
      });

      const { items, errors } = await project.deleteWhatCanGo(set, {
        confirmedEntries: [
          { collection: "posts", count: 0 },
          { collection: "tags", count: 0 },
        ],
      });

      expect(items).toEqual([named(set[1])]);
      expect(errors).toEqual([
        {
          ...named(set[0]),
          outcome: "kept",
          code: "CONFLICT",
          message:
            "posts now holds 1 entry, not the 0 confirmed. It stays as it is. Review the new count and delete it again.",
        },
      ]);
      expect(await standing("posts", "tags")).toEqual({
        posts: STANDS,
        tags: GONE,
      });
    }, 300_000);

    it("deletes a collection that holds the number of entries confirmed", async () => {
      await make("posts");
      const set = await chosen("posts");
      await project.nextly.create({
        collection: "posts",
        data: { title: "Known of" },
      });

      const { items } = await project.deleteWhatCanGo(set, {
        confirmedEntries: [{ collection: "posts", count: 1 }],
      });

      expect(items).toEqual(set.map(named));
    }, 300_000);

    it("says which are off the list with their tables still to go, where a drop fails", async () => {
      for (const name of ["posts", "tags", "notes"]) await make(name);
      const set = await chosen("posts", "tags", "notes");
      const failed = failStatements(project.adapter, dropOf("dc_tags"));

      const { items, errors } = await project.deleteWhatCanGo(set);
      vi.restoreAllMocks();

      expect(failed()).toBeGreaterThan(0);
      expect(items).toEqual([]);
      expect(errors).toEqual(
        set.map(each => ({
          ...named(each),
          outcome: "unfinished",
          code: "NEXTLY_MIGRATION_APPLY_FAILED",
          message: `"${each.slug}" is off the list, but the delete stopped before it was done: its tables may still stand, with their entries. Run \`nextly migrate\` to finish it.`,
        }))
      );
      expect(await project.listedInBuilder()).toEqual([]);
      expect(await project.tableExists("dc_tags")).toBe(true);

      // And `nextly migrate` does finish it, as the answer says.
      await project.stop();
      const migrated = await project.migrate(project.developmentDatabase());
      expect(migrated.code, migrated.said).toBe(0);
      for (const { slug } of set) {
        expect(
          await project.tableExists(
            `dc_${slug}`,
            project.developmentDatabase()
          ),
          slug
        ).toBe(false);
      }
    }, 300_000);

    it("refuses the delete where a collection was replaced after it was judged", async () => {
      await make("posts");
      const set = await chosen("posts");
      // As another process leaves it where no schema lock holds the two apart: another collection's
      // row, of the same id, by the time the delete holds the rows.
      const { holdCollectionsIn } = DynamicCollectionService.prototype;
      vi.spyOn(
        DynamicCollectionService.prototype,
        "holdCollectionsIn"
      ).mockImplementationOnce(async function (
        this: DynamicCollectionService,
        tx,
        ...rest
      ) {
        await tx.update(
          "dynamic_collections",
          { created_at: new Date("2030-01-01T00:00:00.000Z") },
          { and: [{ column: "slug", op: "=", value: "posts" }] }
        );
        return holdCollectionsIn.call(this, tx, ...rest);
      });

      const refused = await project.deleteWhatCanGo(set).then(
        () => undefined,
        (error: unknown) => error
      );
      vi.restoreAllMocks();

      expect(NextlyError.is(refused) && refused.publicMessage).toBe(
        '"posts" changed while it was being deleted. Nothing was removed: refresh and delete it again.'
      );
      expect(await standing("posts")).toEqual({ posts: STANDS });
    }, 300_000);

    it("refuses a request that says something it doesn't know, rather than pass over it", async () => {
      await make("tags");
      const set = await chosen("tags");

      const refused = await project
        .deleteWhatCanGo(set, { confirmed: { tags: 0 } })
        .then(
          () => undefined,
          (error: unknown) => error
        );

      expect(NextlyError.is(refused) && refused.code).toBe("VALIDATION_ERROR");
      expect(await standing("tags")).toEqual({ tags: STANDS });
    }, 300_000);

    it("is refused whole where it isn't asked for, as before", async () => {
      await make("tags");
      await make("kept", [pointsAt("tags")]);
      await make("notes");
      const files = project.migrationFiles();

      const refused = await project.deleteCollections(["tags", "notes"]).then(
        () => undefined,
        (error: unknown) => error
      );

      expect(NextlyError.is(refused) && refused.code).toBe("CONFLICT");
      expect(project.migrationFiles()).toEqual(files);
      expect(await standing("tags", "notes")).toEqual({
        tags: STANDS,
        notes: STANDS,
      });
    }, 300_000);

    it.each([
      ["no collection", []],
      ["one without its id", [{ slug: "tags", createdAt: MADE }]],
      ["one without when it was created", [{ slug: "tags", id: "a" }]],
      [
        "the same collection twice",
        [
          { slug: "tags", id: "a", createdAt: MADE },
          { slug: "tags", id: "a", createdAt: MADE },
        ],
      ],
    ])(
      "refuses a request naming %s",
      async (_what, collections) => {
        const refused = await project
          .deleteWhatCanGo(collections as Chosen[])
          .then(
            () => undefined,
            (error: unknown) => error
          );

        expect(NextlyError.is(refused) && refused.code).toBe(
          "VALIDATION_ERROR"
        );
      },
      300_000
    );
  }
);
