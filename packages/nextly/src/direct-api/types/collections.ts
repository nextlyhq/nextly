/**
 * Direct API Collection Type Definitions
 *
 * Argument and result types for collection CRUD, counting, and bulk operations.
 *
 * @packageDocumentation
 */

import type { TimeseriesInterval } from "../../domains/collections/query/timeseries-interval";
import type { PartOutcome } from "../../domains/collections/services/publish-parts";
import type { PartMarks } from "../../domains/versions/described-from";
import type { FieldRewriteValue } from "../../domains/versions/field-rewrite";
import type { RowPartReview } from "../../domains/workflows/row-review-states";
import type { HookWarning } from "../../hooks/side-effect-warnings";

import type {
  CollectionSlug,
  DirectAPIConfig,
  PopulateOptions,
  RunAsPrincipal,
  SingleSlug,
  WhereFilter,
} from "./shared";

/**
 * What a row of a list read carries beside its fields when the read asks for its review state
 * (`reviewState: true`): each part where it stands in the collection's workflow. Absent where the
 * read did not ask, for a visitor, and for a collection no workflow holds. `find`'s row type is
 * left as it is, so existing callers keep compiling; a caller that asks for the review state
 * intersects its rows with this (`RowFromCollectionSlug<"posts"> & RowReviewState`).
 */
export interface RowReviewState {
  _review?: { parts: RowPartReview[] };
}

/**
 * Arguments for finding multiple documents in a collection.
 *
 * @typeParam TSlug - The collection slug literal type (auto-inferred from `collection`)
 *
 * @example
 * ```typescript
 * // With generated types - slug and return type are inferred:
 * const posts = await nextly.find({ collection: 'posts' });
 * // posts.items is typed as Post[]
 *
 * // Without generated types - accepts any string:
 * const posts = await nextly.find({
 *   collection: 'posts',
 *   where: { status: { equals: 'published' } },
 *   limit: 10,
 *   sort: '-createdAt',
 *   depth: 2,
 * });
 * ```
 */
