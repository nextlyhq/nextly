/**
 * What a coding tool reads before it builds a page, through the site's own command door, on every
 * configured database: the blocks and patterns there are, how a block is written, a page and its
 * waiting draft, and what the site offers its pages.
 *
 * What separates them from plausible broken ones: a read as trusted code shows somebody a draft or
 * a Layout that isn't theirs; one of the live page alone hides the draft the next change builds on;
 * custom CSS shown in a page would come back in a change that may not carry it; and an operation
 * that runs before the person's right to the pages is asked answers anybody.
 *
 * @module __tests__/page-tools-read.integration.test
 */

// Set before the site boots: sessions are signed with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { PATTERNS_SLUG } from "../collections/patterns";
import type {
  DescribeBlocksOutput,
  ListBlocksOutput,
  SiteContextOutput,
} from "../page-tools/reading-shapes";
import { pageBuilder } from "../plugin";
import { SITE_STYLE_SLUG } from "../site-style-storage";

import {
  done,
  EDITS_PAGES,
  heading,
  openSite,
  pageWith,
  readPage,
  refusal,
  run,
  someone,
  type Someone,
} from "./page-tools-harness";
import { created, unique } from "./transfer-harness";

describe.each(getConfiguredTestDialects())(
  "what a coding tool reads of pages (%s)",
  dialect => {
    let t: TestNextly;
    let author: Someone;
    /** May read the pages, and nothing else of the page builder's. */
    let reader: Someone;

    beforeAll(async () => {
      t = await openSite({ dialect, plugins: [pageBuilder()] });
      author = await someone(t, EDITS_PAGES);
      reader = await someone(t, ["read-pages"]);
    }, 120_000);

    afterAll(async () => {
      await t.destroy();
    });

    /** Every page of the list, as `who` reads on. */
    async function listedAll(who: Someone, input: object = {}) {
      const pages: ListBlocksOutput[] = [];
      let after: string | undefined;
      do {
        const page = await done<ListBlocksOutput>(
          run(who, "page-builder.list-blocks", {
            limit: 7,
            ...input,
            ...(after === undefined ? {} : { after }),
          })
        );
        pages.push(page);
        after = page.meta.next ?? undefined;
      } while (after !== undefined && pages.length < 60);
      return pages;
    }

    it("lists every block once and then the published patterns, a page at a time, to who may read them", async () => {
      const pattern = async (title: string, status: string) =>
        created(t, PATTERNS_SLUG, {
          title,
          slug: unique("pattern"),
          granularity: "section",
          status,
          content: {
            formatVersion: 1,
            kind: "pattern",
            nodes: [heading("p", title)],
          },
        });
      const shown = await pattern("Prices", "published");
      const draft = await pattern("Prices to come", "draft");

      const pages = await listedAll(author);
      const items = pages.flatMap(page => page.items);
      const names = items.map(({ name }) => name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain("core/heading");
      expect(items.find(({ name }) => name === shown)).toMatchObject({
        kind: "pattern",
        label: "Prices",
      });
      expect(names).not.toContain(draft);
      expect(pages.every(page => page.items.length <= 7)).toBe(true);

      // Somebody without the right to them is told that, and given every block all the same.
      const mine = await listedAll(reader);
      expect(mine.at(-1)?.note).toContain("may not read this site's patterns");
      expect(JSON.stringify(mine)).not.toContain(shown);
      expect(mine.flatMap(page => page.items).map(({ name }) => name)).toEqual(
        names.filter(name => name.includes("/"))
      );

      const found = await listedAll(author, { search: "Prices" });
      expect(
        found.flatMap(page => page.items).map(({ name }) => name)
      ).toContain(shown);
    });

    it("refuses a place in the list that it never gave", async () => {
      const refused = await refusal(
        run(author, "page-builder.list-blocks", { after: "block.x" })
      );
      expect(refused.data?.errors).toMatchObject([
        { path: "after", code: "INVALID_CURSOR" },
      ]);
    });

    it("describes several blocks at once, and names the ones there are none of", async () => {
      const { blocks, unknown } = await done<DescribeBlocksOutput>(
        run(author, "page-builder.describe-blocks", {
          names: ["core/heading", "acme/none", "core/button"],
        })
      );
      expect(blocks.map(({ name }) => name)).toEqual([
        "core/heading",
        "core/button",
      ]);
      expect(unknown).toEqual(["acme/none"]);
      const [described] = blocks;
      expect(described?.settings.level).toMatchObject({ type: "select" });
      expect(described?.settings.text).toBeDefined();
      expect(described?.example).toHaveProperty("text");
    });

    it("shows the draft that waits to who may change it, and the live page to who may only read", async () => {
      const id = await pageWith(t, [heading("a", "Live words")]);
      await t.nextly.update({
        collection: PAGES_SLUG,
        id,
        data: {
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [heading("a", "Words that wait")],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const mine = await readPage(author, id);
      expect(mine.nodes).toMatchObject([
        { id: "a", props: { text: "Words that wait" } },
      ]);
      expect(mine).toMatchObject({
        id,
        title: "Menu",
        blocks: 1,
        leftOut: [],
        _rev: expect.any(String),
        adminPath: `/admin/collections/pages/${id}`,
      });
      const theirs = await readPage(reader, id);
      expect(theirs.nodes).toMatchObject([
        { id: "a", props: { text: "Live words" } },
      ]);
      expect(JSON.stringify(theirs)).not.toContain("Words that wait");
    });

    it("leaves custom CSS and page code out, and says where there is any", async () => {
      const id = await pageWith(
        t,
        [heading("a", "One", { customCss: "selector { color: red }" })],
        {
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              heading("a", "One", { customCss: "selector { color: red }" }),
            ],
            settings: {
              customCss: ".menu { margin: 0 }",
              seo: { title: ["Menu"] },
            },
          },
        }
      );
      const page = await readPage(author, id);
      expect(page.customCss).toEqual(["page", "a"]);
      expect(page.settings).toEqual({ seo: { title: ["Menu"] } });
      expect(JSON.stringify(page.nodes)).not.toContain("color: red");
      expect(page.pageCode).toBe(false);
    });

    it("reads a page of many blocks on from where each answer stopped", async () => {
      const nodes = Array.from({ length: 400 }, (_, at) =>
        heading(`n${at}`, `Heading ${at} ${"word ".repeat(30)}`)
      );
      const id = await pageWith(t, nodes);
      const seen: string[] = [];
      let from: string | undefined;
      let answers = 0;
      do {
        const part = await readPage(
          author,
          id,
          from === undefined ? {} : { from }
        );
        expect(part.blocks).toBe(400);
        expect(JSON.stringify(part).length).toBeLessThan(45_000);
        seen.push(...part.nodes.map(node => String(node.id)));
        from = part.leftOut[0]?.from;
        answers += 1;
      } while (from !== undefined && answers < 20);
      expect(answers).toBeGreaterThan(1);
      expect(seen).toEqual(nodes.map(node => node.id));
    });

    it("answers a page that isn't there and one of another collection alike, and no one without the right", async () => {
      const layout = await created(t, LAYOUTS_SLUG, {
        title: "Wide",
        slug: unique("wide"),
        status: "published",
        areas: [],
      });
      const answers = await Promise.all(
        [crypto.randomUUID(), layout].map(id =>
          refusal(run(author, "page-builder.get-page", { id }))
        )
      );
      expect(answers[0]).toMatchObject({ status: 404, code: "NOT_FOUND" });
      expect(answers[1]?.message).toBe(answers[0]?.message);
    });

    it("tells what the site offers its pages, and only the Layouts and collections that are theirs", async () => {
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: {
            tokens: [
              {
                name: "color.brand",
                kind: "color",
                values: { light: "#123456" },
              },
            ],
          },
          classes: [
            { id: "c-card", slug: "card", orderIndex: 0, styles: {} },
            {
              id: "look:core/button:own",
              slug: "button-own",
              orderIndex: 1,
              blockType: "core/button",
              isDefault: true,
              styles: {},
            },
          ],
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const layout = await created(t, LAYOUTS_SLUG, {
        title: "Marketing",
        slug: unique("marketing"),
        status: "published",
        areas: [],
      });
      const context = await done<SiteContextOutput>(
        run(author, "page-builder.context", {})
      );
      expect(context.tokens?.items).toContainEqual({
        id: "color.brand",
        name: expect.any(String),
        kind: "color",
        values: { light: "#123456" },
      });
      const styles = context.styles?.items.map(({ id }) => id);
      expect(styles).toContain("c-card");
      expect(styles).not.toContain("look:core/button:own");
      expect(context.breakpoints?.items.length).toBeGreaterThan(0);
      expect(context.layouts?.items.map(({ id }) => id)).toContain(layout);
      const collections = context.collections?.items.map(({ id }) => id) ?? [];
      expect(collections).toContain(PAGES_SLUG);
      expect(collections.some(id => id.startsWith("nx_"))).toBe(false);

      const theirs = await done<SiteContextOutput>(
        run(reader, "page-builder.context", {})
      );
      expect(theirs.layouts).toMatchObject({
        items: [],
        note: expect.stringContaining("may not read this site's Layouts"),
      });
      expect(theirs.collections?.items.map(({ id }) => id)).not.toContain(
        LAYOUTS_SLUG
      );
      // One part alone, after the item they have.
      const rest = await done<SiteContextOutput>(
        run(author, "page-builder.context", {
          part: "tokens",
          after: context.tokens?.items[0]?.id,
        })
      );
      expect(Object.keys(rest)).toEqual(["tokens"]);
      expect(rest.tokens?.items).toEqual(context.tokens?.items.slice(1));
    });
  }
);
