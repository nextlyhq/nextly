/**
 * Shared types for collection domain services.
 *
 * These types were originally defined in collection-entry-service.ts and are
 * used across all split services (access, hook, query, mutation, bulk).
 */

import type { StaleVersionPublicData } from "../../../errors/public-data";
import type { RevalidationIntent } from "../../../revalidation/types";

/**
 * Service result type for legacy format compatibility.
 * Used by collection services for consistent response structure.
 *
 * @public
 */
export interface CollectionServiceResult<T = unknown> {
  success: boolean;
  statusCode: number;
  message: string;
  data: T | null;
  /**
   * Canonical `NextlyError` code for failure envelopes that originate from a
   * NextlyError (or a mapped database error). The HTTP status alone is
   * ambiguous — 409 covers both DUPLICATE and CONFLICT — so boundary
   * translators (dispatcher, Direct API) use this to rebuild the precise
   * error instead of guessing from the status.
   */
  code?: string;
  /**
   * The error's public data (failure only) -- the same object that reaches the
   * wire as `error.data`. Public by definition, unlike `logContext`, so it can
   * ride this shape safely, and carrying it is what lets a boundary rebuild an
   * error whose meaning lives there: a rate limit's retry interval, which the
   * route needs to emit `Retry-After`.
   */
  publicData?: unknown;
  /**
   * Which check refused, for the server's log only, set by an access gate on
   * its refusal. Logged where the refusal reaches its caller, which is never a
   * gate asked only whether something is allowed.
   */
  refusalReason?: string;
  /** Translation key for the public message, when the thrower set one. */
  messageKey?: string;
  /**
   * Per-field validation issues (failure only). Carried through the
   * result shape so the dispatcher and Direct API can rebuild the
   * canonical VALIDATION_ERROR envelope with field paths intact.
   */
  errors?: Array<{ path: string; code: string; message: string }>;
  /**
   * Whether this write appended a durable outbox event, independent of
   * `success`. A create/update/delete records the event inside its transaction,
   * then runs post-commit hooks: if one of those hooks throws, the write is
   * already committed but `success` is reported `false`. Post-write side effects
   * (the webhook fast-drain and retention pass) key off this flag, not `success`,
   * so a committed-but-hook-failed write still gets its immediate delivery while
   * a write that recorded nothing (validation/access failure) does not.
   */
  eventRecorded?: boolean;
  /**
   * The cache tags/paths this write invalidates, computed at the write where the
   * slug/previous-slug/locale are in scope and flushed post-commit (alongside the
   * webhook fast-drain) through the registered {@link CacheRevalidator}. Absent
   * when the write recorded nothing or revalidation is disabled for the target.
   */
  revalidationIntent?: RevalidationIntent;
  /**
   * The entries a delete took with it through a relation that deletes with
   * its target, by collection and id: a batch rechecks the releases holding
   * them, as it rechecks those holding the entries it was asked to delete,
   * once its transaction commits. Set beside `revalidationIntent`, so only by
   * a delete that removed its row.
   */
  takenAlong?: readonly { collection: string; entryId: string }[];
  /**
   * Whether this operation committed a content write to the database — true for a
   * create/update/delete that reached and committed its transaction (even one
   * that opted out of BOTH recording and revalidation, and even one whose
   * post-commit hook then threw), false for a rejected request (validation /
   * access / not-found). The write-path retention pass keys off this so it runs
   * for every durable write yet skips a request that changed nothing, without
   * conflating `success` (a no-op reports success) with a committed write.
   */
  committed?: boolean;
  /**
   * The stored id of the document a read by id returned, taken from the row
   * as loaded, before any `afterRead` hook ran. `data` is presentation output a
   * hook may reshape or project, so a caller asking which document a read
   * resolved to — a `beforeOperation` hook may rewrite the id — reads it here
   * rather than from `data.id`.
   */
  resolvedEntryId?: string;
  /**
   * @experimental Set on the answer to an update's dry run, which made the
   * update and rolled it back: `data` is what it would store, and nothing
   * was stored.
   */
  dryRun?: true;
  /**
   * @experimental What a dry run's `within` answered inside its transaction,
   * where it named one.
   */
  judged?: unknown;
}

/**
 * User context for access control.
 *
 * Contains the minimum user information needed for evaluating access rules.
 * Passed to CRUD methods to enable collection-level access control.
 *
 * @public
 */
export interface UserContext {
  /** Unique user identifier */
  id: string;
  /** User's role (required for single-role role-based access rules) */
  role?: string;
  /**
   * User's roles (many-to-many). Role-based access rules match if ANY of
   * these roles is allowed; `role` is folded in when present.
   */
  roles?: string[];
  /** User's display name (optional, for logging/auditing) */
  name?: string;
  /** User's email address (optional, for logging/auditing) */
  email?: string;
  /** Additional user data passed from the request */
  [key: string]: unknown;
}

