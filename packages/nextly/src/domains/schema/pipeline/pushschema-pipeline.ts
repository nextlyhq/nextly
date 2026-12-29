// PushSchemaPipeline - the F4 Option E orchestrator.
//
// Flow:
//   Phase A: introspect live DB -> build desired snapshot -> diff -> ops
//   Phase B: rename detection (reads ops) -> prompt dispatcher -> apply resolutions
//   Phase C: pre-resolution executor (renames, drops via our SQL)
//   Phase D: pushSchema for purely-additive remainder (drizzle-kit sees no
//            rename ambiguity, so its TTY columnsResolver never fires)
//
// This replaces F3's two-pushSchema flow. drizzle-kit's pushSchema only
// fires once per apply now, AFTER pre-resolution has executed our renames
// and drops. drizzle-kit handles the remaining additive ops (add column,
// add table, type changes, etc.) and we run its emitted SQL inside the
// transaction.
//
// SAFETY: pushSchema can emit DROP TABLE for any table that exists in
// the live DB but is missing from the desired schema. We filter to strip
// DROP TABLE statements for non-managed tables before executing.
//
// On PostgreSQL db.transaction() provides atomicity; on SQLite one transaction on
// the connection does, with foreign keys switched off before it opens. On MySQL
// DDL is auto-committed.

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { dequal } from "dequal";
import { sql, type SQL } from "drizzle-orm";

import { isUnreachedDatabaseCode, safeCode } from "../../../database/errors";
import { getDialectTablesForPush } from "../../../database/index";
import { NextlyError } from "../../../errors";
import {
  getCachedSnapshot,
  getLiveSnapshot,
  setCachedSnapshot,
} from "../../../init/schema-snapshot-cache";
import { buildNotificationEvent } from "../../../runtime/notifications/build-event";
import type { MigrationScope } from "../../../runtime/notifications/types";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { assertNoOpenTransaction } from "../../../shared/lib/open-transaction";
import { consoleLogger } from "../../../shared/types";
import { FieldGroupSchemaService } from "../../field-groups/services/field-group-schema-service";
import { resolveRegistryNameFromCatalog } from "../../field-groups/storage/resolve-storage-names";
import { storesPerLanguage } from "../../i18n/per-language-storage";
import { hasRetiredSizesColumn } from "../../media/retired-image-sizes-store";
import { busyTableBounds, type BusyTableBounds } from "../busy-table/bounds";
import {
  endedWaiting,
  ownSessionId,
  sessionIdOfRows,
} from "../busy-table/ended-waiting";
import { readHolders } from "../busy-table/holder";
import { boundMysqlLockWaits } from "../busy-table/mysql-wait-bounds";
import { tableBusyError, tryNotice } from "../busy-table/report";
import {
  withBusyTableTries,
  type BusyTableTriesOptions,
  type TryResult,
} from "../busy-table/tries";
import type { HolderReport } from "../busy-table/types";
import { prepareTryWatchdog } from "../busy-table/watchdog";
import { getActiveConfiguredPlugins } from "../extension/active-schema";
import { getActiveExtensionSchema } from "../extension/build-extension-schema";
import {
  refusingNewDanglingReferences,
  restoreFailedAfterCommit,
  type SqliteForeignKeySession,
  sqliteSchemaTransaction,
  withinSqliteTransaction,
  withSqliteForeignKeysOff,
} from "../migrate/sqlite-foreign-keys";
import {
  dropsPluginMigratedTable,
  pluginMigratedTableSet,
} from "../ownership/drop-guard";
import {
  describeKept,
  keptElements,
  keptThroughRenames,
  pushElementOwners,
  refuseChangesToKeptElements,
  refuseRebuildsLosingKeptElements,
  withGoingIndexDrops,
  withKeptElements,
} from "../ownership/kept-elements";
import {
  deletionsOfOperations,
  refuseRemovingOthersElements,
  removedElementsSourcesOn,
} from "../ownership/removed-elements";
import { generateRuntimeSchema } from "../services/runtime-schema-generator";

import { withoutKeysOnKeylessRenames } from "./builder-foreign-keys";
import {
  asLateValueFailure,
  convertingColumns,
  type ConvertingColumn,
} from "./classifier/conversion-refusal";
import {
  countLongerThan as countLongerThanHelper,
  countNulls as countNullsHelper,
  countRows as countRowsHelper,
  querySqlRows,
} from "./classifier/count-helpers";
import {
  typeChangeJudge,
  type TypeChangeJudge,
} from "./classifier/judge-type-change";
import { relationSwitches } from "./companion-shape-switches";
import { withoutCopyOnlyRebuilds, type LiveTable } from "./copy-only-rebuilds";
import {
  canEmitWithoutDrizzleKit,
  emitDdl,
  withoutUnemittableIndexes,
} from "./ddl-emitter";
import {
  buildDesiredSnapshot,
  desiredSchemaTableNames,
} from "./desired-snapshot";
import { diffSnapshots } from "./diff/diff";
import { liveIndexesStandingInForDeclared } from "./diff/index-util";
import {
  introspectLiveSnapshot,
  introspectSqliteRebuildLosses,
} from "./diff/introspect-live";
import type {
  DropIndexOp,
  Operation,
  NextlySchemaSnapshot,
  TableSpec,
} from "./diff/types";
import { refuseEnumNarrowingsOverRows } from "./enum-narrowing-refusal";
import { describePrecondition } from "./errors";
// Index restore uses the all-dialect templates, not ddl-emitter/: that module
// is the PostgreSQL fast path and throws for the dialect this exists for.
import {
  excludeLockedTableStatements,
  filterUnsafeStatements,
  findUnexpectedDestructiveStatements,
  getDrizzleTableName,
  isDrizzleTable,
  rebuiltTableNames,
  stripKitDropsOfDeclaredConstraints,
  stripKitDropsOfDeclaredIndexes,
  stripKitDropsOfKeptColumns,
  stripKitDropsOfLiveUniqueConstraints,
} from "./filter-unsafe-statements";
import { namedGoingWith, nameIndexesGoingWith } from "./going-index-questions";
import { indexRestoreStatements } from "./index-restore";
import {
  companionsHoldingBack,
  withKeptScopeFieldsIn,
} from "./kept-scope-fields";
import { refuseKeysRowsWouldBreak } from "./key-move-refusal";
import { kitRouteConstraintStatements } from "./kit-route-constraints";
import {
  desiredUniqueColumns,
  liveTableName,
  liveUniqueConstraintsToKeep,
  renamesOf,
  uniqueColumnsToKeep,
  withoutUniquesAlreadyEnforced,
} from "./live-uniques";
import { MANAGED_TABLE_PREFIXES_REGEX, isManagedTable } from "./managed-tables";
import {
  type ColumnMovedToCompanion,
  operationsToJudge,
  planCompanionMoves,
} from "./moved-to-companion";
import {
  keyIndexDropsHeldForUnique,
  uniqueCreatedBeforeKeyIndexDrop,
  withHeldKeyIndexDrops,
} from "./mysql-unique-before-key-index";
import { pushInActiveSchema } from "./pg-active-schema-push";
import {
  assertLiveCounts,
  assertPreCleanupAccepted,
  clearConsentedValues,
  withAddedColumnsLeftToTighten,
} from "./pre-cleanup/executor";
import { applyMakeOptionalToOperations } from "./pre-cleanup/snapshot-patch";
import { applyResolutionsToOperations } from "./pre-resolution/apply-resolutions";
import {
  executePreResolutionOps,
  type RanStatements,
} from "./pre-resolution/executor";
import {
  PromptCancelledError,
  TTYRequiredError,
} from "./prompt-dispatcher/errors";
import type {
  Classifier,
  DrizzleStatementExecutor,
  MigrationJournal,
  MigrationJournalScope,
  MigrationJournalSummary,
  Notifier,
  PreCleanupExecutor,
  PreCleanupField,
  PreRenameExecutor,
  PromptDispatchResult,
  PromptDispatcher,
  RenameCandidate,
  RenameDetector,
  StatementRecord,
} from "./pushschema-pipeline-interfaces";
import { withRecordedShapes } from "./recorded-shapes";
import { builtByFor } from "./registered-collections";
import { refuseNotNullOverNulls } from "./required-column-gate";
import type {
  ClassificationResult,
  ClassifierEvent,
  Resolution,
} from "./resolution/types";
import { withRetainedSizesColumn } from "./retained-core-columns";
import { assertSaveHoldKept, isSaveHoldLost } from "./save-hold-check";
import { assertSchemaLockHeld, schemaLockConfirmedUntil } from "./schema-lock";
import {
  refuseSeveralReferencesForOne,
  refuseSwitchesWithRename,
  refuseTargetSwitchesOverValues,
} from "./several-references-refusal";
import { splitStatements } from "./sql-statement-utils";
import {
  sqliteRebuiltTables,
  untrackedConstraintCounts,
  untrackedConstraintRefusal,
  withoutDropsLeftToRebuild,
} from "./sql-templates/sqlite-rebuild";
import { withCapturedStdout } from "./stdout-capture";
import type { DesiredSchema } from "./types";
import {
  refuseRenamedUiTypeChanges,
  refuseTypeChangesBeforeApply,
} from "./ui-type-changes";
import { uniqueColumnLookup } from "./unique-columns";
import { currentWithheldScopeFields } from "./withheld-scope-fields";

// F5 PR 4: produces a copy of `desired` where any field targeted by a
// make_optional resolution has its `required` flag flipped to false (or
// removed) so the next pushSchema call sees the column as still-nullable
// and emits no SET NOT NULL. Pure function; never mutates `desired`.
//
// Note: we patch the field's `required` attribute, not nullable. nullable
// is the schema-level property; required is the field-config attribute
// that drives buildDesiredTableFromFields' nullable mapping.
function applyMakeOptionalToDesired(
  desired: DesiredSchema,
  resolutions: Resolution[],
  events: ClassifierEvent[]
): DesiredSchema {
  const makeOptionalEventIds = new Set(
    resolutions.filter(r => r.kind === "make_optional").map(r => r.eventId)
  );
  if (makeOptionalEventIds.size === 0) return desired;

  // Map eventId -> { table, column } for kinds that own a column.
  const targets = new Map<string, { table: string; column: string }>();
  for (const event of events) {
    if (
      makeOptionalEventIds.has(event.id) &&
      (event.kind === "add_not_null_with_nulls" ||
        event.kind === "add_required_field_no_default")
    ) {
      targets.set(event.id, {
        table: event.tableName,
        column: event.columnName,
      });
    }
  }
  if (targets.size === 0) return desired;

  const patchCollection = <
    T extends {
      tableName: string;
      fields: DesiredSchema["collections"][string]["fields"];
    },
  >(
    coll: T
  ): T => {
    const matchingTargets = [...targets.values()].filter(
      t => t.table === coll.tableName
    );
    if (matchingTargets.length === 0) return coll;
    return {
      ...coll,
      fields: coll.fields.map(field => {
        const matched = matchingTargets.some(t => t.column === field.name);
        if (!matched) return field;
        // Spread + override `required` to false. Drizzle/runtime treats
        // required:false as nullable column.
        return { ...field, required: false };
      }),
    };
  };

  return {
    ...desired,
    collections: Object.fromEntries(
      Object.entries(desired.collections).map(([slug, c]) => [
        slug,
        patchCollection(c),
      ])
    ),
    singles: Object.fromEntries(
      Object.entries(desired.singles).map(([slug, s]) => [
        slug,
        patchCollection(s),
      ])
    ),
    components: Object.fromEntries(
      Object.entries(desired.components).map(([slug, c]) => [
        slug,
        patchCollection(c),
      ])
    ),
  };
}

export interface PipelineResult {
  success: boolean;
  statementsExecuted: number;
  renamesApplied: number;
  error?: { code: string; message: string; details?: unknown };
  partiallyApplied?: boolean;
  /**
   * On a failure, how many of the statements the apply ran stay applied: on MySQL and SQLite, which
   * hand their statements over one at a time, read from the record of finished statements
   * (`committedOf`), pre-cleanup's each as it runs; 0 for a failure before anything ran, on every
   * dialect. Otherwise absent on PostgreSQL, whose failure rolls back whole, so a reader keeps its
   * own rule there; and absent where a statement failed without the database refusing it (a lost
   * connection, a timeout), whose outcome is unknown (`refusedByDatabase`).
   */
  statementsKept?: number;
  /**
   * The main-table columns whose values this apply moved to a companion before dropping them
   * (`planJoiningMovesForApply`), by table, column and field. Absent when nothing moved.
   */
  movedToCompanion?: readonly (ColumnMovedToCompanion & {
    fieldName: string;
  })[];
  // F10 PR 6: per-change-kind diff counts. Set on success only;
  // absent on failure (the failure may have happened before the diff
  // was even computed). Mirrors the same shape persisted to the
  // journal's summary_* columns and emitted in the notification event.
  summary?: MigrationJournalSummary;
}

// Shape of drizzle-kit v1's pushSchema return value (mirrors the wrapper's
// PushSchemaResult in database/drizzle-kit-lazy.ts). v1 removed the pre-v1
// hasDataLoss/warnings fields; destructive statements arrive INSIDE
// sqlStatements with empty hints — the guard below scans the statements.
interface PushSchemaPassResult {
  sqlStatements: string[];
  hints: Array<{ hint: string; statement?: string }>;
}

interface DrizzleKitLike {
  // The tablesFilter scopes PG's introspection to only the desired tables
  // (travels as v1's named `entitiesConfig.tables`). Without scoping — and
  // without the system-table injection in buildDrizzleSchema — drizzle-kit
  // compares the full live DB against a partial desired schema, pairs
  // "dropped" tables with added ones, and its v1 rename resolver throws
  // `Internal error: resolver(...) was called without a HintsHandler`
  // (verified on rc.4; the pre-v1 behavior was an unanswerable TTY prompt).
  // SQLite/MySQL payload entrypoints accept NO tables filter — for those the
  // injection + post-emission `filterUnsafeStatements` are the only defenses.
  pushSchema: (
    schema: Record<string, unknown>,
    db: unknown,
    tablesFilter?: string[]
  ) => Promise<PushSchemaPassResult>;
}

interface DbTransactionRunner {
  <T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
}

// Marker error for drizzle-kit pushSchema failures (vs DDL exec failures).
class PushSchemaError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown
  ) {
    super(message);
    this.name = "PushSchemaError";
  }
}

// Marker error for DDL exec failures from the executor or pre-resolution.
class DdlExecutionError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown
  ) {
    super(message);
    this.name = "DdlExecutionError";
  }
}

// Orphan-DROP statement patterns the unsafe-statement filter scans for.
// Both forms accept an optional schema-qualifier and quote style; the
// captured group is the bare object name used for owner-table inference.
/**
 * The table whose rebuild an operation approves, if any: a change to one of
 * its columns on every dialect, and on SQLite a change to a check or a
 * foreign key, which SQLite can only apply by rebuilding the table.
 */
function rebuildApprovedBy(op: Operation, dialect: SupportedDialect): string[] {
  switch (op.type) {
    case "change_column_type":
    case "change_column_nullable":
    case "change_column_default":
      return [op.tableName.toLowerCase()];
    case "add_check":
    case "drop_check":
    case "add_foreign_key":
    case "drop_foreign_key":
    case "change_foreign_key_action":
      return dialect === "sqlite" ? [op.tableName.toLowerCase()] : [];
    default:
      return [];
  }
}

/**
 * The SQLite tables whose checks or foreign keys this apply changes. SQLite
 * changes either only by rebuilding the table, which the kit does from the
 * desired definition. Which operations those are is decided once, beside the
 * migration templates' own rebuild (`sqliteRebuiltTables`).
 */
function sqliteConstraintRebuilds(
  ops: readonly Operation[],
  dialect: SupportedDialect
): Set<string> {
  return dialect === "sqlite" ? sqliteRebuiltTables(ops) : new Set();
}

/**
 * The operations the pre-resolution phase runs, less the column drops SQLite
 * must leave to a table rebuild — the same rule the migration templates apply
 * (`withoutDropsLeftToRebuild`). When this apply changes a table's constraints
 * the kit rebuilds that table from the desired definition, which no longer has
 * the column, so the drop happens there, approved by `rebuildApprovedBy`.
 */
function withoutSqliteDropsLeftToRebuild(
  ops: Operation[],
  dialect: SupportedDialect
): Operation[] {
  const rebuilt = sqliteConstraintRebuilds(ops, dialect);
  return rebuilt.size === 0 ? ops : withoutDropsLeftToRebuild(ops, rebuilt);
}

/**
 * What a whole SQLite try leaves applied, with `finishedEarlier` from the tries before it: none of
 * its own statements, which its transaction took back, unless it committed and only the restore of
 * the foreign-key setting after it failed (`restoreFailedAfterCommit`). Then all `finishedThisTry`
 * of them stand, and the save keeps its files.
 */
function keptBySqliteTry(
  failure: unknown,
  finishedEarlier: number,
  finishedThisTry: number
): number {
  return restoreFailedAfterCommit(failure)
    ? finishedEarlier + finishedThisTry
    : finishedEarlier;
}

/**
 * Refuses a SQLite apply called inside a transaction this flow already has open on `adapter`: the
 * apply runs in the adapter's own transaction, which would join that one. Nothing to ask of another
 * dialect, or of a bare database handle with no adapter.
 */
