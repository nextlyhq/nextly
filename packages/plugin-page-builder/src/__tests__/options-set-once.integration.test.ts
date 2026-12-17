/**
 * Options set once, on every configured dialect: a site states its remote
 * hosts, its document limits and its screen sizes in `pageBuilder({ … })`
 * alone, and its published route, which states none of them, draws its pages
 * under each. The route reads the hosts and limits from the started page
 * builder, and `loadSiteStyle` handed no `defaults` reads the code's site
 * style from it too. A route that states its own limits keeps them.
 *
 * @module __tests__/options-set-once.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import {
  createPublicBlocksPage,
  type BlocksPageConfig,
} from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The one statement of each option: in `pageBuilder`, and nowhere else. */
const OPTIONS = {
  remotePatterns: [
    { protocol: "https" as const, hostname: "cdn.allowed.test" },
  ],
  // Raised past the engine's twelve levels, for a site's deeply nested pages.
  limits: { ...DEFAULT_LIMITS, maxDepth: 16 },
  siteStyle: {
    breakpoints: {
      viewport: [{ id: "tablet", label: "Tablet", maxWidth: 777 }],
      container: [],
    },
  },
};

const heading = (id: string, text: string, extra: object = {}) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
  ...extra,
});

const image = (id: string, src: string) => ({
  id,
  type: "core/image",
  version: 1,
  props: { src, alt: id },
});

/** One image from a host the site allows, one from a host it does not. */
const HOSTS_AND_SIZES = [
  image("allowed", "https://cdn.allowed.test/a.png"),
  image("refused", "https://cdn.refused.test/b.png"),
  // Hidden at the site's one screen size, so its at-rule is in the page.
  heading("hidden", "Wide screens only", {
    visibility: { devices: { tablet: false } },
  }),
];

/**
 * A heading fourteen levels down: inside the site's limits, past the
 * engine's default depth, so it is drawn only under the site's limits.
 */
function nestedPastTheDefault(): object[] {
  let node: object = heading("deep", "Deep heading");
  for (let level = 13; level >= 1; level -= 1) {
    node = {
      id: `section-${String(level)}`,
      type: "core/section",
      version: 1,
      props: { as: "div" },
      slots: { children: [node] },
    };
  }
  return [heading("top", "Top heading"), node];
}

async function savePage(t: TestNextly, slug: string, nodes: object[]) {
  await t.nextly.create({
    collection: "pages",
    data: {
      title: slug,
      slug,
      content: { formatVersion: 1, kind: "page", nodes },
      status: "published",
    },
    overrideAccess: true,
  });
}

/**
 * The page at `slug` through a public route as a site writes it with every
 * option stated once: no hosts, limits, style context or site style defaults
 * of its own, only `own` where a case adds some.
 */
async function render(
  t: TestNextly,
  slug: string,
  own: Partial<BlocksPageConfig> = {}
): Promise<string> {
  const route = createPublicBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: t.nextly as never,
    siteStyles: {
      read: () => loadSiteStyle({ nextly: t.nextly }),
      singles: [SITE_STYLE_SLUG],
    },
    ...own,
  });
  const element = (await route.ContentPage({
    params: { slug: [slug] },
  })) as ReactElement;
  // Streamed to completion: an image resolves its picture asynchronously.
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return new Response(stream).text();
}

describe.each(getConfiguredTestDialects())(
  "options set once in pageBuilder() (%s)",
  (dialect: TestDialect) => {
    it("reach a published route that states none of them", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder(OPTIONS)],
        seedPublic: true,
      });
      current = t;
      await savePage(t, "hosts-and-sizes", HOSTS_AND_SIZES);
      await savePage(t, "nested", nestedPastTheDefault());

      const page = await render(t, "hosts-and-sizes");
      // remotePatterns: the allowed host is loaded, the other is not.
      expect(page).toContain("https://cdn.allowed.test/a.png");
      expect(page).not.toContain("https://cdn.refused.test/b.png");
      // siteStyle's screen sizes: the page hides its heading at 777px, the
      // size the site stated, not at a built-in one.
      expect(page).toContain("Wide screens only");
      expect(page).toMatch(
        /@media \(max-width: ?777px\)[^}]*\{[^}]*display: ?none/
      );

      // limits: the page is drawn to the site's sixteen levels.
      expect(await render(t, "nested")).toContain("Deep heading");

      // A route that states its own limits draws under them instead: the
      // engine's twelve levels, which cut the heading off.
      const own = await render(t, "nested", { limits: DEFAULT_LIMITS });
      expect(own).toContain("Top heading");
      expect(own).not.toContain("Deep heading");
    });
  }
);