export interface FindArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /**
   * Attach `_sources`: for each translatable field, the language its value
   * came from, its own or a fallback one; `null` where no language holds one.
   *
   * @default false
   */
  sourceLocales?: boolean;
  /**
   * Give each row its review state under `_review`: each part where it stands in the
   * collection's workflow, as `workflows.reviewState` places it. Rows of a collection no
   * workflow holds carry none.
   */
  reviewState?: boolean;

  /**
   * `"all"`: attach every language's values beside the read's own, under
   * `_allLocales` (`{ field: { code: value } }`). Every field keeps its own
   * type. A public read holds published values only.
   */
  translations?: "all";

  /** Collection slug (required) */
  collection: TSlug;

  /**
   * Query conditions for filtering.
   *
   * Where clause syntax for filtering.
   *
   * @example
   * ```typescript
   * where: {
   *   status: { equals: 'published' },
   *   publishedAt: { less_than: new Date().toISOString() },
   * }
   * ```
   */
  where?: WhereFilter;

  /**
   * This `where` was built by the framework from a route it was asked to
   * render, rather than received from a request.
   *
   * Exempts it from the guard that refuses a filter naming a field the caller
   * may not read. That guard's subject is a caller CHOOSING probe values to
   * bisect a hidden value; framework lookups do not choose, they address.
   *
   * Declared HERE, on the per-operation arguments, and deliberately not on
   * `DirectAPIConfig`: `mergeConfig` fills anything a nested Direct API call
   * omits from the instance defaults, so a config-level exemption would let a
   * caller-supplied `where` reaching a nested read acquire the framework's
   * trust. Absent means untrusted, and nothing can supply it on a caller's
   * behalf.
   */
  frameworkFilter?: true;

  /**
   * Draft/Published lifecycle scope for the read (only effective when the
   * collection has the built-in `status` lifecycle). Unlike a `where` clause on
   * the `status` column, this drives the query service's lifecycle-aware filter,
   * so it ALSO constrains a localized collection's per-locale companion
   * `_status` — a draft translation under a published main row is not returned.
   * `"published"` is enforced even for a trusted (`overrideAccess: true`) read.
   */
  status?: "published" | "draft" | "all";

  /**
   * Maximum documents per page.
   *
   * @default 10
   */
  limit?: number;

  /**
   * Page number (1-indexed).
   *
   * @default 1
   */
  page?: number;

  /**
   * Rows to skip before the first one returned, instead of a page: `offset:
   * 6, limit: 6` returns items 7 to 12, whether or not that is a page. A whole
   * number from 0; refused together with `page`. The total stays the full
   * match count, and `hasNext` and `hasPrev` follow the offset.
   */
  offset?: number;

  /**
   * Whether to count the total. `"exact"` (the default) counts every matching
   * document. `"none"` runs no count at all, for a list that pages forward
   * and never shows how many there are: `meta.totalSkipped` is then `true`,
   * `hasNext` still says whether a next page exists (the page reads one
   * document past its end to find out), and `meta.total` is NOT a count but
   * a lower bound, the documents before the page plus those read, or 0 when
   * the page read none.
   *
   * @default "exact"
   */
  count?: "exact" | "none";

  /**
   * What a sort key naming no sortable field does: `"drop"` (the default)
   * warns and sorts by the others; `"refuse"` refuses the read, naming each.
   *
   * @experimental
   */
  unknownSort?: "drop" | "refuse";

  /**
   * Sort order.
   *
   * Use field name for ascending, prefix with `-` for descending.
   *
   * @example
   * ```typescript
   * sort: '-createdAt'  // Newest first
   * sort: 'title'       // Alphabetical
   * sort: ['-featured', '-createdAt'] // Featured first, then newest
   * ```
   *
   * Several keys sort in turn. Entries still tied come back in id order, and
   * an entry with no value for a key comes after those with one, in either
   * direction.
   */
  sort?: string | string[];

  /**
   * Specific fields to include/exclude.
   *
   * Set field to `true` to include, `false` to exclude.
   * By default, all non-hidden fields are included.
   *
   * @example
   * ```typescript
   * select: { title: true, content: true, author: true }
   * ```
   */
  select?: Record<string, boolean>;

  /**
   * Control relationship population per field.
   *
   * @example
   * ```typescript
   * populate: {
   *   author: { select: { name: true, email: true } },
   *   category: false,  // Don't populate
   * }
   * ```
   */
  populate?: Record<string, boolean | PopulateOptions>;

  /**
   * Disable pagination and return all documents.
   *
   * When `false`, returns all matching documents without pagination metadata.
   * Use with caution for large collections.
   *
   * @default true
   */
  pagination?: boolean;
}

/**
 * Arguments for finding a single document by ID.
 *
 * @example
 * ```typescript
 * const post = await nextly.findByID({
 *   collection: 'posts',
 *   id: 'post-123',
 *   depth: 2,
 * });
 * ```
 */
export interface FindByIDArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /** Document ID (required) */
  id: string;

  /**
   * Return the pending working draft in place of the live row when one exists
   * (draft/published split). Mirrors the read-side `draft` parameter in
   * Payload's `findByID`. Effective only on a drafts-enabled, non-localized
   * collection with the `status` lifecycle, and gated by an update-capability
   * probe: a caller who cannot edit the document still gets the published row,
   * so this never exposes a draft to a read-only caller.
   *
   * @default false
   */
  draft?: boolean;

  /**
   * As {@link FindArgs.status}, and present for the reason a by-id read needs
   * it as much as a list does: an untrusted read that states nothing is bounded
   * to public states -- `resolveStatusFilter`'s default -- so a row that has
   * never been published answers 404 to the very caller `find({ status: "all" })`
   * just listed it for. `draft: true` does not reach that row either: the
   * working-draft overlay runs only on a row the lifecycle filter let through.
   *
   * The query service has always accepted this; only the Direct API dropped it,
   * and a caller passing it before this field existed was silently ignored.
   */
  status?: "published" | "draft" | "all";

  /**
   * Whole-document fallback. A published read in a language the document is
   * not published in answers not found; with this set it answers in the first
   * language of the fallback chain the document is published in instead, and
   * says which in `_locale`. Its relationships, components and field fallback
   * are read in that language.
   *
   * @default false
   */
  wholeDocumentFallback?: boolean;

  /**
   * Attach `_sources`: for each translatable field, the language its value
   * came from, its own or a fallback one; `null` where no language holds one.
   *
   * @default false
   */
  sourceLocales?: boolean;

  /**
   * `"all"`: attach every language's values beside the read's own, under
   * `_allLocales` (`{ field: { code: value } }`). Every field keeps its own
   * type. A public read holds published values only.
   */
  translations?: "all";

  /**
   * Specific fields to include/exclude.
   */
  select?: Record<string, boolean>;

  /**
   * Control relationship population per field.
   */
  populate?: Record<string, boolean | PopulateOptions>;
}

