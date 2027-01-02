/**
 * CollectionBulkService — Bulk and batch operations for collection entries.
 *
 * Extracted from CollectionEntryService (6,490-line god file) to handle all
 * bulk/batch operations as a focused service.
 *
 * Responsibilities:
 * - Duplicate entries (fetch + create copy)
 * - Bulk delete/update by IDs (partial success pattern)
 * - Bulk update/delete by query (where clause matching)
 * - Batch create/update/delete in transactions (with rollback support)
 *
 * Delegates single-entry operations to CollectionQueryService and
 * CollectionMutationService, and access checks to CollectionAccessService.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import type { RuleFilter } from "../../../auth/access/rule-answer";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { missingSchemaObject } from "../../../database/missing-column";
import {
  errorFromServiceEnvelope,
  type ServiceErrorEnvelope,
} from "../../../errors/from-service-envelope";
import { NextlyError } from "../../../errors/nextly-error";
import type { StaleVersionPublicData } from "../../../errors/public-data";
import { recordOwnNotice } from "../../../hooks/side-effect-warnings";
import {
  copyableBodyOf,
  isStatusOnlyWrite,
  writeGateFor,
} from "../../../lib/immutable-system-fields";
import type { RevalidationIntent } from "../../../revalidation/types";
import type { WhereFilter } from "../../../services/collections/query-operators";
import type { TrustBound } from "../../../services/collections/trust-grant";
import { narrows } from "../../../services/collections/trust-grant";
import type { Logger } from "../../../services/shared";
import { BaseService } from "../../../shared/base-service";
import { isRequired } from "../../../shared/lib/entry-validation";
import { assertFilterableFields } from "../../../shared/lib/filterable-fields";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import { PAGINATION_DEFAULTS } from "../../../types/pagination";
import { refuseWriteIfRemovedFromCode } from "../../dynamic-collections/services/removed-from-code-writes";
import {
  builderColumnIsUnique,
  fieldProducesColumn,
} from "../../schema/field-rules";
import { fieldsStoredOnRow } from "../../schema/services/field-column-descriptor";
import {
  waitingChangesNotShown,
  type AnswersTogether,
} from "../../versions/answer-as-read";
import { DOCUMENT_VERSION_KEY } from "../../versions/document-revision";
import {
  sameValuesVersionRequirement,
  versionRequiredFor,
} from "../../versions/stale-version";
import { copyValue, firstFreeCopyValue } from "../copy-value";

import type { CollectionAccessService } from "./collection-access-service";
import { errorToServiceResult } from "./collection-mutation/results";
import type {
  CollectionMutationService,
  DeleteRowFilter,
  DeleteRowLanguages,
  RowVerdict,
} from "./collection-mutation-service";
import {
  GoingLiveRelationsBatch,
  isWriteIntegrityFailure,
} from "./collection-mutation-service";
import type { CollectionQueryService } from "./collection-query-service";
import type {
  BatchOperationResult,
  BulkOperationOptions,
  BulkOperationResult,
  BulkUpdateEntry,
  CollectionServiceResult,
  UserContext,
} from "./collection-types";
import { readSourceCopy, type CopySource } from "./copied-from";
import type { ReadReach } from "./write-filter-match";

/**
 * Phase 4.5: decompose a legacy `{success, statusCode, message, data}`
 * service envelope into the new structured per-item failure shape.
 *
 * Mirrors the status-code-to-NextlyErrorCode mapping in
 * `dispatcher/helpers/service-envelope.ts#unwrapServiceResult` so the
 * single-item code path and the bulk per-item failure path agree on
 * codes for identical underlying conditions (404 to NOT_FOUND, etc.).
 *
 * Public messages here follow spec §13.8: generic per-code, no
 * identifier echo, no value leaking. The legacy `result.message` rides
 * to the operator log via the dispatcher's logger; it never enters the
 * wire `failures[]` (which would defeat the §13.8 rubric).
 */
function legacyEnvelopeToFailureFields(result: {
  statusCode?: number;
  code?: string;
  message?: string;
}): ReturnType<typeof failureFieldsOf> {
  // Rebuilt through the shared converter so a per-item failure reports the same
  // code the single-item endpoint reports for the identical failure. This kept
  // its own status table, which sent anything outside 400/403/404/409 to
  // INTERNAL_ERROR -- so an item whose hook threw `rateLimited()` was a rate
  // limit on the single endpoint and an internal error in bulk.
  return failureFieldsOf(errorFromServiceEnvelope(result));
}

/**
 * The code and public message one failed item reports, from the error that
 * answers for it. NextlyError keeps its code and publicMessage; anything else
 * is INTERNAL_ERROR with a generic message, because an untyped error carries
 * no public contract and its text may be raw driver output. Every per-item
 * failure shape in this file derives from this, so a bulk item, a legacy
 * batch item and the single-item endpoint agree on the code for one failure.
 * A validation refusal appends its per-field issues.
 */
function failureFieldsOf(error: unknown): {
  code: string;
  message: string;
  data?: StaleVersionPublicData;
} {
  if (NextlyError.is(error)) {
    return {
      code: String(error.code),
      message: error.publicMessage + validationIssuesSuffix(error.publicData),
      // An item refused as out of date says its current version (and, to a
      // caller who may read it, who changed it and when), as the refusal of
      // a single save does, so the caller can read it again and retry.
      ...(error.code === "STALE_VERSION" && error.publicData
        ? { data: error.publicData as StaleVersionPublicData }
        : {}),
    };
  }
  return { code: "INTERNAL_ERROR", message: "An unexpected error occurred." };
}

/**
 * Discriminated outcome for one item inside a Promise.allSettled fan-out.
 *
 * Each per-id closure inside bulkDeleteEntries / bulkUpdateEntries returns
 * one of these so we can partition into the canonical successes/failures
 * arrays after all per-item promises settle. Keeping the side-effects out
 * of the per-item closure is the safe pattern for concurrent execution
 * (no shared-array mutation across N concurrent promises).
 */
type PerItemOutcome<T> =
  | {
      kind: "success";
      record: T;
      /**
       * Whether this item appended an outbox event. A normal write records; an
       * opted-out (`webhooks: false`) collection does not. Aggregated into the
       * batch result's `eventRecorded` so the wrapper drains only when at least
       * one item actually recorded.
       */
      eventRecorded?: boolean;
      /** The item's cache-revalidation intent, aggregated for the post-commit flush. */
      revalidationIntent?: RevalidationIntent;
    }
  | {
      kind: "failure";
      failure: {
        id: string;
        code: string;
        message: string;
        data?: StaleVersionPublicData;
      };
      /**
       * Set when the item committed its row + outbox event but a post-commit
       * hook then threw, so it is reported as a failure yet still owes a
       * delivery. Aggregated into the batch result's `eventRecorded`.
       */
      eventRecorded?: boolean;
      /**
       * The item's cache-revalidation intent when it committed (even as a
       * reported failure), so its tags are still busted.
       */
      revalidationIntent?: RevalidationIntent;
    };

/**
 * Build a canonical per-item failure entry from a thrown error.
 *
 * NextlyError preserves its code + publicMessage. Anything else is
 * INTERNAL_ERROR with a generic public message; full detail goes to the
 * operator log via the outer dispatcher when it logs the cause chain.
 */
function failureFromThrown(
  id: string,
  error: unknown
): { id: string } & ReturnType<typeof failureFieldsOf> {
  return { id, ...failureFieldsOf(error) };
}

/**
 * The most specific message an error carries, for operator logs that must
 * name WHAT failed. NextlyError keeps its own message public-facing and
 * moves the operational detail onto the cause chain, so this reads the
 * deepest cause's message and falls back to the thrown message. Cause
 * graphs are arbitrary — a driver can hand back a cycle — so the walk
 * tracks the errors it has visited rather than trusting the chain to end.
 */
function detailedErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const visited = new Set<Error>();
  let message = error.message;
  let cause: Error | undefined = error;
  while (cause.cause instanceof Error && !visited.has(cause.cause)) {
    visited.add(cause.cause);
    cause = cause.cause;
    message = cause.message;
  }
  return message;
}

/**
 * The per-field issues a validation refusal carries, as one message suffix
 * — " count must be a whole number." — or "" when the error has none.
 *
 * Every bulk accounting path appends these to the failure message: a batch
 * result has no `publicData` of its own to carry them, and an accounting
 * that says only "Validation failed." leaves the caller no field to fix —
 * the one thing a validation error exists to name.
 */
function validationIssuesSuffix(publicData: unknown): string {
  const issues = (
    publicData as { errors?: Array<{ message: string }> } | undefined
  )?.errors;
  if (!issues?.length) return "";
  return ` ${issues.map(issue => issue.message).join(" ")}`;
}

/**
 * The message returned accounting may carry. A typed NextlyError
 * contributes its public envelope message; anything untyped gets the
 * generic message, because a bare error carries no public contract — its
 * message or cause may be raw driver text with hostnames or credentials,
 * which belongs in the operator log alone. A validation refusal appends its
 * per-field issues.
 */
function batchErrorMessage(error: unknown): string {
  return failureFieldsOf(error).message;
}

/** The code, and any conflict's data, a failed batch item reports. */
function batchFailureFields(
  error: unknown
): Omit<ReturnType<typeof failureFieldsOf>, "message"> {
  const { message: _message, ...fields } = failureFieldsOf(error);
  return fields;
}

/**
 * The same accounting for a RETURNED failure: the workers hand back the
 * mutation service's envelope, whose `message` alone says only "Validation
 * failed." — the per-field issues ride the envelope's public data, so they
 * are appended here.
 */
function batchVerdictMessage(result: {
  message: string;
  publicData?: unknown;
}): string {
  return result.message + validationIssuesSuffix(result.publicData);
}

/**
 * Rebuild a rolled-back batch's accounting as exactly one error per
 * requested item, in index order. The per-id invariant is asserted here
 * rather than assumed of the accounting: the rebuild is the last stop
 * before the result, and `errors` exceeding one entry per id would give
 * a client duplicate detail and disagree with `failed`.
 */
function rebuildRolledBackErrors(
  state: LegacyBatchState,
  ids: readonly unknown[],
  rollbackNote: { error: string; code: string }
): void {
  const byIndex = new Map<number, LegacyBatchError>();
  for (const e of state.errors) {
    if (!byIndex.has(e.index)) byIndex.set(e.index, e);
  }
  state.errors = [];
  for (let i = 0; i < ids.length; i += 1) {
    // An item that recorded its own failure keeps its message, code and data
    // (a conflict's current version); one the rollback undid reports the
    // abort, with the abort's code.
    const own = byIndex.get(i);
    state.errors.push(
      own
        ? {
            index: i,
            error: own.error,
            code: own.code,
            ...(own.data ? { data: own.data } : {}),
          }
        : { index: i, ...rollbackNote }
    );
  }
}

/**
 * Partition Promise.allSettled outcomes into the canonical
 * BulkOperationResult shape.
 *
 * Order is preserved (allSettled preserves input order). Total comes
 * from the original input length so callers can compute "succeeded N of
 * M" messages without re-counting.
 *
 * If a per-item closure itself rejects (which shouldn't happen since
 * each closure has a try/catch), we still surface it as a failure with
 * INTERNAL_ERROR. Defensive: prevents a single bug from corrupting the
 * whole bulk response.
 */
function partitionOutcomes<T>(
  outcomes: PromiseSettledResult<PerItemOutcome<T>>[],
  ids: string[]
): BulkOperationResult<T> {
  const result: BulkOperationResult<T> = {
    successes: [],
    failures: [],
    total: ids.length,
    successCount: 0,
    failedCount: 0,
  };
  const collectIntent = (intent: RevalidationIntent | undefined): void => {
    // Every committed item's tags are busted, whether it is reported a success
    // or a committed-then-hook-failed failure.
    if (intent) (result.revalidationIntents ??= []).push(intent);
  };
  outcomes.forEach((outcome, index) => {
    if (outcome.status === "fulfilled") {
      const value = outcome.value;
      if (value.kind === "success") {
        result.successes.push(value.record);
        result.successCount++;
        // Aggregate the outbox signal: a normal item records, an opted-out one
        // does not — the wrapper drains only when at least one item recorded.
        if (value.eventRecorded) result.eventRecorded = true;
        collectIntent(value.revalidationIntent);
      } else {
        result.failures.push(value.failure);
        result.failedCount++;
        // A "failure" that still committed its outbox event (a post-commit hook
        // threw) owes a delivery even though it is not a success.
        if (value.eventRecorded) result.eventRecorded = true;
        collectIntent(value.revalidationIntent);
      }
    } else {
      // Per-item closure rejected unexpectedly. Defensive: report as
      // INTERNAL_ERROR rather than silently swallowing the bug.
      result.failures.push(failureFromThrown(ids[index] ?? "", outcome.reason));
      result.failedCount++;
    }
  });
  return result;
}

// ============================================================
// Legacy batch loop (createEntries / updateEntries / deleteEntries
// and their InTransaction twins)
// ============================================================

/**
 * One item's verdict inside a legacy batch loop, already normalized so the
 * loop never has to know which worker shape produced it.
 */
