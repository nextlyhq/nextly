/**
 * The site style a published route serves: the package root's
 * `loadSiteStyle`, the stored document layered over the code's defaults.
 *
 * Its own module, apart from `site-style-storage`, because it is the
 * server-only entry the published render loads through; browser entries
 * reach `site-style-storage` directly.
 *
 * Design changes still waiting to be published are left out: a published
 * page draws the design as it was last published. A render the route grants
 * drafts (the builder's Preview) asks for them with `draft: true`.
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
import {
  offeredSiteBlocks,
  SITE_BLOCKS_SERVICE,
  siteCopyOf,
} from "@nextlyhq/blocks-react";

import { withRegisteredLooks } from "./core-looks";
import {
  codeSiteStyle,
  type SiteStyleData,
  type SiteStyleOptions,
} from "./site-style";
import {
  type loadSiteStyle as loadStoredSiteStyle,
  readPublishedSiteStyle,
  readStoredSiteStyle,
  resolvedSiteStyleOf,
} from "./site-style-storage";

/**
 * Where a started page builder offers the site style its code states
 * (`pageBuilder({ siteStyle })`), for {@link loadSiteStyle} to layer the
 * stored one over when a route hands it no `defaults`. The plugin's own
 * service, read through the instance because a production route's copy of
 * the plugin never starts.
 */
export const SITE_STYLE_CODE_SERVICE = "site-style-code";

/**
 * Config defaults, with every registered block's looks, and the stored
 * document layered on top, ready to hand to a route helper's `siteStyles`.
 *
 * The blocks are the site's: `blocks` where the host names them (a process
 * serving several sites passes `blocksOf(builder)`), else the blocks of the
 * site the process serves.
 *
 * The defaults are the site's too: `defaults` where the host hands them,
 * else, where the host names no `blocks`, the `siteStyle` given to the page
 * builder of the site the process serves. So a route states the site style
 * nowhere: its screen sizes, its tokens and every setting the code locks
 * come from `pageBuilder({ siteStyle })`, the one place they are written. A
 * host that names `blocks` names its site itself, and hands its `defaults`
 * as well: the process's page builder may be another site's, so its style
 * is never taken for them, in development or in a production build alike.
 */
export async function loadSiteStyle(
  args: Omit<Parameters<typeof loadStoredSiteStyle>[0], "defaults"> & {
    /**
     * The site style the site's code states, where the route should not
     * read it from the page builder. Not needed on a route serving the
     * process's own site: left out, with no `blocks` named,
     * `pageBuilder({ siteStyle })` is read, so the value is written once. A
     * route that names `blocks` hands its site's `siteStyle` here, as
     * before.
     */
    defaults?: SiteStyleOptions;
    readonly blocks?: Pick<BlockRegistryReader, "all">;
    /**
     * Whether the design changes still waiting to be published are drawn:
     * for a render a route says may draw drafts, as a route helper tells its
     * `siteStyles` provider (`read: ({ drafts }) => loadSiteStyle({ …,
     * draft: drafts })`). Absent or false: the design as published, which is
     * what a visitor gets.
     */
    readonly draft?: boolean;
  }
): Promise<SiteStyleData> {
  // Read as the server, whoever the page is drawn for: this returns only the
  // stored tokens, fonts, classes and breakpoints, which every published page
  // compiles into the public CSS a signed-out visitor is served. Nothing else
  // the Single's read permission guards (its version list, a version, a diff
  // or the autosave) is read here. The trust stays inside this loader; a
  // caller has no option to change it.
  const slug = args.slug === undefined ? {} : { slug: args.slug };
  const stored =
    args.draft === true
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
  const site =
    given !== undefined && siteCopyOf(given)?.started() !== false
      ? { blocks: given, siteStyle: undefined }
      : await processSite();
  // The code's site style: the host's own, else the process's page builder's
  // where the host named no blocks, so a route naming its site's blocks never
  // takes another site's style, whether or not its copy started.
  const defaults =
    args.defaults ?? (given === undefined ? site.siteStyle : undefined);
  return resolvedSiteStyleOf(
    stored,
    withRegisteredLooks(codeSiteStyle(defaults), site.blocks.all())
  );
}

/**
 * The blocks of the site the process serves, and the site style its page
 * builder's code states, from its instance. Refused, never answered empty,
 * when it has no page builder: the page would lose every look its blocks
 * supply.
 */
async function processSite(): Promise<{
  blocks: Pick<BlockRegistryReader, "all">;
  siteStyle: SiteStyleOptions | undefined;
}> {
  const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
  const plugins = (await getCachedNextly()).plugins;
  const offered = offeredSiteBlocks(plugins);
  if (offered !== undefined) {
    return { blocks: offered, siteStyle: offeredSiteStyle(plugins) };
  }
  throw new Error(
    "[page-builder] loadSiteStyle() reads the site's blocks from its page " +
      "builder, which this Nextly instance does not have installed. Pass " +
      "`blocks`, or install the page builder."
  );
}

/**
 * The site style the started page builder's code states, or `undefined`
 * where it states none or offers nothing of that shape (a page builder from
 * before it offered one).
 */
function offeredSiteStyle(
  plugins: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): SiteStyleOptions | undefined {
  const offered: unknown =
    plugins[SITE_BLOCKS_SERVICE.plugin]?.[SITE_STYLE_CODE_SERVICE];
  if (typeof offered !== "object" || offered === null) return undefined;
  const style = (offered as { siteStyle?: unknown }).siteStyle;
  return typeof style === "object" && style !== null ? style : undefined;
}
