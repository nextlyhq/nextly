/**
 * Your site's pages, each served at its own address: every page published in
 * the Page Builder, and `/` once a page is set as the homepage. Added by
 * `nextly plugins add @nextlyhq/plugin-page-builder`; it is yours to change.
 *
 * Visitors are served from the cache: each published address is built ahead
 * of time, and publishing refreshes the pages it changes. A preview link shows
 * the one draft it names to whoever opens it, and nobody else.
 *
 * An optional catch-all, so it answers `/` as well as `/about`: the site needs
 * no route file of its own for `/`, and must not have one beside this
 * (`src/app/page.tsx` or `src/app/(frontend)/page.tsx`), since two routes for
 * one address stop the build.
 *
 * https://nextlyhq.com/docs/page-builder#render-the-pages
 */
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import { getNextly } from "nextly";
import type {
  NextlyContentReader,
  NextlySingleReader,
  PublicSiteSettingsSource,
} from "nextly/runtime";
import { previewDraftGate } from "nextly/runtime";

import {
  loadSiteStyle,
  pageBuilderContent,
  pageBuilderCustomCss,
  pageBuilderFonts,
  pageBuilderImageCopies,
  pageBuilderLayouts,
  SITE_STYLE_SLUG,
} from "@nextlyhq/plugin-page-builder";

import nextlyConfig from "../../../../nextly.config";

type NextlyInstance = Awaited<ReturnType<typeof getNextly>>;

/**
 * Nextly, started on first use. Every read goes through it, so a page renders
 * whether or not anything else has started Nextly first: while `next build`
 * builds the pages, and on a server's first request.
 */
const instance = () => getNextly({ config: nextlyConfig });

// Annotated rather than inferred: without a contextual type these `args`
// parameters are implicitly `any`, which fails `next build` under strict mode.
const reader: NextlyContentReader &
  NextlySingleReader &
  PublicSiteSettingsSource & {
    media: Pick<NextlyInstance["media"], "findByID" | "copiesOf">;
  } = {
  find: async args => (await instance()).find(args),
  findByID: async args => (await instance()).findByID(args),
  // The site style and the other Singles a page reads.
  findSingle: async args => (await instance()).findSingle(args),
  // The site's name, address, logo and time zone a page shows.
  publicSiteSettings: async () => (await instance()).publicSiteSettings(),
  // Images that store a media id, and the resized copies they are drawn from.
  media: {
    findByID: async args => (await instance()).media.findByID(args),
    copiesOf: async args => (await instance()).media.copiesOf(args),
  },
};

/**
 * The page builder `nextly.config.ts` registers. The route draws the CSS
 * written for the whole site through it; without it, only each page's and
 * each block's.
 */
const pageBuilderPlugin = nextlyConfig.plugins.find(
  plugin => plugin.name === "@nextlyhq/plugin-page-builder"
);

const route = createPublicContentPage({
  ...pageBuilderContent(),
  pages: {
    collections: ["pages"],
    field: "content",
    nextly: reader,
    // The design saved in the editor: screen sizes, colours, fonts and
    // styles. Named so that saving it refreshes the cached pages.
    siteStyles: {
      read: ({ drafts }) => loadSiteStyle({ nextly: reader, draft: drafts }),
      singles: [SITE_STYLE_SLUG],
    },
    // Each page inside its header and footer.
    layouts: pageBuilderLayouts({ nextly: reader }),
    customCss: pageBuilderCustomCss({ plugin: pageBuilderPlugin }),
    // Each image downloaded at about the size it is drawn.
    imageCopies: pageBuilderImageCopies(reader),
    // The site's fonts from one stylesheet, cached by browsers for good,
    // rather than repeated in every page.
    ...pageBuilderFonts(),
    // Asked only on a preview link's request, which is never cached.
    draft: previewDraftGate(),
    // A link to another page of this site opens it without a full reload.
    // Count page views on each move, not only on the first load:
    // https://nextlyhq.com/docs/page-builder#links-that-move-without-a-reload
    links: "soft",
  },
  // What `/` shows until a page is set as the homepage, rather than "Page not
  // found". Kept out of search results, since it is not the site's own page.
  home: {
    fallback: () => (
      <main
        style={{ maxWidth: "40rem", margin: "0 auto", padding: "4rem 1.5rem" }}
      >
        <h1>Welcome to your new site</h1>
        <p>
          Build your homepage in the Page Builder, publish it and set it as the
          homepage. It is shown here from then on.
        </p>
        <p>
          <a href="/admin">Open the admin</a>
        </p>
      </main>
    ),
    metadata: { title: "Welcome", robots: { index: false } },
  },
});

/**
 * Every address a published page holds, and `/`. Next.js refuses an empty
 * list under Cache Components, so until something is published `/` is built
 * alone.
 */
export async function generateStaticParams(): Promise<
  Array<{ slug: string[] }>
> {
  const params = await route.generateStaticParams();
  return params.length > 0 ? params : [{ slug: [] }];
}

export const { generateMetadata } = route;
// Under Cache Components a page waits for its address, so the route says it
// may: https://nextlyhq.com/docs/page-builder#let-the-route-wait-for-its-page
export const instant = false;
export default route.ContentPage;