type LegacyBatchVerdict =
  | {
      ok: true;
      id: string;
      eventRecorded?: boolean;
      revalidationIntent?: RevalidationIntent;
      /** What a delete took with the item; see `LegacyBatchState.takenAlong`. */
      takenAlong?: readonly TakenDocument[];
    }
  | {
      ok: false;
      message: string;
      /**
       * The item's own failed envelope. Rebuilt through the shared converter
       * into the error that answers for the item: its code is what the item
       * reports, and an aborting batch throws it.
       */
      envelope: ServiceErrorEnvelope;
      eventRecorded?: boolean;
      revalidationIntent?: RevalidationIntent;
      takenAlong?: readonly TakenDocument[];
    };

/** An entry a delete took with an item, in its own collection. */
type TakenDocument = { collection: string; entryId: string };

/** One failed item in a legacy batch's accounting; every one carries a code. */
type LegacyBatchError = BatchOperationResult["errors"][number] & {
  code: string;
};

/**
 * The accounting one legacy batch accumulates while its items run. Carried as
 * one mutable object so a mid-loop throw (stopOnError, an integrity abort)
 * leaves the partial state the surrounding envelope's rollback rewrite reads.
 */
interface LegacyBatchState {
  successful: number;
  failed: number;
  ids: string[];
  errors: LegacyBatchError[];
  /**
   * Tri-state like the public field: unset until an item records, true once
   * one has, false after a rollback clears it.
   */
  eventRecorded: boolean | undefined;
  /** Every committed item's intent, including committed-then-failed ones. */
  intents: RevalidationIntent[];
  /**
   * Every entry a committed item's delete took with it through a relation,
   * gathered as the intents are: the releases holding them are rechecked
   * once the batch commits, with those holding the items themselves.
   */
  takenAlong: TakenDocument[];
  /** Set when the operation's abort policy fired on a thrown error. */
  integrityAbort: boolean;
  /**
   * Set when an item could not be stored since the database is not migrated
   * for the collection, which aborts the batch: see {@link notMigratedAnswer}.
   */
  notMigratedAbort?: { error: string; code: string };
}

function newLegacyBatchState(): LegacyBatchState {
  return {
    successful: 0,
    failed: 0,
    ids: [],
    errors: [],
    eventRecorded: undefined,
    intents: [],
    takenAlong: [],
    integrityAbort: false,
  };
}

/**
 * Whether an item's answer says it could not be stored since the database is
 * not migrated for the collection (its table or a declared column is missing).
 * That is a fact about the collection, not the item, so no later item can
 * succeed either, and on PostgreSQL the failed statement has already aborted the shared
 * transaction: every statement a later item ran would fail with
 * `current transaction is aborted` and be reported as an internal error.
 */
function notMigratedAnswer(error: unknown, collectionName: string): boolean {
  if (!NextlyError.is(error) || error.code !== "ENTITY_NOT_MIGRATED") {
    return false;
  }
  // Only an answer about this batch's own collection: one about another
  // entity an item's write reached (through a hook, say) is that item's
  // failure, and the rest of the batch goes on as `stopOnError` says.
  const about = error.publicData as { kind?: unknown; slug?: unknown };
  if (about?.kind !== "collection" || about.slug !== collectionName) {
    return false;
  }
  // An item refused for a field it names, with nothing asked of the database, fails alone.
  return missingSchemaObject(error) !== undefined;
}

/**
 * The batch options every legacy entry point accepts, defaulted — one
 * decision shared by all six methods rather than six identical destructures.
 */
function batchOptions(options?: BulkOperationOptions): {
  batchSize: number;
  stopOnError: boolean;
  skipHooks: boolean;
} {
  const {
    batchSize = 100,
    stopOnError = false,
    skipHooks = false,
  } = options ?? {};
  // A size that cannot advance the slice window (zero or negative) would
  // pin the loop, and a fractional one slices overlapping batches. The
  // option is developer configuration, so the refusal names the value it
  // received.
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw NextlyError.invalidInput({
      message: `batchSize must be a positive whole number, received ${batchSize}.`,
    });
  }
  return { batchSize, stopOnError, skipHooks };
}

/**
 * Run ONE item of a legacy batch: normalize the worker's verdict into the
 * shared accounting, and decide from the policies whether the batch may
 * continue. Throws to abort the surrounding transaction — never returns a
 * signal — so the caller's rollback rewrite is the only place an abort is
 * interpreted.
 *
 * The two subtle rules the six hand-rolled loops encoded live here once: an
 * item's outbox signal and revalidation intent are collected whether it is
 * reported a success or a committed-then-failed failure, and a returned
 * failure under stopOnError throws so the surrounding transaction rolls
 * back — recorded ONCE, because the abort is thrown outside the catch that
 * accounts for worker throws; counting the wrapper as well would report a
 * single returned failure as two.
 *
 * `abortOnError` is the operation's own policy for THROWN errors: create and
 * update re-throw only marked write-integrity failures, delete treats every
 * throw as one (the snapshot it builds is the last record of the row).
 */
async function runLegacyBatchItem<TItem>(
  index: number,
  item: TItem,
  options: { stopOnError: boolean; collectionName: string },
  state: LegacyBatchState,
  worker: (item: TItem) => Promise<LegacyBatchVerdict>,
  abortOnError: (error: unknown) => boolean
): Promise<void> {
  let verdict: LegacyBatchVerdict;
  try {
    verdict = await worker(item);
  } catch (error: unknown) {
    state.failed++;
    // Returned accounting carries only what the error's public contract
    // allows: a typed NextlyError's envelope message, never the driver
    // detail riding its cause.
    const failure = {
      error:
        error instanceof Error
          ? batchErrorMessage(error)
          : "Unknown error occurred",
      ...batchFailureFields(error),
    };
    state.errors.push({ index, ...failure });

    // Aborts whatever the policies say; see notMigratedAnswer.
    if (notMigratedAnswer(error, options.collectionName)) {
      state.notMigratedAbort = failure;
      throw error;
    }

    if (abortOnError(error)) {
      state.integrityAbort = true;
      throw error;
    }

    if (options.stopOnError) {
      throw error;
    }
    return;
  }

  if (verdict.revalidationIntent) {
    state.intents.push(verdict.revalidationIntent);
  }
  if (verdict.takenAlong) state.takenAlong.push(...verdict.takenAlong);
  if (verdict.eventRecorded) state.eventRecorded = true;

  if (verdict.ok) {
    state.successful++;
    state.ids.push(verdict.id);
    return;
  }

  state.failed++;
  // The index and the item's own message ride the log context, so an
  // operator reading an aborted batch learns which item stopped it.
  const answer = errorFromServiceEnvelope(verdict.envelope, {
    batchIndex: index,
    itemMessage: verdict.message,
  });
  const failure = {
    error: verdict.message,
    ...batchFailureFields(answer),
  };
  state.errors.push({ index, ...failure });

  // Aborts whatever stopOnError says, with the item's own answer; see
  // notMigratedAnswer. A caller-owned transaction is answered the same
  // ENTITY_NOT_MIGRATED 409 the single-entry write answers.
  if (notMigratedAnswer(answer, options.collectionName)) {
    state.notMigratedAbort = failure;
    throw answer;
  }

  if (options.stopOnError) {
    // The item's own answer is the abort, so a caller-owned transaction is
    // answered what the single-entry write answers for the same failure
    // (ENTITY_NOT_MIGRATED 409, NOT_FOUND 404, ...), never a generic 500.
    // It was rebuilt through the shared envelope converter, so its public
    // message is the envelope's own and no driver detail rides it. The item
    // above is already recorded once — this throw is the transaction's
    // abort signal, not a second failure of the same item.
    throw answer;
  }
}

/**
 * The per-item loop every legacy batch method shares: iterate the items in
 * batchSize slices and hand each to `runLegacyBatchItem`. Everything around
 * it — opening (or not) a transaction, pre-resolving authorization and
 * readiness, and the rollback rewrite — stays with each method.
 */
async function runLegacyBatch<TItem>(
  tx: TransactionContext,
  items: TItem[],
  options: { batchSize: number; stopOnError: boolean; collectionName: string },
  state: LegacyBatchState,
  worker: (item: TItem) => Promise<LegacyBatchVerdict>,
  abortOnError: (error: unknown) => boolean
): Promise<void> {
  for (let i = 0; i < items.length; i += options.batchSize) {
    const batch = items.slice(i, Math.min(i + options.batchSize, items.length));

    for (let j = 0; j < batch.length; j++) {
      await runLegacyBatchItem(
        i + j,
        batch[j],
        options,
        state,
        worker,
        abortOnError
      );
    }
  }
}

/**
 * Project a run's accounting onto the public batch shape. The projection, not
 * the callers, owns which optional fields are present: `eventRecorded` and
 * `revalidationIntents` appear only when the run set them, matching the
 * field-by-field presence the six methods produced before the loop was shared.
 */
function toBatchResult(state: LegacyBatchState): BatchOperationResult {
  const result: BatchOperationResult = {
    successful: state.successful,
    failed: state.failed,
    ids: state.ids,
    errors: state.errors,
  };
  if (state.eventRecorded !== undefined) {
    result.eventRecorded = state.eventRecorded;
  }
  if (state.intents.length > 0) {
    result.revalidationIntents = state.intents;
  }
  return result;
}

/** An update batch's one gate, where its rule answered a filter. */
interface UpdateRowFilter {
  readonly filter?: RuleFilter;
  readonly read?: ReadReach;
}

/**
 * One row's verdict from an update batch's one gate whose rule answered a
 * filter: the row is matched against it under its lock, and again after the
 * write, as the single update matches its entry.
 */
function filteredUpdateVerdict(
  params: {
    collectionName: string;
    user?: UserContext;
    overrideAccess?: boolean;
    authenticatedScope?: AuthenticatedScope;
  },
  entryId: string,
  access: UpdateRowFilter
): RowVerdict {
  return {
    gate: "update",
    denied: null,
    filter: {
      params: {
        collectionName: params.collectionName,
        operation: "update",
        entryId,
        user: params.user,
        overrideAccess: params.overrideAccess,
        authenticatedScope: params.authenticatedScope,
      },
      access,
    },
  };
}

/**
 * How each row of a delete batch is gated, from the batch's one gate: where
 * its rule answered a filter, each row is matched against it under its lock;
 * otherwise the gate decided for every row.
 */
function deleteRowGate(access: {
  readonly filter?: RuleFilter;
  readonly read?: ReadReach;
}): "batch-hoisted" | DeleteRowFilter {
  if (access.filter === undefined) return "batch-hoisted";
  return {
    denied: null,
    filter: access.filter,
    ...(access.read === undefined ? {} : { read: access.read }),
  };
}

/**
 * How each row of a delete batch is gated, from the batch's gate: the
 * answers of each language its collection keeps, for each row to be judged
 * by those it holds; otherwise as its one answer decides (see
 * `deleteRowGate`), or every row refused.
 */
function batchDeleteRowGate(
  gate: Awaited<ReturnType<CollectionMutationService["deleteBatchGate"]>>
):
  | "batch-hoisted"
  | DeleteRowFilter
  | DeleteRowLanguages
  | { refused: CollectionServiceResult<BatchOperationResult> } {
  if ("bySet" in gate) return gate;
  if (gate.denied) {
    return {
      refused: gate.denied as CollectionServiceResult<BatchOperationResult>,
    };
  }
  return deleteRowGate(gate);
}

/**
 * The fields a duplicate never copies: the system's own (auto-generated) and
 * the slug, which the create derives afresh from the copy's title.
 */
const UNCOPIED_FIELDS = new Set(["id", "createdAt", "updatedAt", "slug"]);

/** The title-like fields a copy is marked as one in: "Spring sale (Copy)". */
const TITLE_FIELDS = new Set(["title", "name", "label", "subject"]);

/** The field types a unique value can be given a free copy of: text. */
const COPYABLE_UNIQUE_TYPES = new Set(["text", "textarea"]);

/**
 * A declared field, as the collection's record holds it: the shape the schema
 * rules and the validator each read, so a duplicate asks them, not a copy.
 */
type DuplicatedField = FieldDefinition;

/**
 * What a duplicate creates from the caller's read of its source: every field
 * but the system ones and the slug, without the keys a read hook added and
 * the fields the overrides name (`copyableBodyOf`), a title-like field marked as a copy, each
 * value the collection keeps unique made free, and the caller's overrides on
 * top.
 *
 * A unique value would collide with its source's, refused by the column's
 * index or by a plugin's guard naming the holder, so it is never copied as it
 * is. A unique text that is required or names the entry (a title-like field)
 * gets the first free copy of its value ("X (Copy)", "X (Copy 2)", …), as a
 * generated slug is de-duplicated. Any other unique value is cleared, which a
 * required one then refuses by its field's name: a value of another kind
 * cannot be invented.
 */
async function duplicateDataOf(
  sourceEntry: Record<string, unknown>,
  overrides: Record<string, unknown> | undefined,
  fields: readonly DuplicatedField[],
  isTaken: (field: string, candidate: string) => Promise<boolean>
): Promise<Record<string, unknown>> {
  const unique = uniqueFieldsByName(fields);
  const duplicateData: Record<string, unknown> = {};
  const copied = copyableBodyOf(sourceEntry, "collection", fields, overrides);
  for (const [key, value] of Object.entries(copied)) {
    if (UNCOPIED_FIELDS.has(key)) continue;
    const rule = unique.get(key);
    duplicateData[key] =
      rule === undefined
        ? copiedValue(key, value)
        : await freeUniqueValue(key, value, rule, isTaken);
  }
  // The caller's overrides win, a unique value of its own among them.
  return overrides ? { ...duplicateData, ...overrides } : duplicateData;
}

