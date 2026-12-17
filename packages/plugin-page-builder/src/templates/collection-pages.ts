/**
 * Which collections "have pages": the ones whose entries are, or are meant to
 * be, pages on the site, so a collection template means something for them.
 *
 * A collection has pages when its address is declared in code, either the
 * page builder's template address (`pageBuilder({ templates: { addresses } })`)
 * or the collection's own public address, which the site's own route serves,
 * or when it already has a template. Only those get the entry's Design card
 * and are offered in the new-template menu. Any other collection has no
 * public address, a data-only one such as Categories or a form's
 * submissions, so nothing suggests it a template; one can still be made on
 * purpose from the Collection templates list, where its Address is set.
 *
 * Decided from what the plugin already knows, with no stored setting: the
 * declared addresses from its options, the site's own declarations
 * ({@link servedBySiteAmong}, the one reading both surfaces share), and the
 * templates as read.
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

/** A type core lists as having no public address, as the SDK answers it. */
export interface AddresslessType {
  readonly kind: string;
  readonly slug: string;
}

/**
 * Whether a registry record is one of the site's own types, defined in code
 * or in the Schema Builder: the only types that declare a public address,
 * and the only ones core's list of types without one covers. A plugin's
 * collection is never one.
 */
export function isSiteType(record: Record<string, unknown> | null): boolean {
  return record?.source === "code" || record?.source === "ui";
}

/** A collection asked about, and whether it is one of the site's own types. */
export interface SiteServedCandidate {
  readonly slug: string;
  readonly siteType: boolean;
}

/**
 * Which of `candidates` the site's own route shows: each of the site's own
 * types that core does not list among the types with no address
 * (`typesWithoutAddress`). The ONE answer the entry's Design card and the
 * Pages panel both read, from one read of core's list, made only where some
 * candidate is a site type.
 */
export async function servedBySiteAmong(
  candidates: readonly SiteServedCandidate[],
  typesWithoutAddress: () => Promise<readonly AddresslessType[]>
): Promise<ReadonlySet<string>> {
  const asked = candidates.filter(candidate => candidate.siteType);
  if (asked.length === 0) return new Set();
  const without = new Set(
    (await typesWithoutAddress()).flatMap(type =>
      type.kind === "collection" ? [type.slug] : []
    )
  );
  return new Set(
    asked.flatMap(candidate =>
      without.has(candidate.slug) ? [] : [candidate.slug]
    )
  );
}
