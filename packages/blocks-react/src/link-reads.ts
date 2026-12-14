/**
 * What a published page's links to entries cost to read, step by step, on
 * each way a route finds an entry's address. The published resolvers
 * (`next-entry-paths`) claim their reads by these, and the editor's read
 * count (`page-read-count`) charges by them, so the count never prices a
 * step the route prices otherwise.
 *
 * @module link-reads
 */
import type { QueryBudget, ReadClaim } from "./context";

/**
 * The pages route, which finds an address by the entry's slug: settling
 * links into one collection, one link or a batch alike, reads the rows and
 * then the two ownership checks in that collection (and one more for each
 * collection the route searches before it).
 */
export const SLUG_LINK_READS = 3;

/**
 * What settling links into `collection` costs on a pages route searching
 * `collections` in order: {@link SLUG_LINK_READS}, and one more for each
 * collection searched before it, since a slug one of those carries is theirs.
 */
export function slugLinkReads(
  collections: readonly string[],
  collection: string
): number {
  // Each collection is searched once, in the order it is first named.
  const searched = [...new Set(collections)];
  return SLUG_LINK_READS + Math.max(0, searched.indexOf(collection));
}

/**
 * A route with a resolver of the site's own (the content route's address
 * store): one read for each link it is asked for, with nothing read ahead.
 */
export const OWN_RESOLVER_LINK_READS = 1;

/**
 * A resolver that also says where many entries are served (`entryPaths`):
 * one read for each batch of a collection's ids.
 */
export const MANY_PATHS_BATCH_READS = 1;

/** The visitor's read of a batch of a menu's entries, for their titles. */
export const VISITOR_BATCH_READS = 1;

/** Claim `count` reads, stopping at the first refused. */
export function claimEach(
  budget: QueryBudget,
  count: number,
  claim: ReadClaim
): boolean {
  for (let read = 0; read < count; read += 1) {
    if (!budget.take(claim)) return false;
  }
  return true;
}
