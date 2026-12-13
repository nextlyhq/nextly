/**
 * The SEO plugin's own data out of one site through its archive hook and
 * into another, on every dialect, and what it rebuilds once the run ends.
 *
 * The source site has three published posts, a redirect, a not-found log
 * entry and a page its build recorded. Its tables are read a page of two
 * rows at a time, as an archive reads them, and written to text and back,
 * as a file holds them. The content dates, which nothing can work out
 * again, are dated in the past first, so a date made afresh on the target
 * cannot pass for one that travelled.
 *
 * The target site holds the same posts and redirect under ids of its own,
 * as an import that made copies leaves them, and none of what the plugin's
 * hooks keep up to date as pages are saved: an import writes entries
 * without running them. Importing the pages there and rebuilding must:
 *
 * - give each page back its date, under the id it has on the target;
 * - leave the same rows when a batch is written twice;
 * - carry none of the site's own working state;
 * - make the address record, the redirect's From address in it, and the
 *   problem list again, equal to the source's, by a fresh walk of every
 *   page: the catch-up's fingerprint, which says the record is current,
 *   stays on the target as a running site's would.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type {
  PluginArchiveDeclaration,
  PluginArchiveIds,
  PluginContext,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly";
import { afterEach, describe, expect, it } from "vitest";

import {
  claimRows,
  noteRows,
  recordedRows,
  seoContext,
} from "../../address-record/__tests__/record-tables";
import { lastCatchUp } from "../../address-record/catch-up";
import { contentDatesSettled } from "../../content-dates/hooks";
import { pageDateKey } from "../../content-dates/store";
import { seoPlugin } from "../../plugin";
import { checkedInTurn } from "../../problems/check";
import { PROBLEMS_SLUG, readPages } from "../../problems/store";
import { REDIRECTS_SLUG } from "../../redirects/collection";
import { putRedirect } from "../../redirects/store";
import {
  addressClaims,
  codeAddresses,
  contentDates,
  notFoundLog,
} from "../../schema/tables";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const POSTS = [
  {
    slug: "alpha",
    title: "Alpha",
    seo: { metaDescription: "How Alpha came to be, told in full." },
  },
  // No description of its own, which the problem list names.
  { slug: "beta", title: "Beta", seo: {} },
  { slug: "gamma", title: "Gamma", seo: { metaTitle: "G" } },
] as const;

/** Each post's content date on the source, in the past. */
const DATES: Record<string, string> = {
  alpha: "2021-03-01T10:00:00.000Z",
  beta: "2021-03-02T10:00:00.000Z",
  gamma: "2021-03-03T10:00:00.000Z",
};

async function boot(dialect: TestDialect): Promise<{
  t: TestNextly;
  ctx: PluginContext;
  archive: PluginArchiveDeclaration;
}> {
  const seo = seoPlugin({ collections: ["posts"] });
  current = await createTestNextly({
    dialect,
    plugins: [seo],
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        fields: [text({ name: "title" }), text({ name: "slug" })],
        publicAddress: "/blog/{slug}",
      }),
    ],
  });
  await lastCatchUp();
  const archive = seo.contributes?.archive;
  if (archive === undefined) throw new Error("the SEO plugin has no hook");
  return { t: current, ctx: seoContext(), archive };
}

/**
 * Publish the posts and the redirect, and wait for what their saves start:
 * each post's check and content date. Answers each one's name by its id.
 */
async function addContent(
  t: TestNextly,
  ctx: PluginContext
): Promise<{ names: Map<string, string>; ids: Map<string, string> }> {
  const names = new Map<string, string>();
  for (const post of POSTS) {
    const created = await t.nextly.create({
      collection: "posts",
      data: { ...post, status: "published" },
    });
    names.set(String(created.item.id), post.slug);
  }
  const saved = await ctx.services.collections.withTransaction(tx =>
    putRedirect(ctx, tx, {
      locale: "en",
      origin: "person",
      source: "/old-alpha",
      target: "/blog/alpha",
    })
  );
  if (!("saved" in saved)) throw new Error("the redirect was refused");
  names.set(String(saved.saved.id), "redirect");
  for (const id of names.keys()) await checkedInTurn("posts", id);
  await contentDatesSettled();
  return {
    names,
    ids: new Map([...names].map(([id, name]) => [name, id])),
  };
}

