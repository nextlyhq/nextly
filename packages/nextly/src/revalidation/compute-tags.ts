/**
 * Pure cache-tag computation. Given the facts of a content change, produce the
 * `nextly:*` tags it invalidates. No `next/*` import, no I/O — this runs in
 * Node-safe core and is exhaustively unit-testable in isolation.
 *
 * Tag scheme (tagged by immutable id, not only slug, so invalidation survives a
 * slug rename or a status change):
 *   nextly:{collection}                     collection-wide (lists, sitemaps)
 *   nextly:{collection}:id:{id}             one entry, across locales
 *   nextly:{collection}:id:{id}:{locale}    one entry in one locale
 *   nextly:{collection}:slug:{slug}         one entry by slug (old AND new on rename)
 *   nextly:single:{slug}                    a singleton / global
 *   nextly:@plugin:{plugin}:{part}          a plugin's own data (`ctx.cache`)
 */
import { NextlyError } from "../errors/nextly-error";

import type {
  EntryRevalidationInput,
  RevalidationIntent,
  SingleRevalidationInput,
} from "./types";

/** The shared namespace prefix, so consumer reads and busts never collide with app tags. */
const NAMESPACE = "nextly";

/**
 * Next silently drops a cache tag longer than 256 characters, so a tag built
 * from an over-long slug would never match and its read could never be
 * invalidated. Bound the slug tag below this and fall back to a hash.
 */
export const MAX_TAG_LENGTH = 256;

/**
 * FNV-1a (32-bit), a small deterministic, dependency-free hash that runs the
 * same in Node, edge, and browser runtimes. Used to shorten an over-long tag
 * segment; both the write (bust) and the read (tag) call the same builder, so a
 * hashed tag stays consistent between them. A rare collision only over-
 * invalidates, which is harmless.
 */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Reject an empty/blank tag segment: a malformed tag would either over-invalidate
 * (a bare `nextly:` tag) or silently never match, so a blank id/collection/slug
 * is a programming error at the call site, not something to paper over.
 */
function requireSegment(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw NextlyError.internal({
      logContext: { reason: "empty-cache-tag-segment", field },
    });
  }
  return trimmed;
}

/** `nextly:{collection}` — busted by any change in the collection a visitor could see. */
export function collectionTag(collection: string): string {
  return `${NAMESPACE}:${requireSegment(collection, "collection")}`;
}

/** `nextly:{collection}:id:{id}` — the entity across all locales. */
export function entryIdTag(collection: string, id: string): string {
  return `${collectionTag(collection)}:id:${requireSegment(id, "id")}`;
}

/** `nextly:{collection}:id:{id}:{locale}` — the entity in one locale. */
export function entryIdLocaleTag(
  collection: string,
  id: string,
  locale: string
): string {
  return `${entryIdTag(collection, id)}:${requireSegment(locale, "locale")}`;
}

/**
 * `nextly:{collection}:slug:{slug}` — the entity addressed by slug. A slug long
 * enough to push the tag past Next's 256-char cap is hashed instead, so the tag
 * stays matchable (Next drops an over-long tag, which would make the read
 * uninvalidatable).
 */
export function entrySlugTag(collection: string, slug: string): string {
  const prefix = `${collectionTag(collection)}:slug:`;
  const value = requireSegment(slug, "slug");
  const tag = `${prefix}${value}`;
  return tag.length <= MAX_TAG_LENGTH ? tag : `${prefix}h:${fnv1a(value)}`;
}

/** `nextly:single:{slug}` — a singleton / global, consumed sitewide. */
export function singleTag(slug: string): string {
  return `${NAMESPACE}:single:${requireSegment(slug, "slug")}`;
}

/**
 * The segment a plugin's tags sit under. It starts with `@`, which no slug can
 * (slugs start with a lowercase letter), so no collection's or Single's tag can
 * ever be spelled like a plugin's.
 */
const PLUGIN_SEGMENT = "@plugin";

/**
 * `nextly:@plugin:{plugin}:{part}`: a tag in one plugin's own namespace, for a
 * read built from the plugin's data (its settings, its redirects) and for the
 * expiry that clears it. Both sides call this, so they always agree.
 *
 * The plugin's name ends at the first `:`, so a name holding one is refused: it
 * could spell another plugin's tag. A part may hold `:`, being inside the name's
 * namespace. A part, and if need be the name, long enough to push the tag past
 * Next's cap is hashed instead, as a long slug is.
 */