/**
 * Arguments for creating a new document.
 *
 * @typeParam TSlug - The collection slug literal type (auto-inferred from `collection`)
 *
 * @example
 * ```typescript
 * const post = await nextly.create({
 *   collection: 'posts',
 *   data: {
 *     title: 'Hello World',
 *     content: 'My first post',
 *     status: 'draft',
 *   },
 * });
 * ```
 */
export interface CreateArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /** Document data (required) */
  data: Record<string, unknown>;

  /**
   * ID of existing document to duplicate.
   *
   * When provided, copies data from the source document
   * and merges with provided `data`.
   */
  duplicateFromID?: string;

  /**
   * Skip validation hooks.
   *
   * @default false
   */
  draft?: boolean;

  /**
   * Disable verification email for auth collections.
   *
   * When creating users in auth-enabled collections,
   * set to `true` to skip sending verification email.
   *
   * @default false
   */
  disableVerificationEmail?: boolean;

  /**
   * Skip cache revalidation for this write (the outbox drain still runs, so
   * webhooks are unaffected). Set by a CLI, seed, or bulk-import caller that
   * owns its own cache strategy and does not want a revalidation per row.
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * Arguments for updating an existing document.
 *
 * Supports updating by ID or by where clause (bulk update).
 *
 * An update says which version it changes, the `_rev` from the read it was
 * made from, or that it replaces whatever is stored (`_overwrite: true`).
 * One that says neither is refused with `VERSION_REQUIRED`.
 *
 * @typeParam TSlug - The collection slug literal type (auto-inferred from `collection`)
 *
 * @example
 * ```typescript
 * // Update by ID, from a read of it
 * const post = await nextly.findByID({ collection: 'posts', id: 'post-123' });
 * await nextly.update({
 *   collection: 'posts',
 *   id: 'post-123',
 *   data: { status: 'published', _rev: post?._rev },
 * });
 *
 * // Bulk update by where clause: a query names no one document's version
 * await nextly.update({
 *   collection: 'posts',
 *   where: { status: { equals: 'draft' } },
 *   data: { status: 'archived', _overwrite: true },
 * });
 * ```
 */
export interface UpdateArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /**
   * Document ID for single update.
   *
   * Either `id` or `where` must be provided.
   */
  id?: string;

  /**
   * Query conditions for bulk update.
   *
   * Either `id` or `where` must be provided.
   */
  where?: WhereFilter;

  /** Update data (required) */
  data: Record<string, unknown>;

  /**
   * Autosave draft instead of publishing.
   *
   * @default false
   */
  draft?: boolean;

  /**
   * Overwrite existing files instead of creating new versions.
   *
   * Applies to upload collections.
   *
   * @default false
   */
  overwriteExistingFiles?: boolean;

  /**
   * Skip cache revalidation for this write (the outbox drain still runs). Set by
   * a CLI, seed, or bulk-import caller that owns its own cache strategy.
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * Arguments for deleting documents.
 *
 * Supports deleting by ID or by where clause (bulk delete).
 *
 * @example
 * ```typescript
 * // Delete by ID
 * await nextly.delete({
 *   collection: 'posts',
 *   id: 'post-123',
 * });
 *
 * // Bulk delete by where clause
 * await nextly.delete({
 *   collection: 'posts',
 *   where: { status: { equals: 'archived' } },
 * });
 * ```
 */
