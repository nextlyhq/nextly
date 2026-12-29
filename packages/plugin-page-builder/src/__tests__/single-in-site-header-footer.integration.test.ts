/**
 * A Single's route draws the site's default header and footer, through the
 * same provider and the same resolution as every page.
 *
 * A Single (a landing page, a one-off page with a fixed address) names no
 * header or footer of its own: it wears the site's defaults while they are
 * set, and draws exactly as before while there are none. Rendered through
 * the real route helper (`createPublicSinglePage` with the plugin's
 * `pageBuilderLayouts()`), against a real instance, with the cached-read
 * function recording the tags each read is handed, as `page-parts` does for
 * pages.
 *
 * @module __tests__/single-in-site-header-footer.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicSinglePage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { container } from "nextly";
import { defineSingle, text } from "nextly/config";
import {
  NextCacheRevalidator,
  nextlySingleTags,
  registerCachedRead,
  runRegisteredRead,
  type NextCacheModule,
} from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  writeLayoutSettings,
} from "../default-layout/store";
import { blocks } from "../fields/blocksHelper";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";

const SLUGS = {
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

/** The Single under test: a landing page with a blocks field. */
const LANDING = "landing-page";

/**
 * A second Single whose own fields happen to share the page fields' names. A
 * Single names no header or footer of its own, so neither may choose its
 * parts, whatever its fields hold.
 */
const LOOKALIKE = "promo-page";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

const heading = (id: string, words: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: words, level: "h2" },
});

const pageDoc = (words: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [heading("body", words)],
});

/** The tags each cached read was handed, while a Single is being rendered. */
let recording: Set<string> | undefined;

/** Every tag the production revalidator asked `next/cache` to expire. */
const expired: string[] = [];

const nextCache: NextCacheModule = {
  revalidateTag: tag => {
    expired.push(tag);
  },
  revalidatePath: () => {},
};

describe.each(getConfiguredTestDialects())(
  "a Single draws the site's default header and footer (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** The site's main header, its footer, and another header. */
    let main = "";
    let siteFooter = "";
    let other = "";

    async function component(slug: string, words: string): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading(`${slug}-h`, words)],
            },
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    /** The site's default header and footer, as an author would choose them. */
    async function setDefault(
      header: string | null,
      footer: string | null
    ): Promise<void> {
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        {
          defaultHeader: header,
          noDefaultHeader: false,
          defaultFooter: footer,
          noDefaultFooter: false,
        }
      );
    }

    /**
     * Render a Single through the real route, recording what it is cached
     * under. `withLayouts: false` is the route as a site wrote it before.
     */
    async function render(
      slug: string,
      withLayouts = true
    ): Promise<{ html: string; tags: Set<string> }> {
      const route = createPublicSinglePage({
        slug,
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        ...(withLayouts
          ? { layouts: pageBuilderLayouts({ nextly: t.nextly }) }
          : {}),
      });
      recording = new Set();
      try {
        const element = (await route.SinglePage()) as ReactElement;
        return { html: renderToStaticMarkup(element), tags: recording };
      } finally {
        recording = undefined;
      }
    }

    beforeAll(async () => {
      container.registerSingleton(
        "cacheRevalidator",
        () => new NextCacheRevalidator(() => nextCache)
      );
      registerCachedRead(async (key, tags) => {
        const value = await runRegisteredRead(key);
        for (const tag of tags) recording?.add(tag);
        return value;
      }, true);

      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
        singles: [
          defineSingle({
            slug: LANDING,
            fields: [blocks({ name: "content" })],
          }),
          defineSingle({
            slug: LOOKALIKE,
            fields: [
              blocks({ name: "content" }),
              // Same names as a page's own part choices, holding what would
              // choose another header, or none, on a page.
              text({ name: "header" }),
              text({ name: "footer" }),
              text({ name: "noHeader" }),
              text({ name: "noFooter" }),
            ],
          }),
        ],
      });
      const mainHeader = await component("main-header", "Main header");
      const mainFooter = await component("main-footer", "Main footer");
      const otherHeader = await component("other-header", "Other header");
      main = mainHeader;
      siteFooter = mainFooter;
      other = otherHeader;
      await setDefault(mainHeader, mainFooter);

      await t.nextly.updateSingle({
        slug: LANDING,
        data: { content: pageDoc("Landing body"), _overwrite: true },
        overrideAccess: true,
      });
      await t.nextly.updateSingle({
        slug: LOOKALIKE,
        data: {
          content: pageDoc("Promo body"),
          header: otherHeader,
          noFooter: "true",
          _overwrite: true,
        },
        overrideAccess: true,
      });
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      await t?.destroy();
    });

    it("draws the default's header, the Single, then its footer", async () => {
      await setDefault(main, siteFooter);
      const { html } = await render(LANDING);

      const header = html.indexOf('<header data-nextly-region="header">');
      const body = html.indexOf("Landing body");
      const footer = html.indexOf('<footer data-nextly-region="footer">');
      expect(header).toBeGreaterThanOrEqual(0);
      expect(body).toBeGreaterThan(header);
      expect(footer).toBeGreaterThan(body);
      expect(html).toContain("Main header");
      expect(html).toContain("Main footer");
    });

    it("offers a Single no choice: its own fields never pick its parts", async () => {
      await setDefault(main, siteFooter);
      const { html } = await render(LOOKALIKE);

      expect(html).toContain("Main header");
      expect(html).not.toContain("Other header");
      expect(html).toContain("Promo body");
    });

    it("draws the Single exactly as before while the site has no default", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await setDefault(null, null);
      const drawn = await render(LANDING);
      const before = await render(LANDING, false);
      warn.mockRestore();

      expect(drawn.html).not.toContain("data-nextly-region");
      expect(drawn.html).toBe(before.html);
    });

    it("a change of default rebuilds the Single", async () => {
      await setDefault(main, siteFooter);
      const { tags } = await render(LANDING);
      for (const tag of nextlySingleTags(PAGE_BUILDER_SETTINGS_SLUG)) {
        expect(tags).toContain(tag);
      }

      expired.length = 0;
      await setDefault(other, siteFooter);
      expect(expired.some(tag => tags.has(tag))).toBe(true);
      expect((await render(LANDING)).html).toContain("Other header");
    });
  }
);