export function pluginCacheTag(plugin: string, part: string): string {
  const name = requireSegment(plugin, "plugin");
  if (name.includes(":")) {
    throw NextlyError.internal({
      logContext: { reason: "plugin-name-in-cache-tag-holds-separator", name },
    });
  }
  const value = requireSegment(part, "part");
  const prefix = `${NAMESPACE}:${PLUGIN_SEGMENT}:${name}:`;
  const tag = `${prefix}${value}`;
  if (tag.length <= MAX_TAG_LENGTH) return tag;
  const hashedPart = `${prefix}h:${fnv1a(value)}`;
  return hashedPart.length <= MAX_TAG_LENGTH
    ? hashedPart
    : `${NAMESPACE}:${PLUGIN_SEGMENT}:h:${fnv1a(name)}:h:${fnv1a(value)}`;
}

/** Order-preserving de-duplication, so a tag list never carries a repeat. */
function unique(tags: string[]): string[] {
  return [...new Set(tags)];
}

/**
 * Trim configured extra tags and drop blank ones. Extra tags come from
 * user-supplied `revalidate.tags`, so a config typo (an empty or whitespace-only
 * entry, or a stray surrounding space) must never reach the adapter as a
 * malformed tag — it would over-invalidate or silently mismatch the read.
 */
function normalizeExtraTags(extraTags?: string[]): string[] {
  if (!extraTags) return [];
  return extraTags.map(tag => tag.trim()).filter(tag => tag.length > 0);
}

/**
 * The tags an entry write invalidates: the collection tag, the id tag (plus its
 * locale variant when localized), the current-slug tag, and — on a rename — the
 * previous-slug tag so a read cached under the old URL clears. Configured extra
 * tags are merged in (trimmed; blank entries dropped).
 *
 * An entry no visitor could read before the write or after it (`unpublished`)
 * leaves the collection tag out: no public list changed, and expiring it would
 * rebuild every page that carries it.
 */
export function computeEntryRevalidation(
  input: EntryRevalidationInput
): RevalidationIntent {
  const {
    collection,
    id,
    slug,
    previousSlug,
    locale,
    localizedSlugs,
    extraTags,
    unpublished,
  } = input;

  const tags = [collectionTag(collection), entryIdTag(collection, id)];

  // Locale variant only when the write actually applied to a locale, so a
  // non-localized collection never emits a stray `:{locale}` tag.
  if (locale !== undefined && locale.trim().length > 0) {
    tags.push(entryIdLocaleTag(collection, id, locale));
  }

  // Current slug, and the previous slug when it differs, so a rename busts both
  // the new and the now-stale URL.
  if (slug !== undefined && slug.trim().length > 0) {
    tags.push(entrySlugTag(collection, slug));
  }
  if (
    previousSlug !== undefined &&
    previousSlug.trim().length > 0 &&
    previousSlug !== slug
  ) {
    tags.push(entrySlugTag(collection, previousSlug));
  }

  // Per-locale slug values (a localized `slug` field can differ by locale), so a
  // publish or delete busts every locale's URL. `unique` dedupes against the
  // slug tags already added above.
  for (const localizedSlug of localizedSlugs ?? []) {
    if (localizedSlug.trim().length > 0) {
      tags.push(entrySlugTag(collection, localizedSlug));
    }
  }

  tags.push(...normalizeExtraTags(extraTags));

  const intent = { tags: unique(tags) };
  return unpublished === true ? forUnpublishedEntry(intent, input) : intent;
}

/**
 * `intent` for an entry no visitor could read before its write or after it:
 * without the collection tag, as a list of the collection changes only where
 * the entry was, or is now, one a visitor may read. Kept where the collection
 * names that tag among its own (`revalidate.tags`), which every write expires.
 */
export function forUnpublishedEntry(
  intent: RevalidationIntent,
  entry: Pick<EntryRevalidationInput, "collection" | "id" | "extraTags">
): RevalidationIntent {
  const everyList = collectionTag(entry.collection);
  if (normalizeExtraTags(entry.extraTags).includes(everyList)) return intent;
  return {
    ...intent,
    tags: intent.tags.filter(tag => tag !== everyList),
    unpublished: {
      collection: entry.collection,
      id: entry.id,
      collectionTag: everyList,
    },
  };
}

/**
 * The tags every read of a collection carries in common: its collection tag plus any configured
 * extra tags. What a change that touches every entry at once (the site's languages, say)
 * invalidates, since no single entry's id or slug narrows it.
 */
export function computeCollectionRevalidation(input: {
  collection: string;
  extraTags?: string[];
}): RevalidationIntent {
  const tags = [
    collectionTag(input.collection),
    ...normalizeExtraTags(input.extraTags),
  ];
  return { tags: unique(tags) };
}

/**
 * The tags a singleton write invalidates: its single tag plus any configured
 * extra tags. A global is consumed on every page, so its one tag is the whole
 * cascade.
 */
export function computeSingleRevalidation(
  input: SingleRevalidationInput
): RevalidationIntent {
  const { slug, extraTags } = input;
  const tags = [singleTag(slug), ...normalizeExtraTags(extraTags)];
  return { tags: unique(tags) };
}
