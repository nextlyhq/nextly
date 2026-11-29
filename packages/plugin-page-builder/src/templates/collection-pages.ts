/**
 * Which collections "have pages": the ones whose entries are, or are meant to
 * be, pages on the site, so a collection template means something for them.
 *
 * A collection has pages when its address is declared in code, either the
 * page builder's template address (`pageBuilder({ templates: { addresses } })`)
 * or the collection's own public address, which the site's own route serves,
 * or when it already has a template. Only those get the entry's Design card
 * and come first in the new-template menu; any other collection a template
 * could draw, such as one the Schema Builder made for pages, is listed under
 * "Other collections" and gets its first template from the Pages panel.
 *
 * Decided from what the plugin already knows, with no stored setting: the
 * declared addresses from its options, the site's declaration as the entry
 * designs read asks it (`servedBySite`), and the templates as read.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/collection-pages
 */

/** What is known about one collection, for {@link collectionHasPages}. */
export interface CollectionPagesFacts {
  /** The template addresses the site's code declares, by collection slug. */
  readonly declared: ReadonlyMap<string, string>;
  /** Whether the site declares a public address the collection is shown at. */
  readonly servedBySite: boolean;
  /** Whether the collection already has a template. */
  readonly templated: boolean;
}

/** Whether `collection` has pages, by the rule in this module's docblock. */
export function collectionHasPages(
  collection: string,
  facts: CollectionPagesFacts
): boolean {
  return (
    facts.declared.has(collection) || facts.servedBySite || facts.templated
  );
}