export interface DeleteArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /**
   * Document ID for single delete.
   *
   * Either `id` or `where` must be provided.
   */
  id?: string;

  /**
   * Query conditions for bulk delete.
   *
   * Either `id` or `where` must be provided.
   */
  where?: WhereFilter;

  /**
   * Skip cache revalidation for this delete (the outbox drain still runs). Set
   * by a CLI, seed, or bulk-import caller that owns its own cache strategy.
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * Arguments for counting documents in a collection.
 *
 * @example
 * ```typescript
 * const { total } = await nextly.count({
 *   collection: 'posts',
 *   where: { status: { equals: 'published' } },
 * });
 * ```
 */
export interface CountArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /** Query conditions for filtering */
  where?: WhereFilter;

  /**
   * As {@link FindArgs.frameworkFilter}. A count is a CLEANER oracle than a
   * listing -- it answers 1 or 0 for a guessed value and returns no row to
   * redact -- so the same exemption has to be expressible here and nowhere
   * looser.
   */
  frameworkFilter?: true;

  /**
   * As {@link FindArgs.status}, and present for the same reason a count mirrors
   * every other one of `find`'s filters: the total has to describe the rows a
   * list would return. Without it an untrusted count silently answers
   * `published` only -- `resolveStatusFilter`'s default for a caller that
   * states nothing -- so `count()` and `find({ status: "all" }).meta.total`
   * disagree about one collection, and neither says why.
   *
   * The query service has always accepted this; only the Direct API dropped it.
   */
  status?: "published" | "draft" | "all";
}

/**
 * Arguments for a grouped read.
 *
 * Extends {@link CountArgs} rather than restating its filters, so a group
 * accepts exactly what a count accepts. The parity is the point: the buckets
 * describe the rows a count of the same arguments would have counted, and a
 * filter that existed on only one of them would let the two disagree.
 *
 * @example
 * ```typescript
 * const { buckets, truncated } = await nextly.group({
 *   collection: 'orders',
 *   groupBy: 'region',
 *   where: { status: { equals: 'paid' } },
 * });
 * ```
 */
export interface GroupArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends CountArgs<TSlug> {
  /**
   * The field whose distinct values become the buckets.
   *
   * Refused when it names a field carrying a read rule, when it names the
   * owner column, or when it resolves to no column at all — a group key that
   * quietly did nothing would answer with one bucket holding every row.
   */
  groupBy: string;

  /**
   * How many buckets to return, bounded by the server's own cap.
   *
   * Applied after grouping completes, so it chooses among finished buckets and
   * never changes which rows were aggregated.
   */
  bucketLimit?: number;
}

/**
 * Result of a grouped read.
 */
export interface GroupResult {
  /** Distinct values of the grouped field, largest bucket first. */
  buckets: { value: string | null; count: number }[];

  /**
   * Whether buckets were left out because the cap was reached.
   *
   * Reported rather than hidden, for the reason a bounded count reports
   * `atLeast`: a chart that silently omits categories reads as the whole
   * picture, and the reader acts on whichever it shows as largest.
   */
  truncated: boolean;
}

/**
 * Arguments for a timeseries read.
 *
 * @example
 * ```typescript
 * const trend = await nextly.timeseries({
 *   collection: 'orders',
 *   dateField: 'createdAt',
 *   interval: 'day',
 *   intervals: 30,
 * });
 * ```
 */
export interface TimeseriesArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends CountArgs<TSlug> {
  /**
   * The date field whose values place each row on the timeline.
   *
   * Refused when it names a field carrying a read rule, when it names the
   * owner column, or when the column it resolves to does not store a date —
   * a bucketing expression over anything else answers something different on
   * each database.
   */
  dateField: string;

  /** How wide each point is. */
  interval: TimeseriesInterval;

  /**
   * How many intervals the window covers, ending with the current one.
   *
   * Bounds the READ rather than the answer: the window's oldest start becomes
   * a lower bound on the date column, so a long history is never scanned to
   * produce a short chart.
   */
  intervals?: number;

  /**
   * The instant the window ends at, defaulting to now.
   *
   * Pass one to ask for a window as of a period end — a report for last month,
   * rather than for whenever the report happened to run.
   */
  now?: Date;
}

/**
 * Result of a timeseries read.
 */
