/**
 * Where the Page Builder sits in the admin: its own rail item after Forms,
 * the overview that item opens, and the panel beside it.
 *
 * The page builder is a daily editing tool, like Forms, so it takes a rail
 * item of its own (`placement: "standalone"`) rather than a heading in the
 * Plugins panel; a standalone plugin's menu items are listed in its own panel,
 * so they leave the Plugins panel with it. Its collections stay out of the
 * Collections listing (they are hidden) and out of the panel's collection list
 * (they are not `isPlugin`), so the panel lists exactly the items declared
 * here.
 *
 * @module overview/admin-panel
 */
import type {
  PluginAdminPage,
  PluginAdminPanel,
  PluginDefinition,
  PluginMenuItem,
} from "@nextlyhq/plugin-sdk";

import { BINDINGS_TO_FIX_PAGE_HREF } from "../bindings-report/contract";
import {
  BINDINGS_TO_FIX_ATTENTION_ID,
  EDIT_PAGES_PERMISSION,
} from "../bindings-report/widget";
import {
  BINDINGS_TO_FIX_PAGE_COMPONENT,
  FONTS_PAGE_COMPONENT,
  OVERVIEW_PAGE_COMPONENT,
  SETTINGS_PAGE_COMPONENT,
} from "../builder-view";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PATTERNS_SLUG } from "../collections/patterns";
import { TEMPLATES_SLUG } from "../collections/templates";
import { MANAGE_SITE_PERMISSION } from "../site-settings";
import { SITE_STYLE_SLUG } from "../site-style-storage";

import { OVERVIEW_PAGE_HREF, OVERVIEW_ROUTE_PATH } from "./contract";

/**
 * The rail anchor the form builder places Forms after, and the order it takes
 * there. The rail sorts plugins sharing an anchor by `order`, lower first, so
 * a higher order than Forms' puts the Page Builder right after it; on a site
 * without Forms it sits right after Media.
 */
const FORMS_ANCHOR = "media";
const AFTER_FORMS_ORDER = 60;

/** The group ids the panel lists its items under. */
const LIBRARY_GROUP = "library";
const SITE_GROUP = "site";
const CHECKS_GROUP = "checks";

/**
 * Who may open the Fonts page, Settings open on Fonts: whoever may change the
 * site's design, the permission every font route and the Fonts tab ask, so
 * the people who may change the site's fonts in the builder may change them
 * here.
 */
const CHANGE_DESIGN_PERMISSION = `update-${SITE_STYLE_SLUG}`;

/** The Fonts page's address segment, after the plugin's own: Settings on Fonts. */
const FONTS_PAGE_PATH = "/fonts";

/** The Fonts page's address from the admin's root, which its item opens. */
const FONTS_PAGE_HREF = `/admin/plugins/nextlyhq-plugin-page-builder${FONTS_PAGE_PATH}`;

/** The Settings page's address segment, after the plugin's own. */
const SETTINGS_PAGE_PATH = "/settings";

/**
 * The Settings page's address from the admin's root: its menu item, and
 * where the plugins screen's "Settings" goes.
 */
const SETTINGS_PAGE_HREF = `/admin/plugins/nextlyhq-plugin-page-builder${SETTINGS_PAGE_PATH}`;

/**
 * The plugin's placement in the admin: standalone, after Forms, opening the
 * overview. Spread into the plugin's `admin` beside its appearance.
 */
export const PAGE_BUILDER_PLACEMENT: Pick<
  NonNullable<PluginDefinition["admin"]>,
  "placement" | "after" | "order" | "landing" | "settingsPage"
> = {
  placement: "standalone",
  after: FORMS_ANCHOR,
  order: AFTER_FORMS_ORDER,
  landing: OVERVIEW_PAGE_HREF,
  // The site's settings live on the plugin's own Settings page.
  settingsPage: SETTINGS_PAGE_HREF,
};

/**
 * The plugin's own admin pages: the overview, the "Bindings to fix" page,
 * the Fonts page and Settings, at `/admin/plugins/nextlyhq-plugin-page-builder/<path>`. The overview is for
 * those who edit pages, as the bindings page, its route and its dashboard card
 * are; anyone else opening the rail item lands on the first library the panel
 * lists for them.
 */