/** The collection's fields that hold a unique value, by name. */
function uniqueFieldsByName(
  fields: readonly DuplicatedField[]
): ReadonlyMap<string, DuplicatedField> {
  const unique = new Map<string, DuplicatedField>();
  // The rule the column's unique constraint is made by, as a restore from the
  // trash reads it: declared unique, or a one-to-one relation, unique by its
  // kind; over the fields stored on the row, a group with no name's included.
  for (const field of fieldsStoredOnRow(fields)) {
    if (
      builderColumnIsUnique(field) &&
      typeof field.name === "string" &&
      fieldProducesColumn(field)
    ) {
      unique.set(field.name, field);
    }
  }
  return unique;
}

/** A value no unique rule holds: a title-like text marked as a copy, any other as it is. */
function copiedValue(key: string, value: unknown): unknown {
  return TITLE_FIELDS.has(key) && typeof value === "string" && value !== ""
    ? copyValue(value)
    : value;
}

/**
 * A unique value made free: the first free copy of a text that is required
 * or names the entry, and none (null) for any other.
 */
async function freeUniqueValue(
  key: string,
  value: unknown,
  rule: DuplicatedField,
  isTaken: (field: string, candidate: string) => Promise<boolean>
): Promise<unknown> {
  // Required in either spelling the validator reads, so the copy agrees with
  // the check that would refuse it.
  const namesOrRequired = isRequired(rule) || TITLE_FIELDS.has(key);
  if (
    !namesOrRequired ||
    !COPYABLE_UNIQUE_TYPES.has(String(rule.type)) ||
    typeof value !== "string" ||
    value === ""
  ) {
    return null;
  }
  return firstFreeCopyValue(value, candidate => isTaken(key, candidate));
}

/** What {@link CollectionBulkService.createFromSource} is asked. */
type CreateFromSourceParams = Parameters<
  CollectionBulkService["createFromSource"]
>[0];

/**
 * The caller's own read of the source a copy is made from, as
 * `createFromSource` explains it: never route-authorized, every lifecycle
 * state the read path lets the caller see, the pending draft asked for only
 * in the editor's view, and in the language the copy is written in.
 */
function sourceReadOf(
  params: CreateFromSourceParams
): Parameters<CollectionQueryService["getEntry"]>[0] {
  return {
    collectionName: params.source.collection,
    entryId: params.source.id,
    user: params.user,
    overrideAccess: params.overrideAccess,
    // The source read expands relationships, so the caller's bound has to
    // reach it: without this a copy carries rows out of a collection the
    // caller refused to trust, and the copy outlives the refusal.
    trusted: params.trusted,
    // A bounded trusted caller keeps the status-less read it always had.
    status:
      params.overrideAccess && narrows(params.trusted) ? undefined : "all",
    ...(params.sourceView === "live" ? {} : { includeWorkingDraft: true }),
    // In the language the copy is written in, which its validators read the
    // source in too.
    ...(params.locale === undefined ? {} : { locale: params.locale }),
    context: params.context,
    request: params.request,
    // Judge the source read on the key's OWN read grant: a create-scoped key
    // that lacks read must not copy fields from a row it cannot see.
    authenticatedScope: params.authenticatedScope,
  };
}

/**
 * A refused source read as the copy's own answer. Forwarded whole rather
 * than rebuilt from two of its fields: dropping its code left a rate limit on
 * the source arriving as an internal error with no retry interval.
 */
function refusedSourceRead(
  sourceResult: CollectionServiceResult
): CollectionServiceResult {
  return {
    ...sourceResult,
    success: false,
    statusCode: sourceResult.statusCode || 404,
    message: sourceResult.message || "Source entry not found",
    data: null,
  };
}

/**
 * A copy that threw, as the service's failure envelope: the one conversion
 * every write uses, so a refusal keeps its code, its public message and the
 * field it names, and a driver's text never reaches the caller.
 */
function failedCopy(
  error: unknown,
  dialect: Parameters<typeof errorToServiceResult>[2]
): CollectionServiceResult {
  return errorToServiceResult(
    error,
    { defaultMessage: "Failed to copy entry" },
    dialect
  );
}

/**
 * The refusal of a copy whose unique `field` cannot be given a free value:
 * it is stored where no value can be compared. Names the field, never a value.
 */
function uncheckableCopyRefusal(
  collectionName: string,
  field: string
): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: field,
        code: "UNIQUE_NOT_CHECKABLE",
        message: `A copy can't be given a free value for "${field}": its stored values can't be compared. Give the copy its own value.`,
      },
    ],
    logContext: { reason: "copy-unique-unstored", collectionName, field },
  });
}

