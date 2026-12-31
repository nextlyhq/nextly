/**
 * The options both routes over `block-pages` share: the public one at
 * `/blocks`, and the preview one at `/preview/blocks` that adds a draft gate.
 *
 * One declaration, because the two routes draw the same documents and a page
 * that rendered differently at its preview address than at its public one
 * would preview something the public never sees.
 *
 * @module lib/block-pages-route
 */
import type { BlocksPageConfig } from "@nextlyhq/blocks-react/next";
import {
  loadSiteStyle,
  namedQueriesOf,
  pageBuilderCustomCss,
  pageBuilderImageCopies,
  SITE_STYLE_SLUG,
} from "@nextlyhq/plugin-page-builder";
import { notFoundLogged } from "@nextlyhq/plugin-seo/next";

import { pageBuilderPlugin } from "../../nextly.config";
import { pageTitle, siteReader, SITE_STYLE_CONTEXT } from "./site-content";
import { SITE_STYLE_DEFAULTS } from "./site-style-defaults";

/**
 * Where the public route is mounted, for canonical URLs: a preview's
 * canonical is the public address too, since that is where the page lives.
 *
 * `derived.canonical` is the entry's path within its collection, already
 * rooted (`/about/team`, or `/` for the collection's root entry), because the
 * helper resolves slugs and does not know which segment of the app it was
 * wired under. Prefixing is the host's job, and getting it wrong is how a page
 * comes to claim it lives somewhere nothing is served.
 */
const MOUNT = "/blocks";

/**
 * The mount plus the entry's own path.
 *
 * The root entry's path is `/`, and concatenating it would emit `/blocks/` for
 * a page Next serves at `/blocks` — a canonical that names a redirect rather
 * than the page describing itself.
 */
function canonicalFor(path: string): string {
  return path === "/" ? MOUNT : `${MOUNT}${path}`;
}

export const blockPagesRoute: BlocksPageConfig = {
  collections: ["block-pages"],
  field: "content",
  nextly: siteReader,
  // Where the route's catch-all is mounted, so a paginated list's links and
  // its `/page/1` redirect name `/blocks/...` rather than the site root.
  mountPath: MOUNT,
  // Stated even though it is this site's default language, because the read is
  // not the only thing it feeds: it is also what a `draft` decision compares a
  // preview token against, and a token always names a resolved locale rather
  // than a blank one.
  locale: "en",
  // This site's named queries, a list's custom sources: the page builder's
  // own, so a list here never resolves another site's served alongside.
  namedQueries: namedQueriesOf(pageBuilderPlugin),
  // Each image sized to where it sits, from this site's media.
  imageCopies: pageBuilderImageCopies(siteReader),
  // No `data`: a `core/collection-loop` reads through the route's public
  // reader, published entries and public fields only, as any visitor would.
  styleContext: SITE_STYLE_CONTEXT,
  // The CSS authors write for the site, a page or a block, through the page
  // builder's checker, the site's read through this page builder. Without it
  // the route draws none of it.
  customCss: pageBuilderCustomCss({ plugin: pageBuilderPlugin }),
  // Resolved per request: defaults with the stored Site Style layered on top.
  // The same statement the page-builder route makes, because both routes serve
  // documents of one engine and a site sheet that differed between them would
  // style one page two ways depending on its URL.
  siteStyles: {
    // A preview granted the drafts of what its page embeds draws the
    // design changes still waiting to be published too.
    read: ({ drafts }) =>
      loadSiteStyle({
        nextly: siteReader,
        defaults: SITE_STYLE_DEFAULTS,
        draft: drafts,
      }),
    // What that read depends on. A cached render is rebuilt only by a tag it
    // carries, and the Direct API read inside `read` contributes none, so the
    // single is named.
    singles: [SITE_STYLE_SLUG],
  },
  metadata: (entry, _context, derived) => ({
    // The document's own SEO title, else the page's own title, never a
    // heading its blocks offer: see `pageTitle`.
    title: pageTitle(entry, derived),
    description: derived.description,
    ...(derived.canonical
      ? { alternates: { canonical: canonicalFor(derived.canonical) } }
      : {}),
    ...(derived.image
      ? { openGraph: { images: [{ url: derived.image }] } }
      : {}),
  }),
  // A path this route has nothing for is answered not found through the SEO
  // plugin, which lists it under Redirects › Not found, once per request,
  // where the plugin is on. Logged here, where the route decides, rather than
  // from `app/not-found.tsx`, which Next.js renders for every page.
  notFound: notFoundLogged,
};
