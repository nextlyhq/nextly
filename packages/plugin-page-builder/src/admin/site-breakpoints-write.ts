/**
 * The site style's write of its screen sizes, through Settings' route: the
 * one write the Single lets change them.
 *
 * The route merges the list onto the one stored by then itself, from the list
 * it was made from, and answers what it stored and what that replaced. A step
 * of the editor's history moves between those two: the list sent lacks what
 * someone else added since, so put forward again it would take that out.
 *
 * @module admin/site-breakpoints-write
 */
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_BREAKPOINTS_ROUTE_PATH,
  type SiteBreakpointsRequest,
  type SiteBreakpointsSaved,
} from "../library-contract";

/** The list as the route left it, and as it found it; `null` is the code's. */
export interface BreakpointsWritten {
  readonly stored: BreakpointSet | null;
  readonly replaced: BreakpointSet | null;
}

/**
 * Store `value`, made from `base`. Answers the two lists, or `undefined`
 * where the route said no list it replaced.
 */
export async function writeSiteBreakpoints(
  value: unknown,
  base: unknown
): Promise<BreakpointsWritten | undefined> {
  const answer = await writePluginRoute<{
    readonly item?: SiteBreakpointsSaved;
  }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_BREAKPOINTS_ROUTE_PATH,
    body: {
      breakpoints: value as BreakpointSet | null,
      ...(base === undefined ? {} : { base: base as BreakpointSet | null }),
    } satisfies SiteBreakpointsRequest,
    // Unload-safe, as the Single's update is: the browser finishes the write
    // if the page goes before it answers.
    keepalive: true,
  });
  const item = answer?.item;
  return item?.replaced === undefined
    ? undefined
    : { stored: item.breakpoints, replaced: item.replaced };
}
