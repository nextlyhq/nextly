import { holdsRequired } from "@admin/lib/permissions/holds-required";
import { pluginPageOpensFor } from "@admin/lib/plugins/plugin-page-access";
import { pluginPlace } from "@admin/lib/plugins/plugin-place";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { PluginMenuItemMeta, PluginMetadata } from "@admin/types/branding";

const DEFAULT_ORDER = 100;

/**
 * A panel that lists plugin menu items: a standalone plugin's own, the
 * Content panel's Collections or Singles, Settings' own list, or the Users
 * group inside Settings. Every other panel lists none.
 */
export type PluginMenuPanel =
  | "collections"
  | "singles"
  | "settings"
  | "users"
  | `standalone-${string}`;

/**
 * Filter a menu tree by RBAC and sort siblings by `order`. An item with a
 * `requiredPermission` the user lacks (every one of them, where it lists
 * several) is removed along with its subtree; an
 * item without a permission stays even if some children are filtered (it is
 * itself a link). Recurses one level into `children`.
 */
function filterAndSort(
  items: PluginMenuItemMeta[],
  can: (permission: string) => boolean
): PluginMenuItemMeta[] {
  return items
    .filter(item => holdsRequired(item.requiredPermission, can))
    .map(item =>
      item.children
        ? { ...item, children: filterAndSort(item.children, can) }
        : item
    )
    .sort((a, b) => (a.order ?? DEFAULT_ORDER) - (b.order ?? DEFAULT_ORDER));
}

/**
 * Collect every enabled plugin's `contributes.admin.menu` from the
 * admin-meta plugin list, RBAC-gated by `can` (typically
 * `useCurrentUserPermissions().hasPermission`, which is super-admin-aware and
 * stays closed until permissions load) and ordered by `order`.
 *
 * `panel` selects which panel is asking: each item is listed in the panel of
 * its place (`pluginMenuPanel`) and in no other, and an item placed nowhere
 * is listed by no panel. Callers that pass nothing get every item the reader
 * may open, whatever its place.
 */
export function resolveVisibleMenuItems(
  plugins: PluginMetadata[] | undefined,
  can: (permission: string) => boolean,
  panel?: PluginMenuPanel
): PluginMenuItemMeta[] {
  if (!plugins || plugins.length === 0) return [];
  const all = plugins.flatMap(plugin => {
    const items = plugin.menu ?? [];
    const placed =
      panel === undefined
        ? items
        : items.filter(item => pluginMenuPanel(plugin, item) === panel);
    return linksThatOpen(plugin, placed, can);
  });
  return filterAndSort(all, can);
}

/**
 * The items, and their children, whose link opens for the reader as far as it
 * names one of the plugin's own pages (`pluginPageOpensFor`): a menu shows a
 * plugin's page only to people the page's own permission lets in, whatever
 * the item itself asks, and a place grants nothing.
 *
 * A branch is drawn as a button that opens its children, not as a link to its
 * own address, so it stays while one of its children opens, whatever its own
 * page says. Left with no child, it is drawn as a link to its own page, so
 * then that page decides, as for a leaf.
 */
function linksThatOpen(
  plugin: PluginMetadata,
  items: readonly PluginMenuItemMeta[],
  can: (permission: string) => boolean
): PluginMenuItemMeta[] {
  return items.flatMap(item => {
    // The item's own permission first, a child's included, so a branch is
    // kept only for children the reader may open.
    if (!holdsRequired(item.requiredPermission, can)) return [];
    const children =
      item.children === undefined
        ? undefined
        : linksThatOpen(plugin, item.children, can);
    if (children !== undefined && children.length > 0) {
      return [{ ...item, children }];
    }
    if (!pluginPageOpensFor(plugin, item.to, can)) return [];
    return [children === undefined ? item : { ...item, children }];
  });
}

/**
 * The panel a top-level menu item is listed in: its place, with standalone
 * meaning its own plugin's panel; `undefined` for one placed nowhere, which
 * no panel lists.
 */
function pluginMenuPanel(
  plugin: PluginMetadata,
  item: PluginMenuItemMeta
): PluginMenuPanel | undefined {
  const place = pluginPlace(item.section, plugin.placement);
  if (place === "none") return undefined;
  if (place === "standalone") return `standalone-${pluginSlug(plugin.name)}`;
  return place;
}

/**
 * The menu items a sidebar search matches: an item whose label contains the
 * search, ignoring case, with all its children; or one with a child that
 * does, with those children alone. An empty search matches everything, so a
 * panel that searches its other entries filters these the same way.
 */
export function menuItemsMatching(
  items: readonly PluginMenuItemMeta[],
  search: string
): PluginMenuItemMeta[] {
  const term = search.trim().toLowerCase();
  if (term === "") return [...items];
  const matches = (item: PluginMenuItemMeta) =>
    item.label.toLowerCase().includes(term);
  return items.flatMap(item => {
    if (matches(item)) return [item];
    const children = (item.children ?? []).filter(matches);
    return children.length > 0 ? [{ ...item, children }] : [];
  });
}

/**
 * The address the first of `items` links to, as the menu draws it: a branch's
 * first child, since a branch is a button that opens its children rather than
 * a link to its own address; any other item's own address. For a caller that
 * lands a reader on a list's first entry: the items are listed for the reader
 * already (`resolveVisibleMenuItems`), so the address opens for them.
 */
export function firstMenuLink(
  items: readonly PluginMenuItemMeta[]
): string | undefined {
  return menuLinks(items.slice(0, 1))[0];
}

/**
 * Every address `items` link to, in the order the menu draws them: a branch's
 * children, since a branch is a button that opens them rather than a link to
 * its own address; any other item's own address. `firstMenuLink` is its first.
 */
export function menuLinks(items: readonly PluginMenuItemMeta[]): string[] {
  return items.flatMap(item =>
    item.children !== undefined && item.children.length > 0
      ? item.children.map(child => child.to)
      : [item.to]
  );
}
