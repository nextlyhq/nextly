/**
 * Types for the cache-revalidation primitive.
 *
 * A write computes a {@link RevalidationIntent} — the set of cache tags (and, as
 * a fallback, paths) that a content change invalidates — from data available at
 * the write. The intent is framework-neutral: it is a list of plain strings,
 * computed in Node-safe core with no `next/*` import. A {@link CacheRevalidator}
 * implementation (registered by the framework adapter) later turns those strings
 * into `revalidateTag`/`revalidatePath` calls; core never touches `next/cache`.
 */

/**
 * A single path target for path-based invalidation. Paths are a fallback for the
 * cases where a route must flip (a slug's old URL 404-ing after unpublish), used
 * only when the route pattern is known; tags are the primary mechanism.
 */
export interface RevalidatePathTarget {
  /** The route path or route pattern (e.g. `/blog/[slug]`). */
  path: string;
  /**
   * Next.js `revalidatePath` type. `page` unless invalidating a whole layout.
   * Required when `path` is a dynamic route pattern (contains `[...]`), because
   * `revalidatePath` cannot match a pattern without it.
   */
  type?: "page" | "layout";
}

/**
 * The invalidation a single content change produces: the cache tags to bust and
 * any path targets to revalidate. Tags are deduplicated and never empty-string.
 */
export interface RevalidationIntent {
  /**
   * Cache tags to invalidate, deduplicated. The derived tags are `nextly:`-
   * prefixed; tags supplied through a collection's `revalidate.tags` config are
   * merged in (trimmed, with blank entries dropped), so a caller may include
   * unprefixed tags of its own.
   */
  tags: string[];
  /** Optional path targets; present only when a known route must be flipped. */
  paths?: RevalidatePathTarget[];
  /**
   * Set where the write left an entry nobody could read before or after it, by
   * the statuses it stores: `tags` then leave out `collectionTag`, which every
   * list of the collection carries. A release that is due shows an entry before
   * its stored status says so, so whoever flushes the intent asks that too and
   * expires the tag where the entry is shown (`withRevealedEntries`).
   */
  unpublished?: UnpublishedEntry;
}

/** An entry no visitor can read by its stored statuses, and the tag left out for it. */
export interface UnpublishedEntry {
  collection: string;
  id: string;
  collectionTag: string;
}

/**
 * Input to entry tag computation. All slug/locale fields are optional so the same
 * computation serves create (no previous), update (previous slug for a rename),
 * and delete.
 */
export interface EntryRevalidationInput {
  /** The collection slug. */
  collection: string;
  /** The entry's immutable id — tagged so invalidation survives slug/status changes. */
  id: string;
  /** The entry's current slug, if the collection has one. */
  slug?: string;
  /**
   * The entry's slug BEFORE this write. When it differs from `slug`, the old
   * slug tag is also busted so a read cached under the previous URL clears.
   */
  previousSlug?: string;
  /** The locale this write applied to, for a localized collection. */
  locale?: string;
  /**
   * Additional slug values from a localized collection's other locales (the
   * `slug` field is translatable, so each locale can have its own URL). Each
   * distinct value adds a `nextly:{collection}:slug:{value}` tag so a publish or
   * delete busts every locale's page, not just the default one. Blank/duplicate
   * values are ignored.
   */
  localizedSlugs?: string[];
  /** Extra tags from the collection's `revalidate.tags` config, merged in verbatim. */
  extraTags?: string[];
  /**
   * Whether the write is known to have left the entry unreadable to visitors
   * both before and after it. The collection tag is then left out: no public
   * list changed. Anything else, an unknown state included, expires it.
   */
  unpublished?: boolean;
}

/**
 * Input to singleton (global) tag computation.
 */
export interface SingleRevalidationInput {
  /** The single's slug. */
  slug: string;
  /** Extra tags from the single's `revalidate.tags` config, merged in verbatim. */
  extraTags?: string[];
}

/**
 * Per-collection / per-single revalidation configuration. A typed peer of
 * `status`/`versions`, replacing the previously untyped `custom.revalidateTags`
 * convention.
 */
export interface RevalidateConfig {
  /**
   * Extra cache tags to bust on every write to this collection/single, merged
   * with the derived `nextly:*` tags. Use for a shared tag several reads carry
   * (for example a site-wide `navigation` tag).
   */
  tags?: string[];
  /**
   * Opt this collection/single OUT of automatic cache revalidation entirely.
   * @default false
   */
  disable?: boolean;
}

/**
 * The framework-neutral sink for revalidation intents. The default
 * implementation is a no-op (non-Next runtimes, the CLI, tests); the Next
 * adapter implements it by mapping tags/paths to `revalidateTag`/`revalidatePath`.
 * Never throws: a revalidation failure must not turn a committed write into an
 * error.
 */
export interface CacheRevalidator {
  /**
   * Flush the given intents to the underlying cache. Best-effort, never throws.
   * May say which tags it could not expire in this request: those were handed
   * to the out-of-request path, and the write's response says the change may
   * take a moment to appear. Returning nothing means every tag was expired.
   */
  flush(
    intents: RevalidationIntent[]
  ): void | FlushOutcome | Promise<void | FlushOutcome>;
}

/** What a flush could not finish in the request that made the write. */
export interface FlushOutcome {
  /** Tags handed to the out-of-request path after a failed retry. */
  deferredTags: string[];
  /**
   * Of this write's tags, those no out-of-request path recorded where every
   * instance reads them: kept by this process at most, for its next flush or a
   * retry, and lost if it stops first. Absent when there are none.
   */
  keptInProcess?: string[];
  /**
   * The paths it could not revalidate, after a retry. A path carries no tag to hand off, so a
   * write's tags beside it still expire its reads; a caller that revalidates a path alone, as a
   * purge of one page does, has nothing else to say it happened. Absent when there are none.
   */
  failedPaths?: string[];
}
