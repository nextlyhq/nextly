/**
 * The site style a published route serves: the package root's
 * `loadSiteStyle`, the stored document layered over the code's defaults.
 *
 * Its own module, apart from `site-style-storage`, because it is the
 * server-only entry the published render loads through; browser entries
 * reach `site-style-storage` directly.
 *
 * Design changes still waiting to be published are left out: a published
 * page draws the design as it was last published. A route serving the
 * builder's Preview asks for them with `draft: "preview"`.
 *
 * The defaults a host hands it are its own config, which names none of the
 * looks its blocks supply (a Section's Hero, an Image's Circle). The canvas
 * adds those to its class library, so this load adds the same set, from the
 * same function, or a block wearing one is drawn styled on the canvas and
 * plain on the page. The host changes nothing.
 *
 * @module site-style-load
 */
import type { BlockRegistryReader } from "@nextlyhq/blocks-engine";
import { offeredSiteBlocks, siteCopyOf } from "@nextlyhq/blocks-react";

import { withRegisteredLooks } from "./core-looks";
import { codeSiteStyle, type SiteStyleData } from "./site-style";
import {
  type loadSiteStyle as loadStoredSiteStyle,
  readPublishedSiteStyle,
  readStoredSiteStyle,
  resolvedSiteStyleOf,
} from "./site-style-storage";

/**
 * Whether a render draws the design changes still waiting to be published.
 *
 * - `"preview"`: only on a render a preview link opened that asks for the
 *   drafts of what its page embeds, as the builder's Preview does; every
 *   other request, a visitor's included, gets the published design. Reads
 *   the request's preview cookie, so it is for a route rendered per request,
 *   never one whose read is cached for everyone.
 * - `true`: always, for a route only authors reach.
 * - `false` or absent: never.
 */
export type SiteStyleDrafts = boolean | "preview";

/** Whether this render draws the waiting design changes. */
async function draftsDrawn(
  drafts: SiteStyleDrafts | undefined
): Promise<boolean> {
  if (drafts !== "preview") return drafts === true;
  // Imported when asked: the preview session reads the request's cookies,
  // which only a per-request render has.
  const { readPreviewSession } = await import("nextly/runtime");
  return (await readPreviewSession())?.embeddedDrafts === true;
}

/**
 * Config defaults, with every registered block's looks, and the stored
 * document layered on top, ready to hand to a route helper's `siteStyles`.
 *
 * The blocks are the site's: `blocks` where the host names them (a process
 * serving several sites passes `blocksOf(builder)`), else the blocks of the
 * site the process serves.
 */
export async function loadSiteStyle(
  args: Parameters<typeof loadStoredSiteStyle>[0] & {
    readonly blocks?: Pick<BlockRegistryReader, "all">;
    /**
     * Whether the design changes still waiting to be published are drawn
     * ({@link SiteStyleDrafts}). Absent: the published design only.
     */
    readonly draft?: SiteStyleDrafts;
  }
): Promise<SiteStyleData> {
  // Read as the server, whoever the page is drawn for: this returns only the
  // stored tokens, fonts, classes and breakpoints, which every published page
  // compiles into the public CSS a signed-out visitor is served. Nothing else
  // the Single's read permission guards (its version list, a version, a diff
  // or the autosave) is read here. The trust stays inside this loader; a
  // caller has no option to change it.
  const slug = args.slug === undefined ? {} : { slug: args.slug };
  const stored = (await draftsDrawn(args.draft))
    ? await readStoredSiteStyle({
        nextly: args.nextly,
        overrideAccess: true,
        ...slug,
      })
    : await readPublishedSiteStyle({ nextly: args.nextly, ...slug });
  // The looks are taken after the read, not before it: a host's reader may
  // start the site on its first read, and the site's plugins register their
  // blocks as it starts.
  // Blocks bound to a page builder that did not start in this module copy
  // (a production route's) are read from the started site, as a route
  // reads them.
  const given = args.blocks;
  const blocks =
    given !== undefined && siteCopyOf(given)?.started() !== false
      ? given
      : await processSiteBlocks();
  return resolvedSiteStyleOf(
    stored,
    withRegisteredLooks(codeSiteStyle(args.defaults), blocks.all())
  );
}

/**
 * The blocks of the site the process serves, from its instance. Refused,
 * never answered empty, when it has no page builder: the page would lose
 * every look its blocks supply.
 */
async function processSiteBlocks(): Promise<Pick<BlockRegistryReader, "all">> {
  const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
  const offered = offeredSiteBlocks((await getCachedNextly()).plugins);
  if (offered !== undefined) return offered;
  throw new Error(
    "[page-builder] loadSiteStyle() reads the site's blocks from its page " +
      "builder, which this Nextly instance does not have installed. Pass " +
      "`blocks`, or install the page builder."
  );
}
