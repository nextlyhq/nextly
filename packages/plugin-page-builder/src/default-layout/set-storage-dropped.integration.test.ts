/**
 * The header & footer sets' storage is gone, on a real instance on every
 * dialect: no sets table, no set column on a page and none in the settings,
 * read with SQL, while each page still draws its header and footer through
 * the real route, from its own choices and the site's defaults.
 *
 * A fresh site's starter header and footer are seeded straight into the
 * site's defaults, with no set between. An existing site's drop of the old
 * table and columns, through `nextly migrate:create` and `nextly migrate`
 * with consent, is the upgrade gate's (`apps/playground/upgrade-gate`).
 *
 * @module default-layout/set-storage-dropped.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { registerCachedRead, runRegisteredRead } from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { PAGES_SLUG } from "../collections/pages";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";

import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { readLayoutSettings } from "./store";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

/** The text inside the drawn header, or footer; empty when none is drawn.
 * The region carries the site's and the part's own style sheets, and the
 * words drawn; the sheets say how it draws, so they are not its text. */
const regionText = (html: string, part: "header" | "footer") =>
  new RegExp(`<${part} data-nextly-region="${part}">(.*?)</${part}>`, "s")
    .exec(html)?.[1]
    ?.replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, "")
    .trim() ?? "";

describe.each(getConfiguredTestDialects())(
  "the header & footer sets' storage, dropped (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    beforeAll(() => {
      // Reading straight through: these tests are about what is drawn.
      registerCachedRead(async key => runRegisteredRead(key), true);
    });

    afterAll(() => {
      registerCachedRead(async () => undefined, false);
    });

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
      });
      return current;
    }

    /** The registered table names of the pages and the settings. */
    async function tables(t: TestNextly) {
      const collections = t.getService(
        "collectionRegistryService"
      ) as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const singles = t.getService("singleRegistryService") as unknown as {
        getSingleBySlug(slug: string): Promise<{ tableName: string } | null>;
      };
      const pages = (await collections.getCollectionBySlug(PAGES_SLUG))
        ?.tableName;
      const settings = (
        await singles.getSingleBySlug(PAGE_BUILDER_SETTINGS_SLUG)
      )?.tableName;
      if (pages === undefined || settings === undefined) {
        throw new Error("the pages or the settings are not registered");
      }
      return {
        sets: await collections.getCollectionBySlug("layouts"),
        pages,
        settings,
      };
    }

    /** Whether a select naming `columns` of `table` runs: a gone column fails. */
    async function selects(
      t: TestNextly,
      table: string,
      columns: readonly string[]
    ): Promise<boolean> {
      const name = (part: string) =>
        dialect === "mysql" ? `\`${part}\`` : `"${part}"`;
      try {
        await t.adapter.executeQuery(
          `SELECT ${columns.map(name).join(", ")} FROM ${name(table)} WHERE 1 = 0`
        );
        return true;
      } catch {
        return false;
      }
    }

    /** Draw one page through the real route: its header and footer text. */
    async function drawn(
      t: TestNextly,
      slug: string
    ): Promise<{ header: string; footer: string }> {
      const route = createPublicBlocksPage({
        collections: [PAGES_SLUG],
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        layouts: pageBuilderLayouts({ nextly: t.nextly }),
      });
      const element = (await route.ContentPage({
        params: { slug: [slug] },
      })) as ReactElement;
      // Streamed to the end: a header's menu is drawn asynchronously.
      const stream = await renderToReadableStream(element, {
        onError(error) {
          throw error;
        },
      });
      await stream.allReady;
      const html = await new Response(stream).text();
      return {
        header: regionText(html, "header"),
        footer: regionText(html, "footer"),
      };
    }

    async function component(
      t: TestNextly,
      title: string,
      area: "header" | "footer"
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: COMPONENTS_SLUG,
          data: {
            title,
            slug: title.toLowerCase().replace(/\s+/g, "-"),
            area,
            status: "published",
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading(`${area}-text`, title)],
            },
          },
          overrideAccess: true,
        })
      );
    }

    async function page(
      t: TestNextly,
      slug: string,
      parts: Record<string, unknown> = {}
    ): Promise<void> {
      await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title: slug,
          slug,
          status: "published",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [heading(`${slug}-body`, `Body of ${slug}`)],
          },
          ...parts,
        },
        overrideAccess: true,
      });
    }

    it("keeps no sets table and no set column, and keeps each part's own", async () => {
      const t = await boot();
      const { sets, pages, settings } = await tables(t);
      expect(sets).toBeNull();
      expect(await t.adapter.tableExists("dc_layouts")).toBe(false);
      expect(await selects(t, pages, ["layout"])).toBe(false);
      expect(await selects(t, pages, ["no_header_footer"])).toBe(false);
      for (const column of [
        "default_layout",
        "seeded_layout",
        "default_layout_changed_by",
      ]) {
        expect(await selects(t, settings, [column]), column).toBe(false);
      }
      // The control: the columns each part is chosen in are read the same way.
      expect(
        await selects(t, pages, ["header", "no_header", "footer", "no_footer"])
      ).toBe(true);
      expect(
        await selects(t, settings, [
          "default_header",
          "no_default_header",
          "default_footer",
          "no_default_footer",
        ])
      ).toBe(true);
    });

    it("seeds a fresh site's starter straight into its default header and footer", async () => {
      const t = await boot();
      const { parts } = await readLayoutSettings(t.nextly, {
        settings: PAGE_BUILDER_SETTINGS_SLUG,
      });
      expect(parts.defaultHeader).not.toBeNull();
      expect(parts.defaultFooter).not.toBeNull();
      const starter = await t.nextly.findByID({
        collection: COMPONENTS_SLUG,
        id: parts.defaultHeader ?? "",
        overrideAccess: true,
      });
      expect(starter).toMatchObject({
        title: "Starter header",
        status: "published",
      });
    });

    it("draws each page's header and footer from its own choices and the site's defaults", async () => {
      const t = await boot();
      const promo = await component(t, "Promo header", "header");
      await page(t, "follows-the-site");
      await page(t, "black-friday", { header: promo, noFooter: true });

      const follows = await drawn(t, "follows-the-site");
      expect(follows.header).toContain("Your site name");
      expect(follows.footer).not.toBe("");

      expect(await drawn(t, "black-friday")).toEqual({
        header: "Promo header",
        footer: "",
      });
    });
  }
);
