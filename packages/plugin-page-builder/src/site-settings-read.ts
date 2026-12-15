/**
 * What Settings reads before it draws: whether the caller may change the
 * site's settings, its homepage, header and footer default, its screen sizes
 * (and where they come from: the site's code, a change saved here, or a lock
 * in code), its CSS variable prefix, the breakpoint removals still holding
 * what they removed, and why the header & footer conversion has not finished,
 * when it has not.
 *
 * Its own module, apart from the breakpoint writes in `site-settings`, which
 * it reads the removals through.
 *
 * @module site-settings-read
 */
import { getCachedNextly } from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";

import { LAYOUTS_SLUG } from "./collections/layouts";
import type { CarryOverProblem } from "./default-layout/carry-over-notice-contract";
import { unfinishedCarryOver } from "./default-layout/carry-over-problem";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./default-layout/settings-single";
import {
  readLayoutSettings,
  type DefaultLayoutDirectApi,
} from "./default-layout/store";
import {
  SITE_SETTINGS_ROUTE_PATH,
  type SiteLayoutOption,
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
  mayChooseDefaultLayout: false,
  defaultLayout: null,
  breakpoints: null,
  layouts: [],
};

/**
 * What the Site tab shows, and what this caller may change there: the site
 * permission offers the tab, and with it the rights to update and publish
 * Layouts let the default Layout be chosen from the Header & footer list, as
 * make-default asks. The default is read past the Layouts' own read rule, as
 * make-default's checks are, and only for a caller the site permission
 * admits.
 */
export async function readSiteSettings(
  ctx: SiteSettingsRouteContext,
  nextly: Pick<DefaultLayoutDirectApi, "find" | "findSingle">,
  /** The configured site style, which the stored breakpoints sit over. */
  defaults?: SiteStyleData,
  /** How the installed plugin carries removals out, to report the open ones. */
  removal?: BreakpointRemoval,
  /**
   * Why the header & footer conversion has not finished, or null; asked only
   * for a caller the site permission admits.
   */
  carryOver?: () => Promise<CarryOverProblem | null>
): Promise<SiteSettingsRead> {
  const { caller } = ctx;
  if (caller === null) return NOTHING;
  if (!(await caller.can(MANAGE_SITE.action, MANAGE_SITE.resource))) {
    return NOTHING;
  }
  const slugs = {
    layouts: ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG,
    settings:
      ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
      PAGE_BUILDER_SETTINGS_SLUG,
  };
  const mayChooseDefaultLayout =
    (await caller.can("update", slugs.layouts)) &&
    (await caller.can("publish", slugs.layouts));
  const { defaultLayout } = await readLayoutSettings(nextly, slugs);
  const layouts = await defaultNamed(nextly, slugs.layouts, defaultLayout);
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
  const carryOverProblem = await carryOverProblemOf(carryOver);
  return {
    mayManageSite: true,
    breakpoints,
    breakpointsFromCode: {
      ...(fromCode.code === undefined ? {} : { code: fromCode.code }),
      changed: fromCode.changed,
      locked: fromCode.locked,
    },
    prefix: siteCssPrefix(defaults, record),
    mayChooseDefaultLayout,
    defaultLayout,
    layouts,
    ...(read === undefined
      ? {}
      : { removals: read.removals, undoable: read.undoable }),
    ...(carryOverProblem === null ? {} : { carryOverProblem }),
  };
}

/**
 * Why the header & footer conversion has not finished, or null: also when it
 * cannot be read, since a notice is not worth failing Settings over.
 */
async function carryOverProblemOf(
  carryOver: (() => Promise<CarryOverProblem | null>) | undefined
): Promise<CarryOverProblem | null> {
  if (carryOver === undefined) return null;
  try {
    return await carryOver();
  } catch {
    return null;
  }
}

/**
 * The current default, when it is published, so the Site tab can name it;
 * none otherwise. Only that one: another set is made the default from the
 * Header & footer list, not here. Read past the sets' own read rule, as
 * make-default's checks are.
 */
async function defaultNamed(
  nextly: Pick<DefaultLayoutDirectApi, "find">,
  layouts: string,
  defaultLayout: string | null
): Promise<SiteLayoutOption[]> {
  if (defaultLayout === null) return [];
  const found = await nextly.find({
    collection: layouts,
    where: { id: { in: [defaultLayout] } },
    status: "published",
    limit: 1,
    depth: 0,
    select: { id: true, title: true },
    overrideAccess: true,
  });
  const named: SiteLayoutOption[] = [];
  for (const row of found.items ?? []) {
    const { id, title } = row;
    if (typeof id === "string" && typeof title === "string") {
      named.push({ id, title });
    }
  }
  return named;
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
  handler: (
    req: Request,
    ctx: SiteSettingsRouteContext & {
      db: Pick<PluginDatabase, "select" | "table">;
    }
  ) => Promise<Response>;
} {
  return {
    method: "GET",
    path: SITE_SETTINGS_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    handler: async (_req, ctx) =>
      Response.json(
        await readSiteSettings(
          ctx,
          await getCachedNextly(),
          defaults,
          removal,
          // From the plugin's own options table, where each pass records it.
          () => unfinishedCarryOver(ctx.db)
        )
      ),
  };
}
