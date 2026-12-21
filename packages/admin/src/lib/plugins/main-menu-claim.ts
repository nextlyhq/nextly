/**
 * Whether a plugin's own entry in the main menu holds a collection: the one
 * rule the rail, its panel's selection, where Content lands and a collection's
 * breadcrumb all read, so none of them places a screen in a menu another
 * leaves it out of.
 *
 * @module lib/plugins/main-menu-claim
 */
import { collectionOnPath } from "@admin/lib/content-address";
import { toAdminPath } from "@admin/lib/navigation";
import { menuLinks } from "@admin/lib/plugins/menu";
import {
  isPlacedInMainMenu,
  pluginPlace,
} from "@admin/lib/plugins/plugin-place";
import type { PluginMenuItemMeta } from "@admin/types/branding";

/** What the claim reads of a plugin. */
export interface ClaimingPlugin {
  readonly placement?: string;
  readonly collections?: readonly string[];
  readonly menu?: readonly PluginMenuItemMeta[];
}

/** What the claim reads of a collection, as the admin's list has it. */
export interface ClaimedCollection {
  readonly name: string;
  readonly admin?: { readonly isPlugin?: boolean; readonly hidden?: boolean };
}

/** Whether an item of the plugin's own entry links to the collection. */
function linkedInOwnEntry(plugin: ClaimingPlugin, slug: string): boolean {
  const own = (plugin.menu ?? []).filter(
    item => pluginPlace(item.section, plugin.placement) === "standalone"
  );
  return menuLinks(own).some(to => collectionOnPath(toAdminPath(to)) === slug);
}

/**
 * Whether the plugin's own main-menu entry holds its collection `slug`.
 *
 * Declaring a collection is not enough: a plugin may declare one that Content
 * lists and its own entry does not (a page builder's Pages), and that one's
 * screens belong to Content. The entry holds a collection that
 *
 * - one of its menu items links to; or
 * - Content leaves out, as the server arranges the Content menu: one marked
 *   `admin.isPlugin`, which the entry's panel lists, or one that is hidden.
 *
 * `listed` is the admin's collections, or `undefined` while they are read. A
 * collection neither linked nor known to be left out of Content is not
 * claimed: the sidebar shows Content until it knows better, so a page of
 * Content's never shows the plugin's menu first.
 */
export function mainMenuEntryHolds(
  plugin: ClaimingPlugin,
  slug: string,
  listed: readonly ClaimedCollection[] | undefined
): boolean {
  if (!isPlacedInMainMenu(plugin)) return false;
  if (!(plugin.collections ?? []).includes(slug)) return false;
  if (linkedInOwnEntry(plugin, slug)) return true;
  const admin = listed?.find(each => each.name === slug)?.admin;
  return admin?.isPlugin === true || admin?.hidden === true;
}
