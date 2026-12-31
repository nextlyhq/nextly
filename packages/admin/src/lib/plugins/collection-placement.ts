import type { PluginMetadata } from "@admin/types/branding";

/**
 * Where a plugin-owned collection belongs in the sidebar.
 *
 * Resolved from the metadata of the plugin that OWNS the collection, found by
 * matching the collection's name against that plugin's declared `collections`.
 *
 * Not from the display group the collection happens to sit under. `admin.group`
 * is an optional heading, so a collection declaring none cannot be found by
 * group at all, and a lookup keyed on it would report no placement for a
 * collection its plugin did place.
 *
 * `undefined` when no plugin claims the collection or names a placement. The
 * panels that list plugin collections each list those placed in them alone,
 * so a plugin collection placed nowhere, or named by a retired place
 * ("plugins"), is listed in none.
 *
 * @module lib/plugins/collection-placement
 */
export function resolveCollectionPlacement(
  collectionName: string,
  pluginMetadata: readonly PluginMetadata[] | undefined
): string | undefined {
  if (!pluginMetadata) return undefined;
  const meta = pluginMetadata.find(plugin =>
    (plugin.collections ?? []).includes(collectionName)
  );
  return meta?.placement ?? meta?.group ?? undefined;
}
