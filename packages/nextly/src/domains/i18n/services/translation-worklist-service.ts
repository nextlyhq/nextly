/**
 * The translation worklist — one language's outstanding work, across every
 * collection that has one.
 *
 * Everything below this already existed. A collection's list query accepts a
 * reserved `_translated` filter and turns it into a companion `EXISTS` /
 * `NOT EXISTS` condition (see `buildTranslationStatusCondition`), and the admin
 * already offers that filter on a single collection's table. What nobody could
 * ask is the question a translator actually has — *what needs me, anywhere?* —
 * because every surface answers for one collection at a time.
 *
 * So this adds the fan-out and nothing else. The filter, the SQL, the state
 * vocabulary and the access rules are the ones already in use; a second
 * implementation of any of them would answer the same question differently
 * depending on which screen asked it, which is the failure the whole R-11 lane
 * exists to undo.
 *
 * ## Why the fan-out is here and not in the browser
 *
 * Each localized collection has its own table and its own companion table, so
 * "one SQL query" is not available without a union over tables that are created
 * at runtime. The fan-out is real either way; putting it on the server buys the
 * three things that matter: one round-trip, a merge that happens before the
 * slice (so the list can be ordered globally rather than per collection), and
 * one place where access is decided.
 *
 * `getRecentEntries` on the dashboard established this shape, including the cap.
 * This differs from it in one respect deliberately — see below.
 *
 * ## Access
 *
 * Rows come from `listEntries` with the caller's `user`, so the collection's
 * stored read rules run per row. The dashboard filters at COLLECTION level
 * instead, which is coarser than it looks: a role that may read a collection but
 * only its own entries would have every other author's titles listed back to it.
 * A worklist is a list of titles, so that distinction is the whole of its
 * safety.
 *
 * @module domains/i18n/services/translation-worklist-service
 */

import { PAGINATION_DEFAULTS } from "../../../types/pagination";
import { fieldsStoredOnRow } from "../../schema/services/field-column-descriptor";
import { resolveLocalizedFieldNames } from "../classify-fields";
import type { TranslationFilterState } from "../companion-join";

/**
 * How many collections the fan-out will query.
 *
 * Matches the dashboard's cap, for the same reason: a site with a hundred
 * collections would otherwise issue a hundred queries to draw one screen.
 */
export const MAX_WORKLIST_COLLECTIONS = 20;

/**
 * Whether a collection can actually answer a translation question.
 *
 * `localized: true` is the master switch, not the answer. A collection may hold
 * it while every field on it is non-localizable — numbers only, or every text
 * field explicitly `localized: false` — and no companion table is generated for
 * such a collection.
 *
 * That matters because the reserved `_translated` filter then produces NO SQL
 * condition (the companion is absent, so the builder returns `undefined`), and
 * a filter that narrows nothing returns everything. Every document in the
 * collection would be reported as outstanding work.
 *
 * The test is deliberately the SAME expression `buildCompanionSchema` evaluates
 * before returning `null` — `resolveLocalizedFieldNames(...).length === 0`. Two
 * rules that merely agree today would drift; one expression cannot.
 */
export function hasTranslatableFields(fields: readonly unknown[]): boolean {
  return (
    resolveLocalizedFieldNames(
      fieldsStoredOnRow(
        fields as Parameters<typeof resolveLocalizedFieldNames>[0]
      ),
      true
    ).length > 0
  );
}

/**
 * How much outstanding work the fan-out FOUND, which is not how much it returned.
 *
 * Each collection is asked for at most `limit` rows, so counting the rows in
 * hand caps the total at `limit` by construction: one collection holding
 * fifty-one outstanding documents hands back fifty and would report fifty — a
 * truncated backlog presented as a finished census, which is precisely the
 * reassuring lie this endpoint exists to remove. The per-collection counts come
 * from the same query's count arm, which applies the same `_translated`
 * predicate as the rows, so they describe the real backlog.
 *
 * Floored at the number of rows returned. A count that fails falls back to zero
 * inside the query service, and a total lower than the rows visible beside it is
 * the one answer a reader cannot make sense of.
 */
export function worklistTotal(
  perCollectionTotals: readonly number[],
  rowCount: number
): number {
  const counted = perCollectionTotals.reduce((sum, n) => sum + n, 0);
  return Math.max(counted, rowCount);
}

