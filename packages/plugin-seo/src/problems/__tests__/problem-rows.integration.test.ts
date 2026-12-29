/**
 * The rows the problem list keeps, on every configured dialect: one per
 * page and language, whatever the pages are titled. Pages titled alike,
 * such as several that fall back to the site's name, checked at once (a
 * bulk save, or a save beside the full check) each keep their row.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext, PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { seoPlugin } from "../../plugin";
import { PROBLEMS_SLUG, savePage, type PageRow } from "../store";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The SEO plugin, handing over the context it starts with. */
function seoWithContext(seen: { ctx?: PluginContext }): PluginDefinition {
  const plugin = seoPlugin({ collections: [] });
  return {
    ...plugin,
    init(ctx) {
      seen.ctx = ctx;
      return plugin.init?.(ctx);
    },
  };
}

async function boot(dialect: TestDialect): Promise<PluginContext> {
  const seen: { ctx?: PluginContext } = {};
  current = await createTestNextly({
    dialect,
    plugins: [seoWithContext(seen)],
  });
  if (!seen.ctx) throw new Error("the SEO plugin never started");
  return seen.ctx;
}

/** A checked page of `posts`, titled `title`. */
function pageRow(id: string, title: string): PageRow {
  return {
    subject: { type: "posts", id, label: title, detail: `/blog/${id}` },
    locale: "en",
    title,
    description: "One of several pages that share a title.",
    problems: [],
    checkedAt: new Date().toISOString(),
  };
}

/** The pages the list keeps a row for, by id and title. */
async function keptPages(ctx: PluginContext): Promise<[unknown, unknown][]> {
  const { data } = await ctx.services.ownCollections.listEntries(
    ctx.self.collections[PROBLEMS_SLUG] ?? PROBLEMS_SLUG,
    {
      where: { kind: { equals: "page" } },
      pagination: { limit: 100, page: 1 },
      depth: 0,
    }
  );
  return (data as { holderId?: unknown; title?: unknown }[])
    .map((row): [unknown, unknown] => [row.holderId, row.title])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

/** Six pages, every one titled the same. */
const IDS = ["p1", "p2", "p3", "p4", "p5", "p6"];
const TITLE = "Acme | Running shoes";

describe.each(getConfiguredTestDialects())(
  "the problem list's rows (%s)",
  (dialect: TestDialect) => {
    it("keeps one row per page for pages titled alike, checked at once", async () => {
      const ctx = await boot(dialect);

      await Promise.all(IDS.map(id => savePage(ctx, pageRow(id, TITLE))));

      expect(await keptPages(ctx)).toEqual(IDS.map(id => [id, TITLE]));
    });

    it("keeps a page's one row when it is checked again under another title", async () => {
      const ctx = await boot(dialect);

      await savePage(ctx, pageRow("p1", TITLE));
      await savePage(ctx, pageRow("p2", TITLE));
      await savePage(ctx, pageRow("p1", "Acme | Trail shoes"));

      expect(await keptPages(ctx)).toEqual([
        ["p1", "Acme | Trail shoes"],
        ["p2", TITLE],
      ]);
    });
  }
);
