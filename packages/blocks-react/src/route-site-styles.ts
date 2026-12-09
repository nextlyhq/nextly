/**
 * The site style a published route draws a page with, from what the host
 * states: its configured site style and its route's style context.
 *
 * Its own module, free of `next/*` and the CMS runtime, so the one answer the
 * route gives can be asked anywhere a page is drawn as the route draws it.
 *
 * @module route-site-styles
 */
import {
  breakpointsOrBuiltIn,
  type SiteSheetInput,
  type StyleCompileContext,
} from "@nextlyhq/blocks-engine";

import type { SiteStylesInput } from "./next-page-config";

/**
 * The site sheet input a route hands its renderer: the site's configured style
 * whole, compiled under the site's screen sizes.
 *
 * The sizes are the configured style's (a stated `null` kept), else the route
 * context's, else the engine's built-in ones (`breakpointsOrBuiltIn`), the fallback the editor's
 * canvas takes too, so a site stating none is drawn at the same sizes in both.
 * The configured style is always carried: dropping it for a site stating no
 * sizes lost the site's stored tokens and classes on its published pages.
 *
 * @experimental
 */
export function routeSiteStyles(
  configured: SiteStylesInput | undefined,
  styleContext: Pick<StyleCompileContext, "breakpoints"> | undefined
): SiteSheetInput {
  // The configured tier wherever it states anything, `null` included: a
  // stated null is the site's own "none", which the renderer reads as no
  // tiers, so only an unstated (`undefined`) tier falls through.
  const stated =
    configured?.breakpoints === undefined
      ? styleContext?.breakpoints
      : configured.breakpoints;
  return { ...configured, breakpoints: breakpointsOrBuiltIn(stated) };
}
