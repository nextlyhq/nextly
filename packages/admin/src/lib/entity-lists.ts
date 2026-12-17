/**
 * How the Builder's lists of collections, Singles and field groups find and
 * place their entries: the search they share, and each plugin's entries
 * grouped under the plugin. Kept apart from the list pages' tables, so the
 * admin's shell (the Builders panel) can use the same rules without them.
 *
 * @module lib/entity-lists
 */
import { pluginDisplayName } from "@admin/lib/plugins/plugin-display-name";
import type { PluginMetadata } from "@admin/types/branding";

/** Whether an entry's label or slug holds the search text. */
export function matchesSearch(
  entry: { label?: string; slug: string },
  search: string
): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return (
    (entry.label ?? "").toLowerCase().includes(needle) ||
    entry.slug.toLowerCase().includes(needle)
  );
}

/** The kinds of entity a plugin's metadata lists, by its slug lists' names. */
export type PluginEntityKind = "collections" | "singles" | "fieldGroups";

/** One plugin's entries, under the name the admin calls that plugin. */
export interface PluginGroup<Row> {
  key: string;
  name: string;
  rows: Row[];
}

/**
 * The plugins' entries grouped by the plugin that provides them, in the
 * order the plugins are installed. An entry the plugin metadata does not
 * place (metadata still loading, or a plugin it does not describe) is grouped
 * under "Plugins" rather than under a name nobody chose.
 */
export function groupByPlugin<Row>(
  rows: readonly Row[],
  slugOf: (row: Row) => string,
  kind: PluginEntityKind,
  plugins: readonly PluginMetadata[]
): PluginGroup<Row>[] {
  const groups: PluginGroup<Row>[] = [];
  const placed = new Set<Row>();
  for (const plugin of plugins) {
    const slugs = new Set(plugin[kind] ?? []);
    const own = rows.filter(row => !placed.has(row) && slugs.has(slugOf(row)));
    if (own.length === 0) continue;
    own.forEach(row => placed.add(row));
    groups.push({
      key: plugin.name,
      name: pluginDisplayName(plugin),
      rows: own,
    });
  }
  const rest = rows.filter(row => !placed.has(row));
  if (rest.length > 0) {
    groups.push({ key: "", name: "Plugins", rows: rest });
  }
  return groups;
}
