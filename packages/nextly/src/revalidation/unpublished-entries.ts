/**
 * Whether a write touched only what no visitor can read, so the collection's
 * public lists are left cached.
 *
 * Two questions, asked at two moments:
 *
 * - {@link isUnpublished}, of the statuses the entry stores, on the write's own
 *   transaction and under its lock: before the write and after it, so a
 *   publish, an unpublish or another save in between is never missed.
 * - {@link withRevealedEntries}, of a release that is due, after the commit: it
 *   shows an entry whose stored status still says "draft" until the release
 *   runs, or until this very write stops it, as deleting the entry does. Its
 *   lookup uses the pool, which a transaction holding the last
 *   connection could never be given.
 *
 * Every doubt counts as public: expiring a tag for nothing costs a rebuild, and
 * leaving one unexpired shows visitors an old page for good.
 *
 * @module revalidation/unpublished-entries
 */
import type { RevalidationIntent } from "./types";

/** The one stored status that shows an entry to no visitor. */
const NOT_PUBLIC = "draft";

/**
 * Whether an entry storing these statuses, its own and each language's, is
 * readable by no visitor. Judged in every language at once: a save in a
 * language not yet published can change a field the others share. Any other
 * value, a missing one included, counts as public.
 */
export function isUnpublished(args: {
  /** Whether the collection keeps drafts; without them every entry is public. */
  readonly lifecycle: boolean;
  readonly status: unknown;
  /** Each stored language's status; `undefined` where they could not be read. */
  readonly languages: Iterable<unknown> | undefined;
}): boolean {
  if (!args.lifecycle || args.languages === undefined) return false;
  return (
    args.status === NOT_PUBLIC &&
    [...args.languages].every(status => status === NOT_PUBLIC)
  );
}

/**
 * `intents`, with the collection tag back on each whose entry a due release
 * shows to visitors, or may have until this write (`revealedIn`, which of a
 * collection's entries). Where that can't be answered, the tag is put back too.
 */
export async function withRevealedEntries(
  intents: readonly RevalidationIntent[],
  revealedIn: (
    collection: string,
    ids: readonly string[]
  ) => Promise<readonly string[]>
): Promise<RevalidationIntent[]> {
  const idsOf = new Map<string, string[]>();
  for (const { unpublished } of intents) {
    if (unpublished === undefined) continue;
    const ids = idsOf.get(unpublished.collection) ?? [];
    idsOf.set(unpublished.collection, [...ids, unpublished.id]);
  }
  // Asked once for each collection, however many entries a batch wrote.
  const asked = new Map<string, Promise<readonly string[] | null>>();
  const shown = (collection: string) => {
    const answer =
      asked.get(collection) ??
      revealedIn(collection, idsOf.get(collection) ?? []).catch(() => null);
    asked.set(collection, answer);
    return answer;
  };
  return Promise.all(
    intents.map(async ({ unpublished, ...intent }) => {
      if (unpublished === undefined) return intent;
      const ids = await shown(unpublished.collection);
      return ids !== null && !ids.includes(unpublished.id)
        ? intent
        : { ...intent, tags: [unpublished.collectionTag, ...intent.tags] };
    })
  );
}