export const PAGE_BUILDER_PAGES: PluginAdminPage[] = [
  {
    path: OVERVIEW_ROUTE_PATH,
    component: OVERVIEW_PAGE_COMPONENT,
    requiredPermission: EDIT_PAGES_PERMISSION,
  },
  {
    path: "/bindings-to-fix",
    component: BINDINGS_TO_FIX_PAGE_COMPONENT,
    requiredPermission: EDIT_PAGES_PERMISSION,
  },
  {
    path: FONTS_PAGE_PATH,
    component: FONTS_PAGE_COMPONENT,
    requiredPermission: CHANGE_DESIGN_PERMISSION,
  },
  // The site's settings, with no permission of its own: a page asks one,
  // and its tabs answer to two, the site's (General, Screen sizes, Code) and
  // the design's (Fonts). The page shows each tab to those its permission
  // names, and someone holding neither is told so; every write on it still
  // asks its own permission at the server.
  {
    path: SETTINGS_PAGE_PATH,
    component: SETTINGS_PAGE_COMPONENT,
  },
];

/** The headings the panel lists its items under, in order. */
export const PAGE_BUILDER_PANEL: PluginAdminPanel = {
  groups: [
    { id: LIBRARY_GROUP, label: "Library" },
    { id: SITE_GROUP, label: "Site" },
    { id: CHECKS_GROUP, label: "Checks" },
  ],
};

/**
 * One library's item: its collection, named rather than spelled so a host's
 * rename moves the link, the gate and the count with it, and a quiet count of
 * the same collection the item opens.
 */
function libraryItem(
  label: string,
  collection: string,
  icon: string
): PluginMenuItem {
  return {
    label,
    collection,
    to: `/admin/collections/${collection}`,
    icon,
    group: LIBRARY_GROUP,
    count: { collection },
  };
}

/**
 * The panel's items: the libraries, then the site's Settings and Fonts,
 * then the site-wide report of bindings that no longer fit.
 *
 * Components names the plugin's own collection whether or not a host keeps
 * its component definitions in a store of its own: the item opens that
 * collection, so its count is that collection's too.
 *
 * Each library's item is gated on reading its collection, through its
 * `collection`; "Bindings to fix" asks what its page asks. Its badge is the
 * report's Needs your attention line, so the panel, the dashboard and the
 * page give one number, and none at all while nothing needs fixing.
 */
export const PAGE_BUILDER_MENU: PluginMenuItem[] = [
  libraryItem("Components", COMPONENTS_SLUG, "Component"),
  libraryItem("Sections", PATTERNS_SLUG, "LayoutTemplate"),
  // A frame beside the content: the framed page with a header row is the
  // admin's icon for a Single.
  libraryItem("Header & footer", LAYOUTS_SLUG, "PanelRight"),
  // The designs collections' entries are drawn with, and where each
  // collection's entries are served.
  libraryItem("Collection templates", TEMPLATES_SLUG, "LayoutDashboard"),
  // The site's settings: homepage, header and footer, screen sizes, code.
  {
    label: "Settings",
    to: SETTINGS_PAGE_HREF,
    icon: "Settings",
    // Listed for those who may manage the site, whom every tab but Fonts is
    // for; an item asks one permission, so someone who may change only the
    // design reaches Settings through the Fonts item instead.
    requiredPermission: MANAGE_SITE_PERMISSION,
    group: SITE_GROUP,
  },
  {
    label: "Connected fields to fix",
    to: BINDINGS_TO_FIX_PAGE_HREF,
    // Neutral: the entry is there whether or not anything needs fixing; the
    // badge says how many when something does.
    icon: "Unlink",
    requiredPermission: EDIT_PAGES_PERMISSION,
    group: CHECKS_GROUP,
    badge: { attention: BINDINGS_TO_FIX_ATTENTION_ID },
  },
  // Settings, open on Fonts. An item asks one permission and Settings is
  // for two, so this is the way in for someone who may change the design but
  // not manage the site; someone who may do both sees both items.
  {
    label: "Fonts",
    to: FONTS_PAGE_HREF,
    icon: "Type",
    // Asks what its page asks, so it is listed only for those it opens for.
    requiredPermission: CHANGE_DESIGN_PERMISSION,
    group: SITE_GROUP,
  },
];
