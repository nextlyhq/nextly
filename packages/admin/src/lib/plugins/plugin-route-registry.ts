/**
 * Client-side registry of plugin-contributed admin pages.
 *
 * Plugin pages are namespaced under `/admin/plugins/<slug>/<path>` to avoid
 * collisions with core routes, those nobody may frame under
 * `/admin/alone/<slug>/<path>`, and the pages plugins host in Settings sit at
 * `/admin/settings/<group>/<path>` under a group no core page's address uses (mirrors the P4 API namespacing, `/plugins/
 * <name>` beneath the handler's mount). The registry is consulted by
 * `resolveRoute` (after exact matches,
 * before dynamic matches). Components are resolved client-side via the string-
 * path component registry (`PluginSlot`).
 *
 * Module-level singleton (mirrors `component-registry`), rebuilt from
 * `branding.plugins[].pages` when admin-meta loads.
 *
 * @module lib/plugins/plugin-route-registry
 */

import { UNFRAMED_PAGES_PREFIX, pluginPageAddress } from "nextly/config";

import type { ActiveNavSection } from "@admin/constants/nav-sections";

import type { HostedSettings } from "./hosted-settings";

export interface RegisteredPluginPage {
  /** Its full admin path, as `pluginPagePath` builds it. */
  fullPath: string;
  /** Component path resolved via the component registry. */
  component: string;
  /** Permission required to view this page, or any one of several (D36). */
  requiredPermission?: string | string[];
  /**
   * The rail section to select while this page is open, from the place it
   * belongs to (`pluginSurfaceSection`). `NO_RAIL_SECTION` for a page placed
   * nowhere, which lights no rail entry; absent is read the same way.
   */
  section?: ActiveNavSection;
  /** `"solo"` for a page drawn on its own, outside the admin's frame. */
  frame?: "solo";
  /**
   * For a page a plugin hosts in Settings, what its trail names after
   * Settings: its group's heading and its own label, as the menu draws them.
   */
  settings?: { group: string; label: string };
}

const registry = new Map<string, RegisteredPluginPage>();

/**
 * Where a Settings group stands for this reader: a plugin hosts pages in it,
 * some of them withheld from the reader, core's own menu has it, or only a
 * disabled plugin declares it. An address under it that matches no page is
 * answered by its standing; a group with none is one no installed plugin
 * hosts.
 */
export type SettingsGroupStanding =
  | { readonly kind: "hosted" | "withheld" | "core" }
  | { readonly kind: "disabled"; readonly plugin: string };

const groupStanding = new Map<string, SettingsGroupStanding>();

/**
 * Where a plugin page's address starts, ahead of its slug: the plugins' own,
 * or the one kept for pages nobody may frame.
 */
const PLUGIN_PAGE_PREFIXES = ["/admin/plugins/", UNFRAMED_PAGES_PREFIX];

/**
 * Build the namespaced admin path for a plugin page: core's
 * `pluginPageAddress`, the address the prebuilt admin page names the page's
 * startup reads by, so the page is registered where those reads look for it.
 */
export function pluginPagePath(
  slug: string,
  path: string,
  forbidsFraming?: boolean
): string {
  return pluginPageAddress(slug, path, forbidsFraming);
}

/**
 * Whether `pathname` has a plugin page's shape, `/admin/plugins/<slug>/<path>`
 * or `/admin/alone/<slug>/<path>`: a slug and at least one segment after it. A plugin's own detail address,
 * `/admin/plugins/<slug>`, is a core route and is not.
 */
export function isPluginPageAddress(pathname: string): boolean {
  const prefix = PLUGIN_PAGE_PREFIXES.find(each => pathname.startsWith(each));
  if (prefix === undefined) return false;
  const [slug, ...rest] = pathname.slice(prefix.length).split("/");
  return Boolean(slug) && rest.some(Boolean);
}

/** Register a single plugin page. */
export function registerPluginPage(args: {
  slug: string;
  path: string;
  component: string;
  requiredPermission?: string | string[];
  section?: ActiveNavSection;
  frame?: "solo";
  forbidsFraming?: true;
}): void {
  const fullPath = pluginPagePath(args.slug, args.path, args.forbidsFraming);
  registry.set(fullPath, {
    fullPath,
    component: args.component,
    requiredPermission: args.requiredPermission,
    section: args.section,
    ...(args.frame === undefined ? {} : { frame: args.frame }),
  });
}

/** Register all pages for a plugin slug. */
export function registerPluginPages(
  slug: string,
  pages: Array<{
    path: string;
    component: string;
    requiredPermission?: string | string[];
    section?: ActiveNavSection;
    frame?: "solo";
    forbidsFraming?: true;
  }>
): void {
  for (const page of pages) {
    registerPluginPage({ slug, ...page });
  }
}

/**
 * Register the pages plugins host in Settings, each at its own address
 * (`/admin/settings/<group>/<path>`), lighting the Settings entry, and note
 * the groups they are hosted in. Read from `hostedSettings`, the reduction
 * the Settings menu draws, so the router opens exactly the pages it lists.
 */
export function registerPluginSettingsPages(
  hosted: HostedSettings,
  coreGroups: readonly string[]
): void {
  // Weakest first, so a stronger standing replaces it: a group withheld
  // from the reader is answered so whoever else declares it.
  for (const { group, plugin } of hosted.disabled) {
    groupStanding.set(group, { kind: "disabled", plugin });
  }
  for (const id of coreGroups) groupStanding.set(id, { kind: "core" });
  for (const group of hosted.groups)
    groupStanding.set(group.id, { kind: "hosted" });
  for (const id of hosted.withheld) groupStanding.set(id, { kind: "withheld" });
  for (const page of hosted.pages) {
    registry.set(page.href, {
      fullPath: page.href,
      component: page.component,
      requiredPermission: page.requiredPermission,
      section: "settings",
      settings: { group: page.groupLabel, label: page.label },
    });
  }
}

/** Where the Settings group `id` stands, or undefined for one no installed plugin hosts. */
export function settingsGroupStanding(
  id: string
): SettingsGroupStanding | undefined {
  return groupStanding.get(id);
}

/** Look up a registered plugin page by full pathname (exact match). */
export function matchPluginPage(
  pathname: string
): RegisteredPluginPage | undefined {
  return registry.get(pathname);
}

/**
 * Whether the registry has been filled from an admin-meta answer at least once.
 *
 * Until then an address under the plugin prefix that matches nothing may yet
 * be a plugin page, so it is held rather than answered as not found. Kept
 * apart from the pages themselves: each answer clears and refills them, and
 * the registry stays known throughout.
 */
let known = false;

/** Records whether the registry has been filled from admin-meta. */
export function setPluginPagesKnown(value: boolean): void {
  known = value;
}

/** Whether the registry has been filled from admin-meta at least once. */
export function arePluginPagesKnown(): boolean {
  return known;
}

/** Clear all registered plugin pages (rebuild on admin-meta change / tests). */
export function clearPluginPages(): void {
  registry.clear();
  groupStanding.clear();
}

/** All registered plugin pages (debugging/introspection). */
export function getRegisteredPluginPages(): RegisteredPluginPage[] {
  return Array.from(registry.values());
}