export interface TimeseriesResult {
  /**
   * One point per interval in the window, oldest first.
   *
   * An interval with no rows is present with a count of zero rather than
   * omitted. A `GROUP BY` cannot report a bucket it never grouped, and a line
   * drawn through the gap would read as steady activity rather than none.
   *
   * Zero means no rows, never unknown: every interval in the window was read.
   */
  points: { start: string; count: number }[];

  /** The interval the points were bucketed by. */
  interval: TimeseriesInterval;
}

/**
 * Arguments for bulk deleting multiple documents by IDs.
 *
 * @example
 * ```typescript
 * const result = await nextly.bulkDelete({
 *   collection: 'posts',
 *   ids: ['post-1', 'post-2', 'post-3'],
 * });
 * ```
 */
export interface BulkDeleteArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /** Array of document IDs to delete (required) */
  ids: string[];

  /**
   * Skip cache revalidation for this bulk delete (the outbox drain still runs).
   * Set by a CLI, seed, or bulk-import caller that owns its cache strategy.
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * Arguments for duplicating a document.
 *
 * @example
 * ```typescript
 * const duplicate = await nextly.duplicate({
 *   collection: 'posts',
 *   id: 'post-123',
 *   overrides: { title: 'Copy of Original' },
 * });
 * ```
 */
export interface DuplicateArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug (required) */
  collection: TSlug;

  /** ID of document to duplicate (required) */
  id: string;

  /**
   * Field overrides to apply to the duplicate.
   *
   * These values override the copied data.
   */
  overrides?: Record<string, unknown>;

  /**
   * Skip cache revalidation for this duplicate (the outbox drain still runs).
   * Set by a CLI, seed, or bulk-import caller that owns its cache strategy.
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * @experimental Arguments for `createFromSource()`: create a document that
 * copies a stored one, read as the caller first.
 */
export interface CreateFromSourceArgs<
  TSlug extends CollectionSlug = CollectionSlug,
> extends DirectAPIConfig,
    RunAsPrincipal {
  /** Collection slug the new document is created in (required) */
  collection: TSlug;

  /** Document data (required) */
  data: Record<string, unknown>;

  /**
   * The stored document the new one copies, read as the caller before
   * anything is created. `field` names the source field the copied value
   * came from, where it differs from the field it is written to.
   */
  source: { collection: string; id: string; field?: string };

  /**
   * Skip cache revalidation for this write (the outbox drain still runs).
   *
   * @default false
   */
  disableRevalidate?: boolean;
}

/**
 * Result of a count operation.
 *
 * the wire API's `respondCount` envelope both speak the same key.
 */
export interface CountResult {
  /** Total number of documents matching the query */
  total: number;
}

/**
 * Result of a delete-by-id or delete-by-where operation.
 *
 * `delete()` calls return `{ message, item }` (`MutationResult`) so they
 * match the wire API's `respondMutation` envelope. `DeleteResult` is still
 * used for the bulk-by-where path where multiple IDs may be returned.
 */
export interface DeleteResult {
  /** Whether the delete was successful */
  deleted: boolean;

  /** IDs of deleted documents */
  ids: string[];

  /**
   * Side effects that failed after the rows were deleted, when any did.
   *
   * Present only when a post-commit hook threw. The rows are gone either way,
   * so this reports a side effect that did not run rather than a failed
   * delete. Mirrors `MutationResult.warnings`, so a delete by `where` reports
   * a hook failure the same way a delete by id does.
   */
  warnings?: HookWarning[];
}

/**
 * Result of a bulk operation with partial success support.
 *
 * Phase 4.5: redesigned to carry full success records (not just ids) and
 * structured per-item failures keyed by canonical NextlyErrorCode. The
 * direct-API surface mirrors the wire shape emitted by respondBulk so
 * direct-API callers and HTTP callers see the same data on the success
 * path.
 *
 * Generic over T:
 *   - For delete: T is `{ id: string }`.
 *   - For update/create: T is the full record.
 */
export interface BulkOperationResult<T = { id: string }> {
  /** Records successfully processed. */
  successes: T[];

  /** Structured per-item failures. */
  failures: Array<{
    /** Identifier of the entry that failed. */
    id: string;
    /** Canonical NextlyErrorCode value. */
    code: string;
    /** Public-safe message (no identifier or value echo). */
    message: string;
  }>;