function refuseSqliteApplyInTransaction(
  dialect: SupportedDialect,
  adapter: DrizzleAdapter | undefined
): void {
  if (dialect === "sqlite" && adapter !== undefined) {
    assertNoOpenTransaction(adapter, "A SQLite schema push");
  }
}

/** The apply's own failures, each with the code the apply reports it under. */
const APPLY_FAILURE_CODES: ReadonlyArray<
  readonly [new (...args: never[]) => Error, string]
> = [
  [PushSchemaError, "PUSHSCHEMA_FAILED"],
  [DdlExecutionError, "DDL_EXECUTION_FAILED"],
  // The prompt dispatcher's signals: "no TTY available" and "the user said no" apart, so callers
  // (the HMR loop, the UI handler) can tell each its own way rather than as an internal error.
  [TTYRequiredError, "CONFIRMATION_REQUIRED_NO_TTY"],
  [PromptCancelledError, "CONFIRMATION_DECLINED"],
];

/**
 * The code of the apply's own failure in `err`'s cause chain, `err` itself first: the first of
 * `APPLY_FAILURE_CODES` found, or undefined. Read through the chain because a SQLite apply runs in
 * the adapter's transaction, which wraps what its work threw (unless branded as the
 * application's) in an error of its own. Bounded, so a chain that loops back ends the search.
 */
function applyFailureCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 10 && current !== undefined; depth++) {
    const found = APPLY_FAILURE_CODES.find(([kind]) => current instanceof kind);
    if (found !== undefined) return found[1];
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

/**
 * A pre-cleanup refusal or failure, as the apply reports it. An abort is not a
 * DDL failure: it keeps its own type so the outer mapper classifies it as
 * CONFIRMATION_DECLINED.
 */
function preCleanupFailure(err: unknown): Error {
  if (err instanceof PromptCancelledError) return err;
  // A refusal is not a failed statement: pre-cleanup's checks refuse before it runs any, and the
  // refusal carries the column and the reason, which a DDL wrapper would replace with its message.
  if (NextlyError.isValidation(err)) return err;
  return new DdlExecutionError(
    err instanceof Error ? err.message : String(err),
    err
  );
}

// Gated debug log for which route (`useFastPath`) the apply took. Operators
// set DEBUG_SCHEMA=1 to enable both this and drizzle-kit's chatter inside
// withCapturedStdout. The non-additive enumeration on the fallback path
// makes "why didn't the fast path trigger?" trivially answerable in support.
function logApplyRoute(useFastPath: boolean, ops: Operation[]): void {
  if (process.env.DEBUG_SCHEMA !== "1") return;
  if (useFastPath) {
    consoleLogger.debug(
      `[nextly] schema apply: fast-path DDL emitter (${ops.length} op(s))`
    );
    return;
  }
  const nonAdditive = ops
    .filter(o => o.type !== "add_column" && o.type !== "add_table")
    .map(o => o.type);
  consoleLogger.debug(
    `[nextly] schema apply: drizzle-kit fallback (${ops.length} op(s); ` +
      `non-additive: ${nonAdditive.length === 0 ? "<none>" : nonAdditive.join(",")})`
  );
}

export interface PushSchemaPipelineDeps {
  executor: DrizzleStatementExecutor;
  renameDetector: RenameDetector;
  classifier: Classifier;
  promptDispatcher: PromptDispatcher;
  // F4 Option E: this is now superseded by executePreResolutionOps which
  // runs SQL for confirmed renames + drops in one pass. We keep the
  // PreRenameExecutor dep on the surface for backward compat with F3-era
  // callers that wire a noop, but the rewired pipeline does NOT call
  // preRenameExecutor.execute() - the pre-resolution executor handles
  // everything. PR 4/5 callers will remove this dep.
  preRenameExecutor: PreRenameExecutor;
  // F5 PR 4: runs UPDATE/DELETE pre-cleanup or patches the desired snapshot
  // for make_optional. Slots between PreResolutionExecutor and pushSchema.
  preCleanupExecutor: PreCleanupExecutor;
  migrationJournal: MigrationJournal;
  // F10 PR 3: notification dispatcher fan-out. Pipeline calls
  // `notifier.notify(event)` after recordEnd in both success + failure
  // paths. Defaults to `noopNotifier` in tests; production wires
  // `createNotifier({channels: [TerminalChannel, NDJSONChannel]})`.
  notifier: Notifier;
  /**
   * The adapter the apply's `db` belongs to. On SQLite an apply that changes a table runs in the
   * adapter's own transaction (`sqliteSchemaTransaction`), queued behind every other flow's on the
   * one connection rather than begun beside them, so another flow's transaction waits its turn
   * instead of failing as begun inside this one. Stated by every caller: `undefined` only for a
   * bare database handle with no adapter and no other flow on it (a test, a standalone tool), whose
   * apply runs its transaction on the handle itself (`withinSqliteTransaction`).
   */
  adapter: DrizzleAdapter | undefined;
}

// @internal
export interface PushSchemaPipelineTestHooks {
  _kitOverride?: DrizzleKitLike;
  _buildDrizzleSchemaOverride?: (
    desired: DesiredSchema,
    dialect: SupportedDialect
  ) => Record<string, unknown>;
  _txOverride?: DbTransactionRunner;
  // F4 Option E: test hook for the introspectLiveSnapshot call. Lets
  // unit tests stub the previous-state snapshot without a real DB.
  _introspectSnapshotOverride?: (
    db: unknown,
    dialect: SupportedDialect,
    tableNames: string[]
  ) => Promise<NextlySchemaSnapshot>;
  _executePreResolutionOverride?: (
    txOrDb: unknown,
    ops: Operation[],
    dialect: SupportedDialect,
    leadingStatements?: readonly string[],
    record?: RanStatements
  ) => Promise<number>;
  // Test seam: inject a pre-built resolvedOps array to bypass the diff +
  // resolution pipeline. Lets unit tests exercise the scope-reduction and
  // routing logic with hand-crafted op types (e.g. rename_table) that the
  // normal diff path cannot produce today.
  _resolvedOpsOverride?: Operation[];
}

/**
 * How an apply waits for a table another database session is using: in bounded tries, then a stop
 * with `NEXTLY_TABLE_BUSY` (`busy-table/tries`).
 */
export interface PipelineBusyTable {
  /** One try's bound and the total (`busyTableBounds`). */
  readonly bounds: BusyTableBounds;
  /** Prints the one line each try after the first gives. */
  readonly notify: (line: string) => void;
  /** The change as the report names it: the entity a save changes, or the sync. */
  readonly change: string;
}

/** One try's bound on the transaction it runs in, and what the try is told as it goes. */
interface TransactionTryBound {
  readonly tryMs: number;
  /** Told the transaction's session id once it is read, so the try's watch can follow it. */
  readonly onSession: (session: string) => void;
  /** Awaited once the apply's work has run, before the commit: the watch stops here. */
  readonly settle: () => Promise<void>;
}

/** What one plan-and-apply of the pipeline leaves for the result and the journal. */
export interface PlannedApply {
  readonly statementsExecuted: number;
  readonly resolvedOps: Operation[];
  readonly renamesApplied: number;
  readonly moved: NonNullable<PipelineResult["movedToCompanion"]>;
}

// F10 PR 2: derive the per-change-kind counts from the pipeline's
// post-resolution operation list. The counts mirror what the admin
// NotificationCenter renders ("1 added, 1 renamed"), so we count the
// FINAL ops (after `applyResolutionsToOperations` has folded confirmed
// (drop_column, add_column) pairs into rename_column ops) — otherwise
// renames would double-count as one removed + one added.
//
// Op-kind mapping:
//   add_table, add_column                    -> added
//   drop_table, drop_column                  -> removed
//   rename_table, rename_column              -> renamed
//   change_column_*                          -> changed
//
// Pure helper. Test seam: exported.
export function computeJournalSummaryFromOperations(
  operations: ReadonlyArray<Operation>
): MigrationJournalSummary {
  let added = 0;
  let removed = 0;
  let renamed = 0;
  let changed = 0;
  for (const op of operations) {
    switch (op.type) {
      case "add_table":
      case "add_column":
        added++;
        break;
      case "drop_table":
      case "drop_column":
      case "drop_index":
        removed++;
        break;
      case "add_index":
        added++;
        break;
      case "add_check":
      case "add_foreign_key":
        added++;
        break;
      case "drop_check":
      case "drop_foreign_key":
        removed++;
        break;
      case "rename_table":
      case "rename_column":
        renamed++;
        break;
      case "change_column_type":
      case "change_column_nullable":
      case "change_column_default":
      case "change_column_collation":
      case "change_foreign_key_action":
        changed++;
        break;
      default: {
        // Exhaustive switch — TS infers `op` as `never` here. New op
        // kinds added to the union must update this map.
        const exhaustive: never = op;
        void exhaustive;
        break;
      }
    }
  }
  return { added, removed, renamed, changed };
}

// F10 PR 2: derive the journal scope from the apply source + the
// optional UI-target slug (forwarded by the admin Save dispatcher).
// HMR/code-first applies re-run the full managed-tables snapshot, so
// they're tagged as global. UI-first saves are scoped to the one
// collection slug being edited.
//
// Pure helper. Test seam: exported.
export function computeJournalScope(
  source: "ui" | "code",
  uiTargetSlug: string | undefined,
  // Defaulted to `collection` so the many existing UI callers that target one keep their scope
  // without restating it. A single or field group must say so: recording either as a collection
  // hid its migrations from every scope-filtered audit query.
  uiTargetKind: "collection" | "single" | "component" = "collection"
): MigrationJournalScope {
  if (source === "ui" && uiTargetSlug) {
    return { kind: uiTargetKind, slug: uiTargetSlug };
  }
  return { kind: "global" };
}

// Table names owned by code-first config or a plugin (locked in the registry).
//
// Pure helper. Test seam: exported.
export function lockedTableNames(desired: DesiredSchema): Set<string> {
  const names = new Set<string>();
  for (const entity of [
    ...Object.values(desired.collections),
    ...Object.values(desired.singles),
    ...Object.values(desired.components),
  ]) {
    if (entity.locked && entity.tableName) names.add(entity.tableName);
  }
  return names;
}

// The table an operation targets, or null when it targets none. A rename is
// judged by its source name — that is the table that already exists and whose
// ownership therefore decides whether the rename is allowed.
//
// Pure helper. Test seam: exported.
export function operationTargetTable(op: Operation): string | null {
  switch (op.type) {
    case "add_table":
      return op.table.name;
    case "drop_table":
      return op.tableName;
    case "rename_table":
      return op.fromName;
    case "add_column":
    case "drop_column":
    case "rename_column":
    case "change_column_type":
    case "change_column_nullable":
    case "change_column_default":
    case "change_column_collation":
    case "change_foreign_key_action":
    case "add_index":
    case "drop_index":
      return op.tableName;
    case "add_check":
    case "add_foreign_key":
    case "drop_check":
    case "drop_foreign_key":
      return op.tableName;
    default: {
      // Exhaustiveness check: a new Operation kind must be classified here.
      const _exhaustive: never = op;
      void _exhaustive;
      return null;
    }
  }
}

// A Schema Builder (UI) save must only change the entity being edited. Any
// operation targeting a table owned by code-first config or a plugin is
// dropped: those tables belong to `nextly.config.ts` and its migrations, and
// reconciling their drift is db:sync's job. Without this, saving one UI
// collection could silently ALTER (or drop) an unrelated code-first table that
// merely disagreed with the live database.
//
// Pure helper. Test seam: exported.
export function excludeLockedTableOps(
  ops: Operation[],
  desired: DesiredSchema
): { kept: Operation[]; skipped: Operation[] } {
  const locked = lockedTableNames(desired);
  if (locked.size === 0) return { kept: ops, skipped: [] };

  const kept: Operation[] = [];
  const skipped: Operation[] = [];
  for (const op of ops) {
    const table = operationTargetTable(op);
    if (table !== null && locked.has(table)) skipped.push(op);
    else kept.push(op);
  }
  return { kept, skipped };
}

export function logSkippedLockedOps(skipped: Operation[]): void {
  if (skipped.length === 0 || process.env.DEBUG_SCHEMA !== "1") return;
  const tables = [
    ...new Set(skipped.map(op => operationTargetTable(op) ?? "<unknown>")),
  ];
  consoleLogger.debug(
    `[nextly] schema apply: skipped ${skipped.length} op(s) on code-first ` +
      `table(s) not owned by this UI save: ${tables.join(", ")}`
  );
}

function logSkippedLockedStatements(skipped: string[]): void {
  if (skipped.length === 0 || process.env.DEBUG_SCHEMA !== "1") return;
  consoleLogger.debug(
    `[nextly] schema apply: dropped ${skipped.length} emitted statement(s) ` +
      `targeting code-first table(s) not owned by this UI save: ` +
      skipped.join("; ")
  );
}

// F10 PR 3: bridge the two near-identical scope shapes (the journal-
// interface scope persisted into the DB column vs the notifications-
// module scope passed to channels). Keeping them as distinct types
// at the boundary lets each concern evolve independently — e.g. a
// future "tenant" field on the notification scope shouldn't bleed
// into the journal column union.
function toNotificationScope(scope: MigrationJournalScope): MigrationScope {
  if (scope.kind === "fresh-push") return { kind: "fresh-push" };
  if (scope.kind === "global") {
    return scope.slug
      ? { kind: "global", slug: scope.slug }
      : { kind: "global" };
  }
  // collection | single | component — the scope type requires a slug on each of them, so there is
  // no slugless case left to fall back for. The fallback this replaces silently retargeted such a
  // scope to the whole schema, which is the one outcome an entity-scoped apply must not produce.
  return { kind: scope.kind, slug: scope.slug };
}

/**
 * The plugins the running configuration lists, as one push reads them (`getActiveConfiguredPlugins`):
 * as published, for the check of what the push removes, which reads no plugin as gone where no
 * configuration is published yet; as a list, empty in that case, for what the push keeps of each
 * plugin's elements (`kept-elements.ts`), which keeps a plugin's elements when it is not listed;
 * and as the cache key's part.
 */
function pushConfiguredPlugins(): {
  configured: ReadonlySet<string> | undefined;
  listed: ReadonlySet<string>;
  cacheKey: string[] | null;
} {
  const configured = getActiveConfiguredPlugins();
  return {
    configured,
    listed: configured ?? new Set<string>(),
    cacheKey: configured === undefined ? null : [...configured].sort(),
  };
}

export class PushSchemaPipeline {
  constructor(
    private deps: PushSchemaPipelineDeps,
    private testHooks: PushSchemaPipelineTestHooks = {}
  ) {}

  async apply(args: {
    desired: DesiredSchema;
    db: unknown;
    dialect: SupportedDialect;
    source: "ui" | "code";
    promptChannel: "browser" | "terminal";
    // MySQL-only: drizzle-kit's MySQL pushSchema requires the database
    // name. PG and SQLite ignore it.
    databaseName?: string;
    // F10 PR 2: forwarded by the admin Save dispatcher when source is
    // "ui" so the journal can record `scope: { kind: "collection",
    // slug: <user's collection> }`. HMR/code-first applies omit it
    // and get tagged as global.
    uiTargetSlug?: string;
    /** Which entity kind `uiTargetSlug` names, so the journal row records it accurately. */
    uiTargetKind?: "collection" | "single" | "component";
    /**
     * The default language of a translated entity, whose companion rows take the value of a field
     * this apply makes translated. Absent, no value is moved, and such a field's drop is asked
     * about as any other.
     */
    defaultLocale?: string;
    /**
     * The values the caller's own steps beside this apply drop outside the tables it diffs (a
     * translated field's column in the entity's translations table), as the names of the fields no
     * answer confirms. Asked at the prompt stage, after every refusal of the plan and before
     * anything runs: a name refuses the apply as its own unanswered question does
     * (`PromptCancelledError`), with nothing dropped. Absent, the apply asks only of the tables it
     * diffs.
     */
    unconfirmedDropsBeside?: () => Promise<readonly string[]>;
    /**
     * How the apply waits for a table another database session is using (`PipelineBusyTable`).
     * Absent, the bounds come from the environment (`NEXTLY_LOCK_TIMEOUT`,
     * `NEXTLY_LOCK_TIMEOUT_TOTAL`, else the defaults) and each notice goes to the logger, so every
     * caller of the pipeline waits in bounded tries without passing anything.
     */
    busyTable?: PipelineBusyTable;
    /**
     * The step that tries a refused type change again, which a code-first apply's refusals end
     * with: `db:sync` says "run db:sync again". Absent, the development push's step.
     */
    nextStep?: string;
  }): Promise<PipelineResult> {
    const { db, dialect, source, promptChannel, databaseName } = args;
    const nextStep = nextStepOf(args);
    // Merged HERE rather than at each call site. `apply` has many callers —
    // HMR, the collection/single/component dispatchers, the dev server, the
    // DI registration — and adding extensions at each would miss some: a UI
    // save of a Builder table would then plan a `drop_index` for a plugin's
    // index on that table, because the desired state it built knew nothing
    // about it.
    const extensions = getActiveExtensionSchema(dialect);
    // Every plugin the configuration lists, published with the schema: which owners still have
    // their parts, read once for the whole push (`kept-elements.ts`, `removed-elements.ts`).
    const plugins = pushConfiguredPlugins();
    const configuredPlugins = plugins.configured;
    const scope = computeJournalScope(
      source,
      args.uiTargetSlug,
      args.uiTargetKind
    );
    // F10 PR 3: track wall-clock for the notification event. The
    // journal already computes its own duration; we duplicate here so
    // the notification event surfaces duration even when the journal
    // write best-effort-fails. Cheap (one Date.now()).
    const startMs = Date.now();

    // Phase 5 (2026-05-01) — dequal short-circuit.
    //
    // If the desired-schema snapshot is byte-for-byte equal to the last
    // successfully-applied one, skip the entire pipeline. Avoids the
    // work + TTY exposure of re-introspecting + re-diffing when nothing
    // changed. Particularly valuable on Next.js HMR where any
    // server-side file save triggers `serverComponentChanges` (not just
    // nextly.config.ts), which previously made the pipeline run on
    // every route-handler save.
    //
    // Cache key: the entire `desired` object. dequal walks deeply, so
    // any nested change (a new field, a renamed table, a tweaked
    // required flag) bypasses the short-circuit. Cosmetic-only
    // properties (admin-display labels, hooks, etc.) WOULD also bypass
    // — accepted false-positive cost vs. risking a missed real change.
    //
    // Skipping recordStart means no-op cycles don't pollute the
    // migration journal. The successful PipelineResult below mimics
    // the full-success shape with statementsExecuted=0.
    //
    // Reference: Payload's pushDevSchema pattern in
    // packages/drizzle/src/utilities/pushDevSchema.ts.
    // Keyed on the desired schema AND the compiled extension fingerprint.
    // Without the fingerprint, editing only a schema hook leaves `desired`
    // byte-identical and the push is skipped, so the hook's change never
    // reaches the database and nothing reports that it did not.
    // And on what plugins' scopes hold back from switched-off types: a type
    // switched on again, or its plugin removed, leaves `desired` as it was
    // while its kept column is no longer kept (`kept-scope-fields.ts`).
    // And on the plugins the configuration lists: a plugin put back in a version that declares no
    // schema leaves both of the above as they were, while what it added is no longer kept for it
    // (`kept-elements.ts`).
    const cacheKey = {
      desired: args.desired,
      extensions: extensions?.fingerprint ?? null,
      withheld: currentWithheldScopeFields(),
      configuredPlugins: plugins.cacheKey,
    };
    const cachedSnapshot = getCachedSnapshot();
    if (cachedSnapshot !== undefined && dequal(cacheKey, cachedSnapshot)) {
      consoleLogger.info(
        "[Nextly schema] No changes detected since last apply; skipping push (dequal cache hit)."
      );
      return {
        success: true,
        statementsExecuted: 0,
        renamesApplied: 0,
        // Zero-count summary — same shape as the full-success branch,
        // so the dispatcher's notification rendering doesn't have to
        // distinguish "no-op" from "real-success-with-no-ops".
        summary: {
          added: 0,
          removed: 0,
          renamed: 0,
          changed: 0,
        },
      };
    }

    // How this apply waits for a busy table, read before anything is recorded or changed: a bound
    // outside its range refuses the apply here, with nothing changed. Before it, a precondition: a
    // SQLite apply runs in the adapter's own transaction, so one called inside a transaction this
    // flow already has open, which the apply's would join, is refused before the journal or the
    // element owners are written.
    let busyTable: PipelineBusyTable | undefined;
    try {
      refuseSqliteApplyInTransaction(dialect, this.deps.adapter);
      busyTable = this.busyTableFor(args);
    } catch (err) {
      if (!(err instanceof NextlyError)) throw err;
      return {
        success: false,
        statementsExecuted: 0,
        renamesApplied: 0,
        // Refused before anything is recorded or run.
        statementsKept: 0,
        error: { code: err.code, message: err.message },
      };
    }

    // Phase 5: pass `batch: -1` for HMR/dev pushes so audit queries
    // can filter them out (`WHERE batch >= 0` shows production
    // migrations only). UI-driven pushes count as "intentional"
    // changes a user committed via the admin and don't need the
    // sentinel; they default to 0.
    const journalId = await this.deps.migrationJournal.recordStart({
      source,
      statementsPlanned: 0,
      scope,
      batch: source === "code" ? -1 : undefined,
    });

    // The type changes this apply judged by the conversion rule and goes on to make (safe, or
    // cleared under consent): a statement the database refuses over a value written after they
    // were judged is reported naming them, not as its own error (`lateValueFailure`).
    let converting: ConvertingColumn[] = [];
    // How many of the statements this apply ran stay applied, for a failure to report
    // (`PipelineResult.statementsKept`): read from the record of finished statements once they run
    // one at a time, and undefined while nothing records them. Undefined too, outcome unknown, where
    // the failure came while a statement ran and the database did not answer that it refused it (a
    // lost connection, a timeout): the statement may have run, and on MySQL a schema statement
    // committed, so a reader keeps its own rule (`refusedByDatabase`).
    let keptSoFar: (failure: unknown) => number | undefined = () => undefined;
    try {
      // Each question Phase B asks is asked once for the whole apply: a try that re-plans after one
      // that waited out its bound reads the answers given to the first.
      const promptDispatcher = askingOnce(this.deps.promptDispatcher);
      // The statements a try sent and saw finish, each with whether it is a schema statement,
      // recorded where the apply hands its statements to the executor and as the pre-resolution
      // phase reports them. On SQLite a try that changes the table runs in one transaction, which
      // a try that ended waiting, or an apply that failed, rolled back whole (`sqliteTryWhole`),
      // and one with nothing to change ran each statement committing as it ran; on MySQL a schema
      // statement commits what ran before it, and itself, while a row change after the last one
      // rolls back with the try's transaction (`committedOf`). MySQL's and SQLite's are handed over
      // one at a time, SQLite's split as its executor splits them, since a batch that waits or
      // fails part-way would not say how many before it did: a busy table's stop names what
      // stayed, and so does a failed apply (`statementsKept`). Each executor runs a batch one
      // statement at a time anyway. On PostgreSQL a batch is handed over whole, as always, its
      // transaction rolling back whole.
      let finishedThisTry: boolean[] = [];
      // Whether the statement the try is about to send, or is waiting in, is a schema statement:
      // on MySQL one that waits has already committed everything before it.
      let nextIsSchema = false;
      // Whether a statement has started and not finished: one that fails then may have run, on
      // MySQL a schema statement committed, unless the database answered that it refused it.
      let inFlight = false;
      let finishedEarlier = 0;
      // Whether this SQLite try opened its one transaction: one that then ended waiting, or
      // failed, left nothing of this try applied, as PostgreSQL's try does.
      let sqliteTryWhole = false;
      const oneByOne = dialect !== "postgresql";
      // What runs its statements itself (pre-cleanup, a consented clearing) tells the record the
      // same way, as each starts and once it has run (`StatementRecord`).
      const ranHere: StatementRecord = {
        starting: schema => {
          nextIsSchema = schema;
          inFlight = true;
        },
        finished: schema => {
          finishedThisTry.push(schema);
          nextIsSchema = false;
          inFlight = false;
        },
      };
      // On MySQL and SQLite with every statement handed over one at a time, the record says what
      // stays: the tries that ended waiting, and what this try finished that has committed, none
      // of it where this try ran in one SQLite transaction that rolled back.
      if (oneByOne) {
        keptSoFar = failure => {
          // A save stopped before a statement for its lost hold never sent it.
          const sent = inFlight && !isSaveHoldLost(failure);
          return sqliteTryWhole
            ? keptBySqliteTry(failure, finishedEarlier, finishedThisTry.length)
            : sent && !refusedByDatabase(failure)
              ? undefined
              : finishedEarlier +
                committedOf(finishedThisTry, dialect, sent && nextIsSchema);
        };
      }
      // What each MySQL or SQLite try planned, and what the tries that ended waiting planned in
      // all: a later try plans from the live database, where what an earlier one committed is no
      // longer a change, so the apply reports that from the earlier plans (`withEarlierTries`).
      let plannedThisTry: Pick<PlannedApply, "resolvedOps" | "moved"> = {
        resolvedOps: [],
        moved: [],
      };
      const plannedEarlier: Pick<PlannedApply, "resolvedOps" | "moved">[] = [];
      const executor: DrizzleStatementExecutor = {
        executeStatements: async (tx, statements) => {
          if (!oneByOne) {
            await this.deps.executor.executeStatements(tx, statements);
            for (const statement of statements) {
              finishedThisTry.push(isSchemaStatement(statement));
            }
            return;
          }
          for (const statement of statementsOneByOne(statements, dialect)) {
            // A save that lost its hold starts no further statement; a key put back after a stop
            // (`restoreLiftedKeys`) is not asked.
            await assertSaveHoldKept();
            nextIsSchema = isSchemaStatement(statement);
            inFlight = true;
            await this.deps.executor.executeStatements(tx, [statement]);
            inFlight = false;
            finishedThisTry.push(nextIsSchema);
            // What runs next is not known here; a wait outside these statements is judged by
            // the last schema statement that ran.
            nextIsSchema = false;
          }
        },
      };
      // The table a try waits for, where the plan changes exactly one; null, "a table", otherwise.
      let waitedTable: string | null = null;
      // Watches and holder reads ask on the apply's own handle: the pool, another connection than
      // the transaction the try waits in.
      const reader = statementReader(db, dialect);

      /**
       * Plans the apply from the live database (Phases A and B) and runs it (Phases C, D′ and D).
       * `tryBound` bounds the transaction of a MySQL try; `laterTry` says an earlier try of this
       * apply ended waiting, so the live database is read afresh rather than from a cached read
       * that predates what that try committed.
       */
      const planAndApply = async (
        tryBound: TransactionTryBound | undefined,
        laterTry: boolean
      ): Promise<PlannedApply> => {
        finishedThisTry = [];
        nextIsSchema = false;
        sqliteTryWhole = false;
        inFlight = false;
        // Resolved once per plan, before anything reads it. A desired schema is consumed by TWO
        // builders — the snapshot the diff compares and the Drizzle tables drizzle-kit turns into
        // DDL — and resolving inside either leaves the other on the raw fields, so a table would
        // converge and then report a type change against itself on every following diff.
        let desired = args.desired;
        // The entities' tables and the extension's: the set the desired
        // snapshot below is built over, shared with the schema preview.
        const managedTableNames = desiredSchemaTableNames(desired, extensions);

        // Phase A: our diff. Reuse the cached live snapshot when the outer
        // caller (reload-config.ts) already introspected the exact same
        // managed-table set within this apply boundary. We do NOT self-fill
        // the cache on a miss: the Builder UI apply path never calls
        // clearLiveSnapshots(), so a self-fill here would cause subsequent
        // Builder applies to serve stale snapshots. The cache exists only
        // to dedupe the reload-config → pipeline.apply call chain.
        let liveSnapshot: NextlySchemaSnapshot;
        if (this.testHooks._introspectSnapshotOverride) {
          liveSnapshot = await this.testHooks._introspectSnapshotOverride(
            db,
            dialect,
            managedTableNames
          );
        } else {
          const cached = laterTry
            ? undefined
            : getLiveSnapshot(managedTableNames);
          liveSnapshot =
            cached !== undefined
              ? (cached as NextlySchemaSnapshot)
              : await introspectLiveSnapshot(db, dialect, managedTableNames);
        }
        // A field a plugin's scope holds back from a type switched off keeps
        // its column while the database has it: added back here, before
        // anything reads the desired state, so neither the diff nor the tables
        // handed to drizzle-kit plans its drop (`kept-scope-fields.ts`).
        // A translated one keeps its column in the type's translations table,
        // read here for the types something is held back from only: turning
        // translation off then brings the column back to the main table.
        const companions = companionsHoldingBack(desired);
        const keptFrom =
          companions.length === 0
            ? liveSnapshot
            : {
                tables: [
                  ...liveSnapshot.tables,
                  ...(
                    await (
                      this.testHooks._introspectSnapshotOverride ??
                      introspectLiveSnapshot
                    )(db, dialect, companions)
                  ).tables,
                ],
              };
        desired = withKeptScopeFieldsIn(desired, keptFrom, dialect);

        // 🔴 Contained, and its failure means "declare NEITHER registry".
        //
        // The desired schema is what drizzle-kit creates from, so naming the
        // wrong registry creates an empty one — and on MySQL and SQLite the full
        // schema is always handed over, because scope reduction below is
        // PostgreSQL-only. Guessing is therefore the one thing this must not do.
        // Omitting it instead leaves drizzle-kit free to propose a DROP, which
        // `filterUnsafeStatements` blocks and reports; a wrong CREATE is additive
        // and nothing stops it.
        const fieldGroupRegistryTable = await resolveRegistryNameFromCatalog({
          dialect,
          getDrizzle: <T>() => db as T,
        }).catch(() => undefined);

        // The entities' tables with what hooks contributed to them, then the
        // extension's own tables: built by the one function the schema preview
        // also builds from, so the preview shows what this apply will do.
        const { snapshot: configuredSnapshot, fieldGroupTypeColumns } =
          buildDesiredSnapshot({ desired, dialect, liveSnapshot, extensions });

        // Who added each element to a table another owner declared, recorded
        // as `nextly migrate` records it, and the elements a plugin no longer
        // configured added: kept as the database has them, so neither the diff
        // nor drizzle-kit plans their drop (`kept-elements.ts`). A plugin
        // removed from the configuration keeps what it added to other owners'
        // tables, as it keeps its own tables.
        const elementOwners = await pushElementOwners({
          db,
          dialect,
          schema: extensions,
          configuredPlugins: plugins.listed,
          managedTables: managedTableNames,
          live: liveSnapshot,
          record: true,
        });
        const kept = elementOwners
          ? keptElements({
              rows: elementOwners.rows,
              declaring: elementOwners.declaring,
              live: liveSnapshot,
              desired: configuredSnapshot,
            })
          : [];
        if (kept.length > 0) {
          consoleLogger.info(`[Nextly schema] ${describeKept(kept)}.`);
        }
        const snapshotBeforeRenames = withKeptElements(
          configuredSnapshot,
          liveSnapshot,
          kept
        );

        // The live columns given the shape each relation's recorded field stored: a switch the
        // column's type does not show is planned from it (`withRecordedShapes`).
        //
        // A translated relation's switch, planned on its companion from the same rule, joins the
        // operations here, so the confirmation, the refusals and the apply read one set, as the
        // preview does (`relationSwitches`).
        const liveWithShapes = withRecordedShapes(liveSnapshot, desired);
        // Less the unique indexes a column already has, which SQLite's snapshot cannot show: an
        // inline constraint is backed by an index the snapshot leaves out
        // (`withoutUniquesAlreadyEnforced`).
        const diffed = await withoutUniquesAlreadyEnforced(
          diffSnapshots(liveWithShapes, snapshotBeforeRenames),
          { db, dialect, live: liveSnapshot }
        );
        const switches = await relationSwitches({
          db,
          dialect,
          desired,
          live: liveSnapshot,
          desiredSnapshot: snapshotBeforeRenames,
          planned: diffed,
        });
        // With the drop of each removed plugin's index that goes with a column the push drops, which
        // the diff plans only for a name of Nextly's form (`withGoingIndexDrops`): it is dropped
        // before its column, and the push's question names it.
        const allOperations = withGoingIndexDrops({
          operations: [...diffed, ...switches.ops],
          owners: elementOwners,
          live: liveSnapshot,
        });

        // A UI save owns only the entity being edited. An operation targeting a code-first or
        // plugin-owned table is dropped here, BEFORE anything reads the operation set, because those
        // tables belong to `nextly.config.ts` and reconciling their drift is db:sync's job.
        //
        // 🔴 Dropped before rename detection rather than after prompting, which is where this used to
        // happen. An operation on a locked table still reached the rename detector and the prompt gate
        // on the way, and an unresolved candidate fails closed — so unapplied drift on a table the
        // save was never going to touch could refuse the entire save, over an operation the very next
        // step discards. Code-first applies keep the full set: they ARE the authority for those tables.
        const { kept: operations, skipped: skippedLockedOps } =
          source === "ui"
            ? excludeLockedTableOps(allOperations, desired)
            : { kept: allOperations, skipped: [] as Operation[] };
        logSkippedLockedOps(skippedLockedOps);

        // What the plan would still change of a removed plugin's element is
        // refused here, before any prompt and before anything runs.
        if (elementOwners) {
          refuseChangesToKeptElements({
            operations,
            rows: elementOwners.rows,
            declaring: elementOwners.declaring,
            kept,
            live: liveSnapshot,
          });
        }
        // A field this apply makes translated still has its value on the main table, which the diff
        // drops: the value moves to the default language's companion row first. Planned here, from
        // the live tables, so every caller of the apply moves it the same way; only a column whose
        // move is planned leaves the drop unjudged, so one that cannot be moved stays a drop to ask
        // about. The moves run in Phase C, after every refusal and before the first drop.
        const moves = await planCompanionMoves(
          desired,
          operations,
          db,
          dialect,
          args.defaultLocale
        );

        // Phase B: rename detection + prompt + resolution application. A column moved to the
        // companion is dropped without being judged: its value is moved before the drop.
        const judged = operationsToJudge(operations, moves.moved);
        const candidates = this.deps.renameDetector.detect(judged, dialect);

        // F5 PR 5: count callbacks bound to the live DB. RealClassifier uses
        // them to populate add_not_null_with_nulls events with the actual
        // NULL row count + table size; noopClassifier ignores them. The
        // orchestrator owns DB access here so the classifier itself stays
        // pure (DI surface).
        const classificationResult = await this.deps.classifier.classify({
          operations: judged,
          countNulls: (table, column) =>
            countNullsHelper(db, dialect, table, column),
          countRows: table => countRowsHelper(db, dialect, table),
          countLongerThan: (table, column, length) =>
            countLongerThanHelper(db, dialect, table, column, length),
          // "Fill with one value" is not offered for a column the schema makes unique.
          isUnique: uniqueColumnLookup(snapshotBeforeRenames, desired),
          dialect,
          // `db:sync` and the development push judge each type change by the repair command's
          // rule, from the rows the live column holds. A Schema Builder save offers it as before.
          ...conversionRuleFor(source, nextStep, {
            db,
            dialect,
            live: liveSnapshot,
            expected: snapshotBeforeRenames,
            schema: desired,
          }),
        });

        // The questions this change asks: its rename candidates, and the classifier's events less
        // each drop a candidate covers (`pushQuestionSet`).
        // Each column drop, and each rename candidate whose "drop and add" drops a column, names
        // the removed plugin's index that goes with it (`namedGoingWith`).
        const { events: dispatchEvents, candidates: dispatchCandidates } =
          namedGoingWith(
            pushQuestionSet({
              candidates,
              events: classificationResult.events,
            }),
            judged,
            elementOwners,
            liveSnapshot
          );

        const needsPrompt = candidates.length > 0 || dispatchEvents.length > 0;
        const dispatchResult = needsPrompt
          ? await promptDispatcher.dispatch({
              candidates: dispatchCandidates,
              events: dispatchEvents,
              classification: classificationResult.level,
              channel: promptChannel,
            })
          : {
              confirmedRenames: [] as RenameCandidate[],
              resolutions: [],
              proceed: true,
            };

        // Honor abort: short-circuit before any DDL fires.
        if (!dispatchResult.proceed) {
          throw new PromptCancelledError();
        }

        // A safe conversion goes ahead without a question, said as it is made; a lossy one goes
        // ahead only where its clearing was consented to, which the dispatcher has answered.
        converting = convertingColumns(
          classificationResult,
          dispatchResult.clearing
        );
        reportSafeConversions(classificationResult);

        // F5 PR 4: patch desired.collections inline for make_optional
        // resolutions BEFORE building drizzleSchema, so pushSchema sees the
        // column as still-nullable and never emits SET NOT NULL. We patch
        // `desired` rather than the snapshot because drizzleSchema is built
        // from desired.collections; patching the snapshot only would have no
        // effect on the SQL pushSchema generates.
        const patchedDesired = applyMakeOptionalToDesired(
          desired,
          dispatchResult.resolutions,
          classificationResult.events
        );

        const renameResolvedOps =
          this.testHooks._resolvedOpsOverride ??
          applyResolutionsToOperations(
            operations,
            toRenameResolutions(dispatchResult.confirmedRenames, candidates)
          );
        // make_optional must reach the OPERATIONS too, not only `desired`: the
        // fast-path emitters (and the kit-path table pre-creation) generate
        // their SQL from these ops, so an unpatched add_column would still say
        // NOT NULL despite the admin's resolution — failing the apply on a
        // populated table or landing the column as required.
        //
        // A NEW required column answered with a value (or with deleting the rows
        // it leaves empty) is added, nullable, by pre-cleanup ahead of its fill,
        // so every later phase plans only its NOT NULL instead of adding it
        // again — read once here so routing, rebuild approval and the emitted
        // DDL all see the same operations.
        const allResolvedOps = withAddedColumnsLeftToTighten(
          applyMakeOptionalToOperations(
            renameResolvedOps,
            dispatchResult.resolutions,
            classificationResult.events
          ),
          dispatchResult.resolutions,
          classificationResult.events
        );

        // Already excluded above, before the operation set was read. Resolutions are keyed to the
        // candidates and events that set produced, so none of them can reintroduce a locked table.
        // A Schema Builder relationship this save renames keeps what its old column had: the keys
        // were planned before the renames were answered, so one its old column never had is taken
        // back from both the operations and the snapshot the rest of the apply builds from.
        const withoutKeylessKeys = withoutKeysOnKeylessRenames(
          allResolvedOps,
          snapshotBeforeRenames,
          liveSnapshot,
          new Set(
            Object.values(desired.collections)
              .filter(c => c.builderOwned === true)
              .map(c => c.tableName.toLowerCase())
          )
        );
        // A removed plugin's index planned to go with a column the answers renamed instead is
        // kept, on the column's new name (`keptThroughRenames`).
        const { operations: resolvedOps, desired: desiredSnapshot } =
          keptThroughRenames({
            ...withoutKeylessKeys,
            owners: elementOwners,
            live: liveSnapshot,
          });
        plannedThisTry = { resolvedOps, moved: moves.moved };

        // A column or table the push drops takes with it no element another owner built there (an
        // index, key or check on the column, anything on the table) and no key pointing at it.
        // Judged on the answered plan, so a table or column the answers renamed keeps what it
        // carries rather than reading as dropped; refused here, before anything runs
        // (`removed-elements.ts`).
        // An index of a plugin no longer in the configuration that stands only on a removed column
        // goes with it, and is named (`nameIndexesGoingWith`).
        nameIndexesGoingWith(
          await refuseRemovingOthersElements({
            deletions: deletionsOfOperations(resolvedOps),
            exactNames: true,
            dialect,
            entity: "The schema change",
            sources: removedElementsSourcesOn({
              db,
              dialect,
              extensions,
              configuredPlugins,
              rows: elementOwners?.rows,
            }),
            // A push has the fields' columns, not their definitions: each column names its field.
            fieldOf: (_table, column) => column,
          })
        );

        // A column made NOT NULL over rows no answer fills is refused here, before anything runs:
        // every column the answered plan makes NOT NULL, not only those the classifier raised.
        await refuseNotNullOverNulls(
          args,
          classificationResult,
          dispatchResult,
          resolvedOps
        );
        // A Schema Builder field renamed and retyped in one save: its old column's values reach the
        // new type through the rename the answers confirmed, judged here, before anything runs.
        await refuseRenamedUiTypeChanges(
          source,
          args.desired,
          dispatchResult.confirmedRenames,
          db,
          dialect
        );
        // A relationship switched to or from naming several target collections, while a row holds a
        // value no conversion can carry across; then one switched from many related entries to one,
        // while a row holds several.
        // A translated relation's companion is among these (`relationSwitches`), its rows counted
        // with the main tables'.
        // A relation renamed and switched at once: the rename carries its values to the new name as
        // they are, which the switch's conversion, planned for one name, never reaches.
        refuseSwitchesWithRename({
          desired: args.desired,
          operations: resolvedOps,
          previous: liveWithShapes,
          next: snapshotBeforeRenames,
        });
        await refuseTargetSwitchesOverValues({
          db: args.db,
          dialect: args.dialect,
          desired: args.desired,
          live: { tables: [...liveSnapshot.tables, ...switches.tables] },
          operations: resolvedOps,
        });
        await refuseSeveralReferencesForOne({
          db: args.db,
          dialect: args.dialect,
          desired: args.desired,
          live: { tables: [...liveSnapshot.tables, ...switches.tables] },
          operations: resolvedOps,
        });
        // A key added over a column that already holds values (a relationship pointed at another
        // collection, or one an earlier apply left without its key), while a row holds a value its
        // new target does not have: refused before anything runs, naming the field and its rows.
        await refuseKeysRowsWouldBreak({
          db: args.db,
          dialect: args.dialect,
          desired: args.desired,
          live: liveSnapshot,
          operations: resolvedOps,
        });
        // An enum's values narrowed while a row still holds one of them: the
        // database would refuse the check's re-add after its drop had run, so
        // the rows are counted and the narrowing named before anything does.
        await refuseEnumNarrowingsOverRows({
          db: args.db,
          dialect: args.dialect,
          desired: args.desired,
          operations: resolvedOps,
        });
        // What the caller's steps beside the apply would drop with no answer naming it, asked last
        // of the prompt stage, so the plan's own refusals come first.
        await refuseUnconfirmedDropsBeside(args.unconfirmedDropsBeside);

        // Phase C+D: execute pre-resolution ops, then pushSchema for the rest.
        //
        // What a drizzle-kit rebuild of a SQLite table would lose that the
        // desired snapshot does not describe: its UNIQUE constraints, which the
        // runtime tables then declare, and its triggers, which refuse the
        // rebuild in `runApply`. Read once, before anything writes, and only on
        // the route that rebuilds a table from its runtime definition.
        const renames = renamesOf(resolvedOps);
        const desiredUnique = desiredUniqueColumns(patchedDesired);
        // Every table drizzle-kit may rebuild here, the one set the destructive
        // scan below allows a rebuild for and the trigger refusal reads.
        const approvedRebuilds = approvedRebuildTables(resolvedOps, dialect);
        const rebuildLosses: RebuildLosses =
          dialect === "sqlite" &&
          !canEmitWithoutDrizzleKit(resolvedOps, dialect)
            ? await rebuildLossesOf(db, renames, [
                ...Object.values(patchedDesired.collections).map(
                  c => c.tableName
                ),
                ...Object.values(patchedDesired.singles).map(s => s.tableName),
                ...approvedRebuilds,
              ])
            : new Map();
        const drizzleSchema = this.testHooks._buildDrizzleSchemaOverride
          ? this.testHooks._buildDrizzleSchemaOverride(patchedDesired, dialect)
          : this.buildDrizzleSchema(
              patchedDesired,
              dialect,
              fieldGroupTypeColumns,
              fieldGroupRegistryTable,
              desiredSnapshot,
              tableName =>
                uniqueColumnsToKeep(
                  tableName,
                  rebuildLosses.get(tableName.toLowerCase())?.unique ?? [],
                  renames,
                  desiredUnique
                ),
              // Asked only where drizzle-kit may run and the runtime tables are
              // built here: the fast path emits from this apply's own operations
              // and never reads the media table. A catalogue read, which cannot
              // abort the PostgreSQL transaction it may be in.
              canEmitWithoutDrizzleKit(resolvedOps, dialect)
                ? false
                : await hasRetiredSizesColumn(db, dialect)
            );

        // Scope drizzleSchema down to the table(s) actually touched by
        // resolvedOps. Without this, a Builder save that touches one
        // collection still forces drizzle-kit to introspect every managed
        // table inside the pinned transaction (~14 pg_catalog queries per
        // table per call, which dominates wall-time on a high-RTT pooled
        // connection like Neon).
        //
        // Single-table assumption: we don't walk FK closure today because
        // Builder operations are effectively single-table — if a future
        // change ever crosses managed-table FKs the safety net below falls
        // back to the full schema and drizzle-kit will resolve as before.
        const affectedTableNames = new Set<string>();
        for (const op of resolvedOps) {
          switch (op.type) {
            case "add_table":
              affectedTableNames.add(op.table.name);
              break;
            case "rename_table":
              // After pre-resolution the live DB and desired snapshot both
              // carry the new name — scope by `toName`.
              affectedTableNames.add(op.toName);
              break;
            case "drop_table":
              // Already applied by pre-resolution; not in drizzleSchema.
              break;
            case "add_column":
            case "drop_column":
            case "rename_column":
            case "change_column_type":
            case "change_column_nullable":
            case "change_column_default":
            case "change_column_collation":
            case "change_foreign_key_action":
            case "add_index":
            case "drop_index":
            case "add_check":
            case "drop_check":
            case "add_foreign_key":
            case "drop_foreign_key":
              affectedTableNames.add(op.tableName);
              break;
            default: {
              // Exhaustiveness check: adding a new Operation kind without
              // handling it here is a compile-time error. The empty-schema
              // safety net below catches the runtime fallthrough case.
              const _exhaustive: never = op;
              void _exhaustive;
            }
          }
        }
        // What a busy-table report names as the table waited for: the one this plan changes, where
        // it changes one.
        waitedTable =
          affectedTableNames.size === 1 ? [...affectedTableNames][0] : null;

        // Scope-reduction is PostgreSQL-only. drizzle-kit honours
        // `tablesFilter` on PG so its catalog introspection is limited to
        // the affected tables, which is where the perf win comes from. On
        // SQLite/MySQL drizzle-kit ignores `tablesFilter` and walks the
        // full live DB; handing it a scoped schema makes it flag every
        // un-scoped system table (users, roles, accounts, sessions, ...)
        // as a drop and fire its rename-detection TUI, crashing non-TTY
        // boots. The long-term direction (see DrizzleKitLike comment) is
        // `generateMigration(prev, cur)` which would let us drop this
        // gating entirely.
        const scopedSchema: Record<string, unknown> = {};
        for (const [tableName, tableObj] of Object.entries(drizzleSchema)) {
          if (affectedTableNames.has(tableName)) {
            scopedSchema[tableName] = tableObj;
          }
        }
        const effectiveDrizzleSchema =
          dialect === "postgresql" && Object.keys(scopedSchema).length > 0
            ? scopedSchema
            : drizzleSchema;

        // Deferred until the route decision needs it: importing eagerly made
        // MySQL fail its databaseName precondition even for applies that never
        // reach drizzle-kit (empty or purely-additive op sets on an adapter
        // wired without a parseable DATABASE_URL).
        const getKit = async (): Promise<DrizzleKitLike> =>
          this.testHooks._kitOverride
            ? this.testHooks._kitOverride
            : this.importDrizzleKit(dialect, databaseName);

        const isSqlite = dialect === "sqlite";

        // The lifted foreign keys a failed MySQL apply has to add back (`kitRouteConstraintStatements`).
        let liftedKeysOwed: string[] = [];
        // The key indexes the pre-resolution pass leaves to the batch (`keyIndexDropsHeldForUnique`).
        let heldKeyIndexDrops: DropIndexOp[] = [];
        const runApply = async (tx: unknown): Promise<number> => {
          // Route: fast in-memory DDL emission for the common Builder op set
          // on PostgreSQL (skips drizzle-kit's ~10s catalog re-introspection),
          // or fall back to drizzle-kit's pushSchema for anything outside
          // that set. Decided here, from the resolved operations alone, because
          // the kit route's constraint drops run ahead of every other statement.
          const useFastPath = canEmitWithoutDrizzleKit(resolvedOps, dialect);
          logApplyRoute(useFastPath, resolvedOps);
          // The kit route's checks and foreign keys, which the kit never
          // applies on PostgreSQL and MySQL. The fast path plans none — its op
          // set excludes them, and a new table's own come from the emitter.
          const constraints = useFastPath
            ? { before: [], after: [], liftRestores: [] }
            : kitRouteConstraintStatements(
                resolvedOps,
                liveSnapshot.tables,
                dialect
              );
          // Resolved BEFORE anything below writes. The import carries MySQL's
          // `databaseName` precondition, and a refusal after the first DDL would
          // leave that DDL behind on a dialect that commits it as it runs. The
          // fast path never needs the kit, so a kit-free apply still never
          // evaluates the precondition at all.
          const kit = useFastPath ? undefined : await getKit();

          // A SQLite rebuild on the kit route is made from the runtime tables,
          // which declare only what the schema tracks. Refused here, before
          // anything writes, when a table it would rebuild holds a foreign key
          // or check the schema does not describe — the same question, asked
          // by the same expressions, that guards a migration's rebuild.
          if (kit !== undefined && dialect === "sqlite") {
            await refuseKitRebuildsLosingConstraints(
              sqliteSessionOf(tx),
              resolvedOps,
              desiredSnapshot.tables
            );
            refuseRebuildsDroppingTriggers(
              approvedRebuilds,
              rebuildLosses,
              desiredSnapshot.tables
            );
            // The runtime tables drizzle-kit rebuilds from are the
            // configuration's, which has no kept column, key or check, so a
            // rebuild of a table holding one would lose it.
            refuseRebuildsLosingKeptElements(approvedRebuilds, kept);
          }

          // Pre-cleanup's refusals, asked before the first statement below: on
          // MySQL every rename, drop and lifted foreign key commits as it runs,
          // so a resolution refused after them would leave them behind a failed
          // apply. Snapshot patching for make_optional was already applied above
          // by patching `desired` before drizzleSchema was built. Aggregate
          // fields across all collections so a provide_default value is
          // validated against its field's type.
          // FieldConfig.name is typed string|undefined (some field types like
          // row containers have no name); filter to only named fields, which
          // are the only ones the classifier could have emitted events for.
          // Aggregate symmetrically with applyMakeOptionalToDesired which
          // patches collections + singles + components — keeping the two in
          // sync so a future classifier-on-singles event has field metadata
          // to validate provide_default values against.
          // Each tagged with its entity's table, so a fill is judged by the field on the event's own
          // table.
          const aggregatedFields: PreCleanupField[] = [
            ...Object.values(desired.collections),
            ...Object.values(desired.singles),
            ...Object.values(desired.components),
          ].flatMap(c =>
            c.fields
              .filter(
                (f): f is typeof f & { name: string } =>
                  typeof f.name === "string"
              )
              .map(f => ({
                tableName: c.tableName,
                name: f.name,
                type: f.type,
              }))
          );
          try {
            assertPreCleanupAccepted({
              resolutions: dispatchResult.resolutions,
              events: classificationResult.events,
              clearing: dispatchResult.clearing,
              fields: aggregatedFields,
              desiredSnapshot,
              dialect,
            });
            // Judged again on the rows as they stand after the prompt, inside this transaction and
            // before Phase C: on MySQL its renames and drops commit as they run.
            await assertLiveCounts({
              tx,
              resolutions: dispatchResult.resolutions,
              events: classificationResult.events,
              operations: resolvedOps,
              dialect,
            });
          } catch (err) {
            throw preCleanupFailure(err);
          }

          // The owner rows this push planned (`pushElementOwners`), written once every refusal
          // above has passed, before the first statement: on the apply's own transaction where its
          // statements are transactional, so a refusal still to come (the executor's own) rolls
          // them back with it. MySQL commits each statement as it runs, so there they are written
          // once the executor's own refusals have passed too (`refusalsPassed`), or before the first
          // schema statement where it runs none, so a push refused before then records no row and
          // rows that cannot be written build nothing. Written after the statements, a failure there
          // would leave what they built unrecorded, which a later field change could then remove. A
          // statement that fails after the rows are written leaves a row for an element not yet
          // built, which claims nothing the database does not have.
          let ownersRecorded = false;
          const recordOwners = async (): Promise<void> => {
            if (ownersRecorded) return;
            ownersRecorded = true;
            await elementOwners?.write(tx);
          };
          if (dialect !== "mysql") await recordOwners();

          // Phase C: pre-resolution executor runs renames + drops, led by the
          // kit route's check and foreign-key drops: a constraint still in
          // place blocks dropping, or on MySQL retyping, a column it names. The
          // executor runs them after its own refusals, so a refused apply has
          // changed nothing.
          const preResExecutor =
            this.testHooks._executePreResolutionOverride ??
            executePreResolutionOps;
          // On MySQL, a key's plain index that a unique one replaces is dropped in the apply's batch,
          // after that unique index is created, rather than here ahead of every create
          // (`keyIndexDropsHeldForUnique`).
          heldKeyIndexDrops = keyIndexDropsHeldForUnique(
            resolvedOps,
            dialect,
            liveSnapshot.tables
          );
          // From here until the batch that adds them back, the keys lifted for a MySQL type change may
          // be dropped, and MySQL commits the drop as it runs.
          liftedKeysOwed = constraints.liftRestores;
          try {
            const leading = [...constraints.before, ...moves.statements];
            // Counted as each statement finishes, every statement the phase runs (an op may run
            // several, as a MySQL reference-list conversion does): on MySQL each commits as it
            // runs, so a try that ends waiting, or an apply that fails, part-way names exactly the
            // ones that stay applied (on SQLite, where the try ran in one transaction, none stays).
            let told = 0;
            // For an executor that tells nothing (a stand-in): the leading statements, then each
            // rename or drop, a schema statement.
            const schemaAt = (index: number): boolean =>
              index < leading.length
                ? isSchemaStatement(leading[index] ?? "")
                : true;
            const preResolved = await preResExecutor(
              tx,
              withoutSqliteDropsLeftToRebuild(
                resolvedOps.filter(
                  op => !heldKeyIndexDrops.some(held => held === op)
                ),
                dialect
              ),
              dialect,
              leading,
              {
                starting: statement => {
                  nextIsSchema = isSchemaStatement(statement);
                  inFlight = true;
                },
                finished: statement => {
                  finishedThisTry.push(isSchemaStatement(statement));
                  told += 1;
                  nextIsSchema = false;
                  inFlight = false;
                },
                ...(dialect === "mysql"
                  ? { refusalsPassed: recordOwners }
                  : {}),
              }
            );
            // An executor that tells nothing (a stand-in) is counted once it returns, as it reports
            // itself: each leading statement, and each rename or drop once.
            if (told === 0) {
              for (
                let index = 0;
                index < leading.length + preResolved;
                index += 1
              ) {
                finishedThisTry.push(schemaAt(index));
              }
            }
          } catch (err) {
            // A refusal is not a failed statement. The pre-resolution phase can decline to start —
            // when the stored values would not survive a conversion, for instance — and that answer
            // carries the column, the reason and what to do about it. Wrapping it as a DDL failure
            // replaces all of that with a generic message about a statement that never ran.
            if (NextlyError.isValidation(err)) throw err;
            throw new DdlExecutionError(
              err instanceof Error ? err.message : String(err),
              err
            );
          }

          // Phase D' (F5 PR 4): pre-cleanup executor runs UPDATE/DELETE for
          // provide_default + delete_nonconforming resolutions, every one of
          // them already accepted before the first statement above.
          try {
            await this.deps.preCleanupExecutor.execute({
              tx,
              desiredSnapshot,
              resolutions: dispatchResult.resolutions,
              events: classificationResult.events,
              operations: resolvedOps,
              fields: aggregatedFields,
              dialect,
              clearing: dispatchResult.clearing,
              // Each of its statements recorded as it runs, as the executor's are: a failure counts
              // only the ones that ran (`statementsKept`).
              statements: ranHere,
            });
          } catch (err) {
            // PromptCancelledError from abort is not a DDL failure — let it
            // propagate with its original type so the outer error mapper
            // classifies it as CONFIRMATION_DECLINED.
            throw preCleanupFailure(err);
          }

          // Phase D: pushSchema for purely-additive remainder.
          // After pre-resolution, the live DB has had its renames + drops
          // applied INSIDE this transaction. On PostgreSQL we pass `tx` (not
          // the outer `db`) so drizzle-kit's introspection runs within the
          // same transaction and SEES the uncommitted pre-resolution changes.
          // Without this, drizzle-kit's introspection would still see the
          // old DROP+ADD ambiguity and fire its TTY prompt.
          //
          // SQLite skips db.transaction() per F3 PR-4, so `tx === db` for
          // SQLite (it's the same handle).
          //
          // MySQL must receive the OUTER db: the v1 kit derives its raw
          // client from `db.$client`, which only exists on the top-level
          // drizzle instance — MySql2Transaction objects have no $client, so
          // passing `tx` crashes the shim. That is semantically safe because
          // MySQL DDL auto-commits: the pre-resolution statements are already
          // visible to any connection by the time Phase D introspects.
          //
          // Phase C (2026-05-01): pass desired-table names to PG drizzle-kit
          // as `tablesFilter` so its introspection is scoped to just our
          // managed tables. SQLite/MySQL discard this; their data-loss
          // safety relies entirely on `filterUnsafeStatements` below.
          //
          const desiredTableNames = Object.keys(effectiveDrizzleSchema);

          // Stations 1-7 (diff, rename detect, classifier, prompt,
          // pre-resolution) are upstream of the route and unaffected by it;
          // filterUnsafeStatements still runs on the result.

          let emittedStatements: string[];
          let pushResult: PushSchemaPassResult | undefined;
          // Statements this apply executed BEFORE drizzle-kit ran (kit-path
          // add_table pre-creation below) — counted into the journal's
          // executed total alongside the post-filter batch.
          let preCreatedStatements = 0;
          if (kit === undefined) {
            emittedStatements = emitDdl(resolvedOps, dialect);
          } else {
            // v1 kit crash guard (SQLite/MySQL only — PG scopes the kit's
            // introspection with a tables filter): drizzle-kit v1's differ
            // sees the WHOLE live DB on these dialects, so any live table
            // absent from the desired schema (UI-created entities during a
            // code-first apply, `_locales` companions, the i18n archive)
            // reads as "deleted". Paired against a "created" table from this
            // apply, its rename resolver throws `Internal error:
            // resolver(table) was called without a HintsHandler` before
            // emitting anything, failing the apply and leaving the new table
            // uncreated. Creating the planned tables OURSELVES first empties
            // the differ's created set — nothing to pair, no resolver call —
            // and the kit then handles only the column-level remainder (it
            // re-introspects and sees these tables live AND declared).
            //
            // On SQLite these CREATEs run in the apply's transaction on the
            // connection (`tx === db` here), so a kit pass that then fails takes
            // them back with it, as on PostgreSQL. The journal records the
            // failed apply without these statements in `statements_executed`,
            // which counts only a successful pass.
            if (dialect !== "postgresql") {
              // A SQLite table rebuilt for a constraint change keeps its dropped
              // columns for the kit to remove, so its added columns are created
              // here too: a table the kit sees both lose and gain a column sends
              // its rename resolver down the same crash as a lost-and-gained
              // table.
              const rebuiltForConstraints = sqliteConstraintRebuilds(
                resolvedOps,
                dialect
              );
              const preCreateOps = resolvedOps.filter(
                op =>
                  op.type === "add_table" ||
                  (op.type === "add_column" &&
                    rebuiltForConstraints.has(op.tableName.toLowerCase()))
              );
              if (preCreateOps.length > 0) {
                // This branch runs for tables the routing decision may have
                // REJECTED, so it cannot emit them verbatim: a MySQL UNIQUE
                // index over a TEXT/BLOB column is exactly what sent such an
                // apply here, and emitting it would reinstate the prefix
                // uniqueness that decision existed to avoid. The table body is
                // still pre-created (that is the crash guard); drizzle-kit adds
                // the stripped index from its own introspection.
                const createStatements = emitDdl(
                  preCreateOps.map(op =>
                    withoutUnemittableIndexes(op, dialect)
                  ),
                  dialect
                );
                // The first statement where Phase C ran none.
                if (dialect === "mysql") await recordOwners();
                try {
                  await executor.executeStatements(tx, createStatements);
                } catch (err) {
                  throw new DdlExecutionError(
                    err instanceof Error ? err.message : String(err),
                    err
                  );
                }
                preCreatedStatements = createStatements.length;
              }
            }
            try {
              // withCapturedStdout reroutes any chatter drizzle-kit writes to
              // process.stdout/stderr so it doesn't leak into the dev console.
              // The sink only forwards when DEBUG_SCHEMA=1 — see
              // stdout-capture.ts for the scope-caveat (sync-return path).
              //
              // v1 note: if the kit's differ manufactures a drop+add rename
              // ambiguity (partial schema, scope mismatch), its resolver throws
              // `Internal error: resolver(...) without a HintsHandler` — the
              // catch below converts that into a journaled PushSchemaError
              // instead of the pre-v1 unanswerable TTY prompt.
              pushResult = await withCapturedStdout(
                () =>
                  kit.pushSchema(
                    effectiveDrizzleSchema,
                    dialect === "mysql" ? db : tx,
                    desiredTableNames
                  ),
                process.env.DEBUG_SCHEMA === "1"
                  ? { debug: (msg: string) => consoleLogger.debug(msg) }
                  : undefined
              );
            } catch (err) {
              throw new PushSchemaError(
                err instanceof Error ? err.message : String(err),
                err
              );
            }
            // The kit reads every live index on a declared table as
            // undeclared (its runtime schemas carry none) and emits DROP
            // INDEX for it even on a no-op. An index the desired snapshot
            // TRACKS is only ever dropped by our own diff's drop_index op,
            // so the kit's drops of tracked indexes are stripped here —
            // otherwise a kit-path apply would shed the canonical indexes
            // of every managed table it did not rebuild.
            const stripped = stripKitDropsOfDeclaredIndexes(
              pushResult.sqlStatements,
              desiredSnapshot,
              liveIndexesStandingInForDeclared(
                desiredSnapshot.tables,
                liveSnapshot.tables
              )
            );
            // Likewise the declared checks and foreign keys, which the kit's
            // runtime tables do not carry on PostgreSQL and MySQL either.
            // And a key this apply drops itself once its replacement is added (`afterReplacement`):
            // the kit, reading it live and undeclared, would drop it ahead of that replacement.
            const keptConstraints = stripKitDropsOfDeclaredConstraints(
              stripped.kept,
              {
                tables: [
                  ...desiredSnapshot.tables,
                  ...resolvedOps.flatMap(op =>
                    op.type === "drop_foreign_key" &&
                    op.afterReplacement === true
                      ? [{ name: op.tableName, foreignKeys: [op.foreignKey] }]
                      : []
                  ),
                ],
              }
            );
            // And the live UNIQUE constraints no spec describes, which only
            // this apply's own drop_index removes (a Builder one-to-one's).
            const keptUniques = stripKitDropsOfLiveUniqueConstraints(
              keptConstraints.kept,
              liveUniqueConstraintsToKeep(
                liveSnapshot,
                resolvedOps,
                renames,
                desiredUnique
              )
            );
            // A SQLite rebuild this apply never asked for that only copies a
            // table onto itself (a column DEFAULT an earlier release did not
            // write, say) is left out rather than refusing the whole apply.
            // Every other unapproved rebuild stays for the destructive scan
            // below, which still refuses it.
            const copyOnly =
              dialect === "sqlite"
                ? withoutCopyOnlyRebuilds(
                    keptUniques.kept,
                    approvedRebuilds,
                    table => liveTableForCopyRule(liveSnapshot, table)
                  )
                : { kept: keptUniques.kept, skipped: [] };
            for (const table of copyOnly.skipped) {
              consoleLogger.warn(
                `[Nextly schema] Left out drizzle-kit's rebuild of "${table}": ` +
                  `it copies every column and row onto the same columns and this ` +
                  `apply changes nothing on that table, so the table stays as it is.`
              );
            }
            // The columns kept for a plugin no longer configured, which the
            // kit's runtime tables do not declare: its drop of one is left
            // out, and a SQLite rebuild of a table holding one (or a kept key
            // or check) is refused before it runs, since the rebuilt table
            // would come back without it.
            const keptColumns = stripKitDropsOfKeptColumns(
              copyOnly.kept,
              kept.filter(element => element.kind === "column")
            );
            if (dialect === "sqlite") {
              // Not a locked table's: a UI save discards every statement
              // on one below, its rebuild included, so that rebuild loses
              // nothing.
              refuseRebuildsLosingKeptElements(
                rebuiltTableNames(keptColumns.kept),
                kept,
                new Set(
                  (source === "ui" ? [...lockedTableNames(desired)] : []).map(
                    table => table.toLowerCase()
                  )
                )
              );
            }
            if (keptColumns.strippedCount > 0) {
              consoleLogger.debug(
                `[Nextly schema] Kept ${keptColumns.strippedCount} column(s) ` +
                  `drizzle-kit emitted a drop for (added by a plugin that is no ` +
                  `longer configured).`
              );
            }
            emittedStatements = keptColumns.kept;
            if (keptUniques.strippedCount > 0) {
              consoleLogger.debug(
                `[Nextly schema] Kept ${keptUniques.strippedCount} live unique ` +
                  `constraint(s) drizzle-kit emitted a drop for (only a ` +
                  `drop_index operation removes one).`
              );
            }
            if (stripped.strippedCount > 0) {
              // Once per apply, not per statement: enough to see the guard
              // acted without turning a routine emission into log noise.
              consoleLogger.debug(
                `[Nextly schema] Kept ${stripped.strippedCount} tracked index(es) ` +
                  `drizzle-kit emitted a DROP INDEX for (they are declared in the ` +
                  `desired schema; only a drop_index operation removes one).`
              );
            }
            if (keptConstraints.strippedCount > 0) {
              consoleLogger.debug(
                `[Nextly schema] Kept ${keptConstraints.strippedCount} declared ` +
                  `check or foreign-key element(s) drizzle-kit emitted a drop for ` +
                  `(only a drop_check or drop_foreign_key operation removes one).`
              );
            }
          }
          // Safety net, v1 semantics (observed on all three dialects,
          // 2026-07): drizzle-kit now INCLUDES destructive statements in
          // sqlStatements with EMPTY hints — the pre-v1 "omit + warn"
          // contract is gone (that omission caused three false-success
          // applies on a live site: rext-site-v2 / `dc_case_studies`,
          // May 2026). Every user-approved destructive op has already run
          // in the pre-resolution phase, so anything destructive emitted
          // here means the emitter disagrees with our differ — never
          // execute it; fail the apply so the journal records failure.
          //
          // Properties of this scan:
          //   - It runs on BOTH routes (fast path and kit path), so the
          //     guarantee never depends on FAST_PATH_OP_TYPES staying
          //     drop-free forever.
          //   - It scans the RAW kit output (`emittedStatements`) BEFORE
          //     filterUnsafeStatements, restricted to MANAGED tables (the
          //     desired schema). Scanning the post-filter remainder would make
          //     the guarantee depend on the filter having correctly stripped
          //     every orphan drop first; a filter bug that mis-classified a
          //     managed-table drop as an orphan would then hide it from the
          //     scan. Identifying orphans here by table membership instead —
          //     drops of tables outside the desired schema are the EXPECTED
          //     emission the filter handles separately — keeps the
          //     destructive-on-managed guard independent of the filter. `safe`
          //     is still what actually executes.
          //   - On a UI save, locked tables are removed from the managed set
          //     rather than the scan being moved after the lock filter. Keeping
          //     the scan on the raw output preserves the independence above; the
          //     narrowing is sound because a locked table's statements are
          //     dropped unconditionally and can never execute, so this apply is
          //     not the thing that would be destroying them.
          // Rebuild blocks are only trusted for tables where OUR diff
          // approved a rebuild-justifying change — a rebuild on any other
          // table is the kit encoding a column drop we never approved
          // (rc.4 emits exactly that shape; probe-verified).
          const allowedRebuildTables = approvedRebuilds;
          // Tables this apply is answerable for. On a UI save the locked ones are
          // excluded: their statements are dropped below and never execute, so
          // holding the apply to account for destructive DDL on them would let
          // pre-existing drift in a code-first table block saving an unrelated
          // builder-owned entity. Everything still executed stays in scope.
          const lockedForThisApply =
            source === "ui" ? lockedTableNames(desired) : new Set<string>();
          const managedTables = new Set(
            desiredTableNames
              .map(t => t.toLowerCase())
              .filter(t => !lockedForThisApply.has(t))
          );
          // Only drizzle-kit's output goes through the orphan filter. That
          // filter answers "did the kit propose dropping something we never
          // asked about?", and it identifies an index's owner from the
          // suffix-style names the kit produces (`<table>_<col>_idx`). Nextly's
          // own indexes are named `idx_<table>_<col>` / `uq_<table>_<col>`, for
          // which that inference finds no owner and the drop is blocked — so
          // running it over the fast path's statements would silently discard a
          // `drop_index` this pipeline's own diff planned and the apply would
          // report success with the index still in place. Fast-path SQL is
          // emitted from those approved operations, so there is no orphan to
          // find; the destructive scan and the lock filter below still apply to
          // both routes.
          // Plugin-migrated tables are never dropped by dev push, whatever the
          // desired set says: their removal is a decision for the plugin's
          // migrations or `nextly plugins uninstall`, not a reload's side
          // effect. The kit route enforces this inside
          // filterUnsafeStatements; the fast path bypasses that filter (its
          // statements come from approved operations), so it gets the same
          // refusal applied directly to its drops.
          //
          // Read through `tx`, the handle this apply runs on. On PostgreSQL and
          // MySQL that is the apply's own transaction, so the registry read
          // stays on its connection instead of taking a second one from the
          // pool while the transaction is open. On SQLite `tx` is the database
          // handle itself, whose one connection holds the apply's transaction.
          const pluginMigrated = await pluginMigratedTableSet(tx, dialect);
          const unlocked = useFastPath
            ? pluginMigrated
              ? emittedStatements.filter(
                  statement =>
                    !dropsPluginMigratedTable(
                      statement,
                      pluginMigrated,
                      dialect
                    )
                )
              : emittedStatements
            : filterUnsafeStatements(
                emittedStatements,
                desiredTableNames,
                pluginMigrated,
                dialect
              );
          // Op-level lock filtering covers what this pipeline decided to do, but
          // drizzle-kit re-derives drift from the full desired schema, so on the
          // kit path it can still emit DDL for a locked table. Scope reduction
          // only narrows that on PostgreSQL — SQLite and MySQL ignore
          // tablesFilter entirely — so the guarantee is enforced here, on the
          // statements themselves, where it holds for every dialect.
          const { kept: safe, skipped: skippedLockedStatements } =
            excludeLockedTableStatements(unlocked, lockedForThisApply);
          logSkippedLockedStatements(skippedLockedStatements);
          const unexpectedDestructive = findUnexpectedDestructiveStatements(
            emittedStatements,
            allowedRebuildTables,
            managedTables
          );
          if (unexpectedDestructive.length > 0) {
            throw new PushSchemaError(
              `schema emitter produced ${unexpectedDestructive.length} ` +
                `destructive statement(s) on the purely-additive ` +
                `remainder. The schema was NOT applied. Statements: ` +
                unexpectedDestructive.join("; ")
            );
          }

          if (pushResult) {
            // Secondary tripwire: hints were empty in every observed rc.4
            // scenario. If one ever appears here, the kit's semantics
            // changed underneath us — fail loudly rather than ignore an
            // uninterpreted signal.
            if (pushResult.hints.length > 0) {
              throw new PushSchemaError(
                `drizzle-kit returned ${pushResult.hints.length} hint(s) on ` +
                  `the purely-additive remainder — uninterpreted signal, ` +
                  `refusing to apply: ` +
                  pushResult.hints
                    .map(h => h.hint + (h.statement ? ` [${h.statement}]` : ""))
                    .join("; ")
              );
            }
          }

          // Appended to the same batch so they run after the table changes they
          // index. On PostgreSQL and SQLite that batch is transactional, so a
          // failing restore takes the rebuild it followed back with it.
          //
          // The ops are handed over ONLY on the kit route: the restore's
          // ops-replay exists because drizzle-kit never creates dynamic-table
          // indexes, but the fast path emits every add_index itself, so
          // replaying them would issue the same CREATE INDEX twice — fatal on
          // MySQL, which has no IF NOT EXISTS for indexes.
          const restore = indexRestoreStatements(
            desiredSnapshot,
            dialect,
            safe,
            useFastPath ? [] : resolvedOps
          );
          // The first schema statement where neither Phase C nor the creates above ran one.
          if (dialect === "mysql") await recordOwners();
          try {
            // On MySQL a unique index replacing a key's plain index is created before that index
            // is dropped: the kit's drop comes ahead of the restored create, and MySQL refuses to
            // drop the last index a foreign key can use (`uniqueCreatedBeforeKeyIndexDrop`).
            await executor.executeStatements(
              tx,
              uniqueCreatedBeforeKeyIndexDrop(
                withHeldKeyIndexDrops(
                  [...safe, ...restore, ...constraints.after],
                  heldKeyIndexDrops
                ),
                dialect,
                liveSnapshot.tables
              )
            );
            liftedKeysOwed = [];
          } catch (err) {
            throw new DdlExecutionError(
              err instanceof Error ? err.message : String(err),
              err
            );
          }

          // `safe.length` plus the kit-path pre-created statements, not the
          // executed length: this number is the journal's
          // `statements_executed`, read against `statements_planned` from the
          // diff. The restore statements were never planned, so counting them
          // would report a mismatch on every apply that had to put an index
          // back; the pre-created CREATEs WERE planned (add_table ops) and
          // executed, so they count.
          //
          // On PostgreSQL the commit is what lands the apply: refused, and the
          // transaction undone, as a statement is, so a run that lost the schema
          // lock while its last statement ran changes nothing. MySQL's DDL has
          // committed as it ran, so there a refusal here would report an apply
          // that already landed.
          // On SQLite a lossy type change's consented clearing waits for its rebuild to succeed
          // (`clearConsentedValues`): the values are only cleared in a column that was converted.
          if (dialect === "sqlite") {
            await clearConsentedValues({
              tx,
              dialect,
              events: classificationResult.events,
              clearing: dispatchResult.clearing,
              statements: ranHere,
            });
          }
          // Inside the apply's one transaction, before it commits: a run that can no longer show it
          // holds the schema lock commits nothing. On SQLite, where the lock's renewals wait behind
          // this transaction on the one connection, a confirmation gone stale is renewed here, on
          // that connection (`assertHeld`), so the lease extended commits with the change and
          // outlasts a push however long it ran.
          if (dialect !== "mysql") await assertSchemaLockHeld();
          // MySQL: an apply with no statement of its own still records what it found.
          if (dialect === "mysql") await recordOwners();
          return (
            safe.length +
            preCreatedStatements +
            constraints.before.length +
            constraints.after.length
          );
        };

        let statementsExecuted: number;

        if (isSqlite) {
          // A SQLite apply with anything to change runs whole, in one transaction: a try that
          // ended waiting, or failed, took back everything it ran (`keptSoFar`).
          sqliteTryWhole = resolvedOps.length > 0;
          statementsExecuted = await applySqlite(
            this.deps.adapter,
            db,
            sqliteTryWhole,
            runApply
          );
        } else {
          // PG / MySQL: db.transaction() for atomicity (PG only; MySQL DDL
          // is auto-committed regardless. F15 adds MySQL pre-flight).
          const txFn: DbTransactionRunner = this.testHooks._txOverride
            ? this.testHooks._txOverride
            : this.makeTransactionRunner(db);
          // One transaction of the apply, bounded as one try for a busy table where `bound` is given.
          const inTransaction = (
            bound: TransactionTryBound | undefined
          ): Promise<number> =>
            bound === undefined
              ? txFn(runApply)
              : txFn(tx => runBoundedTry(tx, dialect, bound, runApply));
          try {
            // On PostgreSQL each try is one transaction of the apply as planned above: a try that
            // ended waiting rolled back whole, so the next runs the same plan again (Phase D
            // re-plans inside its own transaction) and asks nothing again. MySQL's try is the whole
            // plan, bounded by its caller (`tryBound`).
            statementsExecuted =
              busyTable !== undefined && dialect === "postgresql"
                ? await withBusyTableTries(
                    busyTableTries(busyTable, dialect),
                    (_tryNumber, tryMs) =>
                      watchedTry(reader, dialect, tryMs, inTransaction, () => ({
                        table: waitedTable,
                        undone: true,
                        committed: [],
                      }))
                  )
                : await inTransaction(tryBound);
          } catch (err) {
            await this.restoreLiftedKeys(db, liftedKeysOwed);
            throw err;
          }
        }

        return {
          statementsExecuted,
          resolvedOps,
          renamesApplied: dispatchResult.confirmedRenames.length,
          moved: moves.moved,
        };
      };

      // A Schema Builder save's field type changes are judged over the values their columns hold
      // before anything is planned or run: a blocked or lossy change refuses the save here, naming
      // each field (`refuseUiTypeChanges`). Asked once, before the first try; a value written
      // between this read and the statement that converts its column is not judged again here.
      // A code-first apply's changes that plan no statement (a field inside JSON, a column that keeps
      // its type) are judged so too; a change of a column's type is the classifier's rule.
      await refuseTypeChangesBeforeApply(source, args.desired, db, dialect);

      // MySQL keeps what a try committed, so each try plans the apply again from the live
      // database, which shows it; SQLite's tries plan again too, where a try that changed the table
      // rolled back whole and one with nothing to change kept what it ran. Phase B's answers are
      // read from the first try's (`askingOnce`). On SQLite a try's every wait is bounded by the connection's busy timeout,
      // set for the try and put back after it.
      const { statementsExecuted, resolvedOps, renamesApplied, moved } =
        busyTable === undefined || dialect === "postgresql"
          ? await planAndApply(undefined, false)
          : withEarlierTries(
              await withBusyTableTries(
                busyTableTries(busyTable, dialect),
                (tryNumber, tryMs) =>
                  watchedTry(
                    reader,
                    dialect,
                    tryMs,
                    async bound => {
                      const restore =
                        dialect === "sqlite"
                          ? await boundSqliteWait(db, tryMs)
                          : undefined;
                      try {
                        return await planAndApply(bound, tryNumber > 1);
                      } finally {
                        await restore?.();
                      }
                    },
                    () => {
                      // A SQLite try that ran in one transaction rolled back whole: nothing of it
                      // stays, and the next try plans it all again, as PostgreSQL's does.
                      if (sqliteTryWhole) {
                        return {
                          table: waitedTable,
                          undone: true,
                          committed: [],
                        };
                      }
                      // Numbered across the apply's tries, so a statement a later try finished is
                      // not named by the number of one an earlier try did.
                      const kept = committedOf(
                        finishedThisTry,
                        dialect,
                        nextIsSchema
                      );
                      const committed = Array.from(
                        { length: kept },
                        (_, index) => finishedEarlier + index + 1
                      );
                      finishedEarlier += kept;
                      // Counted once: a failure after this try reads only what a later one ran.
                      finishedThisTry = [];
                      nextIsSchema = false;
                      inFlight = false;
                      plannedEarlier.push(plannedThisTry);
                      return { table: waitedTable, undone: false, committed };
                    }
                  )
              ),
              // Read once the tries are over, after the last one that ended counted its own.
              plannedEarlier,
              finishedEarlier
            );

      // F10 PR 2: derive the per-change-kind summary from the
      // post-resolution ops so the journal row carries audit-friendly
      // counts ("1 added, 1 renamed") for the admin NotificationCenter.
      const summary = computeJournalSummaryFromOperations(resolvedOps);

      // Phase 5: cache the desired snapshot now that the apply succeeded.
      // Future apply() calls with an unchanged desired short-circuit at
      // the top of this method. We only set the cache on the success
      // path — failed applies leave the cache untouched so the next
      // call retries the full pipeline.
      setCachedSnapshot(cacheKey);

      await this.deps.migrationJournal.recordEnd(journalId, {
        success: true,
        statementsExecuted,
        summary,
      });

      // Each column a move completed is the translations table's alone now: its record of a copy
      // from main is retired, so a column the field gets again on main is copied when it moves
      // (`forgetCopiesMoved`). Kept to the push's success: a record left over is only ever
      // honoured for the translations column it was written for, and the next start forgets it.
      await this.forgetCopiesMoved(args.desired, moved);

      // F10 PR 3: fan out a success notification (terminal box +
      // NDJSON line, plus any future channels). `notify()` swallows
      // per-channel failures internally so this can never throw.
      await this.deps.notifier.notify(
        buildNotificationEvent({
          success: true,
          source,
          scope: toNotificationScope(scope),
          summary,
          durationMs: Date.now() - startMs,
          journalId,
        })
      );

      return {
        success: true,
        statementsExecuted,
        renamesApplied,
        ...(moved.length > 0 ? { movedToCompanion: moved } : {}),
        // F10 PR 6: surface the diff counts so the dispatcher can
        // render an admin toast like "1 field added, 1 renamed".
        summary,
      };
    } catch (caught) {
      const err = asLateValueFailure(caught, converting, nextStep);
      const code = this.classifyErrorCode(err);
      // A refused precondition carries its subject in the payload, not in the message: the
      // validation factory sets a deliberately generic public message. Reading `err.message` here
      // would report the correct CODE with no indication of which column, which is the half of the
      // answer the operator cannot act on. Presentation comes from the shared describer so this
      // result and `classifyError`'s cannot drift.
      const described = NextlyError.isValidation(err)
        ? describePrecondition(err)
        : undefined;
      const message =
        described?.message ??
        (err instanceof Error ? err.message : String(err));
      await this.deps.migrationJournal.recordEnd(journalId, {
        success: false,
        statementsExecuted: 0,
        error: err,
      });

      // F10 PR 3: fan out a failure notification with the typed error
      // code + message. summary is omitted because the failure may
      // have happened before the diff was computed.
      await this.deps.notifier.notify(
        buildNotificationEvent({
          success: false,
          source,
          scope: toNotificationScope(scope),
          durationMs: Date.now() - startMs,
          journalId,
          error: { code, message },
        })
      );
      const statementsKept = keptSoFar(caught);
      return {
        success: false,
        statementsExecuted: 0,
        renamesApplied: 0,
        ...(statementsKept === undefined ? {} : { statementsKept }),
        error: {
          code,
          message,
          details: described ? described.details : err,
        },
      };
    }
  }

  private buildDrizzleSchema(
    desired: DesiredSchema,
    dialect: SupportedDialect,
    typeColumns: Map<string, string>,
    fieldGroupRegistryTable: string | undefined,
    /** The snapshot the diff compared, whose foreign keys SQLite's tables declare. */
    desiredSnapshot: NextlySchemaSnapshot,
    /**
     * The live single-column UNIQUEs a SQLite runtime table declares
     * (`uniqueColumnsToKeep`); none off SQLite's drizzle-kit route.
     */
    uniqueColumnsFor: (tableName: string) => string[],
    /** Whether the live media table still has the retired `sizes` column. */
    retainedSizes: boolean
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const foreignKeysOf = (tableName: string) =>
      desiredSnapshot.tables.find(table => table.name === tableName)
        ?.foreignKeys;

    // Phase 6 follow-up (2026-05-01): include Nextly's system tables in
    // the schema handed to drizzle-kit. Without this, drizzle-kit's
    // introspection sees system tables on disk but NOT in the desired
    // schema we pass — its diff treats those as "dropped tables" and
    // pairs them with new dc_* tables for rename detection. Rename
    // detection fires the TTY prompt, which crashes on non-TTY
    // environments (CI, `next dev`'s server thread). Result:
    // dc_* tables never get created on SQLite.
    //
    // SQLite's drizzle-kit doesn't accept tablesFilter (only PG does),
    // so the only way to suppress false-positive rename ambiguity is
    // to make the desired schema complete from drizzle-kit's POV.
    // System tables are already managed via drizzle-kit migration
    // files (database/migrations/<dialect>/*.sql); declaring them here
    // is informational — drizzle-kit emits zero statements for them
    // when disk matches the schema definition. Phase C's strict
    // filterUnsafeStatements is the safety net.
    for (const [exportKey, value] of Object.entries(
      // `null` where the catalog could not say which registry exists, which the
      // bundle reads as "declare neither".
      getDialectTablesForPush(dialect, {
        fieldGroupRegistryTable: fieldGroupRegistryTable ?? null,
      })
    )) {
      if (isDrizzleTable(value)) {
        const sqlName = getDrizzleTableName(value, exportKey);
        out[sqlName] = value;
      }
    }
    // The media table with the retired `sizes` column while the database
    // still has it, so drizzle-kit plans no drop of a column Nextly keeps.
    Object.assign(out, withRetainedSizesColumn(out, dialect, retainedSizes));

    // User-defined collections override system entries on conflict.
    for (const c of Object.values(desired.collections)) {
      // Why: forward the Draft/Published flag so drizzle-kit's view of the
      // desired schema includes the system status column. Without this,
      // drizzle-kit's diff against live DB drops the status column from
      // its DDL — even though the Nextly diff path above (line ~458) had
      // already classified the add as safe. The two paths must agree on
      // table shape; they share the same `desired.collections` input but
      // had different defaults for the status flag.
      // i18n: forward `localized` too. This is the DDL-generating schema handed
      // to drizzle-kit's pushSchema — without the flag, drizzle-kit's main table
      // still carries the translatable columns and pushSchema ADDs them to the
      // main table, even though the snapshot diff (buildDesiredTableFromFields,
      // used only for rename detection) already omits them. Both views must agree
      // or a localized collection's translatable columns leak onto main. The
      // companion `_locales` table is provisioned out-of-band.
      const { table } = generateRuntimeSchema(
        c.tableName,
        c.fields as unknown as Parameters<typeof generateRuntimeSchema>[1],
        dialect,
        {
          // This schema is what drizzle-kit renders as DDL, so the width rule matters here and the
          // builder that made the table has to be named.
          builtBy: builtByFor("collection", c.builderOwned),
          status: c.status === true,
          // Where its translatable columns live (`storesPerLanguage`), not only its own flag.
          localized: storesPerLanguage(c),
          // The keys the diff compared, so a table drizzle-kit rebuilds on
          // SQLite keeps them and the kit sees no key it would drop. Read on
          // SQLite only; the other dialects add keys with statements.
          foreignKeys: foreignKeysOf(c.tableName),
          uniqueColumns: uniqueColumnsFor(c.tableName),
        }
      );
      out[c.tableName] = table;
    }
    // Singles (single_* tables) use identical field/column logic to
    // collections; include them so drizzle-kit sees the full desired schema.
    for (const s of Object.values(desired.singles)) {
      // Why: same status + localized forwarding rationale as the collection
      // branch above — keep the drizzle-kit and Nextly views in lockstep for
      // singles too (a localized single also stores translatable fields in its
      // companion `single_<slug>_locales` table, not on the main table).
      const { table } = generateRuntimeSchema(
        s.tableName,
        s.fields as unknown as Parameters<typeof generateRuntimeSchema>[1],
        dialect,
        {
          // Rendered as DDL by drizzle-kit, so the builder that made it is named here too.
          builtBy: builtByFor("single", s.builderOwned),
          status: s.status === true,
          localized: storesPerLanguage(s),
          uniqueColumns: uniqueColumnsFor(s.tableName),
        }
      );
      out[s.tableName] = table;
    }
    // Components (comp_* tables) use component system columns
    // (_parent_id, _parent_table, _parent_field, _order, _component_type)
    // instead of collection columns (title, slug). FieldGroupSchemaService
    // owns that column layout; generateRuntimeSchema would inject wrong
    // system columns.
    for (const c of Object.values(desired.components)) {
      // Rendered as DDL by drizzle-kit, so the builder that made it is named here too, as for a
      // Single above: a code-first field group's text is 255 wide, a Builder one's unbounded.
      const fieldGroupSchemaService = new FieldGroupSchemaService(
        dialect,
        builtByFor("fieldGroup", c.builderOwned)
      );
      // i18n: omit a localized component's translatable columns from the main
      // comp_ table handed to drizzle-kit (they live in comp_<slug>_locales,
      // provisioned out-of-band) — same rule as collections/singles above.
      const componentTable = fieldGroupSchemaService.generateRuntimeSchema(
        c.tableName,
        c.fields,
        {
          localized: storesPerLanguage(c),
          // 🔴 The discriminator is a SYSTEM column whose name no user ever
          // chooses: the only two spellings are the two storage generations,
          // and which one a table carries is a fact of that table rather than a
          // preference the desired shape could hold an opinion about. Naming
          // the other one turns a diff into "add this column, drop that one" —
          // a destructive pair the classifier refuses and fresh-push strips, so
          // every later apply carries an operation that can never succeed.
          //
          // A table the catalog does not describe, including one about to be
          // created, resolves to the spelling this release's DDL writes.
          typeColumn:
            typeColumns.get(c.tableName) ?? STORAGE_FORMAT.columns.type,
        }
      );
      out[c.tableName] = componentTable;
    }

    // The same resolution the desired snapshot above read. The comment on
    // `apply` requires both builders to agree, and taking them from one
    // compiled result is what makes that true rather than merely intended.
    // These carry COLUMNS ONLY — indexes live on the spec, because
    // drizzle-kit would otherwise emit its own CREATE INDEX beside the
    // replayed one, and MySQL has no IF NOT EXISTS.
    for (const [name, table] of Object.entries(
      getActiveExtensionSchema(dialect)?.drizzle ?? {}
    )) {
      out[name] = table;
    }
    return out;
  }

  private async importDrizzleKit(
    dialect: SupportedDialect,
    databaseName: string | undefined
  ): Promise<DrizzleKitLike> {
    const { getPgDrizzleKit, getMySQLDrizzleKit, getSQLiteDrizzleKit } =
      await import("../../../database/drizzle-kit-lazy");

    switch (dialect) {
      case "postgresql": {
        const kit = await getPgDrizzleKit();
        return {
          // PG's v1 pushSchema takes a named entities filter (replaces the
          // pre-v1 positional schemaFilters/tablesFilter args). Scoping the
          // introspection to the desired tables prevents the kit's differ
          // from pairing out-of-scope live tables as phantom renames —
          // which on v1 throws its resolver's HintsHandler internal error.
          // The CONFIGURED schema, not a hard-coded "public". The adapter
          // puts every table in it through `search_path`, so a kit still
          // introspecting `public` compared an empty namespace against a full
          // desired set and proposed creating everything, forever; and the
          // desired tables are placed in it for the push, or the kit reads
          // them as `public`'s and proposes moving every one.
          pushSchema: (schema, db, tablesFilter) =>
            pushInActiveSchema(schema, (active, desired) =>
              kit.pushSchema(desired, db, {
                schemas: [active],
                tables: tablesFilter,
              })
            ),
        };
      }
      case "mysql": {
        if (!databaseName) {
          throw new Error(
            "PushSchemaPipeline: MySQL requires databaseName in apply() args. " +
              "Caller (e.g. dev-server.ts, dispatcher) must extract the database " +
              "name from the connection URL and pass it through."
          );
        }
        const kit = await getMySQLDrizzleKit();
        return {
          // MySQL drizzle-kit upstream takes (schema, db, databaseName) —
          // no tablesFilter slot. Discard the arg here; the post-emission
          // filterUnsafeStatements is the data-loss safeguard.
          pushSchema: (schema, db) => kit.pushSchema(schema, db, databaseName),
        };
      }
      case "sqlite": {
        const kit = await getSQLiteDrizzleKit();
        return {
          // SQLite drizzle-kit upstream takes only (schema, db) — no
          // tablesFilter. Same caveat as MySQL.
          pushSchema: (schema, db) => kit.pushSchema(schema, db),
        };
      }
      default: {
        const exhaustive: never = dialect;
        throw new Error(`Unsupported dialect: ${String(exhaustive)}`);
      }
    }
  }

  /**
   * Adds back each foreign key a failed MySQL apply lifted, on the outer connection once its
   * transaction has ended. A statement here can find its key still in place, where the apply failed
   * before the drop ran, and refuse it; each runs alone, and a failure is logged with the statement
   * to run by hand, leaving the apply's own error the one reported.
   */
  /**
   * Retires the records of the copies the apply's moves completed (`forgetCopiesMoved`), on the
   * adapter's store. Nothing where the push has no adapter (a bare handle), and a record that
   * cannot be retired is left for the next start to forget: the apply has succeeded either way.
   */
  private async forgetCopiesMoved(
    desired: DesiredSchema,
    moved: readonly { tableName: string; columnName: string }[]
  ): Promise<void> {
    const adapter = this.deps.adapter;
    if (adapter === undefined || moved.length === 0) return;
    try {
      const [{ forgetCopiesMoved }, { resolveTransitionStore }] =
        await Promise.all([
          import("../../i18n/migration/field-joins-translation"),
          import("../../i18n/migration/transition-recorder"),
        ]);
      await forgetCopiesMoved(
        await resolveTransitionStore(adapter),
        desired,
        moved
      );
    } catch {
      // Left for the next start's reconcile, which forgets a record whose main column is gone.
    }
  }

  private async restoreLiftedKeys(
    db: unknown,
    statements: readonly string[]
  ): Promise<void> {
    for (const statement of statements) {
      try {
        await this.deps.executor.executeStatements(db, [statement]);
      } catch (err) {
        consoleLogger.warn(
          `[schema] A failed apply could not add back a foreign key it had lifted. If the key is ` +
            `missing, add it back with: ${statement} (${err instanceof Error ? err.message : String(err)})`
        );
      }
    }
  }

  private makeTransactionRunner(db: unknown): DbTransactionRunner {
    interface DbWithTransaction {
      transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
    }
    const dbTyped = db as DbWithTransaction;
    return fn => dbTyped.transaction(fn);
  }

  /**
   * How an apply waits for a busy table: the caller's `busyTable`, else the environment's bounds
   * with each notice sent to the logger. A pipeline whose transaction runner a test replaced
   * (`_txOverride`) runs no real transaction to bound, so it gets none unless it asks.
   */
  private busyTableFor(args: {
    source: "ui" | "code";
    uiTargetSlug?: string;
    uiTargetKind?: "collection" | "single" | "component";
    busyTable?: PipelineBusyTable;
  }): PipelineBusyTable | undefined {
    if (args.busyTable !== undefined) return args.busyTable;
    if (this.testHooks._txOverride !== undefined) return undefined;
    return {
      bounds: busyTableBounds({ env: process.env }),
      notify: line => consoleLogger.warn(line),
      // The entity a Builder save changes, or the sync a config change runs.
      change:
        args.source === "ui" && args.uiTargetSlug !== undefined
          ? `${args.uiTargetKind ?? "collection"} ${args.uiTargetSlug}`
          : "schema sync",
    };
  }

  private classifyErrorCode(err: unknown): string {
    // The tries for a busy table ran out: its own code, which callers and the journal read.
    if (NextlyError.isCode(err, "NEXTLY_TABLE_BUSY")) return err.code;
    // Before the DDL branch: nothing ran, and saying so is the whole value of the distinction.
    if (NextlyError.isValidation(err)) return "PRECONDITION_FAILED";
    // The apply's own failure, read through the cause chain (`applyFailureCode`). The thrown error
    // itself is left as it is: busy-table detection reads it.
    return applyFailureCode(err) ?? "INTERNAL_ERROR";
  }
}

/**
 * Refuse an apply whose caller's steps beside it would drop values no answer confirms
 * (`unconfirmedDropsBeside`), as an unanswered question refuses it (`PromptCancelledError`), with
 * nothing run; nothing to ask where the caller gives none.
 */
async function refuseUnconfirmedDropsBeside(
  unconfirmedDropsBeside: (() => Promise<readonly string[]>) | undefined
): Promise<void> {
  if (unconfirmedDropsBeside === undefined) return;
  const unconfirmed = await unconfirmedDropsBeside();
  if (unconfirmed.length === 0) return;
  consoleLogger.warn(
    `[Nextly schema] Not applied: the change drops the translated values of ` +
      `${unconfirmed.join(", ")}, which no answer confirms by field name.`
  );
  throw new PromptCancelledError();
}

/**
 * The questions the push asks of a change: its rename candidates, and the classifier's events less
 * each column drop a candidate covers. A covered drop is asked as that pair, where answering
 * `drop_and_add` is the consent to lose its values, so nobody is asked the same question twice. The
 * schema dialog's own questions are drawn from this same set (`refuseUnansweredDialogQuestions`).
 */
export function pushQuestionSet(args: {
  candidates: readonly RenameCandidate[];
  events: readonly ClassifierEvent[];
}): { candidates: RenameCandidate[]; events: ClassifierEvent[] } {
  const covered = new Set(
    args.candidates.map(c => `${c.tableName}::${c.fromColumn}`)
  );
  return {
    candidates: [...args.candidates],
    events: args.events.filter(
      e =>
        e.kind !== "destructive_drop" ||
        !covered.has(`${e.tableName}::${e.columnName}`)
    ),
  };
}

// Convert RenameCandidate[] from PromptDispatcher into RenameResolution[]
// for applyResolutionsToOperations. confirmedRenames are the candidates
// the user said "rename" to; everything else implicitly stays as
// drop_and_add (the original drop/add ops are preserved).
function toRenameResolutions(
  confirmedRenames: RenameCandidate[],
  allCandidates: RenameCandidate[]
): Array<{
  tableName: string;
  fromColumn: string;
  toColumn: string;
  choice: "rename" | "drop_and_add";
}> {
  const confirmedSet = new Set(
    confirmedRenames.map(c => `${c.tableName}::${c.fromColumn}::${c.toColumn}`)
  );
  return allCandidates.map(c => ({
    tableName: c.tableName,
    fromColumn: c.fromColumn,
    toColumn: c.toColumn,
    choice: confirmedSet.has(`${c.tableName}::${c.fromColumn}::${c.toColumn}`)
      ? "rename"
      : "drop_and_add",
  }));
}

export { MANAGED_TABLE_PREFIXES_REGEX, isManagedTable };

/**
 * A SQLite push's apply, and the number of statements it ran. `whole` (anything resolved to change)
 * runs it in one transaction; `adapter`, where the builder states one, is whose transaction that
 * is. `undefined` is a bare database handle, whose transaction is begun on the handle itself.
 */
async function applySqlite(
  adapter: DrizzleAdapter | undefined,
  db: unknown,
  whole: boolean,
  runApply: (tx: unknown) => Promise<number>
): Promise<number> {
  // SQLite: the apply under SQLite's schema-change contract, the same
  // one a migration runs under (`sqliteSchemaTransaction`): foreign
  // keys off for the whole apply, switched before its transaction
  // opens (SQLite ignores the pragma inside one), so a table rebuild
  // cannot cascade into the rows of tables that reference it; then
  // `PRAGMA foreign_key_check` once every statement has run, inside
  // the transaction, and the previous setting restored after it. The
  // transaction is the adapter's own, queued behind every other flow's
  // on the one connection and begun IMMEDIATE: a failure, or a refusal
  // of the references it would leave dangling, rolls it back whole.
  //
  // An apply with nothing resolved to change opens no transaction, so a
  // start that finds the tables as declared runs the statements it did.
  const dangling = (count: number, pairs: string) =>
    `This schema change would leave ${String(count)} row(s) referencing rows that do not exist (${pairs}). It was rolled back, and nothing was applied.`;
  const session = sqliteSessionOf(db);
  const checked = (run: () => Promise<number>) =>
    refusingNewDanglingReferences(session, run, dangling);
  try {
    return !whole
      ? await withSqliteForeignKeysOff(session, () =>
          checked(() => runApply(db))
        )
      : adapter !== undefined
        ? await sqliteSchemaTransaction(
            adapter,
            ctx => runApply(ctx.getDrizzle()),
            { subject: "this schema change", dangling }
          )
        : await withSqliteForeignKeysOff(session, () =>
            withinSqliteTransaction(session, () => checked(() => runApply(db)))
          );
  } catch (err) {
    // Only the reference check's own refusal is re-classified;
    // anything `runApply` threw keeps the type it was thrown with.
    if (
      err instanceof NextlyError &&
      err.code === "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION"
    ) {
      throw new DdlExecutionError(err.message, err);
    }
    throw err;
  }
}

/**
 * The dev-push SQLite handle as the schema-change contract reads it. The
 * better-sqlite3 Drizzle handle answers synchronously; `all` is the form that
 * returns rows, `run` the one for a statement that returns none.
 */
function sqliteSessionOf(db: unknown): SqliteForeignKeySession {
  const client = db as {
    all(query: unknown): unknown;
    run(query: unknown): unknown;
  };
  return {
    read: <T>(statement: string) =>
      Promise.resolve(client.all(sql.raw(statement)) as T[]),
    run: async statement => {
      await client.run(sql.raw(statement));
    },
  };
}

/**
 * A table as the live snapshot this apply diffed against has it, for the
 * copy-only rebuild rule, or `undefined` for one the snapshot does not hold.
 */
function liveTableForCopyRule(
  live: NextlySchemaSnapshot,
  table: string
): LiveTable | undefined {
  const found = live.tables.find(
    candidate => candidate.name.toLowerCase() === table.toLowerCase()
  );
  if (found === undefined) return undefined;
  return {
    columns: found.columns.map(column => ({
      name: column.name,
      type: column.type,
    })),
    indexes: (found.indexes ?? []).map(index => index.name),
  };
}

/** What a SQLite rebuild of each table would lose, keyed by lower-cased name. */
type RebuildLosses = Awaited<ReturnType<typeof introspectSqliteRebuildLosses>>;

/** Each table once, whatever the case it was named in. */
function distinctTableNames(names: readonly string[]): string[] {
  return [...new Map(names.map(name => [name.toLowerCase(), name])).values()];
}

/**
 * Every table, lower-cased, this apply approves a rebuild of
 * (`rebuildApprovedBy`): the one set the destructive scan lets drizzle-kit
 * rebuild, and so every table whose triggers a rebuild could drop.
 */
function approvedRebuildTables(
  ops: readonly Operation[],
  dialect: SupportedDialect
): Set<string> {
  return new Set(ops.flatMap(op => rebuildApprovedBy(op, dialect)));
}

/**
 * What a SQLite rebuild of each table would lose, read before this apply's
 * renames run: each table under the name it has in the database now, keyed
 * by the name the desired schema gives it, lower-cased.
 */
async function rebuildLossesOf(
  db: unknown,
  renames: ReturnType<typeof renamesOf>,
  tables: readonly string[]
): Promise<RebuildLosses> {
  const desired = distinctTableNames(tables);
  const read = await introspectSqliteRebuildLosses(
    db,
    desired.map(table => liveTableName(table, renames))
  );
  return new Map(
    desired.flatMap(table => {
      const losses = read.get(liveTableName(table, renames).toLowerCase());
      return losses === undefined ? [] : [[table.toLowerCase(), losses]];
    })
  );
}

/**
 * Refuses a SQLite rebuild of a table that has triggers.
 *
 * A rebuild drops the table, and every trigger on it goes with it; nothing in
 * the schema describes a trigger, so nothing recreates it, and the behaviour
 * it carried stops without a word. Nextly creates none, so a trigger is the
 * app's or a plugin migration's, and only a migration that recreates it can
 * make the change. A migration's own rebuild refuses the same table
 * (`sqliteTableRebuildStatements`).
 */
function refuseRebuildsDroppingTriggers(
  tables: Iterable<string>,
  losses: RebuildLosses,
  desiredTables: readonly TableSpec[]
): void {
  for (const table of tables) {
    if ((losses.get(table.toLowerCase())?.triggers ?? 0) === 0) continue;
    const name =
      desiredTables.find(t => t.name.toLowerCase() === table.toLowerCase())
        ?.name ?? table;
    throw NextlyError.validation({
      errors: [
        {
          path: `schema.${name}`,
          code: "SQLITE_REBUILD_WOULD_DROP_UNTRACKED_CONSTRAINTS",
          message: untrackedConstraintRefusal(name, "triggers"),
        },
      ],
      logContext: { table: name, lost: "triggers" },
    });
  }
}

/**
 * Refuses a SQLite apply whose drizzle-kit rebuild would drop a live foreign
 * key or check the desired schema does not declare.
 *
 * The kit rebuilds a table whose checks or foreign keys change
 * (`sqliteRebuiltTables`) from the runtime Drizzle tables, and those carry
 * only what the schema tracks. A table can hold a foreign key or a check
 * the schema never describes (a code-first table given one by hand, a
 * Builder table's validation check; a Builder table's keys are tracked, by
 * `withBuilderForeignKeys`), and a rebuild would drop it without a word. Counted against the
 * live table by `untrackedConstraintCounts`, the rule a migration's rebuild
 * guard applies, so the two routes cannot disagree about what would be lost.
 */
async function refuseKitRebuildsLosingConstraints(
  session: SqliteForeignKeySession,
  ops: readonly Operation[],
  desiredTables: readonly TableSpec[]
): Promise<void> {
  for (const table of sqliteRebuiltTables(ops)) {
    const spec = desiredTables.find(t => t.name.toLowerCase() === table);
    if (spec === undefined) continue;
    const counts = untrackedConstraintCounts(spec, ops);
    const [row] = await session.read<{
      foreign_keys: number;
      checks: number;
    }>(
      `SELECT ${counts.foreignKeys} AS "foreign_keys", ${counts.checks} AS "checks"`
    );
    const lost =
      Number(row?.foreign_keys) > 0
        ? "foreign keys"
        : Number(row?.checks) > 0
          ? "checks"
          : undefined;
    if (lost === undefined) continue;
    throw NextlyError.validation({
      errors: [
        {
          path: `schema.${spec.name}`,
          code: "SQLITE_REBUILD_WOULD_DROP_UNTRACKED_CONSTRAINTS",
          message: untrackedConstraintRefusal(spec.name, lost),
        },
      ],
      logContext: { table: spec.name, lost },
    });
  }
}

/**
 * The step that tries a refused type change again, which a code-first apply's refusals end with:
 * the caller's (`db:sync` says "run db:sync again"), else the development push's.
 */
function nextStepOf(args: { nextStep?: string }): string {
  return args.nextStep ?? "save nextly.config.ts again";
}

/**
 * The repair command's rule for the classifier, for a code-first apply (`db:sync`, the development
 * push); nothing for a Schema Builder save, which offers a type change as before.
 */
function conversionRuleFor(
  source: "ui" | "code",
  nextStep: string,
  bound: Parameters<typeof typeChangeJudge>[0]
): { judgeConversion?: TypeChangeJudge; nextStep?: string } {
  return source === "code"
    ? { judgeConversion: typeChangeJudge(bound), nextStep }
    : {};
}

/** Each type change judged safe, said as the apply makes it: no one was asked about it. */
function reportSafeConversions(classification: ClassificationResult): void {
  for (const safe of classification.safeConversions ?? []) {
    consoleLogger.info(
      `[Nextly schema] ${safe.tableName}.${safe.columnName}: ${safe.fromType} -> ${safe.toType}, safe (rows checked: ${String(safe.rowsChecked)}).`
    );
  }
}

/** A rename candidate as a question: its table and its pair of columns. */
function candidateKey(candidate: RenameCandidate): string {
  return `${candidate.tableName}::${candidate.fromColumn}::${candidate.toColumn}`;
}

/**
 * `inner`, asking each question once for an apply however often its plan is made: a rename
 * candidate by its table and columns, a classifier event by its id (`formatEventId`: its kind,
 * table and column). A later plan that raises a question asked before is answered from the answer
 * given; one it raises for the first time is asked, alone. The first plan's call reaches `inner`
 * as it is, and its answer comes back as it is.
 */
function askingOnce(inner: PromptDispatcher): PromptDispatcher {
  const askedCandidates = new Set<string>();
  const askedEvents = new Set<string>();
  const confirmed = new Map<string, RenameCandidate>();
  const resolutions = new Map<string, Resolution>();
  const clearing = new Set<string>();
  const remember = (
    asked: Parameters<PromptDispatcher["dispatch"]>[0],
    answer: PromptDispatchResult
  ): void => {
    for (const candidate of asked.candidates) {
      askedCandidates.add(candidateKey(candidate));
    }
    for (const event of asked.events) askedEvents.add(event.id);
    for (const candidate of answer.confirmedRenames) {
      confirmed.set(candidateKey(candidate), candidate);
    }
    for (const resolution of answer.resolutions) {
      resolutions.set(resolution.eventId, resolution);
    }
    for (const eventId of answer.clearing ?? []) clearing.add(eventId);
  };
  return {
    async dispatch(args) {
      const newCandidates = args.candidates.filter(
        candidate => !askedCandidates.has(candidateKey(candidate))
      );
      const newEvents = args.events.filter(event => !askedEvents.has(event.id));
      const nothingAskedYet =
        askedCandidates.size === 0 && askedEvents.size === 0;
      if (nothingAskedYet) {
        const answer = await inner.dispatch(args);
        if (answer.proceed) remember(args, answer);
        return answer;
      }
      if (newCandidates.length > 0 || newEvents.length > 0) {
        const fresh = { ...args, candidates: newCandidates, events: newEvents };
        const answer = await inner.dispatch(fresh);
        if (!answer.proceed) return answer;
        remember(fresh, answer);
      }
      return {
        proceed: true,
        confirmedRenames: args.candidates.flatMap(candidate => {
          const answered = confirmed.get(candidateKey(candidate));
          return answered === undefined ? [] : [answered];
        }),
        resolutions: args.events.flatMap(event => {
          const answered = resolutions.get(event.id);
          return answered === undefined ? [] : [answered];
        }),
        clearing: args.events
          .filter(event => clearing.has(event.id))
          .map(event => event.id),
      };
    },
  };
}

/**
 * What an apply whose MySQL or SQLite tries ended waiting before `last` succeeded did in all: the
 * statements every try committed (`finishedEarlier` before `last`'s own), and each operation and
 * moved column an earlier try planned that `last` did not plan again, which that try had applied,
 * since `last` planned from the live database after it. An operation `last` planned again had not
 * been applied, and is counted once, as `last`'s. Exported for its tests.
 */
export function withEarlierTries(
  last: PlannedApply,
  plannedEarlier: readonly Pick<PlannedApply, "resolvedOps" | "moved">[],
  finishedEarlier: number
): PlannedApply {
  // Each item's key, built once: an earlier item counts where no item before it, nor any of
  // `last`'s, has the same key.
  const seenOps = new Set(last.resolvedOps.map(stableKey));
  const seenMoved = new Set(last.moved.map(stableKey));
  const resolvedOps: Operation[] = [];
  const moved: PlannedApply["moved"][number][] = [];
  for (const plan of plannedEarlier) {
    for (const op of plan.resolvedOps) {
      const key = stableKey(op);
      if (seenOps.has(key)) continue;
      seenOps.add(key);
      resolvedOps.push(op);
    }
    for (const column of plan.moved) {
      const key = stableKey(column);
      if (seenMoved.has(key)) continue;
      seenMoved.add(key);
      moved.push(column);
    }
  }
  return {
    statementsExecuted: finishedEarlier + last.statementsExecuted,
    resolvedOps: [...resolvedOps, ...last.resolvedOps],
    renamesApplied:
      last.renamesApplied +
      resolvedOps.filter(
        op => op.type === "rename_table" || op.type === "rename_column"
      ).length,
    moved: [...moved, ...last.moved],
  };
}

/**
 * The statements an apply hands its executor one at a time while its tries are on. SQLite's
 * executor splits an element at its statement breakpoints, so one element can hold several
 * statements: they are split here, so each is counted as it finishes. Exported for its tests.
 */
export function statementsOneByOne(
  statements: readonly string[],
  dialect: SupportedDialect
): string[] {
  return dialect === "sqlite"
    ? splitStatements([...statements])
    : [...statements];
}

/** A value as JSON with every object's keys in order, so two equal values give one key. */
function stableKey(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([x], [y]) =>
            x < y ? -1 : x > y ? 1 : 0
          )
        )
      : inner
  );
}

