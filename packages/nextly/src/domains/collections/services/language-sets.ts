/**
 * The sets of languages a delete is judged by: a delete of an entry is asked
 * in each language it holds, each time told that one and the whole set, so
 * entries holding different sets are asked apart, and an answer for one set
 * never stands for another (a rule may judge the set itself).
 *
 * @module domains/collections/services/language-sets
 */

/** One key for a set of languages, whatever order they were read in. */
export function languageSetKey(languages: readonly string[]): string {
  return [...languages].sort().join(",");
}

/**
 * The distinct sets of languages `entryIds` hold (`each`, by entry; an entry
 * not in it, or holding none, gives the empty set), less the sets whose
 * `languageSetKey` is in `held`, each once, in the order first found.
 */
export function languageSetsToAsk(
  each: ReadonlyMap<string, readonly string[]>,
  entryIds: readonly string[],
  held: ReadonlySet<string>
): string[][] {
  const wanted = new Map<string, string[]>();
  for (const entryId of entryIds) {
    const languages = each.get(entryId) ?? [];
    const key = languageSetKey(languages);
    if (!held.has(key) && !wanted.has(key)) wanted.set(key, [...languages]);
  }
  return [...wanted.values()];
}