/**
 * Whether a collection's reported count can be believed.
 *
 * `listEntries` runs the rows and the count as two queries and returns SUCCESS
 * when the rows arrive, falling back to `totalDocs: 0` if the count failed. So
 * a transient error on the count arm alone is indistinguishable from an empty
 * collection by the flag — and taking the zero at face value hides the whole of
 * that collection's backlog behind the handful of rows that did come back, with
 * nothing in the response saying anything was missing. That is the
 * truncation-as-census failure once more, arriving through the one path that
 * still had a silent fallback.
 *
 * The contradiction is what gives it away, and it needs no new plumbing: a
 * count is the number of rows MATCHING, so it can never be smaller than the
 * rows returned. `totalDocs < docs.length` is therefore impossible for a count
 * that ran, and certain for one that did not — whenever there were rows to
 * contradict it, which is exactly the case where believing it would cost
 * something. A failed count on a genuinely empty collection reports zero
 * against zero rows and is both undetectable and harmless.
 */
export function countIsTrustworthy(
  totalDocs: unknown,
  rowCount: number
): boolean {
  return typeof totalDocs === "number" && totalDocs >= rowCount;
}

/**
 * How many pages the backlog would take, at this page size.
 *
 * Derived from `total` rather than stated beside it, because the two are one
 * fact and a consumer checks them against each other. Saying `total: 100` next
 * to `totalPages: 1` at `limit: 50` asserts that a hundred documents fit on one
 * page of fifty — so a reader who believes the pair concludes the fifty rows in
 * hand ARE the hundred, which is the truncation-as-census failure that summing
 * the counts was meant to end, moved one field along.
 *
 * This endpoint still serves only the first page: it takes no `page`, and
 * `hasNext` stays false so nothing requests a second and receives the first
 * again. The pair is deliberate and says what is true — the backlog needs two
 * pages, and this is page one of them, and there is no second page to ask for
 * here. "More exists" and "here is how to get it" are different claims, and
 * only the first one is ours to make.
 *
 * At least 1: a list with nothing in it is one empty page, not zero pages.
 */
export function worklistTotalPages(total: number, limit: number): number {
  if (limit <= 0) return 1;
  return Math.max(1, Math.ceil(total / limit));
}

/**
 * The deepest page the worklist serves at `limit`. Each page reads the first `page × limit` rows
 * of every collection so the order across them is the same on every page, and one collection read
 * gives at most `PAGINATION_DEFAULTS.maxLimit` rows: a page reaching deeper would be cut from rows
 * that were never read. At least 1, so a limit larger than that still has its first page.
 */
export function worklistMaxPage(limit: number): number {
  return Math.max(1, Math.floor(PAGINATION_DEFAULTS.maxLimit / limit));
}

/**
 * Whether a page after `page` holds rows and can be asked for: the backlog reaches past this page,
 * and the next page is no deeper than {@link worklistMaxPage}.
 */
export function worklistHasNext(
  page: number,
  limit: number,
  total: number
): boolean {
  return page * limit < total && page < worklistMaxPage(limit);
}

/**
 * How many authorization decisions may be in flight at once, and the order they
 * are taken in.
 *
 * Both live beside {@link canReadEntity} — the function whose per-user caches
 * they exist to protect — and are re-exported here because this fan-out was
 * their first caller and its tests name them at this path.
 */
export {
  AUTHORIZATION_CONCURRENCY,
  authorizationGroups,
} from "../../../auth/entity-read-access";

/** One document's outstanding work in one language. */
export interface TranslationWorkRow {
  /** What the row is: a collection entry, or a Single (one document, opened at its own route). */
  kind: "collection" | "single";
  /** The collection's or Single's slug, which is also how the row is opened. */
  collection: string;
  /** Its plural label, because the row is read by a person, not a route. */
  collectionLabel: string;
  id: string;
  /** The document's title in the DEFAULT language — the thing being translated. */
  title: string;
  /** ISO 8601. The merge orders on this, so it is required rather than optional. */
  updatedAt: string;
}

export interface TranslationWorklistResult {
  rows: TranslationWorkRow[];
  /**
   * Collections the cap kept out of this answer, named rather than dropped.
   *
   * A worklist that silently omits a collection reads as "nothing to do there",
   * which is the most reassuring possible way to be wrong — and indistinguishable
   * from the truth at a glance. The caller is expected to say so on screen.
   */
  skippedCollections: string[];
  /**
   * Collections that cannot answer the question that was asked, named separately.
   *
   * See {@link unanswerableCollections} for why this is not merged into the list above: this one
   * has a remedy the caller can act on, and the others do not.
   */
  unanswerableCollections?: string[];
}

