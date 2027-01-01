/**
 * The cache tags of the documents a release names, for a change to it that
 * visitors can see.
 *
 * ## When they are flushed
 *
 * Reads show a release's effect from its instant on, before the job that
 * performs it has run. So a change to a release already due changes pages at
 * once: calling it off, postponing it, putting an entry in. Those flush here.
 *
 * Scheduling one for later flushes nothing (`release-shown`), since until the
 * instant every page is right as it is. What reaches a page cached before it
 * is, when the instant comes, the job's own writes, which flush as any write
 * does; and, without Cache Components, the page's lifetime, which is never
 * longer than half a minute (`release-cache-bound`).
 *
 * ## Why the tags are the document's own, not a release tag
 *
 * A page is cached under the collection and Single tags of the content it
 * rendered. It has never heard of releases, and inventing a `nextly:release:*`
 * tag would require every cached read to declare a dependency on a table it
 * does not consult. The documents ARE the dependency; naming them is enough.
 *
 * @module domains/releases/release-revalidation
 */

import {
  buildEntryRevalidationIntent,
  buildSingleRevalidationIntent,
} from "../../revalidation/intent-builders";
import type {
  RevalidateConfig,
  RevalidationIntent,
} from "../../revalidation/types";

import type { ReleaseMemberRow } from "./releases-repository";

/**
 * A collection's or Single's `revalidate` config, by the kind of scope a
 * release member names. A page is a collection entry, so it is asked as one.
 */
export type ScopeRevalidateConfig = (
  scopeKind: "collection" | "single",
  slug: string
) => RevalidateConfig | undefined;

/**
 * The intent to flush for a release a change to which visitors can see.
 *
 * One intent with every affected tag rather than one per member: the flush is a
 * single call, and a reader cannot observe a partial one.
 *
 * Both the collection-wide tag and the per-entry tag are named. A listing is
 * cached under the collection tag and a detail page under the entry tag, and a
 * release changes what BOTH return — a scheduled publish adds a row to the
 * listing as surely as it changes the document.
 *
 * Each member's tags come from the builders every other write uses, with its
 * collection's or Single's `revalidate` config: one that opts out is
 * skipped, and one that names extra tags has them flushed too. A release is
 * then one more way to write a document, not a second answer to which reads
 * that write changes.
 */
export function releaseRevalidationIntent(
  members: readonly ReleaseMemberRow[],
  configFor: ScopeRevalidateConfig = () => undefined
): RevalidationIntent | null {
  const tags = new Set<string>();
  for (const member of members) {
    const intent =
      member.scopeKind === "single"
        ? buildSingleRevalidationIntent(
            member.scopeSlug,
            configFor("single", member.scopeSlug)
          )
        : buildEntryRevalidationIntent(
            member.scopeSlug,
            configFor("collection", member.scopeSlug),
            { id: member.entryId }
          );
    for (const tag of intent?.tags ?? []) tags.add(tag);
  }

  // Nothing to flush for a release with no members. Returning `null` rather
  // than an empty intent keeps a caller from issuing a revalidation that names
  // nothing, which some backends log as an error.
  return tags.size === 0 ? null : { tags: [...tags] };
}
