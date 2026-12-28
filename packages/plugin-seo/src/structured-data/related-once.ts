/**
 * The entries a previewed page links to, as a visitor reads them, each read
 * once while a full problem check runs: many posts share a few authors.
 *
 * What is remembered lives as long as the check's own work
 * (`withRelatedReadOnce`), and is entries alone: which fields of a page a
 * visitor may read is asked of core for each page. Every other preview reads
 * afresh, and a page being served never reads through here: core reads its
 * entries.
 *
 * @module structured-data/related-once
 */
import { AsyncLocalStorage } from "node:async_hooks";

import {
  readRelatedEntries,
  type PageMetadataInput,
  type PageRelatedEntries,
  type PageRelatedRequest,
} from "@nextlyhq/plugin-sdk";

type Entry = PageRelatedEntries[string][string][string];

/** Entries by language, collection and id; undefined where no visitor may read one. */
const knownEntries = new AsyncLocalStorage<Map<string, Entry | undefined>>();

/** The most entries of one collection core reads for one page. */
const READ_FOR_ONE_PAGE = 100;

/** `work`, run with each entry its previews link to read once. */
export function withRelatedReadOnce<T>(work: () => Promise<T>): Promise<T> {
  return knownEntries.run(new Map(), work);
}

/**
 * Keeps, by `keyOf`, what core `read` of the entries `asked` for: each it
 * gave, and each it was asked for and gave nothing of, which no visitor may
 * read. Nothing of a field it refused or a read that failed, so those are
 * asked for again.
 */
function remember(
  known: Map<string, Entry | undefined>,
  keyOf: (collection: string, id: string) => string,
  asked: readonly PageRelatedRequest[],
  read: PageRelatedEntries
): void {
  for (const { field, collection, ids } of asked) {
    const entries = read[field]?.[collection];
    if (entries === undefined) continue;
    const same = asked.filter(each => each.collection === collection);
    const all = new Set(same.flatMap(each => each.ids)).size;
    // One past what core reads for a page was not asked for, so not refused.
    const kept = ids.filter(id => entries[id] || all <= READ_FOR_ONE_PAGE);
    for (const id of kept) known.set(keyOf(collection, id), entries[id]);
  }
}

/** `readRelatedEntries`, its entries from the check under way where it has them. */
export async function relatedEntriesFor(
  page: Pick<PageMetadataInput, "source" | "locale">,
  requests: readonly PageRelatedRequest[]
): Promise<PageRelatedEntries> {
  const known = knownEntries.getStore();
  if (known === undefined) return readRelatedEntries(page, requests);
  const keyOf = (collection: string, id: string) =>
    JSON.stringify([page.locale, collection, id]);
  // Each field is still named, with no ids where every entry is known.
  const unread = requests.map(({ field, collection, ids }) => ({
    field,
    collection,
    ids: ids.filter(id => !known.has(keyOf(collection, id))),
  }));
  const read = await readRelatedEntries(page, unread);
  remember(known, keyOf, unread, read);
  const answer: Record<string, Record<string, Record<string, Entry>>> = {};
  for (const { field, collection, ids } of requests) {
    if (read[field] === undefined) continue;
    const entries = (answer[field] ??= {});
    for (const id of ids) {
      const key = keyOf(collection, id);
      // Absent where nothing of it could be read, as core answers.
      if (!known.has(key)) continue;
      const held = (entries[collection] ??= {});
      const entry = known.get(key);
      if (entry !== undefined) held[id] = entry;
    }
  }
  return answer;
}