/** What the fan-out needs to know about one collection to query it. */
export interface LocalizedCollectionRef {
  slug: string;
  label: string;
  /** Whether it has the draft/published lifecycle at all. */
  hasStatus: boolean;
  /**
   * Whether this collection's translations table can answer "has the source moved on since".
   *
   * A PHYSICAL fact, resolved against the database, not the declared shape — the declared one is
   * unconditionally true and would claim every collection can answer. `undefined` means the
   * question was never asked, which is the state for every filter other than `stale`; only an
   * explicit `false` excludes.
   */
  canAnswerStaleness?: boolean;
}

/**
 * A row's id as a string, or `""` when it is neither a string nor a number.
 *
 * Narrowed rather than `String(row.id)`: an id that arrived as an object would
 * stringify to "[object Object]", which is a plausible-looking URL segment that
 * addresses nothing. Empty is the honest answer, and the caller can see it.
 */
export function worklistId(row: Record<string, unknown>): string {
  const id = row.id;
  if (typeof id === "string") return id;
  if (typeof id === "number") return String(id);
  return "";
}

/**
 * Read one document's title without inventing a rule for it.
 *
 * `useAsTitle` is the collection's own answer and is preferred wherever it is
 * declared. The rest is the fallback the dashboard already uses, kept identical
 * so one document cannot be called two different things on two screens. The id
 * is the last resort and is never blank, so a row is always addressable even
 * when nothing names it.
 */
export function worklistTitle(
  row: Record<string, unknown>,
  useAsTitle: string | undefined
): string {
  const candidates = [
    useAsTitle === undefined ? undefined : row[useAsTitle],
    row.title,
    row.name,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number") return String(value);
  }
  return worklistId(row);
}

/** Normalise whatever the adapter returned for a timestamp into ISO 8601. */
export function worklistUpdatedAt(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.trim() !== "") return value;
  return "";
}

/**
 * Order the merged rows: most recently touched first.
 *
 * Sorted AFTER the merge rather than relying on each collection's own order,
 * which is the point of doing the fan-out server-side. A row with no usable
 * timestamp sorts last rather than first — an unknown date is not a fresh one,
 * and putting it at the top would let a collection with broken timestamps
 * dominate every page of the list.
 *
 * Reads only `updatedAt`, so any row that carries one can be ordered by it. Two
 * rows touched at the same instant, or both without a usable timestamp, compare
 * equal.
 */
export function byMostRecentlyUpdated(
  a: Pick<TranslationWorkRow, "updatedAt">,
  b: Pick<TranslationWorkRow, "updatedAt">
): number {
  const at = Date.parse(a.updatedAt);
  const bt = Date.parse(b.updatedAt);
  const aOk = Number.isFinite(at);
  const bOk = Number.isFinite(bt);
  if (!aOk && !bOk) return 0;
  if (!aOk) return 1;
  if (!bOk) return -1;
  return bt - at;
}

/**
 * Which collections can honestly answer this question, before the cap sees them.
 *
 * Two exclusions, and both must happen BEFORE `planWorklistFanOut` rather than
 * after.
 *
 * A collection the caller cannot read must not consume one of the capped slots.
 * If it does, a readable collection further down the alphabet is pushed into
 * `skippedCollections` — where its outstanding work is never queried, and where
 * its slug is reported back to someone with no right to know it exists.
 *
 * And a lifecycle state is a question a statusless collection cannot answer:
 * the companion condition is deliberately absent there, so the query returns
 * EVERY document and the worklist presents all of them as being in the state
 * that was asked for. Contributing nothing is the truthful answer; contributing
 * everything is the worst available one.
 *
 * 🔴 ONE PASS, producing both views. The excluded-and-named case arrives with the staleness
 * question — a collection whose translations table cannot compare timestamps must be left out AND
 * reported, because its exclusion is silent where a lifecycle exclusion is merely wrong. Written
 * as two filters with complementary predicates, the two could drift: a later change to eligibility
 * would exclude a collection without naming it, or name one that was still queried. Either is the
 * reassuring coverage error this whole feature exists to prevent, arriving through the code meant
 * to prevent it.
 *
 * So the classification happens once and both lists fall out of the same loop. `eligibleCollections`
 * and `unanswerableCollections` are narrow views DERIVED from this, kept because most callers want
 * only one of them.
 */
export function classifyForWorklist<T extends LocalizedCollectionRef>(
  localized: readonly T[],
  state: TranslationFilterState,
  readable: ReadonlySet<string> | undefined
): { eligible: T[]; unanswerable: string[] } {
  const wantsLifecycle = state === "draft" || state === "published";
  const eligible: T[] = [];
  const unanswerable: string[] = [];
  for (const c of localized) {
    if (readable !== undefined && !readable.has(c.slug)) continue;
    if (wantsLifecycle && !c.hasStatus) continue;
    if (state === "stale" && c.canAnswerStaleness === false) {
      unanswerable.push(c.slug);
      continue;
    }
    eligible.push(c);
  }
  return { eligible, unanswerable: unanswerable.sort() };
}

