/**
 * The groups a collection is listed under: its Content menu group, shown as a
 * sub-heading inside Collections.
 *
 * The group is the one the server answers as `admin.group`: the
 * collection's own `group`, or its deprecated `sidebarGroup` already named
 * through the site's custom groups. So the admin reads one setting.
 *
 * A group is keyed by its name with surrounding spaces dropped and case
 * ignored, so "blog" and "Blog" are one heading: a site whose older saves
 * stored a lowercased name keeps one group as it adds new ones. It is shown
 * by one spelling: the first in list order that has a capital letter, else
 * the first.
 *
 * Each group comes first, in the order its first collection appears, then
 * the collections that name no group. The list handed in is already in the sidebar's
 * order (`getSidebarCollectionsForLanding`), so this only partitions it, and
 * a group's place follows from that order rather than from a second sort.
 *
 * @module lib/content-groups
 */
import type { ApiCollection } from "@admin/types/entities";

/** The Content menu group's name as the collection writes it, trimmed, or null for none. */
function writtenGroupName(collection: ApiCollection): string | null {
  const group = collection.admin?.group;
  const name = typeof group === "string" ? group.trim() : "";
  return name === "" ? null : name;
}

/** A group name's key: case ignored, so every spelling of one name is one group. */
function groupKey(name: string): string {
  return name.toLowerCase();
}

/**
 * The key of the Content menu group a collection is listed under, or null
 * when it names none: its name, trimmed, with case ignored, so every
 * spelling of one name places a collection in the same group.
 */
export function collectionSidebarGroup(
  collection: ApiCollection
): string | null {
  const written = writtenGroupName(collection);
  return written === null ? null : groupKey(written);
}

/** Whether a spelling has a capital letter, so it is shown over an all-lowercase one. */
function hasCapital(name: string): boolean {
  return name !== groupKey(name);
}

/** One run of collections under a sub-heading, or under none. */
interface CollectionGroup {
  /**
   * The group's key (`collectionSidebarGroup`), which its fold is remembered
   * by, or null for the collections that name no group.
   */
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
    const written = writtenGroupName(collection);
    if (written === null) {
      ungrouped.items.push(collection);
      continue;
    }
    const slug = groupKey(written);
    let group = groups.get(slug);
    if (group === undefined) {
      group = { slug, name: written, items: [] };
      groups.set(slug, group);
    } else if (!hasCapital(group.name) && hasCapital(written)) {
      // One shown spelling: the first with a capital letter wins over an
      // all-lowercase one met earlier.
      group.name = written;
    }
    group.items.push(collection);
  }
  return [...groups.values(), ungrouped].filter(g => g.items.length > 0);
}