/** The record, as `locale|path` → `collection:name`. */
async function recordByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(await recordedRows(ctx)).map(([at, holder]) => {
      const [collection, id] = holder.split(":");
      return [at, `${collection}:${names.get(id) ?? id}`];
    })
  );
}

/** The problem list's pages, as `name|locale` → the kinds found, sorted. */
async function problemsByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, string[]>> {
  return Object.fromEntries(
    (await readPages(ctx)).map(row => [
      `${names.get(row.subject.id) ?? row.subject.id}|${row.locale}`,
      row.problems.map(problem => problem.kind).sort(),
    ])
  );
}

/** The content dates, as `name|locale` → the row, its date as ISO text. */
async function datesByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, Record<string, unknown>>> {
  const rows = await ctx.db
    .select(contentDates)
    .orderBy(asc(ctx.db.table(contentDates).pageKey))
    .all();
  return Object.fromEntries(
    rows.map(row => [
      `${names.get(row.holderId) ?? row.holderId}|${row.locale}`,
      {
        pageKey: row.pageKey,
        holderCollection: row.holderCollection,
        holderId: row.holderId,
        fingerprint: row.fingerprint,
        changedAt: new Date(row.changedAt).toISOString(),
      },
    ])
  );
}

/** One page of a table's rows, as an archive reads it. */
interface Page {
  table: string;
  rows: Record<string, unknown>[];
}

/** Every page of every table the hook carries, `limit` rows at a time. */
async function exportAll(
  ctx: PluginContext,
  archive: PluginArchiveDeclaration,
  limit: number
): Promise<Page[]> {
  const pages: Page[] = [];
  for (const [table, declared] of Object.entries(archive.tables ?? {})) {
    let cursor: unknown = null;
    do {
      const page = await declared.export(ctx, {
        cursor: cursor as null,
        limit,
      });
      // Written to text and read back, as a file holds it.
      pages.push({ table, rows: JSON.parse(JSON.stringify(page.rows)) });
      cursor = page.cursor;
    } while (cursor !== null && pages.length < 50);
  }
  return pages;
}

/** Hand each page to its table's import, with the ids the import gave. */
async function importAll(
  ctx: PluginContext,
  archive: PluginArchiveDeclaration,
  pages: readonly Page[],
  ids: PluginArchiveIds
): Promise<void> {
  for (const page of pages) {
    const declared = archive.tables?.[page.table];
    if (declared === undefined) throw new Error(`no table ${page.table}`);
    await declared.import(ctx, { rows: page.rows, ids });
  }
}

