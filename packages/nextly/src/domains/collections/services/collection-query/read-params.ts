/**
 * What a filtered read is asked with, and the total a capped list reports.
 */

import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import type { StatusOption } from "../../../../lib/status-filter";
import type { WhereFilter } from "../../../../services/collections/query-operators";
import type {
  TrustBound,
  HookExemptRead,
} from "../../../../services/collections/trust-grant";
import type { HiddenFieldPaths } from "../../../../shared/lib/filterable-fields";
import type { TranslationStatusFilter } from "../../../i18n/companion-join";
import type { TranslationQueueWorkFilter } from "../../../i18n/translation-queue-states";
import type { WorkflowFilter } from "../../query/workflow-filter";
import type { CollectionServiceResult, UserContext } from "../collection-types";

/**
 * Everything a filtered read needs to settle the row set a caller is allowed
 * to see.
 *
 * Named rather than written inline at each call, because more than one
 * operation asks this same question and differs only in what it computes over
 * the rows the answer settles on. Two copies of the list would be two places
 * for a filter to be added to one read and forgotten on the other, and the
 * reads would then describe different row sets while looking alike.
 */
export interface FilteredReadParams {
  collectionName: string;
  user?: UserContext;
  /**
   * The identity field rules are judged for, when it is not `user`: the
   * redaction basis of a trusted read that still enforces field access. The
   * total beside a page narrows its search by the same fields the page did.
   */
  fieldAccessUser?: UserContext;
  /**
   * The instant the enclosing read resolved releases against.
   *
   * Set only by `listEntries`, which calls this as its own continuation. A
   * standalone count takes its own clock; a nested one MUST take its
   * parent's, or a release becoming due between the two makes the page report
   * pre-release rows beside a post-release `totalDocs`.
   */
  releaseNow?: Date;
  /** Search query to filter entries by searchable fields */
  search?: string;
  /** Where clause for advanced filtering */
  where?: WhereFilter;
  /** When true, bypass all access control checks */
  overrideAccess?: boolean;
  /**
   * Enforce FIELD-level read rules even on a read that is otherwise trusted.
   *
   * Carried on the aggregate surface for the same reason the row scope is: the
   * search narrowing drops searchable fields the caller may not read, and an
   * aggregate resolved without this trusts every one of them. The page would
   * then match on a narrowed set of fields while the total beside it matched on
   * all of them — and `search=<guess>` against a withheld field becomes a
   * probe whose answer is the count.
   */
  enforceFieldAccess?: boolean;
  /**
   * The instant a timeseries window ends at, when the caller named one.
   *
   * Carried on the shared params so the plan can refuse an unusable one before
   * the read hooks run, rather than after.
   */
  now?: Date;
  /**
   * The interval a timeseries buckets by, when this read is one.
   *
   * Carried on the shared params so the plan can refuse an unusable one after
   * collection authorization and before the read hooks, rather than before
   * either.
   */
  interval?: unknown;
  /** Whether the plan must refuse an interval it has no expression for. */
  requireBucketableInterval?: boolean;
  /**
   * Refuse the group key unless the column it names stores a date.
   *
   * Carried on the params rather than checked by the caller after the fact, so
   * the refusal happens inside the plan and therefore before the read hooks
   * run. A timeline is the only read that needs it; a count and a bucket set
   * group whatever scalar they were given.
   */
  requireTimestampGroupKey?: boolean;
  /**
   * This `where` was built by the framework from a route it was asked to
   * render, not received from a request.
   *
   * Exempts it from `assertFilterableFields`, whose subject is a caller
   * CHOOSING probe values against a field it may not read. Per-operation and
   * never a config field, so a nested call cannot inherit it.
   */
  frameworkFilter?: boolean;
  /**
   * Which collections a trusted read may reach as relationships are expanded,
   * asked per RELATED collection. Absent means every populated target inherits
   * the caller's trust. Evaluated as `overrideAccess && trusted(target)`, so it
   * can only ever narrow. See {@link RelatedRowReadContext.trusted}.
   */
  trusted?: TrustBound;
  /**
   * The route middleware already ran the RBAC gate for the authorizing
   * operation; skip only that redundant re-check. Mirrors listEntries so the
   * count beside a route-authorized enumeration answers the same question and
   * does not fall back to 0 for update/delete-only callers.
   */
  routeAuthorized?: boolean;
  /**
   * The caller's authenticated scope, mirroring listEntries so a scoped key
   * counts exactly the rows it can list.
   */
  authenticatedScope?: AuthenticatedScope;
  /**
   * The API key behind `authenticatedScope`, by id: what the waiting list
   * names a key's caller by. Passed through only to build that caller for
   * `_waitingForMe`; a scope with no key id keeps nothing there.
   */
  apiKeyId?: string;
  /**
   * Draft/Published filter override (only effective when collection.status === true).
   * See listEntries for full semantics.
   */
  status?: StatusOption;
  /**
   * Requested content locale. Kept in parity with listEntries so a locale-scoped
   * filter (M4c EXISTS) counts the same rows the page returns. For plain reads it has no
   * effect on the count (localized display resolution is post-query).
   */
  locale?: string;
  /** Fallback control (`false`/`"none"` disables fallback). */
  fallbackLocale?: string | false;
  /** `"all"`: every language's values are read beside the read's own. */
  translations?: "all";
  /**
   * A grant waiving this collection's read hooks, issued to the plugin that
   * declared it. Effective only for a collection it covers; see
   * {@link readHooksWaived}.
   */
  hookExemptRead?: HookExemptRead;
  /**
   * Set by `listEntries`, which has already run the read hooks for this
   * request and forwards the filter they settled on. A standalone count runs
   * them itself, so the total answers the same question as a list would.
   */
  readHooksAlreadyRan?: boolean;
  /**
   * Language filter, already extracted by the caller (listEntries). When present it is
   * applied directly instead of re-extracting `_translated` from `where` — listEntries strips
   * `_translated` from the where it forwards, so re-extraction would find nothing and the count
   * would over-count.
   */
  translationFilter?: TranslationStatusFilter;
  /**
   * The translation queue's condition, forwarded by `listEntries` from its own
   * option of that name so the total counts the same documents the page lists.
   * Never read from `where`, where the shape check refuses its key.
   */
  translationQueueFilter?: TranslationQueueWorkFilter;
  /**
   * Workflow conditions (`_pendingChange`, `_inRelease`), already extracted by
   * the caller (listEntries), which strips them from the `where` it forwards
   * exactly as it strips `_translated`.
   */
  workflowFilter?: WorkflowFilter;
  /**
   * Component table names and discriminator columns, already resolved by the
   * caller (listEntries) for this same request.
   *
   * The list path resolves both to build its page, then asks for a total over
   * the same filters, so without this the count repeats a registry lookup per
   * component slug and a catalog introspection per table: column and index
   * reads on Postgres and MySQL, a PRAGMA each on SQLite. A standalone count
   * omits them and resolves its own.
   */
  resolvedComponentTables?: Map<string, string>;
  resolvedComponentTypeColumns?: Map<string, string>;
  /** Arbitrary data passed to hooks via context */
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  /**
   * The field whose distinct values become buckets.
   *
   * Judged by `assertQueryReadable` alongside `where` and `sort`, because the
   * bucket set IS the distinct values of the column: grouping by a field the
   * caller may not read hands back the whole value set at once, where a
   * `where` yields it one probe at a time.
   */
  groupBy?: string;
  /** See `listEntries`' `hiddenFields`: the same refusal, for an aggregate. */
  hiddenFields?: HiddenFieldPaths;
}

/**
 * A list's total from a count taken no further than `countUpTo`: exact when at
 * most that many entries match, otherwise `capped`, with a total to page by
 * that is one past the rows counted when more exist beyond them, so the page
 * after the last one counted is still offered.
 */
export function cappedListTotal(
  result: CollectionServiceResult<{ count: number; atLeast: boolean }>,
  countUpTo: number
): { total: number; capped: boolean } {
  // A count that failed reads as none, as an exact count's failure does.
  if (!result.success || !result.data) return { total: 0, capped: false };
  const { count, atLeast } = result.data;
  if (!atLeast && count <= countUpTo) return { total: count, capped: false };
  return { total: atLeast ? count + 1 : count, capped: true };
}