/** The collections this answer will query. Derived — see {@link classifyForWorklist}. */
export function eligibleCollections<T extends LocalizedCollectionRef>(
  localized: readonly T[],
  state: TranslationFilterState,
  readable: ReadonlySet<string> | undefined
): T[] {
  return classifyForWorklist(localized, state, readable).eligible;
}

/** The collections that could not answer. Derived — see {@link classifyForWorklist}. */
export function unanswerableCollections<T extends LocalizedCollectionRef>(
  localized: readonly T[],
  state: TranslationFilterState,
  readable: ReadonlySet<string> | undefined
): string[] {
  return classifyForWorklist(localized, state, readable).unanswerable;
}

/**
 * Which collections were asked a question they cannot answer, and so were left out.
 *
 * 🔴 SEPARATE from {@link notConsultedSources}, and the reason is the premise that one rests on:
 * "the caller cannot act differently on them anyway". That is true of a collection the cap did not
 * reach and one whose read failed — both mean "look again" — and it is FALSE here. A collection
 * whose translations table predates the column this question is asked of has one specific remedy,
 * `nextly migrate`, and folding it in with the others hides the one actionable case among the
 * unactionable ones.
 *
 * 🔴 And it must be reported at all, which is the sharper point. An unanswerable LIFECYCLE filter
 * returns every document, so excluding the collection silently is an improvement on something
 * visibly wrong. An unanswerable STALENESS filter returns nothing — so a collection excluded
 * without being named is indistinguishable from a collection with no stale translations, which is
 * the reassuring direction and the exact claim this feature exists not to make.
 */

/**
 * Which collections the fan-out will touch, and which the cap excluded.
 *
 * Ordered by slug before the cap applies, so the same site always yields the
 * same answer. Taking whatever order the registry happened to return would make
 * "which collections were skipped" vary between two identical requests.
 */
export function planWorklistFanOut(
  localized: readonly LocalizedCollectionRef[],
  max: number = MAX_WORKLIST_COLLECTIONS
): { queried: LocalizedCollectionRef[]; skippedCollections: string[] } {
  const ordered = [...localized].sort((a, b) => a.slug.localeCompare(b.slug));
  return {
    queried: ordered.slice(0, max),
    skippedCollections: ordered.slice(max).map(c => c.slug),
  };
}

/**
 * Everything this answer did not cover, named once and in one order.
 *
 * Two different reasons land here — a collection the fan-out cap never reached,
 * and one whose read FAILED — and the screen makes the same statement about
 * both: this answer did not cover that collection. Keeping them apart in the
 * response would invite a caller to handle one and not the other, and the
 * caller cannot act differently on them anyway.
 *
 * Sorted and de-duplicated so two identical requests describe the same site the
 * same way; an order that varies reads as the content having changed.
 */
export function notConsultedSources(
  ...groups: readonly (readonly string[])[]
): string[] {
  return [...new Set(groups.flat())].sort();
}

/**
 * The reserved filter the collection list already understands.
 *
 * Built here so the worklist and the entry table cannot come to disagree about
 * its shape: the extractor reads `_translated` at the TOP level only, never
 * nested inside `and`, and a filter written the other way is silently ignored
 * — it would return every entry and read as "nothing outstanding".
 */
/**
 * Whether a Single's language is in `state`, read from the Single's translation overview
 * (`LocaleTranslationMeta`), whose `translated` and `stale` are the ones its own badge shows. A
 * Single is one document, so it is judged from its overview rather than through a list filter.
 */
export function singleLanguageInState(
  meta: { translated?: boolean; status?: string; stale?: boolean } | undefined,
  state: TranslationFilterState,
  isDefaultLocale: boolean
): boolean {
  switch (state) {
    case "missing":
      // Nothing is missing in the default language: it is the source.
      return !isDefaultLocale && meta?.translated !== true;
    case "translated":
      return meta?.translated === true;
    case "draft":
    case "published":
      return meta?.translated === true && meta.status === state;
    case "stale":
      return meta?.stale === true;
    default:
      return false;
  }
}

/** Runs `work` over `items` a bounded number at a time, answers in order. */
export async function inBoundedBatches<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(
      ...(await Promise.all(items.slice(start, start + size).map(work)))
    );
  }
  return out;
}

export function translatedFilter(
  locale: string,
  state: TranslationFilterState
): Record<string, unknown> {
  return { _translated: { locale, state } };
}
