/**
 * The site's fonts as a stylesheet of their own: the address a published
 * page links them from, and the route that serves them there.
 *
 * Addressed by the name of the stylesheet's bytes, so it is cached as
 * immutable: a change to the site's fonts makes a new address, and the pages
 * that linked the old one are drawn again under the site style's tag. A page
 * cached from before a change asks for the old address until then, and is
 * sent on to the current one, so its fonts never drop.
 *
 * Served at the site's root under `/_site/`, which `withNextly` forwards to
 * the API handler, where this route is mounted at the root.
 *
 * @module site-fonts/stylesheet
 * @experimental
 */
import { getCachedNextly, type PluginRoute } from "@nextlyhq/plugin-sdk";

import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

/** The file under `/_site/` a stylesheet is served as, by the name of its bytes. */
const FONTS_FILE = /^fonts\.([0-9a-z]+)\.css$/;

/** Where the stylesheet named `contentHash` is served, from the site's root. */
function fontsAddress(contentHash: string): string {
  return `/_site/fonts.${contentHash}.css`;
}

/**
 * A pages route's option to link the site's fonts from the stylesheet this
 * plugin serves (`fontsStylesheet`), rather than carry them in every page:
 *
 * ```ts
 * createPublicContentPage({ pages: { ...pages, ...pageBuilderFonts() } });
 * ```
 *
 * Needs `withNextly` in `next.config`, which forwards `/_site/` to the API
 * handler.
 *
 * @experimental
 */
export function pageBuilderFonts(): {
  readonly fontsStylesheet: (contentHash: string) => string;
} {
  return { fontsStylesheet: fontsAddress };
}

/** What the route answers with: the current stylesheet's bytes and name. */
type FontsSheet = { readonly css: string; readonly contentHash: string };

/** A response the browser and every cache on the way keep nowhere. */
function uncached(body: string | null, init: ResponseInit): Response {
  return new Response(body, {
    ...init,
    headers: { "Cache-Control": "no-store", ...init.headers },
  });
}

/**
 * The route serving the site's fonts stylesheet: the current one by its name,
 * kept for a year as immutable; an older name sent on to the current one; and
 * nothing where the site self-hosts no font. `read` gives the current
 * stylesheet, as a published page would link it.
 */
export function siteFontsStylesheetRoute(
  read: () => Promise<FontsSheet> = readPublishedFonts
): PluginRoute {
  return {
    method: "GET",
    path: "/_site/:file",
    mount: "root",
    public: true,
    handler: async (_req, ctx) => {
      const asked = FONTS_FILE.exec(ctx.params.file ?? "")?.[1];
      if (asked === undefined) return uncached("Not found", { status: 404 });
      const current = await read();
      if (current.css === "") return uncached("Not found", { status: 404 });
      if (current.contentHash !== asked) {
        // Relative, so the app's base path, whatever it is, stays on it.
        return uncached(null, {
          status: 307,
          headers: { Location: `fonts.${current.contentHash}.css` },
        });
      }
      return new Response(current.css, {
        status: 200,
        headers: {
          "Content-Type": "text/css; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    },
  };
}

/**
 * The published site's fonts stylesheet, read as the site's pages route
 * reads them: the site style this plugin keeps, through the process's
 * Direct API, each self-hosted font at its file's current version.
 */
async function readPublishedFonts(): Promise<FontsSheet> {
  const { siteFontsSheet } = await import("@nextlyhq/blocks-react/next");
  // Through the plugin SDK's accessor, the started instance.
  const nextly = await getCachedNextly();
  const reader = {
    find: async (args: Parameters<typeof nextly.find>[0]) =>
      await nextly.find(args),
    findByID: async (args: Parameters<typeof nextly.findByID>[0]) =>
      await nextly.findByID(args),
    findSingle: async (args: Parameters<typeof nextly.findSingle>[0]) =>
      await nextly.findSingle(args),
    media: {
      findByID: async (args: Parameters<typeof nextly.media.findByID>[0]) =>
        await nextly.media.findByID(args),
    },
  };
  return await siteFontsSheet({
    collections: [],
    field: "content",
    nextly: reader,
    siteStyles: {
      read: async ({ drafts }) =>
        await loadSiteStyle({ nextly: reader, draft: drafts }),
      singles: [SITE_STYLE_SLUG],
    },
  });
}
