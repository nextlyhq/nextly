/**
 * The fields each collection of the running configuration declares, by slug,
 * as the newest start published them.
 *
 * Kept apart from the registry rows, which are what an instance serves: a
 * production start does not write the configuration over them, so a field the
 * configuration declares can be missing from its row and from its table until
 * `nextly migrate` runs. A read or write that fails on a column the database
 * lacks is judged against these as well as the row, so such a field is named
 * as not migrated, as a Single's declared fields are.
 *
 * A module of its own, importing only the process-global helper, so the error
 * mapping every entry service uses can read it without loading the registry
 * service.
 *
 * @module domains/collections/services/declared-collection-fields
 */

import { processGlobal } from "../../../shared/process-global";

/** One per process: see {@link processGlobal}. */
const declaredFields = processGlobal(
  "declaredCollectionFields",
  () => new Map<string, readonly unknown[]>()
);

/**
 * The collections whose configuration declares a unique index (`indexes`)
 * naming `title`, alone or with other fields. Read by a create deciding
 * whether an empty title may be stored as `""`: in such an index two untitled
 * entries would collide.
 */
const uniqueTitleIndexes = processGlobal(
  "declaredUniqueTitleIndexes",
  () => new Set<string>()
);

/** A declared index, as far as whether it holds a unique title is read. */
interface DeclaredIndexShape {
  readonly fields?: readonly unknown[];
  readonly unique?: unknown;
}

/**
 * Replace the declared fields with those `collections` declare, and the
 * collections whose declared unique indexes name `title`. A replacement
 * rather than a merge: a collection the configuration no longer declares has
 * none.
 */
export function publishDeclaredCollectionFields(
  collections: ReadonlyArray<{
    slug: string;
    fields?: readonly unknown[];
    indexes?: readonly DeclaredIndexShape[];
  }>
): void {
  declaredFields.clear();
  uniqueTitleIndexes.clear();
  for (const { slug, fields, indexes } of collections) {
    declaredFields.set(slug, fields ?? []);
    const holdsUniqueTitle = (indexes ?? []).some(
      index => index.unique === true && index.fields?.includes("title") === true
    );
    if (holdsUniqueTitle) uniqueTitleIndexes.add(slug);
  }
}

/**
 * Whether the running configuration declares a unique index on a
 * collection that names `title`; see {@link publishDeclaredCollectionFields}.
 */
export function declaresUniqueTitleIndex(slug: string): boolean {
  return uniqueTitleIndexes.has(slug);
}

/**
 * The fields the running configuration declares for a collection, or
 * undefined for one it does not declare, such as a Schema Builder collection.
 */
export function declaredCollectionFieldsOf(
  slug: string
): readonly unknown[] | undefined {
  return declaredFields.get(slug);
}
