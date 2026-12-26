/**
 * The entries a page links to that its page-metadata provider asks for
 * (`PageMetadataResolver.related`), read by id as a visitor reads them.
 *
 * A link is followed only where a visitor may read the page's field holding it
 * (`requestsForVisitor`), since the route may have read the page as trusted. The
 * entries are read through the public reader, which runs as no one whoever is
 * asking: published entries, judged by the Public role and the collection's
 * own rules, without the fields a visitor may not read. An entry a visitor
 * may not read is left out, and nothing says whether it exists.
 *
 * @module runtime/seo/related-entries
 */
import { getUnstableRethrow } from "../../actions/next-runtime";
import { failRenderWhenUnavailable } from "../../errors/unavailable";
import { consoleLogger } from "../../shared/types";
import { cachedFind, type CachedFindOptions } from "../cache/cached-find";
import { nextlyTags } from "../cache/nextly-tags";
import type { SourceEntity } from "../routing/declared-fields";

import { isRecord } from "./answer-metadata";
import type {
  PageMetadataInput,
  PageRelatedEntries,
  PageRelatedRequest,
} from "./page-metadata-contract";

/**
 * How long, in seconds, a page is kept where no write tells that its names
 * changed: a field's read rule decided them, or a failure left them out. Not
 * shorter, since Next.js leaves a read that expires within 5 minutes out of a
 * static page.
 */
const ASKED_AGAIN_AFTER = 300;

/** The most entries of one collection read for one page: one public read. */
const MAX_RELATED_ENTRIES = 100;

type EntriesById = PageRelatedEntries[string][string];

/** The page holding the links: its document as its route read it. */
type LinkingPage = Pick<PageMetadataInput, "source" | "locale">;

/** The page's type, as its fields' rules are registered. */
const typeOf = (source: LinkingPage["source"]): SourceEntity =>
  source.kind === "entry"
    ? { kind: "collection", slug: source.collection }
    : { kind: "single", slug: source.slug };

/** The ids asked of each collection, each once: the first ones asked, sorted. */
function idsByCollection(
  requests: readonly PageRelatedRequest[]
): [collection: string, ids: string[]][] {
  const asked = new Map<string, Set<string>>();
  for (const { collection, ids } of requests) {
    const known = asked.get(collection) ?? new Set<string>();
    for (const id of ids) known.add(id);
    asked.set(collection, known);
  }
  // Cut in the order asked, so what a provider needs most is kept, and then
  // sorted, so the same entries in another order are the same cached read.
  return [...asked]
    .filter(([, ids]) => ids.size > 0)
    .map(([collection, ids]) => [
      collection,
      [...ids].slice(0, MAX_RELATED_ENTRIES).sort(),
    ]);
}

/** One collection's entries as a visitor reads them; none where refused. */
async function entriesAsVisitor(
  collection: string,
  ids: readonly string[],
  locale: string | undefined
): Promise<EntriesById> {
  // Loaded here: Nextly's start imports the route helpers that import this.
  const [{ getCachedNextly }, { createPublicReader }, { isMissOrDenied }] =
    await Promise.all([
      import("../../init"),
      import("../routing/public-reader"),
      import("../routing/miss-or-denied"),
    ]);
  const reader = createPublicReader(
    await getCachedNextly(),
    locale === undefined ? {} : { locale }
  );
  try {
    const { items } = await reader.find({
      collection,
      filters: [{ field: "id", op: "in", value: ids }],
      limit: ids.length,
    });
    return Object.fromEntries(items.map(item => [String(item.id), item]));
  } catch (error) {
    // Any other failure is thrown, so no cache keeps it as an answer.
    if (isMissOrDenied(error)) return {};
    throw error;
  }
}

/**
 * The value at a dotted path into a document's groups, by the names each holds
 * itself; undefined where a name on the way is not there, null in a group that
 * holds nothing.
 */
const valueAt = (document: unknown, path: string): unknown =>
  path.split(".").reduce((held: unknown, name) => {
    if (held === null) return null;
    return isRecord(held) && Object.hasOwn(held, name) ? held[name] : undefined;
  }, document);

/** Whether a relationship's `value`, in any form a read gives it, links to the entry. */
function linksTo(value: unknown, collection: string, id: string): boolean {
  if (Array.isArray(value)) {
    return value.some(item => linksTo(item, collection, id));
  }
  if (!isRecord(value)) {
    return typeof value === "number" ? String(value) === id : value === id;
  }
  return typeof value.relationTo === "string"
    ? value.relationTo === collection && linksTo(value.value, collection, id)
    : value.id != null && linksTo(value.id, collection, id);
}

/**
 * The `requests` a visitor may follow from this page: those of a field they
 * may read, with the ids it links to. None where the site declares no such
 * type. A `preview` may link to an entry not saved yet, so its ids are the ones
 * it was given with.
 */
async function requestsForVisitor(
  { source, locale }: LinkingPage,
  requests: readonly PageRelatedRequest[],
  preview: boolean
): Promise<PageRelatedRequest[]> {
  const { documentsForVisitor } = await import("../routing/visitor-fields");
  const given = source.kind === "entry" ? source.entry : source.document;
  const seen = await documentsForVisitor(
    typeOf(source),
    given,
    locale,
    preview
  );
  return requests.flatMap(({ field, collection, ids }) => {
    const readable = seen.map(each => valueAt(each, field));
    if (seen.length === 0 || readable.includes(undefined)) return [];
    const values = preview ? [valueAt(given, field)] : readable;
    // Every one, not one of them: a link only a draft holds is nobody's to see.
    const held = ids.filter(id =>
      values.every(value => linksTo(value, collection, id))
    );
    return [{ field, collection, ids: held }];
  });
}