export class CollectionBulkService extends BaseService {
  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly accessService: CollectionAccessService,
    private readonly queryService: CollectionQueryService,
    private readonly mutationService: CollectionMutationService
  ) {
    super(adapter, logger);
  }

  /**
   * Duplicate an existing entry (create a copy).
   * Creates a new entry with the same field values as the source entry.
   * System fields (id, createdAt, updatedAt) and unique fields (slug) are automatically handled.
   * Title/name fields get " (Copy)" appended.
   *
   * @param params - Collection name, entry ID to duplicate, optional user context, and field overrides
   * @returns The newly created duplicate entry or error
   */
  async duplicateEntry(params: {
    collectionName: string;
    entryId: string;
    user?: UserContext;
    overrides?: Record<string, unknown>;
    /** When true, bypass all access control checks */
    overrideAccess?: boolean;
    /**
     * Which collections a trusted read may reach as relationships are expanded.
     * Absent means every populated target inherits the caller's trust. Only ever
     * narrows. See {@link RelatedRowReadContext.trusted}.
     */
    trusted?: TrustBound;
    /** Route auth already ran the create RBAC gate; skip only that re-check. */
    routeAuthorized?: boolean;
    /** Arbitrary data passed to hooks via context */
    context?: Record<string, unknown>;
    /** The HTTP request behind this operation, when one produced it. */
    request?: Request;
    /** Acting identity from the transport, forwarded to the recorded event. */
    actor?: RequestActor;
    /**
     * The caller's authenticated scope. A duplicate is a create, so a
     * scoped API key that copies a published source into a published row is
     * judged on the key's OWN publish grant, not the key owner's.
     */
    authenticatedScope?: AuthenticatedScope;
  }): Promise<CollectionServiceResult> {
    // A duplicate is a create that copies its source: the one path that reads
    // the source as the caller and then creates, so the copy's field
    // validators are told what it copies only after that read succeeded.
    return this.createFromSource({
      collectionName: params.collectionName,
      source: { collection: params.collectionName, id: params.entryId },
      // The live row is copied, never a pending working draft.
      sourceView: "live",
      // Built once the source read has succeeded, so a source the caller may
      // not read is refused before the collection's unique columns are asked.
      data: async sourceEntry =>
        duplicateDataOf(
          sourceEntry,
          params.overrides,
          await this.mutationService.declaredFieldsOf(params.collectionName),
          (field, candidate) =>
            this.copyValueTaken(params.collectionName, field, candidate)
        ),
      user: params.user,
      overrideAccess: params.overrideAccess,
      trusted: params.trusted,
      routeAuthorized: params.routeAuthorized,
      context: params.context,
      request: params.request,
      actor: params.actor,
      authenticatedScope: params.authenticatedScope,
    });
  }

  /**
   * Whether `candidate` is held in `field` by another entry, in the default
   * language a duplicate writes. A field stored where no value can be
   * compared refuses the copy by its name rather than reading as free.
   */
  private async copyValueTaken(
    collectionName: string,
    field: string,
    candidate: string
  ): Promise<boolean> {
    // A duplicate writes the default language: no language named.
    const held = await this.mutationService.fieldValueHeld(
      collectionName,
      field,
      candidate,
      null
    );
    if (held === "unstored") {
      throw uncheckableCopyRefusal(collectionName, field);
    }
    return held === "held";
  }

  /**
   * @experimental Create an entry that copies a stored one: read the source as
   * the caller, then create `data` in `collectionName`, its field validators
   * told what it copies (`PluginFieldWrite.copiedFrom`). A duplicate is this,
   * with data built from the source; a plugin saving part of a page as a new
   * entry of another collection is this, with data of its own.
   *
   * The read is the precondition, and runs first: a source the caller may not
   * read answers as the read answered (404 for one they cannot see), and
   * nothing is created. The copy a validator is told is minted from that read
   * alone (`readSourceCopy`), so no caller can claim one without it.
   */
  async createFromSource(
    params: {
      /** The collection the new entry is created in. */
      collectionName: string;
      /** The stored entry it copies. */
      source: CopySource;
      /** What to create, or how to build it from the caller's read of the source. */
      data:
        | Record<string, unknown>
        | ((
            source: Record<string, unknown>
          ) => Record<string, unknown> | Promise<Record<string, unknown>>);
      /**
       * Which of the source the caller reads. `live`: the live row, as a
       * duplicate copies it. `editor` (the default): as the editor's own read
       * shows it, with its pending draft where the read path shows the caller
       * one, so a copy may also hold what that draft holds.
       */
      sourceView?: "live" | "editor";
      /** Write locale: translatable values are stored, and the source read, in it. */
      locale?: string;
      user?: UserContext;
      /** When true, bypass all access control checks */
      overrideAccess?: boolean;
      /** See {@link duplicateEntry}'s `trusted`. */
      trusted?: TrustBound;
      /** Route auth already ran the create RBAC gate; skip only that re-check. */
      routeAuthorized?: boolean;
      /** Arbitrary data passed to hooks via context */
      context?: Record<string, unknown>;
      /** The HTTP request behind this operation, when one produced it. */
      request?: Request;
      /** Acting identity from the transport, forwarded to the recorded event. */
      actor?: RequestActor;
      /** The caller's authenticated scope, judging both the read and the create. */
      authenticatedScope?: AuthenticatedScope;
    },
    /**
     * The caller's transaction, where the copy is made inside one (a dry run
     * rolled back after): the source is read on it and the entry created on
     * it, so the copy is judged exactly as the same create outside one.
     */
    tx?: TransactionContext
  ): Promise<CollectionServiceResult> {
    // Refused whole, before any row is read, when the collection is removed
    // from code, rather than once for each entry it names.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    try {
      // 1. Fetch the source entry with a REAL read check. Copying a row is
      // reading it plus creating a copy, and a route authorizes the create
      // only — so the caller must genuinely be able to READ the source under
      // its own (key-scoped) access. `overrideAccess` stays as passed (false
      // for route/untrusted callers), so a create-only caller without read is
      // correctly denied rather than silently copying a row it can't see.
      // The source is read as the editor's own read of it is (`status: "all"`),
      // so a never-published draft the caller may read can be copied. Which
      // lifecycle states that reaches is still the read path's decision: a
      // visitor sees published rows only, and a draft the caller's read rule
      // excludes answers 404 exactly as a missing id does. Route auth attested
      // the create only, which is why the read is checked here and never
      // marked route-authorized. A `live` read copies the live row, not a
      // pending working draft: no `includeWorkingDraft`. An `editor` read asks
      // for the working draft, which the read path shows only to a caller it
      // trusts with it, and says so (`_isWorkingDraft`), which is how the copy
      // learns whether the draft may vouch.
      // A bounded trusted caller keeps the status-less read it always had.
      // `expansionStatusScope` cannot tell a manufactured `"all"` from one
      // the caller asked for, and would carry it into every rejected target —
      // whose drafts would then be COPIED into the new row, outliving the
      // refusal as data.
      // On the caller's transaction where it runs in one, so the read and the
      // create judge the same rows and the read never waits on the
      // connection the transaction holds.
      const read = () => this.queryService.getEntry(sourceReadOf(params));
      const sourceResult = await (tx === undefined
        ? read()
        : runReadsInTransaction(tx, read));
      if (!sourceResult.success || !sourceResult.data) {
        return refusedSourceRead(sourceResult);
      }

      // 2. What the copy tells its validators, minted from that read alone.
      const copiedFrom = readSourceCopy(params.source, sourceResult);
      // Awaited: a builder may read (a duplicate asks which unique values are
      // free), and a plain one answers at once.
      const data =
        typeof params.data === "function"
          ? await params.data(sourceResult.data as Record<string, unknown>)
          : params.data;

      // 3. Create the new entry using createEntry (inherits all hooks and
      // validation). Forward routeAuthorized + overrideAccess so a route that
      // already authorized the create is not re-gated under the wrong scope,
      // matching the other route write paths.
      const create = {
        collectionName: params.collectionName,
        user: params.user,
        // A copy reaches the instrumented create, so the event it records
        // must name the acting identity rather than falling back to the API
        // key's owner.
        actor: params.actor,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        // Judge the create-as-published on the key's own publish grant.
        authenticatedScope: params.authenticatedScope,
        locale: params.locale,
        // Each row in a batch is its own create, and a caller's hook context
        // describes the CALL, so every row in it carries the same one.
        context: params.context,
        request: params.request,
        copiedFrom,
      };
      return await (tx === undefined
        ? this.mutationService.createEntry(create, data)
        : this.mutationService.createEntryInTransaction(tx, create, data));
    } catch (error: unknown) {
      this.logger.error("Error in createFromSource", { error: error });
      return failedCopy(error, this.dialect);
    }
  }

  /**
   * Bulk delete multiple entries by IDs.
   * Uses partial success pattern - some entries may fail while others succeed.
   * Each deletion runs through the same hooks and access control as single deleteEntry.
   *
   * @param params - Collection name and array of entry IDs to delete
   * @returns Bulk operation result with success/failed arrays and detailed counts
   */
  async bulkDeleteEntries(params: {
    collectionName: string;
    ids: string[];
    user?: UserContext;
    /** Who performed the delete, recorded on each entry's outbox event. */
    actor?: RequestActor;
    /** When true, bypass all access control checks */
    overrideAccess?: boolean;
    /** When true, the route middleware already ran the RBAC gate; forwarded to
     * each per-entry delete so it isn't redundantly re-checked. */
    routeAuthorized?: boolean;
    /** Arbitrary data passed to hooks via context */
    context?: Record<string, unknown>;
    /** The HTTP request behind this operation, when one produced it. */
    request?: Request;
    /**
     * The caller's authenticated scope. Forwarded to each per-id delete so a
     * scoped API key is judged on its OWN delete grant, not the key owner's.
     */
    authenticatedScope?: AuthenticatedScope;
  }): Promise<BulkOperationResult<{ id: string }>> {
    // Refused whole, before any row is read, when the collection is removed
    // from code, rather than once for each entry it names.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    // Phase 4.5: result carries minimal `{id}` records for delete (the
    // entries are gone; no value in materializing more) and structured
    // per-item failures keyed by canonical NextlyErrorCode.
    //
    // Concurrency: per-id deletions run via Promise.allSettled so the
    // wall-time matches today's client-side fan-out pattern. Per-row
    // hooks and access control still fire (each closure calls the
    // single-item deleteEntry which preserves the full pipeline). The
    // db connection pool naturally throttles real DB concurrency.
    const outcomes = await Promise.allSettled(
      params.ids.map(
        async (entryId): Promise<PerItemOutcome<{ id: string }>> => {
          try {
            const deleteResult = await this.mutationService.deleteEntry({
              collectionName: params.collectionName,
              entryId,
              user: params.user,
              // Forward the acting identity so each bulk-deleted entry's
              // `entry.deleted` event is attributed to the API key/user that
              // performed the bulk delete, not the key owner or system.
              actor: params.actor,
              overrideAccess: params.overrideAccess,
              routeAuthorized: params.routeAuthorized,
              context: params.context,
              request: params.request,
              // Judge the key's own delete grant per row. A delete rule's
              // filter is matched against each entry, as a single delete
              // matches it: the matching ids are deleted and the rest fail.
              authenticatedScope: params.authenticatedScope,
            });

            if (deleteResult.success) {
              return {
                kind: "success",
                record: { id: entryId },
                eventRecorded: deleteResult.eventRecorded,
                revalidationIntent: deleteResult.revalidationIntent,
              };
            }
            // Decompose the legacy envelope into the canonical per-item
            // failure shape. The legacy `message` would leak driver/value
            // text on the wire (§13.8 violation); we keep only the canonical
            // code-to-publicMessage mapping and let the operator log carry
            // the legacy text via the dispatcher's logger.
            const { code, message } =
              legacyEnvelopeToFailureFields(deleteResult);
            return {
              kind: "failure",
              failure: { id: entryId, code, message },
              // A delete that committed its row + event but failed a post-commit
              // hook still owes a delivery.
              eventRecorded: deleteResult.eventRecorded,
              revalidationIntent: deleteResult.revalidationIntent,
            };
          } catch (error: unknown) {
            // NextlyError thrown from below the boundary: preserve its code +
            // publicMessage. Anything else is INTERNAL_ERROR with a generic
            // public message; full detail goes to the operator log via the
            // outer dispatcher when it logs the cause chain.
            return {
              kind: "failure",
              failure: failureFromThrown(entryId, error),
            };
          }
        }
      )
    );

    return partitionOutcomes(outcomes, params.ids);
  }

  /**
   * Bulk update multiple entries with the same data.
   * Uses partial success pattern - some entries may fail while others succeed.
   * Each update runs through the same hooks, validation, and access control as single updateEntry.
   *
   * @param params - Collection name, array of entry IDs, and update data
   * @returns Bulk operation result with success/failed arrays and detailed counts
   */
  async bulkUpdateEntries(params: {
    collectionName: string;
    ids: string[];
    data: Record<string, unknown>;
    user?: UserContext;
    /** When true, bypass all access control checks */
    overrideAccess?: boolean;
    /**
     * Route-level auth already ran (REST dispatcher). Forwarded to updateEntry
     * so per-row success records are still redacted to what the user may read.
     */
    routeAuthorized?: boolean;
    /** Arbitrary data passed to hooks via context */
    context?: Record<string, unknown>;
    /** The HTTP request behind this operation, when one produced it. */
    request?: Request;
    /** Acting identity from the transport, forwarded to the recorded event. */
    actor?: RequestActor;
    /**
     * The caller's authenticated scope. Forwarded to each per-id `updateEntry`
     * so a scoped API key's publish/unpublish transition is judged on the key's
     * OWN grants — a bulk update must not become a way around the single-write
     * gate for a key whose owner could publish but whose scope cannot.
     */
    authenticatedScope?: AuthenticatedScope;
    /**
     * Each id's own version, `{ "<id>": "<_rev>" }`: the update is judged per
     * document, as each document's own save would be. One for every id, or
     * none (see `sameValuesVersionRequirement`).
     */
    revs?: unknown;
  }): Promise<BulkOperationResult<Record<string, unknown>>> {
    // Refused whole, before any row is read, when the collection is removed
    // from code, rather than once for each entry it names.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    // One set of values for every id names no one document's version, so it
    // is judged per id only on the version given for each; decided, and a
    // request that cannot be judged refused, before any row is read.
    const requirement = sameValuesVersionRequirement(params.data, {
      ids: params.ids,
      revs: params.revs,
    });
    if (requirement.kind === "required") throw versionRequiredFor("ids");
    const revs = requirement.kind === "per-document" ? requirement.revs : {};
    // Phase 4.5: successes carry full mutated records (caller needs the
    // post-update values); failures carry canonical NextlyErrorCode.
    // Per-id updates run concurrently via Promise.allSettled. See
    // bulkDeleteEntries for the rationale on concurrency + per-row hooks.
    // Where they publish, the documents' components and relationships are
    // read once for them all, not once for each.
    const goingLiveBatch = new GoingLiveRelationsBatch(params.ids);
    // One caller, one collection: how far their read reaches is asked once.
    const answers: AnswersTogether = {};
    const outcomes = await Promise.allSettled(
      params.ids.map(
        async (entryId): Promise<PerItemOutcome<Record<string, unknown>>> => {
          try {
            const updateResult = await this.mutationService.updateEntry(
              {
                collectionName: params.collectionName,
                entryId,
                user: params.user,
                // These updates reach the instrumented path, so the event they
                // record must name the acting identity rather than falling back
                // to the API key's owner.
                actor: params.actor,
                overrideAccess: params.overrideAccess,
                routeAuthorized: params.routeAuthorized,
                context: params.context,
                request: params.request,
                // Judge the key's own publish/unpublish grant per row.
                authenticatedScope: params.authenticatedScope,
                goingLiveBatch,
                answers,
              },
              // Judged on this document's own version where one was given.
              Object.hasOwn(revs, entryId)
                ? { ...params.data, [DOCUMENT_VERSION_KEY]: revs[entryId] }
                : params.data
            );

            if (updateResult.success && updateResult.data) {
              // Carry the full mutated record back so the dispatcher can ship
              // it to the client without a re-fetch round-trip.
              return {
                kind: "success",
                record: updateResult.data as Record<string, unknown>,
                eventRecorded: updateResult.eventRecorded,
                revalidationIntent: updateResult.revalidationIntent,
              };
            }
            return {
              kind: "failure",
              failure: {
                id: entryId,
                ...legacyEnvelopeToFailureFields(updateResult),
              },
              // An update that committed its row + event but failed a post-commit
              // hook still owes a delivery.
              eventRecorded: updateResult.eventRecorded,
              revalidationIntent: updateResult.revalidationIntent,
            };
          } catch (error: unknown) {
            return {
              kind: "failure",
              failure: failureFromThrown(entryId, error),
            };
          }
        }
      )
    );

    if (answers.asRead) {
      const [only, ...more] = params.ids;
      await this.afterCommit(() =>
        recordOwnNotice(
          waitingChangesNotShown(
            params.collectionName,
            more.length === 0 ? { entryId: only } : "several"
          )
        )
      );
    }
    return partitionOutcomes(outcomes, params.ids);
  }

  /**
   * Bulk update entries matching a where clause.
   *
   * This method finds all entries matching the where clause and updates each one
   * individually with full hook execution (beforeChange, afterChange). Uses the
   * partial success pattern where some updates may succeed while others fail.
   *
   * Security checks are applied:
   * 1. Collection-level access control (update permission required)
   * 2. Per-entry access control during individual updates
   *
   * @param params - Collection name, where clause, update data, and optional user context
   * @param options - Bulk operation options (limit, skipHooks, etc.)
   * @returns BulkOperationResult with success/failed arrays and counts
   *
   * @example
   * ```typescript
   * // Update all draft posts to published
   * const result = await entryService.bulkUpdateByQuery({
   *   collectionName: 'posts',
   *   where: { status: { equals: 'draft' } },
   *   data: { status: 'published' },
   *   user: { id: 'user-123', role: 'editor' },
   * });
   *
   * console.log(result.successCount); // Number of updated entries
   * console.log(result.failed);       // Array of { id, error } for failures
   *
   * // With limit to prevent accidental mass updates
   * const result = await entryService.bulkUpdateByQuery(
   *   { collectionName: 'posts', where: {}, data: { featured: false } },
   *   { limit: 100 }
   * );
   * ```
   */
  async bulkUpdateByQuery(
    params: {
      collectionName: string;
      where: WhereFilter;
      data: Record<string, unknown>;
      user?: UserContext;
      /** When true, bypass all access control checks */
      overrideAccess?: boolean;
      /** Route auth already ran; response is still redacted for this user */
      routeAuthorized?: boolean;
      /** Arbitrary data passed to hooks via context */
      context?: Record<string, unknown>;
      /** The HTTP request behind this operation, when one produced it. */
      request?: Request;
      /** Acting identity from the transport, forwarded to the recorded event. */
      actor?: RequestActor;
      /**
       * The caller's authenticated scope. Judges the collection-level gate and
       * each per-row transition on a scoped API key's OWN grants.
       */
      authenticatedScope?: AuthenticatedScope;
      /**
       * Versions by id, which an update by query cannot take: it names no
       * ids. Accepted here only to be refused, so a caller sending them is
       * told rather than having them ignored.
       */
      revs?: unknown;
    },
    options?: BulkOperationOptions & {
      /**
       * Maximum number of entries to update.
       * Set to 0 for unlimited (use with caution).
       * @default 1000
       */
      limit?: number;
    }
  ): Promise<BulkOperationResult<Record<string, unknown>>> {
    // Refused first when the collection is removed from code, before the filter
    // is checked or any row is matched, so a query matching nothing is refused too.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    const limit = options?.limit ?? 1000;

    const accessUser = params.overrideAccess ? undefined : params.user;

    // 1. Check collection-level access FIRST. Phase 4.5: a collection-wide
    // access denial is a request-level authorization failure, not a per-item
    // partial failure. Throw NextlyError.forbidden so the dispatcher emits
    // a 403 error envelope instead of a 200 with a synthetic empty-id row.
    // A body that changes only the status of entries with a lifecycle is a
    // publish or an unpublish alone, judged by the gate its status names in
    // place of update; each row is judged again as it is written.
    // Read once, as plain data: a caller's object may compute a key on each
    // read, and the gate this asks and the rows written must read the same
    // body.
    const data = { ...params.data };
    const gate = await writeGateFor(
      data,
      "collection",
      await this.mutationService.collectionTableNameOf(params.collectionName),
      () => this.mutationService.hasLifecycle(params.collectionName)
    );
    // A rule answering a filter allows the write for the entries it matches:
    // the list below is narrowed to them, and each is judged again as it is
    // written.
    const access = await this.accessService.checkCollectionWrite({
      collectionName: params.collectionName,
      operation: gate,
      user: accessUser,
      overrideAccess: params.overrideAccess,
      // The route attests only an update it ran itself.
      routeAuthorized: gate === "update" && params.routeAuthorized,
      // A scoped API key is judged on its own grants here too, so the session
      // super-admin bypass does not apply to it on the collection-level gate.
      authenticatedScope: params.authenticatedScope,
    });
    const accessDenied = access.denied;
    if (accessDenied) {
      const logContext = {
        op: "bulkUpdateByQuery",
        collectionName: params.collectionName,
        legacyMessage: accessDenied.message,
      };
      // A refusal the gate carried as a typed error (a busy database is
      // DATABASE_BUSY, 503) keeps its code; a plain denial is FORBIDDEN.
      if (accessDenied.code !== undefined) {
        throw errorFromServiceEnvelope(accessDenied, logContext);
      }
      throw NextlyError.forbidden({ logContext });
    }
    // One set of values for every match names no one document's version, and
    // a query names no ids to give each one's. Decided after the access gate,
    // so a caller who may not write here is refused for that whatever the body
    // says, and before any row is found.
    const requirement = sameValuesVersionRequirement(data, {
      ids: undefined,
      revs: params.revs,
    });
    if (requirement.kind === "required") throw versionRequiredFor("query");
    await assertCallerFilterReadable(params, this.queryService);

    // 2. Enumerate the target rows under the UPDATE rule. The collection-level
    // UPDATE access was already checked above, so this runs with overrideAccess
    // to skip the READ rules (a role allowed to update but not read must still
    // see its targets) and `status: "all"` to keep drafts enumerable. The
    // collection-level update gate above is what decides whether this caller
    // may update here at all; there is no per-row update predicate left to
    // narrow the enumeration by, so it enumerates every matching row. Each row
    // is still gated per-row in bulkUpdateEntries.
    const updateEnumerationWhere: WhereFilter = params.where;
    const listResult = await this.queryService.listEntries({
      collectionName: params.collectionName,
      where: updateEnumerationWhere,
      overrideAccess: true,
      // Only the entries the caller's write rule matches, in the default
      // language the per-row write matches them in. The limit counts these.
      ...(access.filter === undefined
        ? {}
        : { writeRuleFilter: access.filter }),
      status: "all",
      context: params.context,
      request: params.request,
      depth: 0, // Only need IDs, not full relationships
      limit: limit > 0 ? limit : PAGINATION_DEFAULTS.maxLimit, // Use limit or max allowed
    });

    if (!listResult.success || !listResult.data) {
      // Querying matched entries failed before any per-item work could
      // happen. This is a request-level failure (no items to partially
      // succeed on). Throw the canonical mapping so the dispatcher emits
      // an error envelope rather than a synthetic empty-id failure row.
      // The rebuilt error itself, not a reduction of it: taking only the code
      // and message dropped the status (so a plugin code fell back to 500) and
      // the public data a rate limit needs for `Retry-After`.
      throw errorFromServiceEnvelope(listResult, {
        op: "bulkUpdateByQuery",
        collectionName: params.collectionName,
        legacyMessage: listResult.message,
      });
    }

    // Extract docs from paginated response.
    const matchingEntries = listResult.data.docs as Array<{ id: string }>;
    const totalMatching = listResult.data.totalDocs;

    // 3. Apply limit safeguard - if the match count exceeds the configured
    // limit, refuse the operation. This is a request-validation failure
    // (the caller asked for too much); surface it as 400 VALIDATION_ERROR
    // so the wire shape matches every other malformed-bulk-request path.
    if (limit > 0 && totalMatching > limit) {
      throw NextlyError.validation({
        errors: [
          {
            path: "where",
            code: "BULK_LIMIT_EXCEEDED",
            message: "Too many matching entries for a bulk operation.",
          },
        ],
        logContext: {
          op: "bulkUpdateByQuery",
          collectionName: params.collectionName,
          totalMatching,
          limit,
        },
      });
    }

    // 4. Extract IDs and delegate to bulkUpdateEntries
    const ids = matchingEntries.map(entry => entry.id);

    if (ids.length === 0) {
      return {
        successes: [],
        failures: [],
        total: 0,
        successCount: 0,
        failedCount: 0,
      };
    }

    // 5. Use existing bulkUpdateEntries for per-entry updates with hooks.
    // Forward routeAuthorized so per-entry response redaction matches the
    // id-based path (route auth ran, but reads are still redacted per user).
    return this.bulkUpdateEntries({
      collectionName: params.collectionName,
      ids,
      data,
      user: params.user,
      actor: params.actor,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      context: params.context,
      request: params.request,
      // Carry the key's scope into the per-id transition gate.
      authenticatedScope: params.authenticatedScope,
    });
  }

  /**
   * Bulk delete entries matching a where clause.
   *
   * Finds entries matching the where clause (respecting access control),
   * then delegates to `bulkDeleteEntries()` for per-entry deletion with hooks.
   *
   * Uses partial success pattern - some entries may fail while others succeed.
   *
   * @param params - Collection name, where clause, and optional access control options
   * @param options - Optional limit for safety (default: 1000)
   * @returns Bulk operation result with success/failed arrays and counts
   *
   * @example
   * ```typescript
   * // Delete all draft posts
   * const result = await entryService.bulkDeleteByQuery({
   *   collectionName: 'posts',
   *   where: { status: { equals: 'draft' } },
   * });
   *
   * console.log(result.successCount); // Number of deleted entries
   * console.log(result.failed);       // Array of { id, error } for failures
   *
   * // With limit to prevent accidental mass deletions
   * const result = await entryService.bulkDeleteByQuery(
   *   { collectionName: 'posts', where: { archived: { equals: true } } },
   *   { limit: 100 }
   * );
   * ```
   */
  async bulkDeleteByQuery(
    params: {
      collectionName: string;
      where: WhereFilter;
      user?: UserContext;
      /** Who performed the delete, recorded on each entry's outbox event. */
      actor?: RequestActor;
      /**
       * The caller's authenticated scope. A scoped API key is judged on its own
       * delete grant for both the owner-predicate enumeration and each per-row
       * delete, not the key owner's session (super-admin) bypass.
       */
      authenticatedScope?: AuthenticatedScope;
      /** When true, bypass all access control checks */
      overrideAccess?: boolean;
      /** When true, the route middleware already ran the RBAC gate; stored
       * rules are still enforced. */
      routeAuthorized?: boolean;
      /** Arbitrary data passed to hooks via context */
      context?: Record<string, unknown>;
      /** The HTTP request behind this operation, when one produced it. */
      request?: Request;
    },
    options?: {
      /**
       * Maximum number of entries to delete.
       * Set to 0 for unlimited (use with caution).
       * @default 1000
       */
      limit?: number;
    }
  ): Promise<BulkOperationResult<{ id: string }>> {
    // Refused first when the collection is removed from code; see bulkUpdateByQuery.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    const limit = options?.limit ?? 1000;

    const accessUser = params.overrideAccess ? undefined : params.user;

    // 1. Check collection-level access FIRST. Phase 4.5: collection-wide
    // access denial is a request-level error, not a per-item failure;
    // throw so the dispatcher emits a 403 error envelope.
    // A rule answering a filter allows the delete for the entries it matches:
    // the list below is narrowed to them, and each is judged again as it is
    // deleted.
    const access = await this.accessService.checkCollectionWrite({
      collectionName: params.collectionName,
      operation: "delete",
      user: accessUser,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      // Judge a scoped API key on its own delete grant at the gate, so a
      // super-admin-owned key without delete fails fast rather than enumerating.
      authenticatedScope: params.authenticatedScope,
    });
    const accessDenied = access.denied;
    if (accessDenied) {
      const logContext = {
        op: "bulkDeleteByQuery",
        collectionName: params.collectionName,
        legacyMessage: accessDenied.message,
      };
      // A refusal the gate carried as a typed error (a busy database is
      // DATABASE_BUSY, 503) keeps its code; a plain denial is FORBIDDEN.
      if (accessDenied.code !== undefined) {
        throw errorFromServiceEnvelope(accessDenied, logContext);
      }
      throw NextlyError.forbidden({ logContext });
    }
    await assertCallerFilterReadable(params, this.queryService);

    // 2. Enumerate the target rows under the DELETE rule. overrideAccess skips
    // the READ rules (a role allowed to delete but not read must still see its
    // targets) and `status: "all"` keeps drafts enumerable. The collection-level
    // delete gate above decides whether this caller may delete here at all;
    // there is no per-row delete predicate left to scope the enumeration by, so
    // it enumerates every matching row. Each row is still gated per-row in
    // bulkDeleteEntries.
    const deleteEnumerationWhere: WhereFilter = params.where;
    const listResult = await this.queryService.listEntries({
      collectionName: params.collectionName,
      where: deleteEnumerationWhere,
      overrideAccess: true,
      // Only the entries the caller's delete rule matches, in the default
      // language the per-row delete matches them in. The limit counts these.
      ...(access.filter === undefined
        ? {}
        : { writeRuleFilter: access.filter }),
      status: "all",
      context: params.context,
      request: params.request,
      depth: 0, // Only need IDs, not full relationships
      limit: limit > 0 ? limit : PAGINATION_DEFAULTS.maxLimit,
    });

    if (!listResult.success || !listResult.data) {
      // The rebuilt error itself, not a reduction of it: taking only the code
      // and message dropped the status (so a plugin code fell back to 500) and
      // the public data a rate limit needs for `Retry-After`.
      throw errorFromServiceEnvelope(listResult, {
        op: "bulkDeleteByQuery",
        collectionName: params.collectionName,
        legacyMessage: listResult.message,
      });
    }

    // Extract docs from paginated response
    const matchingEntries = listResult.data.docs as Array<{ id: string }>;
    const totalMatching = listResult.data.totalDocs;

    // 3. Apply limit safeguard. Match count over the configured limit is
    // a request-validation failure (caller asked for too much); surface
    // as 400 VALIDATION_ERROR.
    if (limit > 0 && totalMatching > limit) {
      throw NextlyError.validation({
        errors: [
          {
            path: "where",
            code: "BULK_LIMIT_EXCEEDED",
            message: "Too many matching entries for a bulk operation.",
          },
        ],
        logContext: {
          op: "bulkDeleteByQuery",
          collectionName: params.collectionName,
          totalMatching,
          limit,
        },
      });
    }

    // 4. Extract IDs
    const ids = matchingEntries.map(entry => entry.id);

    if (ids.length === 0) {
      return {
        successes: [],
        failures: [],
        total: 0,
        successCount: 0,
        failedCount: 0,
      };
    }

    // 5. Use existing bulkDeleteEntries for per-entry deletion with hooks
    return this.bulkDeleteEntries({
      collectionName: params.collectionName,
      ids,
      user: params.user,
      // Carry the acting identity into the per-entry deletes so a where-clause
      // bulk delete attributes its events like the id-based one.
      actor: params.actor,
      // Judge each per-row delete on the key's own grant, not the owner session.
      authenticatedScope: params.authenticatedScope,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      context: params.context,
      request: params.request,
    });
  }

  // ============================================================
  // Bulk Operations
  // ============================================================

  /**
   * Create multiple entries in a single transaction.
   *
   * Processes entries in batches within a transaction. Each entry goes through
   * the same security checks and hook execution as single creates (unless hooks
   * are skipped). Provides detailed error tracking with entry indices.
   *
   * Security flow for each entry:
   * 1. Collection-level access (checked once at start)
   * 2. Field-level permissions (per entry)
   * 3. Hook execution (per entry, unless skipHooks is true)
   *
   * @param params - Collection name and optional user context
   * @param entries - Array of entry data to create
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and created IDs
   *
   * @example
   * ```typescript
   * // Basic bulk create
   * const result = await entryService.createEntries(
   *   { collectionName: 'posts', user: { id: 'user-123' } },
   *   [
   *     { title: 'Post 1', content: 'Content 1' },
   *     { title: 'Post 2', content: 'Content 2' },
   *   ]
   * );
   *
   * // With options
   * const result = await entryService.createEntries(
   *   { collectionName: 'posts' },
   *   entries,
   *   { batchSize: 50, stopOnError: true, skipHooks: true }
   * );
   *
   * // Check results
   * console.log(`Created: ${result.successful}, Failed: ${result.failed}`);
   * result.errors.forEach(e => console.log(`Entry ${e.index}: ${e.error}`));
   * ```
   */
  async createEntries(
    params: {
      collectionName: string;
      user?: UserContext;
      overrideAccess?: boolean;
      /** Arbitrary data passed to hooks via context */
      context?: Record<string, unknown>;
      /** The HTTP request behind this operation, when one produced it. */
      request?: Request;
      // A scoped API key is judged on its OWN publish grant when the batch's
      // transition authorization is pre-resolved, not the key owner's RBAC.
      authenticatedScope?: AuthenticatedScope;
    },
    entries: Record<string, unknown>[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Refused whole, before any row is read, when the collection is removed
    // from code, rather than once for each entry it names.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    // Early return for empty input before batch options validation
    if (entries.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);

    // 1. Check collection-level access FIRST (once for all entries).
    // `overrideAccess` (D35 system elevation) bypasses the check — mirrors the
    // by-query bulk methods so `ctx.services.collections.createMany(..., {as:'system'})`
    // can seed without an ambient user.
    const accessUser = params.overrideAccess ? undefined : params.user;
    const accessDenied =
      await this.accessService.checkCollectionAccess<BatchOperationResult>({
        collectionName: params.collectionName,
        operation: "create",
        user: accessUser,
        overrideAccess: params.overrideAccess,
        // Judge a scoped API key on its OWN create grant, not the key owner's:
        // otherwise a super-admin-owned key without create-<slug> could batch
        // create via this collection-level gate (the transition pre-resolve
        // below already carries the scope, but this gate ran without it).
        authenticatedScope: params.authenticatedScope,
      });
    if (accessDenied) return everyItemRefused(accessDenied, entries.length);

    // Resolve the caller's publish authorization ONCE on the pooled connection
    // before the shared transaction, so each worker enforces the create-as-
    // published under its row without a permission read inside the transaction.
    const transitionAuth =
      await this.mutationService.resolveTransitionAuthorization({
        collectionName: params.collectionName,
        accessUser,
        overrideAccess: params.overrideAccess,
        authenticatedScope: params.authenticatedScope,
      });

    // Every companion verdict the batch needs, resolved here for the same reason the
    // authorization above is. Inside the transaction they can only be READ: resolving issues a
    // query, and a query against a missing relation aborts the whole transaction on PostgreSQL.
    // An unresolved verdict reads as unusable, so each row's durable version snapshot and its
    // outbound event would silently omit every localized component value.
    await this.mutationService.warmLocalizedReadiness(params.collectionName);

    // The shared batch loop accumulates into one mutable state so the rollback
    // rewrite below can read the partial accounting a mid-batch abort leaves
    // behind.
    const state = newLegacyBatchState();
    try {
      // Read committed on every dialect, as updateEntries is, so an
      // in-transaction handler that serializes an entry's write with a row
      // lock then reads what committed before it took it. MySQL's default,
      // REPEATABLE READ, would answer each later read from the snapshot the
      // batch's first read took. Opened through `entryTransaction`, so the batch holds the
      // collection once, before its first item, against a Builder save deleting its values.
      await this.mutationService.inWriteTries(async tries => {
        await this.mutationService.entryTransaction(
          params.collectionName,
          async tx => {
            await this.runCreateBatch(
              tx,
              params,
              transitionAuth,
              entries,
              { batchSize, stopOnError, skipHooks },
              state
            );
          },
          { isolationLevel: "read committed" },
          // Compared, under the hold, with the registry row the batch was made for: a field its
          // entries set that a save removed while it waited is refused by name. Opened again where
          // the definition changed otherwise: no item, and no hook of one, has run before the hold.
          // Creates, so a batch that cannot be goes on where a save took out other fields.
          await this.mutationService.loadedRegistryRowFor(
            params.collectionName,
            entries,
            {
              insertsOnly: true,
              tries,
            }
          )
        );
      });
    } catch (error: unknown) {
      // Transaction was rolled back (stopOnError case). Any outbox events an
      // item recorded before the abort were rolled back too, so clear the
      // aggregated signal unconditionally — even when the first item recorded
      // and aborted before ANY item was counted successful, so the wrapper
      // never drains for events that never committed. The same is true of the
      // collected intents: a rolled-back row's tags must not be busted.
      state.eventRecorded = false;
      state.intents.length = 0;
      this.rewriteCreateUpdateRollback(
        state,
        entries,
        stopOnError,
        params.collectionName,
        "Bulk create",
        error
      );
    }
    // Reached with a committed transaction when the catch was skipped, so the
    // collected intents describe rows that actually persist.
    const result = toBatchResult(state);

    this.logger.info("Bulk create completed", {
      collectionName: params.collectionName,
      total: entries.length,
      successful: result.successful,
      failed: result.failed,
    });

    return result;
  }

  /**
   * Create multiple entries within an existing transaction.
   *
   * Same as createEntries but uses an externally managed transaction.
   * Useful when bulk creates need to be part of a larger transaction.
   *
   * @param tx - Transaction context from adapter
   * @param params - Collection name and optional user context
   * @param entries - Array of entry data to create
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and created IDs
   * @throws The first item's ENTITY_NOT_MIGRATED answer when the database could not
   *   take it, not being migrated for this collection, whatever `stopOnError` says: no later item
   *   can be written either. The caller's transaction decides what it keeps.
   *
   * @example
   * ```typescript
   * // Resolve companion readiness before opening the transaction — inside one it can only be
   * // read, and an unresolved verdict silently strips localized component values from every
   * // version snapshot and outbound event this batch produces.
   * await entryService.warmLocalizedReadiness('children');
   * await adapter.transaction(async (tx) => {
   *   // Create parent entry
   *   const parent = await entryService.createEntryInTransaction(tx, parentParams, parentData);
   *
   *   // Bulk create children referencing parent
   *   const children = childrenData.map(c => ({ ...c, parentId: parent.data.id }));
   *   const result = await entryService.createEntriesInTransaction(
   *     tx,
   *     { collectionName: 'children' },
   *     children
   *   );
   *
   *   if (result.failed > 0) {
   *     throw new Error('Some children failed to create');
   *   }
   * });
   * ```
   */
  async createEntriesInTransaction(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      authenticatedScope?: AuthenticatedScope;
    },
    entries: Record<string, unknown>[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Refused whole when the collection is removed from code, read on the
    // caller's transaction; see deleteEntries.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName, {
      executor: tx.getDrizzle(),
    });
    // Early return for empty input before batch options validation
    if (entries.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);

    // 1. Check collection-level access FIRST (once for all entries). This runs
    // inside the caller's transaction, so the RBAC/metadata reads are bound to
    // the transaction's connection (`tx.getDrizzle()`) rather than taking a
    // second pooled connection, which can stall against a small pool.
    const accessDenied =
      await this.accessService.checkCollectionAccess<BatchOperationResult>({
        collectionName: params.collectionName,
        operation: "create",
        user: params.user,
        // Judge a scoped API key on its OWN create grant, not the key owner's.
        authenticatedScope: params.authenticatedScope,
        executor: tx.getDrizzle(),
      });
    if (accessDenied) return everyItemRefused(accessDenied, entries.length);

    // Resolve the caller's publish authorization ONCE before looping the workers,
    // so each create-as-published is enforced without a per-row permission read.
    // Bound to the caller's transaction connection so this resolution does not
    // re-enter the pool from inside the transaction.
    const transitionAuth =
      await this.mutationService.resolveTransitionAuthorization({
        collectionName: params.collectionName,
        accessUser: params.user,
        authenticatedScope: params.authenticatedScope,
        executor: tx.getDrizzle(),
      });

    // The shared batch loop. The intents and outbox signal it accumulates are
    // surfaced on the result for the CALLER to flush after ITS commit (as it
    // does for the webhook drain) — this method cannot flush pre-commit.
    const state = newLegacyBatchState();
    await this.runCreateBatch(
      tx,
      params,
      transitionAuth,
      entries,
      { batchSize, stopOnError, skipHooks },
      state
    );

    return toBatchResult(state);
  }

  /**
   * Update multiple entries in a single transaction.
   *
   * Processes entries in batches within a transaction. Each entry goes through
   * the same security checks and hook execution as single updates (unless hooks
   * are skipped). Provides detailed error tracking with entry indices.
   *
   * Security flow for each entry:
   * 1. Collection-level access (checked once at start)
   * 2. Entry existence check (per entry)
   * 3. Field-level permissions (per entry)
   * 4. Hook execution (per entry, unless skipHooks is true)
   *
   * @param params - Collection name and optional user context
   * @param entries - Array of { id, data } objects to update
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and updated IDs
   *
   * @example
   * ```typescript
   * // Basic bulk update
   * const result = await entryService.updateEntries(
   *   { collectionName: 'posts', user: { id: 'user-123' } },
   *   [
   *     { id: 'post-1', data: { status: 'published' } },
   *     { id: 'post-2', data: { status: 'published', featured: true } },
   *   ]
   * );
   *
   * // With options
   * const result = await entryService.updateEntries(
   *   { collectionName: 'posts' },
   *   entries,
   *   { batchSize: 50, stopOnError: true, skipHooks: true }
   * );
   *
   * // Check results
   * console.log(`Updated: ${result.successful}, Failed: ${result.failed}`);
   * result.errors.forEach(e => console.log(`Entry ${e.index}: ${e.error}`));
   * ```
   */
  async updateEntries(
    params: {
      collectionName: string;
      user?: UserContext;
      /**
       * D35 system elevation, as on `createEntries`: the collection gate, the
       * transition pre-resolve and every per-entry write skip access. Without
       * it a trusted batch update had no trusted path: a seed or an internal
       * caller with no user was judged as an anonymous one at the gate.
       */
      overrideAccess?: boolean;
      authenticatedScope?: AuthenticatedScope;
    },
    entries: BulkUpdateEntry[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Refused whole, before any row is read, when the collection is removed
    // from code, rather than once for each entry it names.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    // Early return for empty input before batch options validation
    if (entries.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);
    // Each row's body read once, as plain data: a caller's object may compute
    // a key on each read, and the strategy chosen here and each row's write
    // must read the same body.
    entries = entries.map(entry => ({ ...entry, data: { ...entry.data } }));

    // 1. Check collection-level access FIRST (once for all entries)
    // Note: For update, we check access without document since we don't have it yet
    // Owner-only checks will be done per-entry when we fetch the document
    const accessUser = params.overrideAccess ? undefined : params.user;
    // Where a row changes only an entry's status, each row is judged on its
    // own: a status-only row by the gate its status names, whether or not the
    // caller may update, and any other by update. So a caller refused update
    // may still change only entries' status, and one allowed it is still
    // asked publish of a status-only row. Otherwise one update gate, below,
    // judges every row; it is asked only then, so no rule runs outside the
    // gate that decides a write.
    const rowGate =
      (params.overrideAccess
        ? undefined
        : await this.statusRowsGate(params.collectionName, entries)) ??
      "batch-hoisted";
    let hoistedFilter: UpdateRowFilter | undefined;
    if (rowGate === "batch-hoisted") {
      const access =
        await this.accessService.checkCollectionWrite<BatchOperationResult>({
          collectionName: params.collectionName,
          operation: "update",
          user: accessUser,
          overrideAccess: params.overrideAccess,
          // Judge a scoped API key on its OWN update grant, not the key
          // owner's: otherwise a super-admin-owned key without update-<slug>
          // could batch-update via this collection-level gate (the transition
          // pre-resolve below already carries the scope, but this gate ran
          // without it).
          authenticatedScope: params.authenticatedScope,
        });
      if (access.denied) {
        return everyItemRefused(access.denied, entries.length);
      }
      if (access.filter) hoistedFilter = access;
    }

    // Resolve the caller's publish/unpublish authorization ONCE on the pooled
    // connection before the shared transaction, so each worker enforces its
    // transition under the row lock without a permission read inside the batch's
    // transaction.
    const transitionAuth =
      await this.mutationService.resolveTransitionAuthorization({
        collectionName: params.collectionName,
        accessUser,
        overrideAccess: params.overrideAccess,
        authenticatedScope: params.authenticatedScope,
      });

    // Every companion verdict the batch needs, resolved here for the same reason the
    // authorization above is. Inside the transaction they can only be READ: resolving issues a
    // query, and a query against a missing relation aborts the whole transaction on PostgreSQL.
    // An unresolved verdict reads as unusable, so each row's previous/post version snapshots and
    // its outbound event would silently omit every localized component value.
    await this.mutationService.warmLocalizedReadiness(params.collectionName);

    const rowVerdicts = await this.updateRowVerdicts(
      { ...params, user: accessUser },
      entries,
      rowGate,
      hoistedFilter
    );

    // The shared batch loop accumulates into one mutable state so the rollback
    // rewrite below can read the partial accounting a mid-batch abort leaves
    // behind.
    const state = newLegacyBatchState();
    let committed = false;
    try {
      // Read committed on every dialect, so each entry is read as committed
      // once the batch locks it. MySQL's default, REPEATABLE READ, would give
      // every plain read the snapshot the batch's first read took: a later
      // entry's components, many-to-many ids, working draft and versions
      // would be read as they stood before another writer's committed
      // change, though the batch holds that entry's lock. PostgreSQL already
      // reads committed, and SQLite runs one writer at a time. Opened through `entryTransaction`, so
      // the batch holds the collection once, before its first item.
      await this.mutationService.inWriteTries(async tries => {
        await this.mutationService.entryTransaction(
          params.collectionName,
          async tx => {
            await this.runUpdateBatch(
              tx,
              params,
              transitionAuth,
              entries,
              { batchSize, stopOnError, skipHooks, rowGate, rowVerdicts },
              state
            );
          },
          { isolationLevel: "read committed" },
          // Compared, under the hold, with the registry row the batch was made for: a field its
          // entries set that a save removed while it waited is refused by name. Opened again where
          // the definition changed otherwise: no item, and no hook of one, has run before the hold.
          await this.mutationService.loadedRegistryRowFor(
            params.collectionName,
            entries.map(entry => entry.data),
            { tries }
          )
        );
      });
      committed = true;
    } catch (error: unknown) {
      // Transaction was rolled back (stopOnError case). Clear the aggregated
      // outbox signal unconditionally — an item can record before the abort even
      // when none is counted successful — so the wrapper never drains for events
      // that never committed. The collected intents go with it: a rolled-back
      // row's tags must not be busted.
      state.eventRecorded = false;
      state.intents.length = 0;
      this.rewriteCreateUpdateRollback(
        state,
        entries,
        stopOnError,
        params.collectionName,
        "Bulk update",
        error
      );
    }
    // Reached with a committed transaction when the catch was skipped, so the
    // collected intents describe rows that actually persist.
    const result = toBatchResult(state);
    // The documents this batch was asked to write, handed to the early stop
    // once, after the batch's own transaction: the per-document writes inside
    // it never reach the single update's own hand-over. Every one asked, not
    // only those counted successful, since a write whose after-hook threw has
    // committed and is counted a failure; checking one unchanged costs a read.
    if (committed) {
      await this.mutationService.recheckReleasesHolding(
        params.collectionName,
        entries.map(entry => entry.id)
      );
    }

    this.logger.info("Bulk update completed", {
      collectionName: params.collectionName,
      total: entries.length,
      successful: result.successful,
      failed: result.failed,
    });

    return result;
  }

  /**
   * Each row's verdict where rows are judged one by one: asked of the gate its
   * row names, or matched against the filter the batch's one gate answered.
   * Asked before the shared transaction and off its connection: a rule is the
   * app's own code and may read the database, which a transaction holding the
   * pool's only connection would wait on. Keyed by the row itself, so two
   * rows naming one entry keep their own answers. Empty where the batch's one
   * gate decided every row.
   */
  private async updateRowVerdicts(
    params: {
      collectionName: string;
      user?: UserContext;
      overrideAccess?: boolean;
      authenticatedScope?: AuthenticatedScope;
    },
    entries: BulkUpdateEntry[],
    rowGate: "access-service" | "batch-hoisted",
    hoistedFilter: UpdateRowFilter | undefined
  ): Promise<Map<BulkUpdateEntry, RowVerdict>> {
    const rowVerdicts = new Map<BulkUpdateEntry, RowVerdict>();
    for (const entry of entries) {
      if (rowGate === "access-service") {
        rowVerdicts.set(
          entry,
          await this.mutationService.rowVerdict(
            params,
            entry.id,
            entry.data,
            () => true,
            undefined,
            // A rule answering a filter is matched against the row under its
            // lock, as the single write matches it.
            true
          )
        );
      } else if (hoistedFilter) {
        rowVerdicts.set(
          entry,
          filteredUpdateVerdict(params, entry.id, hoistedFilter)
        );
      }
    }
    return rowVerdicts;
  }

  /**
   * Update multiple entries within an existing transaction.
   *
   * Same as updateEntries but uses an externally managed transaction.
   * Useful when bulk updates need to be part of a larger transaction.
   *
   * The caller's transaction decides what each entry is read as once it is
   * locked. On MySQL at REPEATABLE READ, which a site or its server may keep,
   * a later entry's components and relationships are read as they stood at
   * the transaction's first read, not as committed when its lock is taken; open
   * it with `{ isolationLevel: "read committed" }`, as updateEntries does,
   * to judge each entry on what is stored.
   *
   * @param tx - Transaction context from adapter
   * @param params - Collection name and optional user context
   * @param entries - Array of { id, data } objects to update
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and updated IDs
   * @throws The first item's ENTITY_NOT_MIGRATED answer when the database could not
   *   take it, not being migrated for this collection, whatever `stopOnError` says: no later item
   *   can be written either. The caller's transaction decides what it keeps.
   *
   * @example
   * ```typescript
   * // Resolve companion readiness before opening the transaction — inside one it can only be
   * // read, and an unresolved verdict silently strips localized component values from every
   * // version snapshot and outbound event this batch produces.
   * await entryService.warmLocalizedReadiness('children');
   * await adapter.transaction(async (tx) => {
   *   // Update parent entry
   *   await entryService.updateEntryInTransaction(tx, parentParams, parentData);
   *
   *   // Bulk update children
   *   const result = await entryService.updateEntriesInTransaction(
   *     tx,
   *     { collectionName: 'children' },
   *     childUpdates
   *   );
   *
   *   if (result.failed > 0) {
   *     throw new Error('Some children failed to update');
   *   }
   * });
   * ```
   */
  async updateEntriesInTransaction(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      authenticatedScope?: AuthenticatedScope;
    },
    entries: BulkUpdateEntry[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Refused whole when the collection is removed from code, read on the
    // caller's transaction; see deleteEntries.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName, {
      executor: tx.getDrizzle(),
    });
    // Early return for empty input before batch options validation
    if (entries.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);

    // 1. Check collection-level access FIRST (once for all entries). This runs
    // inside the caller's transaction, so the RBAC/metadata reads are bound to
    // the transaction's connection (`tx.getDrizzle()`) rather than taking a
    // second pooled connection, which can stall against a small pool.
    // Each row's body read once, as plain data: a caller's object may compute
    // a key on each read, and the strategy chosen here and each row's write
    // must read the same body.
    entries = entries.map(entry => ({ ...entry, data: { ...entry.data } }));
    // As above: where a row changes only an entry's status, each row is
    // judged on its own, and the one update gate is asked only otherwise.
    const rowGate =
      (await this.statusRowsGate(
        params.collectionName,
        entries,
        tx.getDrizzle()
      )) ?? "batch-hoisted";
    // A rule answering a filter gives each row its own verdict, matched
    // against the row under its lock as the single write matches it.
    const rowVerdicts = new Map<BulkUpdateEntry, RowVerdict>();
    if (rowGate === "batch-hoisted") {
      const access =
        await this.accessService.checkCollectionWrite<BatchOperationResult>({
          collectionName: params.collectionName,
          operation: "update",
          user: params.user,
          // Judge a scoped API key on its OWN update grant, not the key owner's.
          authenticatedScope: params.authenticatedScope,
          executor: tx.getDrizzle(),
        });
      if (access.denied) {
        return everyItemRefused(access.denied, entries.length);
      }
      if (access.filter) {
        for (const entry of entries) {
          rowVerdicts.set(
            entry,
            filteredUpdateVerdict(params, entry.id, access)
          );
        }
      }
    }

    // Resolve the caller's publish/unpublish authorization ONCE before looping
    // the workers, so each transition is enforced under the row lock without a
    // per-row permission read. Bound to the caller's transaction connection so
    // this resolution does not re-enter the pool from inside the transaction.
    const transitionAuth =
      await this.mutationService.resolveTransitionAuthorization({
        collectionName: params.collectionName,
        accessUser: params.user,
        authenticatedScope: params.authenticatedScope,
        executor: tx.getDrizzle(),
      });

    // The shared batch loop. The intents and outbox signal it accumulates are
    // surfaced on the result for the CALLER to flush after ITS commit — this
    // method cannot flush pre-commit.
    const state = newLegacyBatchState();
    await this.runUpdateBatch(
      tx,
      params,
      transitionAuth,
      entries,
      { batchSize, stopOnError, skipHooks, rowGate, rowVerdicts },
      state
    );

    return toBatchResult(state);
  }

  /**
   * Delete multiple entries in a single transaction.
   *
   * Processes entries in batches within a transaction. Each entry goes through
   * the same security checks and hook execution as single deletes (unless hooks
   * are skipped). Provides detailed error tracking with entry indices.
   *
   * Security flow for each entry:
   * 1. Collection-level access (checked once at start)
   * 2. Entry existence check (per entry)
   * 3. Owner-only access check (per entry, if applicable)
   * 4. Hook execution (per entry, unless skipHooks is true)
   *
   * @param params - Collection name and optional user context
   * @param ids - Array of entry IDs to delete
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and deleted IDs
   *
   * @example
   * ```typescript
   * // Basic bulk delete
   * const result = await entryService.deleteEntries(
   *   { collectionName: 'posts', user: { id: 'user-123' } },
   *   ['post-1', 'post-2', 'post-3']
   * );
   *
   * // With options
   * const result = await entryService.deleteEntries(
   *   { collectionName: 'posts' },
   *   ids,
   *   { batchSize: 50, stopOnError: true, skipHooks: true }
   * );
   *
   * // Check results
   * console.log(`Deleted: ${result.successful}, Failed: ${result.failed}`);
   * result.errors.forEach(e => console.log(`Entry ${e.index}: ${e.error}`));
   * ```
   */
  async deleteEntries(
    params: {
      collectionName: string;
      user?: UserContext;
      /** Who performed the delete, recorded on each entry's outbox event. */
      actor?: RequestActor;
    },
    ids: string[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Refused whole when the collection is removed from code: each entry's own
    // refusal would otherwise be counted among the batch's failures, without its code.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    // Early return for empty input before batch options validation
    if (ids.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);

    // 1. Check collection-level access FIRST (once for all entries), in each
    // language the collection keeps. Each row is judged per entry when it is
    // fetched, by the answers of the languages it holds.
    const rowGate = batchDeleteRowGate(
      await this.mutationService.deleteBatchGate(
        {
          collectionName: params.collectionName,
          operation: "delete",
          user: params.user,
        },
        ids
      )
    );
    if (typeof rowGate === "object" && "refused" in rowGate) {
      return everyItemRefused(rowGate.refused, ids.length);
    }

    // Every companion verdict the batch needs, resolved on the pool before the shared
    // transaction opens. Inside it they can only be READ: resolving issues a query, and a query
    // against a missing relation aborts the whole transaction on PostgreSQL. An unresolved verdict
    // reads as unusable, so the snapshot describing each deleted row — the last record of it
    // there will ever be — would silently omit every localized component value.
    await this.mutationService.warmLocalizedReadiness(params.collectionName);

    // The shared batch loop accumulates into one mutable state so the rollback
    // rewrite below can read the partial accounting a mid-batch abort leaves
    // behind.
    const state = newLegacyBatchState();
    let callbackThrew = false;
    let committed = false;
    try {
      // Opened through `entryTransaction`, so the batch holds the collection once, before its first
      // item, against a Builder save deleting its values.
      await this.mutationService.inWriteTries(async tries => {
        await this.mutationService.entryTransaction(
          params.collectionName,
          async tx => {
            try {
              await this.runDeleteBatch(
                tx,
                params,
                ids,
                { batchSize, stopOnError, skipHooks, rowGate },
                state
              );
            } catch (innerError) {
              callbackThrew = true;
              throw innerError;
            }
          },
          undefined,
          // Compared, under the hold, with the registry row the batch was made for, and opened
          // again where it changed: no item, and no hook of one, has run before the hold.
          await this.mutationService.loadedRegistryRowFor(
            params.collectionName,
            [],
            { tries }
          )
        );
      });
      committed = true;
    } catch (error: unknown) {
      // The shared transaction rolled back — either stopOnError tripped on a
      // returned failure, or an unexpected error (e.g. a failed outbox insert
      // after a row delete) aborted the batch. Every delete in the transaction
      // was undone, so nothing committed: report ALL requested ids as failed
      // (not just those processed before the abort) and surface the batch error,
      // so a caller is not told 0 succeeded / 1 failed for a 3-id request.
      const rolledBackCount = state.successful;
      this.logger.warn("Bulk delete rolled back", {
        collectionName: params.collectionName,
        successfulBeforeRollback: rolledBackCount,
        error: detailedErrorMessage(error),
      });
      state.successful = 0;
      state.ids = [];
      state.failed = ids.length;
      // The rolled-back deletes recorded no committed events, so clear the
      // aggregated signal to keep the wrapper from draining uncommitted events;
      // their intents go with them — an undone delete busts no tags.
      state.eventRecorded = false;
      state.intents.length = 0;
      // Nor does it take anything with it.
      state.takenAlong.length = 0;
      // When the transaction callback itself threw (stopOnError or worker throw),
      // the aborting failure is the highest-index error recorded by the loop.
      // If the callback completed normally and the transaction failed on COMMIT,
      // the batch rolled back due to the commit failure rather than a historical
      // soft failure, so report the caught transaction error instead.
      const firstRecord = state.errors[0];
      let aborting = callbackThrew ? firstRecord : undefined;
      if (aborting !== undefined) {
        for (const e of state.errors) {
          if (e.index > aborting.index) aborting = e;
        }
      }
      const abortDetail =
        aborting !== undefined
          ? `Entry at index ${aborting.index} failed: ${aborting.error}`
          : batchErrorMessage(error);
      // The note describes the abort, so an undone item carries its code. A
      // collection the database is not migrated for reports that answer on
      // every undone item, as a create or update batch does.
      const rollbackNote = state.notMigratedAbort ?? {
        error: `Batch rolled back; no entries were deleted: ${abortDetail}`,
        code:
          aborting !== undefined ? aborting.code : failureFieldsOf(error).code,
      };
      rebuildRolledBackErrors(state, ids, rollbackNote);
    }
    // Delete always reports the outbox signal, even when nothing recorded:
    // the previous shape read its own flag back after commit (true) or after
    // rollback (false), never left it absent.
    state.eventRecorded = state.eventRecorded ?? false;
    const result = toBatchResult(state);
    // The documents this batch was asked to delete, handed to the early stop
    // once, after the batch's own transaction, as the bulk update hands over
    // its own and for the same reason every one asked; with them, every entry
    // a relation deleted with one of them.
    if (committed) {
      await this.mutationService.recheckReleasesHolding(
        params.collectionName,
        ids,
        state.takenAlong
      );
    }

    this.logger.info("Bulk delete completed", {
      collectionName: params.collectionName,
      total: ids.length,
      successful: result.successful,
      failed: result.failed,
    });

    return result;
  }

  /**
   * Delete multiple entries within an existing transaction.
   *
   * Same as deleteEntries but uses an externally managed transaction.
   * Useful when bulk deletes need to be part of a larger transaction.
   *
   * @param tx - Transaction context from adapter
   * @param params - Collection name and optional user context
   * @param ids - Array of entry IDs to delete
   * @param options - Bulk operation options (batchSize, stopOnError, skipHooks)
   * @returns BulkOperationResult with success/failure counts, errors, and deleted IDs
   * @throws The first item's ENTITY_NOT_MIGRATED answer when the database could not
   *   take it, not being migrated for this collection, whatever `stopOnError` says: no later item
   *   can be written either. The caller's transaction decides what it keeps.
   *
   * @example
   * ```typescript
   * // Resolve companion readiness before opening the transaction — inside one it can only be
   * // read, and an unresolved verdict silently strips localized component values from the
   * // snapshot describing each deleted row, which is the last record of it there will ever be.
   * await entryService.warmLocalizedReadiness('children');
   * await adapter.transaction(async (tx) => {
   *   // Delete parent entry
   *   await entryService.deleteEntryInTransaction(tx, parentParams);
   *
   *   // Bulk delete children
   *   const result = await entryService.deleteEntriesInTransaction(
   *     tx,
   *     { collectionName: 'children' },
   *     childIds
   *   );
   *
   *   if (result.failed > 0) {
   *     throw new Error('Some children failed to delete');
   *   }
   * });
   * ```
   */
  async deleteEntriesInTransaction(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      /** Who performed the delete, recorded on each entry's outbox event. */
      actor?: RequestActor;
    },
    ids: string[],
    options?: BulkOperationOptions
  ): Promise<BatchOperationResult> {
    // Early return for empty input before batch options validation
    if (ids.length === 0) {
      return { successful: 0, failed: 0, errors: [], ids: [] };
    }

    const { batchSize, stopOnError, skipHooks } = batchOptions(options);

    // 1. Check collection-level access FIRST (once for all entries). This runs
    // inside the caller's transaction, so the RBAC/metadata reads are bound to
    // the transaction's connection (`tx.getDrizzle()`) rather than taking a
    // second pooled connection, which can stall against a small pool.
    const rowGate = batchDeleteRowGate(
      await this.mutationService.deleteBatchGate(
        {
          collectionName: params.collectionName,
          operation: "delete",
          user: params.user,
          executor: tx.getDrizzle(),
        },
        ids,
        tx
      )
    );
    if (typeof rowGate === "object" && "refused" in rowGate) {
      return everyItemRefused(rowGate.refused, ids.length);
    }

    // The shared batch loop. The intents and outbox signal it accumulates are
    // surfaced on the result for the CALLER to flush after ITS commit — this
    // method cannot flush pre-commit.
    const state = newLegacyBatchState();
    await this.runDeleteBatch(
      tx,
      params,
      ids,
      { batchSize, stopOnError, skipHooks, rowGate },
      state
    );
    // Unlike the self-transaction twin, a caller-owned batch reports the
    // outbox signal only when an item recorded one: the caller owns the
    // commit, so absence — not a coerced false — is what it reads back.
    return toBatchResult(state);
  }

  // ============================================================
  // Per-operation batch workers — one loop per operation, called
  // by both of its entry points
  // ============================================================

  /**
   * Rewrite a self-transaction create/update batch's accounting after its
   * transaction rolled back, shared by both operations — their rollback
   * policies are one decision, differing only in the operation name their log
   * lines carry. An integrity abort reports every requested item as failed
   * with one generic error per index (the public contract maps errors to
   * input indices, and the raw operational detail stays in the log); a
   * stopOnError abort clears the provisional successes and annotates the
   * first recorded error with how many were rolled back. An abort before any
   * item recorded anything (the collection's hold refused, say) reports every
   * requested item as failed with the abort's code, whatever stopOnError says.
   */
  private rewriteCreateUpdateRollback(
    state: LegacyBatchState,
    items: unknown[],
    stopOnError: boolean,
    collectionName: string,
    operationLabel: string,
    error: unknown
  ): void {
    // Log lines name WHAT aborted the batch, so read the abort's cause
    // chain: a typed NextlyError's own message is the wire-generic text.
    const errorText = detailedErrorMessage(error);
    const notMigrated = state.notMigratedAbort;
    if (notMigrated) {
      // The collection is not migrated, so no item could be written: an item
      // that failed first keeps its own answer, and every other reports the
      // answer that aborted the batch.
      this.logger.warn(`${operationLabel} rolled back`, {
        collectionName,
        successfulBeforeRollback: state.successful,
        error: errorText,
      });
      state.successful = 0;
      state.ids = [];
      state.failed = items.length;
      rebuildRolledBackErrors(state, items, notMigrated);
    } else if (state.integrityAbort) {
      this.logger.warn(`${operationLabel} rolled back`, {
        collectionName,
        successfulBeforeRollback: state.successful,
        error: errorText,
      });
      state.successful = 0;
      state.ids = [];
      state.failed = items.length;
      const message = "The write could not be completed and was rolled back.";
      // The generic message describes the integrity abort, so every item
      // carries the abort's code.
      const { code } = failureFieldsOf(error);
      state.errors = items.map((_, index) => ({ index, error: message, code }));
    } else if (stopOnError && itemRecorded(state)) {
      if (state.successful > 0) {
        this.logger.warn(`${operationLabel} rolled back due to stopOnError`, {
          collectionName,
          successfulBeforeRollback: state.successful,
          error: errorText,
        });
        const rolledBackCount = state.successful;
        state.successful = 0;
        state.ids = [];
        if (state.errors.length > 0) {
          state.errors[0].error += ` (${rolledBackCount} successful entries were rolled back)`;
        }
      }
    } else {
      this.logger.warn(`${operationLabel} rolled back`, {
        collectionName,
        successfulBeforeRollback: state.successful,
        error: errorText,
      });
      state.successful = 0;
      state.ids = [];
      state.failed = items.length;
      const { code, message } = failureFieldsOf(error);
      state.errors = items.map((_, index) => ({ index, error: message, code }));
    }
  }

  /**
   * The create batch's per-item worker and abort policy, shared by both entry
   * points so the operation's loop exists exactly once. Only marked
   * write-integrity failures abort a create batch; every other throw
   * soft-fails its item unless stopOnError says otherwise.
   */
  private async runCreateBatch(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      authenticatedScope?: AuthenticatedScope;
      overrideAccess?: boolean;
      /** Named so the per-item write's request facts survive the narrowing. */
      request?: Request;
    },
    transitionAuth: Awaited<
      ReturnType<CollectionMutationService["resolveTransitionAuthorization"]>
    >,
    entries: Record<string, unknown>[],
    options: { batchSize: number; stopOnError: boolean; skipHooks: boolean },
    state: LegacyBatchState
  ): Promise<void> {
    await runLegacyBatch(
      tx,
      entries,
      { ...options, collectionName: params.collectionName },
      state,
      async entryData => {
        const createResult =
          await this.mutationService.createSingleEntryInTransaction(
            tx,
            { ...params, transitionAuth },
            entryData,
            options.skipHooks
          );
        return createResult.success && createResult.data
          ? {
              ok: true,
              id: (createResult.data as Record<string, unknown>).id as string,
              eventRecorded: createResult.eventRecorded,
              revalidationIntent: createResult.revalidationIntent,
            }
          : {
              ok: false,
              message: batchVerdictMessage(createResult),
              envelope: createResult,
              eventRecorded: createResult.eventRecorded,
              revalidationIntent: createResult.revalidationIntent,
            };
      },
      isWriteIntegrityFailure
    );
  }

  /**
   * Whether a batch's rows are gated each on its own (`access-service`): where
   * the collection has a lifecycle and some row changes only an entry's
   * status, since such a row is judged by the gate its status names, whether
   * or not the caller may update and whether or not its status moves.
   * Otherwise `undefined`: the batch's one update gate judges every row.
   */
  private async statusRowsGate(
    collectionName: string,
    entries: BulkUpdateEntry[],
    executor?: Parameters<CollectionMutationService["hasLifecycle"]>[1]
  ): Promise<"access-service" | undefined> {
    if (!entries.some(entry => isStatusOnlyWrite(entry.data, "collection"))) {
      return undefined;
    }
    return (await this.mutationService.hasLifecycle(collectionName, executor))
      ? "access-service"
      : undefined;
  }

  /**
   * The update batch's per-item worker and abort policy, shared by both entry
   * points so the operation's loop exists exactly once. Only marked
   * write-integrity failures abort an update batch; every other throw
   * soft-fails its item unless stopOnError says otherwise.
   */
  private async runUpdateBatch(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      authenticatedScope?: AuthenticatedScope;
      overrideAccess?: boolean;
      /** Named so the per-item write's request facts survive the narrowing. */
      request?: Request;
    },
    transitionAuth: Awaited<
      ReturnType<CollectionMutationService["resolveTransitionAuthorization"]>
    >,
    entries: BulkUpdateEntry[],
    options: {
      batchSize: number;
      stopOnError: boolean;
      skipHooks: boolean;
      /** How each row is gated; see {@link statusRowsGate}. */
      rowGate: "access-service" | "batch-hoisted";
      /** Each row's own gate, asked before the transaction opened. */
      rowVerdicts?: ReadonlyMap<BulkUpdateEntry, RowVerdict>;
    },
    state: LegacyBatchState
  ): Promise<void> {
    // Where an entry publishes, its components and relationships are read
    // for it alone once its row is locked (`storedRelationsOf`): another
    // writer may change a later entry's before the batch reaches it. The
    // component definitions it is judged against are read once for all.
    const goingLiveBatch = new GoingLiveRelationsBatch(
      entries.map(entry => entry.id)
    );
    await runLegacyBatch(
      tx,
      entries,
      { ...options, collectionName: params.collectionName },
      state,
      async entry => {
        const updateResult =
          await this.mutationService.updateSingleEntryInTransaction(
            tx,
            // Each answer gives its id alone below, so none is read.
            {
              ...params,
              transitionAuth,
              goingLiveBatch,
              answers: { idsAlone: true },
            },
            entry.id,
            entry.data,
            options.skipHooks,
            options.rowVerdicts?.get(entry) ?? options.rowGate
          );
        return updateResult.success && updateResult.data
          ? {
              ok: true,
              id: (updateResult.data as Record<string, unknown>).id as string,
              eventRecorded: updateResult.eventRecorded,
              revalidationIntent: updateResult.revalidationIntent,
            }
          : {
              ok: false,
              message: batchVerdictMessage(updateResult),
              envelope: updateResult,
              eventRecorded: updateResult.eventRecorded,
              revalidationIntent: updateResult.revalidationIntent,
            };
      },
      isWriteIntegrityFailure
    );
  }

  /**
   * The delete batch's per-item worker and abort policy, shared by both entry
   * points so the operation's loop exists exactly once. A THROWN error (as
   * opposed to a returned {success:false}) may have left a partial write in
   * the shared transaction — e.g. the row was deleted but its entry.deleted
   * outbox event failed to insert — so every throw aborts the batch. Expected
   * per-item failures (access denied, not found) are RETURNED by the worker,
   * not thrown, so partial success is unaffected.
   */
  private async runDeleteBatch(
    tx: TransactionContext,
    params: {
      collectionName: string;
      user?: UserContext;
      /** Who performed the delete, recorded on each entry's outbox event. */
      actor?: RequestActor;
    },
    ids: string[],
    options: {
      batchSize: number;
      stopOnError: boolean;
      skipHooks: boolean;
      rowGate: "batch-hoisted" | DeleteRowFilter | DeleteRowLanguages;
    },
    state: LegacyBatchState
  ): Promise<void> {
    await runLegacyBatch(
      tx,
      ids,
      { ...options, collectionName: params.collectionName },
      state,
      async entryId => {
        const deleteResult =
          await this.mutationService.deleteSingleEntryInTransaction(
            tx,
            params,
            entryId,
            options.skipHooks,
            options.rowGate
          );
        return deleteResult.success
          ? {
              ok: true,
              id: entryId,
              eventRecorded: deleteResult.eventRecorded,
              revalidationIntent: deleteResult.revalidationIntent,
              takenAlong: deleteResult.takenAlong,
            }
          : {
              ok: false,
              message: batchVerdictMessage(deleteResult),
              envelope: deleteResult,
              eventRecorded: deleteResult.eventRecorded,
              revalidationIntent: deleteResult.revalidationIntent,
              takenAlong: deleteResult.takenAlong,
            };
      },
      () => true
    );
  }
}

