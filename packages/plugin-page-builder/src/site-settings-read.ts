/**
 * What Settings reads before it draws: whether the caller may change the
 * site's settings, its homepage, header and footer default, its screen sizes
 * (and where they come from: the site's code, a change saved here, or a lock
 * in code), its CSS variable prefix, and the breakpoint removals still
 * holding what they removed.
 *
 * Its own module, apart from the breakpoint writes in `site-settings`, which
 * it reads the removals through.
 *
 * @module site-settings-read
 */
import { getCachedNextly } from "@nextlyhq/plugin-sdk";

import type { DefaultLayoutDirectApi } from "./default-layout/store";
import {
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "./library-contract";
import {
  MANAGE_SITE,
  removalStatuses,
  type BreakpointRemoval,
  type SiteSettingsRouteContext,
} from "./site-settings";
import {
  resolveSiteStyle,
  siteBreakpoints,
  siteCssPrefix,
  siteSetting,
  type SiteStyleData,
} from "./site-style";
import { readSiteStyleRecord } from "./site-style-record";
import {
  readStoredSiteStyleVersioned,
  SITE_STYLE_SLUG,
} from "./site-style-storage";

/** What a caller who may not manage the site is told: nothing about it. */
const NOTHING: SiteSettingsRead = {
  mayManageSite: false,
  breakpoints: null,
};

/**
 * What the Site tab shows, and what this caller may change there: the site
 * permission offers the tab.
 */
export async function readSiteSettings(
  ctx: SiteSettingsRouteContext,
  nextly: Pick<DefaultLayoutDirectApi, "find" | "findSingle">,
  /** The configured site style, which the stored breakpoints sit over. */
  defaults?: SiteStyleData,
  /** How the installed plugin carries removals out, to report the open ones. */
  removal?: BreakpointRemoval
): Promise<SiteSettingsRead> {
  const { caller } = ctx;
  if (caller === null) return NOTHING;
  if (!(await caller.can(MANAGE_SITE.action, MANAGE_SITE.resource))) {
    return NOTHING;
  }
  // The breakpoints as the canvas resolves them, read as the server past
  // Design's read: the site permission admits their write, so it admits seeing
  // them. The stored record is kept apart, so the prefix says which tier set it.
  const { stored } = await readStoredSiteStyleVersioned({
    nextly,
    overrideAccess: true,
    // The Single the route writes, renamed or not.
    slug: ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG,
  });
  const record = readSiteStyleRecord(stored);
  // Through `siteBreakpoints`: a site stating none lists the built-in sizes.
  const breakpoints = siteBreakpoints(resolveSiteStyle(defaults, record));
  const fromCode = siteSetting("breakpoints", defaults, record);
  const read = await removalStatuses(removal);
  return {
    mayManageSite: true,
    breakpoints,
    breakpointsFromCode: {
      ...(fromCode.code === undefined ? {} : { code: fromCode.code }),
      changed: fromCode.changed,
      locked: fromCode.locked,
    },
    prefix: siteCssPrefix(defaults, record),
    ...(read === undefined
      ? {}
      : { removals: read.removals, undoable: read.undoable }),
  };
}

/**
 * The route the Site tab reads before it draws. Authenticated, with no
 * required permission: the permission is what it reports on, and gating the
 * question on the answer would refuse exactly the authors it tells "no".
 */
export function siteSettingsRoute(
  defaults?: SiteStyleData,
  removal?: BreakpointRemoval
): {
  method: "GET";
  checksAccess: true;
  path: string;
  handler: (req: Request, ctx: SiteSettingsRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: SITE_SETTINGS_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    handler: async (_req, ctx) =>
      Response.json(
        await readSiteSettings(ctx, await getCachedNextly(), defaults, removal)
      ),
  };
}
