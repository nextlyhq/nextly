/**
 * The Homepage Single as a page: what `/` shows while the site has no
 * homepage chosen among its pages.
 *
 * A site that served `/` from a Single before the homepage could be one of
 * its pages keeps it this way: the content route draws the Single while no
 * page is the homepage, and the page an author then sets as the homepage
 * takes `/` over. The browser suite's fixtures run this way, so the specs
 * that edit the Homepage Single and read `/` see it there.
 *
 * Access-enforced, matching what `/` was: `createPublicSinglePage` is the
 * cached twin, but it renders during `next build` and so needs a reachable
 * database, which this app deliberately does not require in order to build.
 *
 * @module lib/homepage-single
 */
import { createSinglePage } from "@nextlyhq/blocks-react/next";
import { pageBuilderLayouts } from "@nextlyhq/plugin-page-builder";

import {
  siteReader,
  SITE_STYLE_CONTEXT,
  SITE_STYLES,
  singleMetadata,
} from "./site-content";

export const homepageSingle = createSinglePage({
  slug: "homepage",
  // The `blocks()` field on the Homepage single. Named rather than guessed: a
  // wrong name renders a blank page instead of raising, which is the least
  // debuggable outcome available.
  field: "layout",
  nextly: siteReader,
  // Stated even though it is this site's default language: nothing infers
  // the default on your behalf, because inferring it means reading
  // configuration at request time and a reader may defer booting until its
  // first query.
  locale: "en",
  styleContext: SITE_STYLE_CONTEXT,
  siteStyles: SITE_STYLES,
  // The site's default header and footer, as the homepage page wears them,
  // so `/` keeps them whichever of the two draws it.
  layouts: pageBuilderLayouts({ nextly: siteReader }),
  metadata: singleMetadata,
});