/** Leading words of a schema statement, which MySQL commits on its own. */
const SCHEMA_STATEMENT = /^\s*(ALTER|CREATE|DROP|RENAME|TRUNCATE)\b/i;

/** Whether `statement` is a schema statement (`SCHEMA_STATEMENT`), past its leading comments. */
export function isSchemaStatement(statement: string): boolean {
  const body = statement
    .split("\n")
    .filter(line => !line.trim().startsWith("--"))
    .join("\n")
    .replace(/^\s*\/\*[\s\S]*?\*\//, "");
  return SCHEMA_STATEMENT.test(body);
}

/**
 * How many of the statements a try finished stay applied once it ended waiting, where the try did
 * not run in one transaction that rolled back whole. On SQLite every one, as each committed as it
 * ran outside a transaction. On MySQL a schema statement commits what ran before it, and
 * itself once it has run: where the statement that waited is a schema statement, everything
 * before it; otherwise everything up to the last schema statement that ran, the row changes after
 * it rolled back with the try's transaction. Exported for its tests.
 */
export function committedOf(
  finished: readonly boolean[],
  dialect: SupportedDialect,
  waitingIsSchema: boolean
): number {
  if (dialect !== "mysql" || waitingIsSchema) return finished.length;
  return finished.lastIndexOf(true) + 1;
}

/**
 * Whether a failure is the database's answer that it refused a statement: a database code on the
 * error or one it wraps (`cause`), other than one for a database not reached or not answering in
 * time (`isUnreachedDatabaseCode`), or a socket's own code. A refused statement did not run; one
 * that failed any other way (a lost connection, a timeout, no code at all) may have, so its outcome
 * is unknown. Exported for its tests.
 */
export function refusedByDatabase(failure: unknown): boolean {
  let error: unknown = failure;
  // The wrappers between the driver and the apply keep what they wrap (`cause`); a few levels
  // reach the driver's error under any of them.
  for (let depth = 0; depth < 5 && error instanceof Object; depth += 1) {
    // Our own errors carry our codes, not the database's: what they wrap is read instead.
    const code = error instanceof NextlyError ? undefined : safeCode(error);
    if (code !== undefined) {
      return (
        !isUnreachedDatabaseCode(code) &&
        // A socket's code (EPIPE, EHOSTUNREACH) or the MySQL driver's protocol codes name the
        // connection, not an answer from the database.
        !/^E[A-Z]+$/.test(code) &&
        !code.toUpperCase().startsWith("PROTOCOL_")
      );
    }
    error = (error as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * What a try's watch and its holder report ask through: `querySqlRows` on the apply's own handle,
 * the pool, never the transaction the try waits in. They read rows of a Drizzle `sql` statement
 * and nothing else of an adapter, which the pipeline is not handed.
 */
function statementReader(
  db: unknown,
  dialect: SupportedDialect
): DrizzleAdapter {
  const reader: Pick<DrizzleAdapter, "queryStatement"> = {
    queryStatement: <T = Record<string, unknown>>(statement: SQL) =>
      querySqlRows<T>(db, dialect, statement),
  };
  return reader as unknown as DrizzleAdapter;
}

/** Sends fixed text on a PostgreSQL or MySQL transaction's own connection. */
async function runOnTransaction(tx: unknown, text: string): Promise<void> {
  await (tx as { execute(query: SQL): Promise<unknown> }).execute(
    sql.raw(text)
  );
}

/**
 * Runs `work` in `tx` as one try for a busy table. Each lock the transaction waits for is bounded
 * by the database half a second past the try, as a backstop for a watch that could not ask:
 * PostgreSQL's `SET LOCAL lock_timeout`, which ends with the transaction; on MySQL the session's
 * `lock_wait_timeout` (a table's metadata lock) and `innodb_lock_wait_timeout` (a row's lock),
 * which would outlive it on its pooled connection, so each is set back to the value the session
 * had before the try, whatever its outcome. The transaction's session id goes to the try's watch,
 * which stops before the commit (`bound.settle`).
 */
async function runBoundedTry<T>(
  tx: unknown,
  dialect: SupportedDialect,
  bound: TransactionTryBound,
  work: (tx: unknown) => Promise<T>
): Promise<T> {
  // Fixed text with a whole number of milliseconds or seconds, never caller input.
  if (dialect === "postgresql") {
    await runOnTransaction(
      tx,
      `SET LOCAL lock_timeout = '${String(Math.round(bound.tryMs) + 500)}ms'`
    );
  }
  // Both of MySQL's per-lock waits, half a second past the try, put back afterwards to what the
  // session had (`boundMysqlLockWaits`).
  const restoreMysql =
    dialect === "mysql"
      ? await boundMysqlLockWaits(
          {
            read: text => querySqlRows(tx, "mysql", sql.raw(text)),
            run: text => runOnTransaction(tx, text),
          },
          (bound.tryMs + 500) / 1000
        )
      : undefined;
  try {
    const query = ownSessionId(dialect);
    if (query !== undefined) {
      const session = sessionIdOfRows(
        await querySqlRows<Record<string, unknown>>(tx, dialect, query)
      );
      if (session !== undefined) bound.onSession(session);
    }
    const value = await work(tx);
    await bound.settle();
    return value;
  } finally {
    await restoreMysql?.();
  }
}

/**
 * One try for a busy table: `run` with a watch made before its transaction opens, given the
 * session once it is read, reading what holds the table before it ends the try. A try that ended
 * waiting comes back as `ended`, with what `endedAs` says it left; every other error goes through
 * as it is.
 */
async function watchedTry<T>(
  reader: DrizzleAdapter,
  dialect: SupportedDialect,
  tryMs: number,
  run: (bound: TransactionTryBound) => Promise<T>,
  endedAs: () => {
    table: string | null;
    undone: boolean;
    committed: readonly number[];
  }
): Promise<TryResult<T>> {
  let session: string | undefined;
  // Read by the watch just before it ends the try, while the session still waits; after the
  // rollback it waits for nothing and the database names no holder.
  let holder: HolderReport | undefined;
  const watchdog = prepareTryWatchdog(reader, dialect, tryMs, {
    beforeCancel: async waiting => {
      holder = await readHolders(reader, dialect, waiting);
    },
  });
  try {
    const value = await run({
      tryMs,
      onSession: id => {
        session = id;
        watchdog.watch(id);
      },
      settle: async () => {
        await watchdog.stop();
      },
    });
    await watchdog.stop();
    return { kind: "done", value };
  } catch (error) {
    const { fired } = await watchdog.stop();
    if (!endedWaiting(error, dialect, fired)) throw error;
    const left = endedAs();
    return {
      kind: "ended",
      ended: {
        table: left.table,
        holder: holder ?? (await readHolders(reader, dialect, session)),
      },
      undone: left.undone,
      committed: left.committed,
    };
  }
}

/** The tries' options for an apply: no change applied before it, the schema lock held between. */
function busyTableTries(
  busyTable: PipelineBusyTable,
  dialect: SupportedDialect
): BusyTableTriesOptions {
  return {
    bounds: busyTable.bounds,
    change: busyTable.change,
    appliedBefore: [],
    notify: busyTable.notify,
    notice: tryNotice,
    assertHeld: assertSchemaLockHeld,
    stopped: tableBusyError,
    // On SQLite the holder's write lock keeps the schema lock from renewing while the tries wait,
    // so they end where the lock can still be shown held, and say why.
    ...(dialect === "sqlite"
      ? { leaseDeadline: schemaLockConfirmedUntil }
      : {}),
  };
}

/**
 * Sets SQLite's busy timeout, which bounds each wait for the one write lock, to `tryMs`, and
 * returns what puts the connection's own back. Putting it back is best effort: the try has
 * already ended, and a failure here must not change how.
 */
async function boundSqliteWait(
  db: unknown,
  tryMs: number
): Promise<() => Promise<void>> {
  const session = sqliteSessionOf(db);
  const [row] = await session.read<Record<string, unknown>>(
    "PRAGMA busy_timeout"
  );
  const previous = Number(Object.values(row ?? {})[0] ?? 0);
  await session.run(`PRAGMA busy_timeout = ${String(Math.round(tryMs))}`);
  return () =>
    session
      .run(
        `PRAGMA busy_timeout = ${String(Number.isFinite(previous) ? previous : 0)}`
      )
      .catch(() => undefined);
}
