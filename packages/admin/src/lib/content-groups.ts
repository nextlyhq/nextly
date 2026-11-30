/**
 * The groups a collection is listed under: its Content menu group, shown as a
 * sub-heading inside Collections.
 *
 * The group is the one the server answers as `admin.group`: the
 * collection's own `group`, or its deprecated `sidebarGroup` already named
 * through the site's custom groups. So the admin reads one setting, and a
 * group is keyed and shown by its name.
 *
 * Each group comes first, in the order its first collection appears, then
 * the collections that name no group. The list handed in is already in the sidebar's
 * order (`getSidebarCollectionsForLanding`), so this only partitions it, and
 * a group's place follows from that order rather than from a second sort.
 *
 * @module lib/content-groups
 */
import type { ApiCollection } from "@admin/types/entities";

/**
 * The Content menu group a collection is listed under, as shown, or null
 * when it names none.
 */
export function collectionSidebarGroup(
  collection: ApiCollection
): string | null {
  const group = collection.admin?.group;
  const name = typeof group === "string" ? group.trim() : "";
  return name === "" ? null : name;
}

/** One run of collections under a sub-heading, or under none. */
interface CollectionGroup {
  /** The group's name, which keys it, or null for the collections that name no group. */
  slug: string | null;
  /** The sub-heading's text; empty for the collections that name no group. */
  name: string;
  items: ApiCollection[];
}

/**
 * The collections in the groups they are listed under, in the order given:
 * each group as its first collection appears, then the ungrouped run.
 * A run with no collections is left out.
 */
export function groupCollections(
  collections: readonly ApiCollection[]
): CollectionGroup[] {
  const ungrouped: CollectionGroup = { slug: null, name: "", items: [] };
  const groups = new Map<string, CollectionGroup>();
  for (const collection of collections) {
    const slug = collectionSidebarGroup(collection);
    if (slug === null) {
      ungrouped.items.push(collection);
      continue;
    }
    let group = groups.get(slug);
    if (group === undefined) {
      group = { slug, name: slug, items: [] };
      groups.set(slug, group);
    }
    group.items.push(collection);
  }
  return [...groups.values(), ungrouped].filter(g => g.items.length > 0);
}