describe.each(getConfiguredTestDialects())(
  "the SEO plugin's archive hook (%s)",
  dialect => {
    it("carries its content dates to another site by its ids, leaves its working state home, and rebuilds the rest", async () => {
      // --- The source site.
      const source = await boot(dialect);
      const sourceContent = await addContent(source.t, source.ctx);
      for (const [name, at] of Object.entries(DATES)) {
        await source.ctx.db
          .update(contentDates, { changedAt: new Date(at) })
          .where(
            eq(
              source.ctx.db.table(contentDates).holderId,
              sourceContent.ids.get(name) ?? ""
            )
          );
      }
      // Working state of the site's own, in each table that keeps it.
      await source.ctx.db.insert(notFoundLog, {
        pathKey: "a".repeat(64),
        locale: "en",
        path: "/nowhere",
        hits: 3,
        firstSeen: new Date(),
        lastSeen: new Date(),
        kind: "missing",
      });
      await source.ctx.db.insert(codeAddresses, {
        addressKey: "b".repeat(64),
        buildId: "build-1",
        path: "/about",
        recordedAt: new Date(),
      });
      expect((await noteRows(source.ctx)).length).toBeGreaterThan(0);

      const sourceRecord = await recordByName(source.ctx, sourceContent.names);
      const sourceProblems = await problemsByName(
        source.ctx,
        sourceContent.names
      );
      const sourceDates = await datesByName(source.ctx, sourceContent.names);
      // What the rebuild is to make again holds something to compare.
      expect(sourceRecord["en|/blog/alpha"]).toBe("posts:alpha");
      expect(sourceRecord["en|/old-alpha"]).toBe(`${REDIRECTS_SLUG}:redirect`);
      expect(Object.keys(sourceProblems).sort()).toEqual([
        "alpha|en",
        "beta|en",
        "gamma|en",
      ]);
      expect(sourceProblems["beta|en"].length).toBeGreaterThan(0);
      expect(sourceDates["alpha|en"].changedAt).toBe(DATES.alpha);

      const pages = await exportAll(source.ctx, source.archive, 2);
      // Paged: three dates take two pages; the working state, none.
      expect(pages.map(page => [page.table, page.rows.length])).toEqual([
        ["content_dates", 2],
        ["content_dates", 1],
        ["not_found", 0],
        ["notes", 0],
        ["code_addresses", 0],
      ]);
      await source.t.destroy();
      current = undefined;

      // --- The target site: the same content under ids of its own, and
      // none of what the hooks would have kept for it.
      const target = await boot(dialect);
      const targetContent = await addContent(target.t, target.ctx);
      await target.ctx.db
        .delete(addressClaims)
        .where(eq(target.ctx.db.table(addressClaims).kind, "address"));
      const { items } = await target.t.nextly.find({
        collection: PROBLEMS_SLUG,
        limit: 500,
      });
      for (const item of items as Array<{ id: string }>) {
        await target.t.nextly.delete({
          collection: PROBLEMS_SLUG,
          id: item.id,
        });
      }
      await target.ctx.db
        .delete(contentDates)
        .where(isNotNull(target.ctx.db.table(contentDates).id));
      expect(await recordedRows(target.ctx)).toEqual({});
      expect(await readPages(target.ctx)).toEqual([]);

      const ids: PluginArchiveIds = {
        id: (collection, id) => {
          const name = sourceContent.names.get(id);
          const mapped =
            name === undefined ? undefined : targetContent.ids.get(name);
          return collection === "posts" && mapped !== undefined ? mapped : id;
        },
        address: url => url,
        row: () => undefined,
      };
      await importAll(target.ctx, target.archive, pages, ids);
      const imported = await datesByName(target.ctx, targetContent.names);
      // Each date under the page's id here, keyed as a save would key it.
      expect(imported).toEqual(
        Object.fromEntries(
          Object.entries(sourceDates).map(([at, row]) => {
            const id = targetContent.ids.get(at.split("|")[0]) ?? "";
            return [
              at,
              {
                ...row,
                holderId: id,
                pageKey: pageDateKey({ collection: "posts", id }, "en"),
              },
            ];
          })
        )
      );
      // Written again, as a run that stopped part-way writes its batch
      // again: the same rows.
      await importAll(target.ctx, target.archive, pages, ids);
      expect(await datesByName(target.ctx, targetContent.names)).toEqual(
        imported
      );
      // None of the source's working state arrived.
      expect(await target.ctx.db.select(notFoundLog).all()).toEqual([]);
      expect(await target.ctx.db.select(codeAddresses).all()).toEqual([]);

      // --- The rebuild, as the run's end asks for it.
      await target.archive.rebuild?.(target.ctx, {
        runId: "run-under-test",
        kind: "import",
      });
      expect(await recordByName(target.ctx, targetContent.names)).toEqual(
        sourceRecord
      );
      expect(await problemsByName(target.ctx, targetContent.names)).toEqual(
        sourceProblems
      );
      // The full check kept each date that travelled: the content is the
      // one it was taken for.
      expect(await datesByName(target.ctx, targetContent.names)).toEqual(
        imported
      );
      // Lock rows aside, nothing but what the pages and redirect hold.
      expect(
        (await claimRows(target.ctx)).filter(row => row.kind !== "lock")
      ).toHaveLength(Object.keys(sourceRecord).length);
    });
  }
);
