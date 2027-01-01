/**
 * A delete of several collections that stops part-way says what became of each, and leaves the
 * list, the definition file and the migrations agreeing, on every configured dialect.
 *
 * The collections leave the list together, in one transaction, and then each one's drop file runs.
 * Stopped before that transaction commits, every one of them stays listed. MySQL commits each table
 * drop as it runs, so there a translations table can be gone by then, and deleting again finishes.
 * Stopped in a drop file, all of them are off the list and some tables still stand: the answer says
 * which, and names the command that finishes.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { NextlyError } from "../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../revalidation/types";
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

const NOTE = { name: "note", type: "text", label: "Note", localized: true };
const linksTo = (target: string) => ({
  name: "links",
  type: "relationship",
  label: "Links",
  options: { target, relationType: "manyToMany" },
});

describe.each(getConfiguredTestDialects())(
  "a delete of collections that stops part-way (%s)",
  dialect => {
    let project: BuilderProject;
    /** The tags of every cached read expired so far. */
    let expired: string[];

    const make = (name: string, more: readonly object[] = []) =>
      project.create("collection", {
        name,
        label: name,
        icon: "Link",
        localized: true,
        fields: [NOTE, ...more],
      });

    /** `slugs` as the Schema Builder's list shows them when a person selects them. */
    async function chosen(...slugs: string[]) {
      const rows = await project.listedInBuilder();
      return slugs.map(slug => {
        const row = rows.find(each => each.slug === slug);
        if (row === undefined) throw new Error(`${slug} is not listed`);
        return { slug, id: row.id, createdAt: row.createdAt };
      });
    }

    /** Which collections the list shows, and which the definition file holds. */
    async function listed() {
      clearRegistryRowCache();
      return {
        list: (await project.listedInBuilder()).map(({ slug }) => slug).sort(),
        file: project.listed("collection").map(String).sort(),
      };
    }

    /** What a delete of `slugs` answers, each by its outcome; or what it was refused with. */
    async function deleting(...slugs: string[]) {
      const set = await chosen(...slugs);
      const answer = await project
        .deleteWhatCanGo(set)
        .catch((error: unknown) => error);
      vi.restoreAllMocks();
      if (answer instanceof Error) {
        return {
          refused: NextlyError.is(answer)
            ? answer.publicMessage
            : String(answer),
        };
      }
      const { items, errors } = answer as Awaited<
        ReturnType<BuilderProject["deleteWhatCanGo"]>
      >;
      return {
        outcomes: Object.fromEntries([
          ...items.map(({ slug }) => [slug, "deleted"]),
          ...errors.map(({ slug, outcome }) => [slug, outcome]),
        ]) as Record<string, string>,
        says: Object.fromEntries(
          errors.map(({ slug, message }) => [slug, message])
        ) as Record<string, string>,
      };
    }

    /** Runs the commands `words` name, over the development database. */
    async function finishAs(words: string): Promise<void> {
      const url = project.developmentDatabase();
      const again = /migrate:resolve --failed-cleanup ([^\s`]+)`/.exec(words);
      if (again !== null) {
        const resolved = await project.resolveToRunAgain(url, again[1] ?? "");
        expect(resolved.code, resolved.said).toBe(0);
      }
      expect(words).toContain("`nextly migrate`");
      const ran = await project.migrate(url, { acceptDataLoss: true });
      expect(ran.code, ran.said).toBe(0);
    }

    const permissionsOf = async (slug: string): Promise<number> => {
      const q = dialect === "mysql" ? "`" : '"';
      const [row] = await project.adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${q}permissions${q} WHERE ${q}resource${q} = '${slug}'`
      );
      return Number(row?.n);
    };

    beforeEach(async () => {
      expired = [];
      // Registered before the start, which keeps it rather than the one that does nothing.
      container.registerSingleton<CacheRevalidator>("cacheRevalidator", () => ({
        flush(intents: RevalidationIntent[]) {
          expired.push(...intents.flatMap(intent => intent.tags));
        },
      }));
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(async () => {
      vi.restoreAllMocks();
      await project.close();
    }, 180_000);

    /** Fails the removal of `slug`'s registry row, before the row goes or once it has. */
    function failRowOf(slug: string, when: "before" | "after"): void {
      const { unregisterCollectionIn } = DynamicCollectionService.prototype;
      vi.spyOn(
        DynamicCollectionService.prototype,
        "unregisterCollectionIn"
      ).mockImplementation(async function (
        this: DynamicCollectionService,
        tx,
        name
      ) {
        if (name !== slug) return unregisterCollectionIn.call(this, tx, name);
        if (when === "after") await unregisterCollectionIn.call(this, tx, name);
        throw new Error("injected failure: the registry row's removal");
      });
    }

    it.each([
      ["before any has left the list", "posts", "before"],
      ["once the first has left it", "tags", "after"],
    ] as const)(
      "keeps every collection listed where it stops %s, and deleting again finishes",
      async (_when, slug, when) => {
        for (const name of ["posts", "tags"]) await make(name);
        expect(await project.tableExists("dc_posts_locales")).toBe(true);
        const files = project.migrationFiles();
        failRowOf(slug, when);

        const answer = await deleting("posts", "tags");

        if (dialect === "mysql") {
          // The translations tables went before the rows, and MySQL can't bring them back.
          expect.soft(answer.outcomes).toEqual({
            posts: "incomplete",
            tags: "incomplete",
          });
          expect
            .soft(answer.says?.posts)
            .toBe(
              '"posts" is still in the list, but part of its content may be gone. Delete it again to finish.'
            );
        } else {
          expect(answer.refused).toContain("nothing was removed");
          expect(await project.tableExists("dc_posts_locales")).toBe(true);
        }
        const both = ["posts", "tags"];
        expect.soft(await listed()).toEqual({ list: both, file: both });
        expect.soft(project.migrationFiles()).toEqual(files);

        expect((await deleting("posts", "tags")).outcomes).toEqual({
          posts: "deleted",
          tags: "deleted",
        });
        expect(await listed()).toEqual({ list: [], file: [] });
        expect(await project.tableExists("dc_posts")).toBe(false);
        const checked = await project.check();
        expect(checked.code, checked.said).toBe(0);
      },
      300_000
    );

    it("says which are deleted and which still have a table where a drop file fails, and the command it names finishes", async () => {
      for (const name of ["notes", "posts", "tags"]) await make(name);
      const failed = failStatements(project.adapter, dropOf("dc_posts"));

      const answer = await deleting("notes", "posts", "tags");

      expect(failed()).toBeGreaterThan(0);
      expect(answer.outcomes).toEqual({
        notes: "deleted",
        posts: "unfinished",
        tags: "unfinished",
      });
      // MySQL kept the file's first statement, which drops the translations table.
      expect(answer.says).toEqual(
        dialect === "mysql"
          ? {
              posts: expect.stringMatching(
                /^"posts" is deleted, but its migration stopped and may have run only in part\. Run `nextly migrate:resolve --failed-cleanup \S+\.sql` and then `nextly migrate` to finish\./
              ) as string,
              tags: '"tags" is deleted, but its table is still there. Once "posts" is settled, `nextly migrate` finishes this one too.',
            }
          : {
              posts:
                '"posts" is deleted, but its table is still there. Run `nextly migrate` to finish. It asks before it deletes the data.',
              tags: '"tags" is deleted, but its table is still there. Run `nextly migrate` to finish. It asks before it deletes the data.',
            }
      );
      expect(await listed()).toEqual({ list: [], file: [] });
      expect(await project.tableExists("dc_notes")).toBe(false);
      expect(await project.tableExists("dc_posts")).toBe(true);
      expect(await project.tableExists("dc_tags")).toBe(true);

      await finishAs(answer.says?.posts ?? "");

      expect(await project.tableExists("dc_posts")).toBe(false);
      expect(await project.tableExists("dc_tags")).toBe(false);
      expect(await listed()).toEqual({ list: [], file: [] });
    }, 300_000);

    it("names the commands that finish a drop file that stopped after its link table went", async () => {
      await make("tags");
      await make("posts", [linksTo("tags")]);
      // The first file drops the link table, then its own collection's table.
      const failed = failStatements(
        project.adapter,
        /DROP TABLE (IF EXISTS )?[`"]dc_(posts|tags)[`"]/
      );

      const answer = await deleting("posts", "tags");

      expect(failed()).toBeGreaterThan(0);
      expect(answer.outcomes).toEqual({
        posts: "unfinished",
        tags: "unfinished",
      });
      const words = Object.values(answer.says ?? {}).join(" ");
      expect(words.includes("migrate:resolve")).toBe(dialect === "mysql");

      await finishAs(words);

      expect(await project.tableExists("dc_posts")).toBe(false);
      expect(await project.tableExists("dc_tags")).toBe(false);
    }, 300_000);

    it.each([
      ["one collection", ["posts"]],
      ["several", ["posts", "tags"]],
    ])(
      "takes the permissions and expires the cached reads of %s where a drop file fails",
      async (_what, slugs) => {
        for (const name of slugs) await make(name);
        for (const slug of slugs) {
          expect(await permissionsOf(slug), slug).toBeGreaterThan(0);
        }
        expired.length = 0;
        failStatements(project.adapter, dropOf("dc_posts"));

        await project.deleteCollections(slugs).catch(() => undefined);
        vi.restoreAllMocks();

        expect((await listed()).list).toEqual([]);
        for (const slug of slugs) {
          expect(await permissionsOf(slug), slug).toBe(0);
          expect(expired).toContain(`nextly:${slug}`);
        }
      },
      300_000
    );

    it("names the commands for one collection too, and lets the next be made once they have run", async () => {
      await make("posts");
      failStatements(project.adapter, dropOf("dc_posts"));
      const refused: unknown = await project
        .deleteCollections(["posts"])
        .catch((error: unknown) => error);
      vi.restoreAllMocks();

      const words = NextlyError.is(refused) ? refused.publicMessage : "";
      expect(words).toContain('"posts" is deleted, but');
      await finishAs(words);

      await make("notes");

      expect(await listed()).toEqual({ list: ["notes"], file: ["notes"] });
      expect(await project.tableExists("dc_posts")).toBe(false);
    }, 300_000);

    it("lets no collection be made under the address while the old drop file waits, which would take it", async () => {
      await make("posts");
      failStatements(project.adapter, dropOf("dc_posts"));
      const stopped: unknown = await project
        .deleteCollections(["posts"])
        .catch((error: unknown) => error);
      vi.restoreAllMocks();

      const refused: unknown = await make("posts").then(
        () => undefined,
        (error: unknown) => error
      );

      if (refused === undefined) {
        // What making it would cost: the command the delete named takes the new collection's entry.
        await project.nextly.create({
          collection: "posts",
          data: { title: "New", note: "new" },
        });
        await project.migrate(project.developmentDatabase(), {
          acceptDataLoss: true,
        });
        expect
          .soft(await project.tableExists("dc_posts"), "the new table")
          .toBe(true);
      }
      expect(NextlyError.is(refused) && refused.publicMessage).toContain(
        "nextly migrate"
      );

      await finishAs(NextlyError.is(stopped) ? stopped.publicMessage : "");
      await make("posts");

      expect(await project.tableExists("dc_posts")).toBe(true);
    }, 300_000);

    it("drops no table where the connection is lost as the collections leave the list", async () => {
      for (const name of ["posts", "tags"]) await make(name);
      const { unregisterCollectionIn } = DynamicCollectionService.prototype;
      let leaving = false;
      vi.spyOn(
        DynamicCollectionService.prototype,
        "unregisterCollectionIn"
      ).mockImplementation(async function (
        this: DynamicCollectionService,
        tx,
        name
      ) {
        leaving = true;
        return unregisterCollectionIn.call(this, tx, name);
      });
      const transaction = project.adapter.transaction.bind(project.adapter);
      vi.spyOn(project.adapter, "transaction").mockImplementation(
        async (work, options) => {
          const value = await transaction(work, options);
          // Committed, and the answer never arrives.
          if (leaving) {
            leaving = false;
            throw new Error("injected failure: connection lost");
          }
          return value;
        }
      );

      const answer = await deleting("posts", "tags");

      expect(answer.refused).toBeDefined();
      expect(await project.tableExists("dc_posts")).toBe(true);
      // What went with the delete's transaction is gone.
      expect(await project.tableExists("dc_posts_locales")).toBe(false);
      const ran = await project.migrate(project.developmentDatabase());
      expect(ran.code, ran.said).toBe(0);
      // Listed again with their entries, and deleting them again works.
      expect((await listed()).list).toEqual(["posts", "tags"]);
      expect((await deleting("posts", "tags")).outcomes).toEqual({
        posts: "deleted",
        tags: "deleted",
      });
    }, 300_000);
  }
);