  /** Total number of documents processed. */
  total: number;

  /** Number of successful operations. */
  successCount: number;

  /** Number of failed operations. */
  failedCount: number;

  /**
   * Side effects that failed after the rows were written, when any did.
   *
   * Distinct from `failures`, which is per-ITEM and means that item did not
   * happen. This is per-OPERATION: every listed success is durable, and a hook
   * that ran after the write threw. Reporting one as the other would tell a
   * caller a saved row failed and invite a retry that writes it twice.
   */
  warnings?: HookWarning[];
}

/**
 * Arguments for `nextly.publish()` and `nextly.unpublish()`: which parts of one entry move.
 *
 * @experimental Until publishing per language is complete.
 */
export interface PublishArgs<TSlug extends CollectionSlug = CollectionSlug>
  extends DirectAPIConfig,
    RunAsPrincipal {
  /**
   * Skip cache revalidation for this change (the outbox drain still runs), as an update can: for
   * a caller that owns its cache strategy.
   */
  disableRevalidate?: boolean;
  /** Collection slug (required). */
  collection: TSlug;
  /** The entry's id (required). */
  id: string;
  /** The languages chosen, or `"all"` for every language the site has. */
  locales: readonly string[] | "all";
  /** Whether the shared part is chosen as well. */
  shared?: boolean;
  /** Say what the change would do, and change nothing. */
  describe?: boolean;
  /**
   * The version the change is made from, as a read returned it (`_rev`, such as `"7"`, or
   * `"7.es:3"` from a read of Spanish), or `_overwrite: true`.
   */
  data?: { _rev?: string; _overwrite?: boolean };
  /**
   * A publish made without review, and why: told to the publish gate, which decides whether this
   * caller may (trusted code may, with a reason), and never stored.
   */
  withoutReview?: { reason: string };
}

/**
 * What `nextly.publish()` and `nextly.unpublish()` did, or would do, to each part of the entry.
 *
 * @experimental
 */
export interface PublishResult {
  id: string;
  languages: PartOutcome[];
  shared: { changes: boolean; added: boolean };
  /**
   * With `describe`, the version the description was made from: given back as `data._rev` with the
   * same parts, the change is refused where one of them changed since.
   */
  _rev?: string;
  /** With `describe`, a mark of each part, to compare with another description's. */
  marks?: PartMarks;
}

/** What every `nextly.rewriteField` call names, of an entry or of a Single. */
interface RewriteFieldArgsBase
  extends Pick<DirectAPIConfig, "overrideAccess" | "user"> {
  /** A top-level field, by name. */
  field: string;
  /**
   * The language a translated field is rewritten in; the default language
   * when omitted. A shared field takes none.
   */
  locale?: string;
  /** The version (`_rev`) the document was read at. */
  expectedVersion: string;
  /** The new value, or how to compute it from each copy's own. */
  set: FieldRewriteValue;
  /** Why, kept in the document's history. */
  reason: string;
  /**
   * A publish without review, with its reason: needed to change the live copy
   * of a document under a workflow, which no approval covers.
   */
  withoutReview?: { reason: string };
}

/**
 * @experimental Arguments for `nextly.rewriteField` on an entry: one field of
 * one entry, rewritten on its live copy and on every pending draft that holds
 * it, without publishing, from the version the caller read.
 *
 * Trusted server code by default, as every Direct API call is
 * (`overrideAccess: true`). Made for a person (`overrideAccess: false` with
 * `user`), it needs their permission to update the entry and, where the
 * collection has a publish lifecycle, to publish it.
 */
export interface RewriteFieldArgs extends RewriteFieldArgsBase {
  /** The entry's collection. */
  collection: CollectionSlug;
  /** The entry's id. */
  id: string;
}

/**
 * @experimental Arguments for `nextly.rewriteField` on a Single: as
 * {@link RewriteFieldArgs}, with the Single named by its slug in place of a
 * collection and an id.
 */
export interface RewriteSingleFieldArgs extends RewriteFieldArgsBase {
  /** The Single, by slug. */
  single: SingleSlug;
}
