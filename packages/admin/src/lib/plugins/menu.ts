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
 * `requiredPermission` the user lacks is removed along with its subtree; an
 * item without a permission stays even if some children are filtered (it is
 * itself a link). Recurses one level into `children`.
 */
function filterAndSort(
  items: PluginMenuItemMeta[],
  can: (permission: string) => boolean
): PluginMenuItemMeta[] {
  return items
    .filter(item => !item.requiredPermission || can(item.requiredPermission))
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
    if (panel === undefined) return items;
    return items.filter(item => pluginMenuPanel(plugin, item) === panel);
  });
  return filterAndSort(all, can);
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
 * Every address the given menu items lead to, children included: a plugin
 * collection one the reader can see already offers is listed once, by the
 * plugin's own item, and not again among the plugins' collections. Given the
 * items as `resolveVisibleMenuItems` keeps them for the reader, so an item
 * they may not open never hides a collection they may.
 */
export function menuDestinations(
  items: readonly PluginMenuItemMeta[]
): ReadonlySet<string> {
  const destinations = new Set<string>();
  for (const item of items) {
    destinations.add(item.to);
    for (const child of item.children ?? []) destinations.add(child.to);
  }
  return destinations;
}