/**
 * Refuse a by-query write whose `where` names a field the caller may not read,
 * before any row is found or written.
 *
 * The rows are found with a trusted read, which skips the check every read
 * makes of a caller's filter. Without it, a caller allowed to write but not
 * to read a field could guess its value in `where` and learn from which rows
 * were written, or which ids came back, whether it matched. Asked here, where
 * the trusted read is, so every way in (the Direct API, a plugin's service
 * call, the REST bulk routes) is held to it.
 */
async function assertCallerFilterReadable(
  params: {
    collectionName: string;
    where: WhereFilter;
    overrideAccess?: boolean;
    user?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  },
  queryService: CollectionQueryService
): Promise<void> {
  // A reserved condition on another table is not a field, so the field check
  // below never sees it. `_pendingChange` and `_inRelease` select rows by what
  // drafts and releases hold, which a caller who may not read them must not
  // learn from which rows a write reached, so they are judged here by the
  // decisions a read makes: the collection's read gate, then the releases'.
  // A new reserved key that discloses another table needs its judgement there.
  await queryService.assertWorkflowFilterReadable(params);
  // Passwords are judged on their own, by type.
  await queryService.assertNoPasswordQueried(params);
  const opts = {
    overrideAccess: params.overrideAccess,
    // The field rules are asked of the caller, as a read asks them.
    caller: {
      user: params.user as Record<string, unknown> | undefined,
      authenticatedScope: params.authenticatedScope,
      // A visitor's Public grants, read where the write's gate reads them.
      visitor: queryService.fieldRuleVisitor,
    },
  };
  await assertFilterableFields(
    "collection",
    params.collectionName,
    params.where,
    opts
  );
  await queryService.assertFieldGroupsReadable(
    { collectionName: params.collectionName, where: params.where },
    opts
  );
}

/**
 * The result of a batch the collection gate refused as a whole: every item
 * failed, each with the refusal's words. The refusal reaches its caller here,
 * folded into the batch, so it is recorded here, as one converted to an error
 * is where it is converted.
 */
function everyItemRefused(
  refused: CollectionServiceResult<BatchOperationResult>,
  count: number
): BatchOperationResult {
  // Rebuilding the refusal through the shared converter records it, once,
  // and names the code every refused item reports.
  const { code } = legacyEnvelopeToFailureFields(refused);
  return {
    successful: 0,
    failed: count,
    errors: Array.from({ length: count }, (_, index) => ({
      index,
      error: refused.message,
      code,
    })),
    ids: [],
  };
}

/** Whether an item of the batch recorded anything before its transaction rolled back. */
function itemRecorded(state: LegacyBatchState): boolean {
  return state.successful > 0 || state.failed > 0 || state.errors.length > 0;
}