/**
 * Result of a bulk operation (create, update, or delete).
 *
 * Tracks successful and failed operations with structured per-item error
 * information for each failed entry. Uses partial success pattern where
 * some operations may succeed while others fail.
 *
 * Phase 4.5: redesigned to carry full success records (not just ids) and
 * structured per-item failures (canonical NextlyErrorCode + public-safe
 * message). The dispatcher decomposes this directly into the wire shape
 * via respondBulk; admin gets one round-trip with no re-fetch needed.
 *
 * Generic over T:
 *   - For delete: T is `{ id: string }`. Records are gone; no point
 *     materializing more than the id.
 *   - For update/create: T is the full record. The records changed and
 *     the client needs the new values.
 *
 * @public
 */
export interface BulkOperationResult<T = { id: string }> {
  /** Records successfully processed. Full record for update; just `{id}` for delete. */
  successes: T[];
  /** Structured per-item failures. */
  failures: Array<{
    /** Identifier of the entry that failed (matches the request's input id). */
    id: string;
    /** Canonical NextlyErrorCode value (e.g. "NOT_FOUND", "FORBIDDEN", ...). */
    code: string;
    /** Public-safe message (NextlyError.publicMessage; no identifier or value echo). */
    message: string;
    /**
     * For an entry refused as out of date (`STALE_VERSION`): its current
     * version, and who changed it last and when where the caller may be told,
     * as the refusal of a single save says.
     *
     * @experimental
     */
    data?: StaleVersionPublicData;
  }>;
  /** Total number of entries attempted. */
  total: number;
  /** Count of successful operations. */
  successCount: number;
  /** Count of failed operations. */
  failedCount: number;
  /**
   * Whether any item appended a durable outbox event, independent of
   * `successCount`. A per-item write can commit its row + event and still be
   * counted a failure when a post-commit hook throws (it returns
   * `success: false`), so a batch where every committed item hit that path has
   * `successCount === 0` yet owes deliveries. Post-write side effects key off
   * this so those events still get the immediate drain.
   */
  eventRecorded?: boolean;
  /**
   * The cache-revalidation intents of every committed item in the batch,
   * aggregated so the post-commit flush busts all their tags at once. Absent
   * when nothing was recorded or revalidation is disabled for the target.
   */
  revalidationIntents?: RevalidationIntent[];
}

/**
 * Result from batch entry operations (createEntries, updateEntries, deleteEntries).
 *
 * Uses index-based error tracking for operations on arrays of entries.
 *
 * @public
 */
export interface BatchOperationResult {
  /** Number of entries successfully processed */
  successful: number;
  /** Number of entries that failed */
  failed: number;
  /** IDs of successfully created/updated entries */
  ids: string[];
  /**
   * Detailed error information for each failed entry. `code` is the code of
   * the entry's own answer (`ENTITY_NOT_MIGRATED` for a missing table or
   * column, `NOT_FOUND`, `VALIDATION_ERROR`, ...), the code the single-entry
   * write reports for the same failure. Optional so a result built before
   * codes were reported still type-checks; every legacy batch sets it.
   */
  errors: Array<{
    index: number;
    error: string;
    code?: string;
    /**
     * For an entry refused as out of date (`STALE_VERSION`): its current
     * version, as on `BulkOperationResult.failures`.
     *
     * @experimental
     */
    data?: StaleVersionPublicData;
  }>;
  /**
   * Whether the committed batch appended any durable outbox event, independent
   * of `successful`. A per-item delete can commit its row + event in the shared
   * transaction and still be counted a failure when its afterDelete hook throws,
   * so a batch where every committed item hit that path has `successful === 0`
   * yet owes deliveries. Set only after the shared transaction commits.
   */
  eventRecorded?: boolean;
  /**
   * The cache-revalidation intents of every committed item in the batch,
   * aggregated so the post-commit flush busts all their tags at once. Absent
   * when nothing was recorded or revalidation is disabled for the target.
   */
  revalidationIntents?: RevalidationIntent[];
}

/**
 * Options for bulk operations (create, update, delete).
 *
 * @public
 */
export interface BulkOperationOptions {
  /**
   * Number of entries to process in each batch.
   * Larger batches are more efficient but use more memory.
   * @default 100
   */
  batchSize?: number;
  /**
   * If true, stops processing and rolls back the entire transaction
   * when any entry fails. If false, continues processing remaining entries.
   * @default false
   */
  stopOnError?: boolean;
  /**
   * If true, skips hook execution (beforeCreate/afterCreate, etc.)
   * for each entry. Useful for high-performance imports.
   * @default false
   */
  skipHooks?: boolean;
}

/**
 * @deprecated Use BulkOperationOptions instead
 */
export type BulkCreateOptions = BulkOperationOptions;

/**
 * Entry for bulk update operations.
 *
 * Contains the ID of the entry to update and the data to apply.
 * Supports partial updates - only specified fields will be modified.
 *
 * @public
 */
export interface BulkUpdateEntry {
  /** ID of the entry to update */
  id: string;
  /** Partial data to update (only specified fields will be modified) */
  data: Record<string, unknown>;
}
