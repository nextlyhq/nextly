// @vitest-environment jsdom
/**
 * The style guide is a view of the editor, never a page: on every configured
 * dialect, opening it over a canvas drawn with the site's real style asks
 * nothing of the server and writes nothing, and afterwards the site's page
 * list, its public addresses and its stored style are what they were. No
 * "style-guide" address is served, before or after.
 *
 * @module __tests__/style-guide-not-published.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  BuilderShell,
  Canvas,
  StyleGuideButton,
} from "@nextlyhq/builder/shell";
import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageBuilder } from "../plugin";
import { siteSheet, type SiteStyleData } from "../site-style";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

let current: TestNextly | undefined;

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const HOST_DEFAULTS = {
  breakpoints: { viewport: [{ id: "base", label: "Desktop" }], container: [] },
} satisfies SiteStyleData;

const PAGE = {
  formatVersion: 1 as const,
  kind: "page" as const,
  nodes: [
    {
      id: "title",
      type: "core/heading",
      version: 1,
      props: { text: "Welcome", level: "h2" },
    },
  ],
};

function routeOf(t: TestNextly) {
  return createPublicBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: t.nextly as never,
    blocks: createBlockResolver(coreBlocks),
    styleContext: { breakpoints: HOST_DEFAULTS.breakpoints },
    siteStyles: {
      read: () => loadSiteStyle({ nextly: t.nextly, defaults: HOST_DEFAULTS }),
      singles: [SITE_STYLE_SLUG],
    },
  });
}

/** The site as a visitor and the admin see it: its pages, addresses and style. */
async function siteNow(t: TestNextly) {
  const pages = await t.nextly.find({
    collection: "pages",
    overrideAccess: true,
    depth: 0,
    limit: 200,
  });
  const style = (await t.nextly.findSingle({
    slug: SITE_STYLE_SLUG,
    overrideAccess: true,
  })) as Record<string, unknown>;
  const route = routeOf(t);
  return {
    pages: (pages.items as Record<string, unknown>[])
      .map(row => `${String(row.id)} ${String(row.slug)} ${String(row.status)}`)
      .sort(),
    addresses: (await route.generateStaticParams?.())?.map(p =>
      p.slug.join("/")
    ),
    style: JSON.stringify({ ...style, updatedAt: undefined }),
  };
}

/** Whether a public address is served, or answered as not found. */
async function served(t: TestNextly, slug: string): Promise<boolean> {
  try {
    await routeOf(t).ContentPage({ params: { slug: [slug] } });
    return true;
  } catch (error) {
    if (String((error as { digest?: unknown }).digest).includes("404")) {
      return false;
    }
    throw error;
  }
}

describe.each(getConfiguredTestDialects())(
  "the style guide is never published (%s)",
  (dialect: TestDialect) => {
    it("leaves the page list, the addresses and the stored style as they were", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      current = t;
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: PAGE,
          status: "published",
        },
        overrideAccess: true,
      });
      const before = await siteNow(t);
      expect(await served(t, "style-guide")).toBe(false);

      // The editor as a host draws it: the canvas, with the site's style.
      const style = await loadSiteStyle({
        nextly: t.nextly,
        defaults: HOST_DEFAULTS,
      });
      const fetched = vi.spyOn(globalThis, "fetch");
      render(
        createElement(
          BuilderShell,
          { inspector: createElement(StyleGuideButton) },
          createElement(Canvas, {
            document: PAGE,
            siteStyles: siteSheet(style),
          })
        )
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
      });
      expect(screen.getByRole("region", { name: "Style guide" })).toBeTruthy();
      // Opening it asks the server for nothing, so it can store nothing.
      expect(fetched).not.toHaveBeenCalled();

      expect(await siteNow(t)).toEqual(before);
      expect(before.addresses).not.toContain("style-guide");
      expect(await served(t, "style-guide")).toBe(false);
    });
  }
);
