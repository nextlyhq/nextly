/**
 * Whether the reader may open an address, as far as it names one of a
 * plugin's own pages: the one rule every menu link to a plugin page and every
 * landing on one follows, so a link is never offered to a reader its page
 * would refuse.
 *
 * @module lib/plugins/plugin-page-access
 */
import { holdsRequired } from "@admin/lib/permissions/holds-required";
import { pluginPagePath } from "@admin/lib/plugins/plugin-route-registry";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { PluginMetadata } from "@admin/types/branding";

/**
 * Whether `address` opens for the reader, judged by the page of `plugin` it
 * names: matched as the route registry matches a page, by its full address
 * without a query or hash, and guarded only when the page names a
 * `requiredPermission`, any one of several sufficing, as `RootLayout` guards
 * a route. An address that names
 * none of the plugin's pages is not this rule's to refuse.
 */
export function pluginPageOpensFor(
  plugin: Pick<PluginMetadata, "name" | "pages">,
  address: string,
  can: (permission: string) => boolean
): boolean {
  const page = pluginPageAt(plugin, address);
  if (page === undefined) return true;
  return holdsRequired(page.requiredPermission, can);
}

/**
 * The page of `plugin` an address opens, if it names one: matched as the
 * route registry matches a page, by its full address without a query or hash.
 * The registry matches a plugin's pages before its dynamic routes, so a page
 * found here is what the address opens, a core route at the same address
 * included.
 */
export function pluginPageAt(
  plugin: Pick<PluginMetadata, "name" | "pages">,
  address: string
): NonNullable<PluginMetadata["pages"]>[number] | undefined {
  const [path = ""] = address.split(/[?#]/, 1);
  const slug = pluginSlug(plugin.name);
  // The last page declared at the path, as the route registry keeps it.
  const pages = plugin.pages ?? [];
  for (let at = pages.length - 1; at >= 0; at--) {
    const { path: own, forbidsFraming } = pages[at];
    if (pluginPagePath(slug, own, forbidsFraming) === path) return pages[at];
  }
  return undefined;
}