/**
 * What `work` answers, or `none` where it fails: the failure is logged, and
 * the page is answered without the names it would have given. Around the
 * cached reads, so a failure is never kept as an answer. A page being `served`
 * is kept without them only a short while, and a production render still
 * fails where Nextly is unavailable.
 */
export async function orNone<T>(
  work: () => Promise<T>,
  none: T,
  message: string,
  about: Record<string, string>,
  served: boolean
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    getUnstableRethrow()(error);
    failRenderWhenUnavailable(error);
    consoleLogger.error(message, { ...about, error });
    // The page is kept no longer than any cached read it makes.
    if (served) {
      await cachedFind(() => Promise.resolve(true), {
        tags: [],
        keyParts: ["nextly-page-related-retry"],
        revalidate: ASKED_AGAIN_AFTER,
      });
    }
    return none;
  }
}

/** What each collection answered of the ids one field's `requests` name. */
function askedOf(
  requests: readonly PageRelatedRequest[],
  found: ReadonlyMap<string, EntriesById | undefined>
): PageRelatedEntries[string] {
  const held: Record<string, EntriesById> = {};
  for (const { collection, ids } of requests) {
    const entries = found.get(collection);
    // Absent where nothing was read of it, or its read failed.
    if (entries === undefined) continue;
    const named = ids.flatMap(id => (entries[id] ? [[id, entries[id]]] : []));
    held[collection] = { ...held[collection], ...Object.fromEntries(named) };
  }
  return held;
}

/**
 * What `requests` name, by field: `judge` answers which of them a visitor may
 * follow from the page, and `read` a collection's entries. An entry is given
 * for each readable field that links to it and for no other, so a field no
 * visitor may read is not named from what another field links to.
 */
async function relatedThrough(
  { source }: LinkingPage,
  requests: readonly PageRelatedRequest[],
  judge: () => Promise<PageRelatedRequest[]>,
  read: (collection: string, ids: string[]) => Promise<EntriesById>,
  served: boolean
): Promise<PageRelatedEntries> {
  if (requests.length === 0) return {};
  const asked = await orNone(
    judge,
    // Asked for with no ids: the fields are not said to be refused.
    requests.map(request => ({ ...request, ids: [] })),
    "Which of a page's fields visitors may read could not be decided; the page is answered without the entries it links to.",
    { type: typeOf(source).slug },
    served
  );
  const found = new Map<string, EntriesById | undefined>();
  await Promise.all(
    idsByCollection(asked).map(async ([collection, ids]) => {
      const entries = await orNone(
        (): Promise<EntriesById | undefined> => read(collection, ids),
        undefined,
        "The entries a page links to could not be read from this collection; the page is answered without them.",
        { collection },
        served
      );
      found.set(collection, entries);
    })
  );
  const askedBy = (name: string) => asked.filter(({ field }) => field === name);
  return Object.fromEntries(
    asked.map(({ field }) => [field, askedOf(askedBy(field), found)])
  );
}

/**
 * @experimental The entries `requests` name, by the page's field, collection
 * and id, as a visitor reads them, and only through fields of `page` a visitor
 * may read. Read afresh, for a preview of a page; the page itself reads the
 * same entries through its cache. The fields are judged on the page as saved,
 * and the entries are those `page` links to, saved or not.
 */
export async function readRelatedEntries(
  page: LinkingPage,
  requests: readonly PageRelatedRequest[]
): Promise<PageRelatedEntries> {
  return relatedThrough(
    page,
    requests,
    () => requestsForVisitor(page, requests, true),
    (collection, ids) => entriesAsVisitor(collection, ids, page.locale),
    false
  );
}

/**
 * The same entries for a page being served: which links a visitor may follow
 * is cached as `cached` says, with the page, and each collection's read under
 * its own tags. Called beside the provider's cached answer, never inside it: a
 * cached read made within another gives the page none of its tags.
 */
export async function cachedRelatedEntries(
  page: LinkingPage,
  requests: readonly PageRelatedRequest[],
  cached: CachedFindOptions,
  revalidate: number | false | undefined
): Promise<PageRelatedEntries> {
  if (requests.length === 0) return {};
  const { locale, source } = page;
  const [{ releaseBoundedRevalidate }, { hasFieldReadRules }] =
    await Promise.all([
      import("../cache/release-cache-window"),
      import("../routing/visitor-fields"),
    ]);
  const window = await releaseBoundedRevalidate(revalidate);
  // A rule's answer may change with no write to expire it: a deploy changes
  // the rule, or it reads the time.
  const judged = hasFieldReadRules(typeOf(source))
    ? Math.min(window || Infinity, ASKED_AGAIN_AFTER)
    : window;
  return relatedThrough(
    page,
    requests,
    () =>
      cachedFind(() => requestsForVisitor(page, requests, false), {
        ...cached,
        keyParts: [...cached.keyParts, JSON.stringify(requests)],
        revalidate: judged,
      }),
    (collection, ids) =>
      cachedFind(() => entriesAsVisitor(collection, ids, locale), {
        tags: nextlyTags(collection),
        keyParts: ["nextly-page-related", locale ?? "", collection, ...ids],
        revalidate: window,
      }),
    true
  );
}
