/**
 * A button style's icon on the site's cached pages: a page whose buttons
 * wear the style is cached, the style's icon is changed and saved, and the
 * page read again shows the new icon, through the real path.
 *
 * A style's icon changes what a page draws, not only its CSS, so a page
 * cached before the change must be refreshed by it. The route is the one the
 * page-builder docs show for the site (`createPublicContentPage` over
 * `pageBuilderContent()`), every cached read it makes goes through nextly's
 * `cachedFind`, and the invalidation is the production adapter's
 * (`NextCacheRevalidator` over a `next/cache` that records the tags it
 * expires), as `cached-site-pages.integration.test.ts` sets them up. A save
 * refreshes the page when it expires a tag the page is cached under.
 *
 * @module __tests__/button-style-icon.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { NamedClass } from "@nextlyhq/blocks-engine";
import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { container } from "nextly";
import {
  NextCacheRevalidator,
  registerCachedRead,
  runRegisteredRead,
  type NextCacheModule,
} from "nextly/runtime";
import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pageBuilderContent } from "../page-content";
import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

const SLUG = "style-icon-page";

/** The style the page's buttons wear, with this icon. */
function arrowStyle(icon: string): NamedClass {
  return {
    id: "look-arrow",
    slug: "button-primary-with-arrow",
    label: "Primary with arrow",
    orderIndex: 10,
    blockType: "core/button",
    styles: {},
    icon,
  };
}

/** The tags each cached read was handed, while the page is being rendered. */
let recording: Set<string> | undefined;
/** Every tag the production revalidator asked `next/cache` to expire. */
const expired: string[] = [];
const nextCache: NextCacheModule = {
  revalidateTag: tag => {
    expired.push(tag);
  },
  revalidatePath: () => {},
};

/** The Lucide markup of an icon, as the page draws it, to tell two apart. */
const ARROW_PATH = 'd="M5 12h14"';
const PIN_PATH = 'cx="12" cy="10" r="3"';

describe.each(getConfiguredTestDialects())(
  "a button style's icon on a cached page (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** The tags the page is cached under, from its last render. */
    let pageTags = new Set<string>();

    async function render(): Promise<string> {
      const route = createPublicContentPage({
        ...pageBuilderContent({ nextly: t.nextly as never }),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
          siteStyles: {
            read: () => loadSiteStyle({ nextly: t.nextly as never }),
            singles: [SITE_STYLE_SLUG],
          },
          // The screen sizes a route needs to draw the site's styles at all.
          styleContext: {
            breakpoints: {
              viewport: [{ id: "base", label: "Desktop" }],
              container: [],
            },
          },
        },
      });
      recording = new Set();
      try {
        const element = (await route.ContentPage({
          params: { slug: [SLUG] },
        })) as ReactElement;
        // Drawn finished, as a build draws it: a Button resolves its link
        // and its icon before it draws.
        const { prelude } = await prerender(element);
        const html = await new Response(prelude).text();
        pageTags = recording;
        return html;
      } finally {
        recording = undefined;
      }
    }

    /** Store the site's classes, as the Design panel's class write does. */
    async function saveClasses(classes: readonly NamedClass[]): Promise<void> {
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { classes, _overwrite: true },
        overrideAccess: true,
      });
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
      });
      await saveClasses([arrowStyle("lucide:arrow-right")]);
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Style icon",
          slug: SLUG,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "styled",
                type: "core/button",
                version: 1,
                props: { label: "Styled", type: "button", iconPlace: "after" },
                classes: ["look-arrow"],
              },
              {
                id: "bare",
                type: "core/button",
                version: 1,
                props: {
                  label: "Bare",
                  type: "button",
                  iconPlace: "after",
                  icon: "none",
                },
                classes: ["look-arrow"],
              },
            ],
          },
          status: "published",
        },
        overrideAccess: true,
      });
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      await t?.destroy();
    });

    it("draws the style's icon on the button wearing it, and none on one set to No icon", async () => {
      const html = await render();
      const styled = html.slice(html.indexOf(">Styled"));
      expect(styled.slice(0, styled.indexOf("</button>"))).toContain(
        ARROW_PATH
      );
      const bare = html.slice(html.indexOf(">Bare"));
      expect(bare.slice(0, bare.indexOf("</button>"))).not.toContain("<svg");
    });

    it("refreshes the cached page when the style's icon is changed and saved, which then shows the new icon", async () => {
      const before = await render();
      expect(before).toContain(ARROW_PATH);
      expect(before).not.toContain(PIN_PATH);
      expired.length = 0;
      await saveClasses([arrowStyle("lucide:map-pin")]);
      // The save expired a tag the cached page carries, so the page is drawn
      // again rather than served as it was.
      expect(expired.some(tag => pageTags.has(tag))).toBe(true);
      const after = await render();
      expect(after).toContain(PIN_PATH);
      expect(after).not.toContain(ARROW_PATH);
    });
  }
);
