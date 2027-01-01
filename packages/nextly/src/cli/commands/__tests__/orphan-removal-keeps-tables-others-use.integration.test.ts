/**
 * `nextly prune` and `nextly db:sync --remove-orphaned` drop the collections no configuration
 * declares any more, and never a table that something still registered stores in, on every
 * configured dialect.
 *
 * They find translations tables by name: `<table>_locales` beside an orphan, and for a prune any such
 * table whose main one is gone. A collection can keep its own entries under such a name. Its table stays, with
 * every row, and the command names it; a translations table nobody uses still goes.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearRegistryRowCache } from "../../../domains/dynamic-collections/services/collection-row-cache";
import { BuilderProject } from "../../../domains/schema/builder-save/__tests__/helpers/builder-project";
import { readReferencingTables } from "../../../domains/schema/pipeline/live-table-facts";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => {
    const config = (
      await import(
        "../../../domains/schema/builder-save/__tests__/helpers/builder-project"
      )
    ).builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

const NOTE = { name: "note", type: "text", label: "Note" };
/** A relationship to one entry of `target`, as the Builder sends it. */
const pointsAt = (target: string) => ({
  name: "about",
  type: "relationship",
  label: "About",
  options: { target, relationType: "manyToOne" },
});

describe.each(getConfiguredTestDialects())(
  "removing what the code no longer declares, and the tables others use (%s)",
  dialect => {
    let project: BuilderProject;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    const make = (
      name: string,
      localized = false,
      more: readonly object[] = []
    ) =>
      project.create("collection", {
        name,
        label: name,
        localized,
        fields: [
          { ...NOTE, ...(localized ? { localized: true } : {}) },
          ...more,
        ],
      });

    const record = (slug: string, row: Record<string, unknown>) =>
      project.adapter
        .update("dynamic_collections", row, {
          and: [{ column: "slug", op: "=", value: slug }],
        })
        .then(() => clearRegistryRowCache());

    /** `slug` as a collection the code declared once and no longer does. */
    const orphaned = (slug: string) => record(slug, { source: "code" });

    /** ARCHIVE, with one entry, keeping its own rows in `table`. */
    async function archiveIn(table: string): Promise<void> {
      await make("archive");
      await project.nextly.create({
        collection: "archive",
        data: { title: "Kept", note: "n" },
      });
      await storedIn(table);
    }

    /** Keeps ARCHIVE's rows in `table` from now on. */
    async function storedIn(table: string): Promise<void> {
      await project.adapter.executeQuery(
        `ALTER TABLE ${q("dc_archive")} RENAME TO ${q(table)}`
      );
      await record("archive", { table_name: table });
    }

    async function rowsIn(table: string): Promise<number | null> {
      if (!(await project.tableExists(table))) return null;
      const [row] = await project.adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${q(table)}`
      );
      return Number(row?.n);
    }

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    describe.each([
      [
        "nextly prune",
        (project: BuilderProject) => project.prune({ acceptDataLoss: true }),
      ],
      [
        "nextly db:sync --remove-orphaned",
        (project: BuilderProject) => project.syncRemovingOrphans(),
      ],
    ])("%s", (_command, remove) => {
      it("drops an orphan and leaves the collection stored under its translations table's name", async () => {
        await make("posts");
        await orphaned("posts");
        await archiveIn("dc_posts_locales");

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        expect(await rowsIn("dc_posts")).toBeNull();
        expect(await rowsIn("dc_posts_locales")).toBe(1);
        expect(ran.said).toMatch(/Kept .*dc_posts_locales, used by archive/);
      }, 300_000);

      it("leaves an orphan that a table it keeps points at, and drops the others", async () => {
        await make("posts");
        await make("tags");
        // Stored with a key into POSTS's table, from a field it no longer has.
        await make("archive", false, [pointsAt("posts")]);
        const post = await project.nextly.create({
          collection: "posts",
          data: { title: "Old", note: "o" },
        });
        await project.nextly.create({
          collection: "archive",
          data: { title: "Kept", note: "n", about: post.item.id },
        });
        await storedIn("dc_posts_locales");
        await record("archive", { fields: [NOTE] });
        for (const slug of ["posts", "tags"]) await orphaned(slug);

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        expect(await rowsIn("dc_tags")).toBeNull();
        expect(await rowsIn("dc_posts")).toBe(1);
        expect(await rowsIn("dc_posts_locales")).toBe(1);
        expect(
          await readReferencingTables(
            project.adapter.getDrizzle(),
            dialect,
            "dc_posts"
          )
        ).toContain("dc_posts_locales");
        expect(ran.said).toMatch(
          /Kept .*dc_posts, which dc_posts_locales points at/
        );
        // Still registered, so that a later prune finds it once nothing points at it.
        const [row] = await project.adapter.executeQuery<{ n: unknown }>(
          `SELECT COUNT(*) AS n FROM dynamic_collections WHERE slug = 'posts'`
        );
        expect(Number(row?.n)).toBe(1);
      }, 300_000);

      it("leaves every orphan a chain of them leads to from the table it keeps, each with its reason", async () => {
        await make("third");
        await make("second", false, [pointsAt("third")]);
        await make("first", false, [pointsAt("second")]);
        await make("archive", false, [pointsAt("first")]);
        await storedIn("dc_first_locales");
        // ARCHIVE no longer has the field; its table still has the key.
        await record("archive", { fields: [NOTE] });
        for (const slug of ["first", "second", "third"]) await orphaned(slug);

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        for (const table of ["dc_first", "dc_second", "dc_third"]) {
          expect(await rowsIn(table), table).toBe(0);
        }
        expect(ran.said).toContain(
          "dc_first_locales, used by archive; dc_first, which dc_first_locales points at; dc_second, which dc_first points at; dc_third, which dc_second points at"
        );
      }, 300_000);

      it("leaves an orphan whose own table is where a collection still in use keeps its translations", async () => {
        await make("posts", true);
        await project.nextly.create({
          collection: "posts",
          locale: "de",
          data: { title: "Hallo", note: "n" },
        });
        const translations = await rowsIn("dc_posts_locales");
        expect(translations).toBeGreaterThan(0);
        // As a database from before such a pair was refused holds it: one table, two records.
        await make("old");
        await project.adapter.executeQuery(`DROP TABLE ${q("dc_old")}`);
        await record("old", { table_name: "dc_posts_locales" });
        await orphaned("old");

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        expect(await rowsIn("dc_posts_locales")).toBe(translations);
        expect(ran.said).toMatch(/Kept .*dc_posts_locales, used by posts/);
      }, 300_000);

      it("drops an orphan stored under the name a collection's translations would have, where it has none", async () => {
        await make("posts");
        await archiveIn("dc_posts_locales");
        await orphaned("archive");

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        expect(await rowsIn("dc_posts_locales")).toBeNull();
        expect(await rowsIn("dc_posts")).toBe(0);
        expect(ran.said).not.toContain("Kept");
      }, 300_000);

      it("drops two orphans that point only at each other", async () => {
        await make("posts");
        await make("tags");
        // As the code declared them: each names the other, and no key was made for either.
        await record("posts", { fields: [NOTE, pointsAt("tags")] });
        await record("tags", { fields: [NOTE, pointsAt("posts")] });
        for (const slug of ["posts", "tags"]) await orphaned(slug);

        const ran = await remove(project);

        expect(ran.code, ran.said).toBe(0);
        expect(await rowsIn("dc_posts")).toBeNull();
        expect(await rowsIn("dc_tags")).toBeNull();
        expect(ran.said).not.toContain("Kept");
      }, 300_000);
    });

    it("leaves a collection's own table that is named like a translations table with no main one", async () => {
      await archiveIn("dc_gone_locales");

      const ran = await project.prune({ acceptDataLoss: true });

      expect(ran.code, ran.said).toBe(0);
      expect(await rowsIn("dc_gone_locales")).toBe(1);
      expect(ran.said).toMatch(/Kept .*dc_gone_locales, used by archive/);
    }, 300_000);

    it("still drops an orphan's own translations table, and one that nothing uses", async () => {
      await make("posts", true);
      await make("lost", true);
      await project.adapter.executeQuery(
        `ALTER TABLE ${q("dc_lost_locales")} RENAME TO ${q("dc_stray_locales")}`
      );
      await orphaned("posts");
      expect(await project.tableExists("dc_posts_locales")).toBe(true);

      const ran = await project.prune({ acceptDataLoss: true });

      expect(ran.code, ran.said).toBe(0);
      for (const table of ["dc_posts", "dc_posts_locales", "dc_stray_locales"])
        expect(await project.tableExists(table), table).toBe(false);
      expect(ran.said).not.toContain("Kept");
    }, 300_000);

    it("asks about no table it keeps, and says so in a dry run", async () => {
      await make("posts");
      await orphaned("posts");
      await archiveIn("dc_posts_locales");

      // With nobody to ask, the refusal lists what the consent would cover.
      const asked: unknown = await project.prune().catch(error => error);
      const dry = await project.prune({ dryRun: true });

      expect(asked).toMatchObject({ code: "DATA_LOSS_CONSENT_REQUIRED" });
      const listed = String((asked as { why?: unknown }).why);
      expect(listed).toMatch(/table dc_posts\b/);
      expect(listed).not.toContain("dc_posts_locales");
      expect(dry.said).toMatch(/Kept .*dc_posts_locales, used by archive/);
      expect(await rowsIn("dc_posts")).toBe(0);
      expect(await rowsIn("dc_posts_locales")).toBe(1);
    }, 300_000);
  }
);
