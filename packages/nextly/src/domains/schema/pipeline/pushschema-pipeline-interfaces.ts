// Plug-in interfaces for the F3 PushSchemaPipeline orchestrator.
// F3 ships no-op stubs implementing these (in pushschema-pipeline-stubs.ts);
// F4-F8 each replace one stub with a real implementation.
//
// Interface stability: once F4-F8 build on these signatures, changes
// become breaking. F3 locks them.

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { NextlySchemaSnapshot, Operation } from "./diff/types";
import type {
  ClassificationResult,
  ClassifierEvent,
  Resolution,
} from "./resolution/types";

export interface RenameCandidate {
  tableName: string;
  fromColumn: string;
  toColumn: string;
  fromType: string;
  toType: string;
  typesCompatible: boolean;
  /**
   * Whether the rename leaves every stored value unchanged.
   *
   * Separate from `typesCompatible`, which answers whether the pair can be
   * read as a rename at all. Two types can be compatible and still convert
   * their values — `numeric` to `float8` is the pair that made the difference
   * matter — so a surface that wants to say "data preserved" reads THIS.
   */
  preservesValues: boolean;
  /** What happens to the values when `preservesValues` is false. */
  valueChangeReason?: string;
  defaultSuggestion: "rename" | "drop_and_add";
  /**
   * Set when the pair is a field-group field rather than a column: `fromColumn` and `toColumn`
   * are the field's names, the parent table has no column for it, and its rows live in these
   * group tables, keyed by the field's name. Accepted, those rows are re-keyed to the new name
   * (`fieldGroupRowMoves`); declined, they stay under the old one, where nothing reads them.
   * Only `migrate:create` asks about such a pair.
   */
  fieldGroupTables?: readonly string[];
  /**
   * What else answering "drop and add" takes with the dropped column, said where the question is
   * asked: an index of a plugin no longer in the configuration that stands on that column alone
   * (`describeGoingWith`). Absent where it takes nothing else.
   */
  goesWith?: string;
}

// F4 Option E: reads Operation[] (from our diff engine), identifies
// (drop_column, add_column) pairs that might be column renames, returns
// one RenameCandidate per pair grouped by table.
//
// The detector reads fromType from drop_column ops (which carry the
// previous column's type) and toType from add_column ops (which carry
// the new column's type). Type-family compatibility check decides
// `typesCompatible` and `defaultSuggestion`.
//
// Renamed from F4 PR 1's signature: previously took `statements: string[]`
// + `liveColumnTypes` because we parsed raw SQL strings from drizzle-kit's
// pushSchema output. Option E PR 1's diff engine produces structured
// operations with types embedded, so neither input is needed at this layer.
export interface RenameDetector {
  detect(operations: Operation[], dialect: SupportedDialect): RenameCandidate[];
}

export type ClassificationLevel = "safe" | "destructive" | "interactive";

// F5 + F6: classifies typed operations into events.
// Each event represents a user-visible decision point with applicable
// resolutions or a per-dialect warning. Reads typed Operation[] from F4
// Option E's diff stream (no regex parsing of drizzle-kit text output for
// nullability or type changes).
//
// countNulls/countRows are dependency-injected so the executor manages DB
// access; the classifier itself is pure logic plus per-dialect lookups.
export interface Classifier {
  classify(args: {
    operations: Operation[];
    countNulls: (table: string, column: string) => Promise<number>;
    countRows: (table: string) => Promise<number>;
    /**
     * How many rows hold a value in `column` longer than `length` characters. A caller that
     * cannot count leaves it out, and a string narrowing then keeps its confirmation rather than
     * being judged lossless on data nobody read.
     */
    countLongerThan?: (
      table: string,
      column: string,
      length: number
    ) => Promise<number>;
    /**
     * Whether a column is unique in the schema being applied. "Fill with one value" is not offered
     * for one. A caller that cannot say leaves it out, and every column is read as not unique.
     */
    isUnique?: (table: string, column: string) => boolean;
    dialect: SupportedDialect;
  }): Promise<ClassificationResult>;
}

export interface PromptDispatchResult {
  confirmedRenames: RenameCandidate[];
  // Typed resolution payloads, one per ClassifierEvent the user resolved.
  // Empty array when classification is "safe" or no events were emitted.
  resolutions: Resolution[];
  // false when the user picks "abort" or closes the prompt; orchestrator
  // short-circuits the apply with PromptCancelledError in that case.
  proceed: boolean;
  /**
   * The ids of the lossy type changes (`TypeChangeEvent.lossy`) whose named values may be cleared:
   * the consent naming the column covers each, or the person at the terminal agreed. Pre-cleanup
   * clears those rows before the column is converted. Absent, nothing is cleared.
   */
  clearing?: string[];
}

// F7/F8: routes prompts to the user (terminal via clack, browser via SSE-
// or pre-confirmation pattern from F4 PR 5) and waits for confirmation.
// Stub auto-confirms with proceed=true and empty arrays.
export interface PromptDispatcher {
  dispatch(args: {
    candidates: RenameCandidate[];
    events: ClassifierEvent[];
    classification: ClassificationLevel;
    channel: "browser" | "terminal";
  }): Promise<PromptDispatchResult>;
}

// F6: runs ALTER TABLE RENAME COLUMN per confirmed rename, inside the
// pipeline's transaction so it's atomic with the rest of the apply
// (on PG/SQLite — MySQL DDL is auto-commit either way).
export interface PreRenameExecutor {
  execute(tx: unknown, confirmed: RenameCandidate[]): Promise<void>;
}

// F5 PR 4: runs UPDATE / DELETE for confirmed F5 resolutions BEFORE pushSchema
// fires. For make_optional, returns a patched desired snapshot that keeps the
// affected column nullable (so pushSchema doesn't emit SET NOT NULL). For
// abort, throws PromptCancelledError so the pipeline short-circuits.
//
// The fields argument carries field-type metadata (name + type) so
// provide_default values can be Zod-validated against the column's type
// before the UPDATE fires.
/**
 * A declared field as pre-cleanup judges a fill for it: found by its entity's table and its
 * column (a same-named field elsewhere is another field), with the type the value must have.
 */
export interface PreCleanupField {
  tableName: string;
  name: string;
  type: string;
}

/**
 * Told as each statement starts and once it has run, with whether it is a schema statement: what
 * an apply records of what stays when it fails (`PipelineResult.statementsKept`).
 */
export interface StatementRecord {
  starting(schema: boolean): void;
  finished(schema: boolean): void;
}

export interface PreCleanupExecutor {
  execute(args: {
    tx: unknown;
    desiredSnapshot: NextlySchemaSnapshot;
    resolutions: Resolution[];
    events: ClassifierEvent[];
    /**
     * The apply's operations as the renames answered them: a column a confirmed rename brings is
     * renamed into place before pre-cleanup, so pre-cleanup fills it rather than adding it.
     */
    operations: readonly Operation[];
    fields: PreCleanupField[];
    dialect: SupportedDialect;
    /** The lossy type changes whose named values to clear (`PromptDispatchResult.clearing`). */
    clearing?: readonly string[];
    /** Told of each statement it runs, as it starts and once it has run. */
    statements?: StatementRecord;
  }): Promise<NextlySchemaSnapshot>;
}

// F10 PR 2: scope of the apply, persisted into the journal so the admin
// NotificationCenter can render meaningful audit rows. Plan C1 maps this onto
// `SchemaEventScopeKind` from `schemas/schema-events/types.ts`.
// A scope that names an entity kind carries the entity it names. Written as a union rather than one
// shape with an optional slug because the difference is not decoration: a slugless entity scope has
// nothing to filter history by, and the conversion to a notification scope had to invent a fallback
// for a state it could not otherwise rule out. Stating it in the type retires the fallback.
//
// `component` is carried because a field group is one of the entity kinds a UI apply can target, and
// recording it as a collection made scope-filtered history unable to find it.
export type MigrationJournalScope =
  | { kind: "collection" | "single" | "component"; slug: string }
  // A whole-schema apply may still name the entity that prompted it.
  | { kind: "global"; slug?: string }
  | { kind: "fresh-push" };

// F10 PR 2: per-change-kind counts derived from the pipeline's diff
// result. Persisted into the journal so audit rows can show
// "1 added, 1 renamed" instead of opaque statement counts.
export interface MigrationJournalSummary {
  added: number;
  removed: number;
  renamed: number;
  changed: number;
}

// F8: writes start/end records to the nextly_migration_journal table
// for observability + recovery. F10 PR 2 extends with optional scope +
// summary args so admin audit rows can render meaningful detail; older
// callers omitting the args remain compatible (legacy noop columns).
export interface MigrationJournal {
  recordStart(args: {
    source: "ui" | "code";
    statementsPlanned: number;
    scope?: MigrationJournalScope;
    // Phase 5 (2026-05-01): batch sentinel. -1 = HMR/dev push;
    // 0+ = production migration batch (currently unused — reserved
    // for symmetry with Payload's pattern). Pipeline sets -1 when
    // source=="code". Default behavior (omit field) keeps the column
    // at its DB default of 0, distinguishing "unbatched legacy"
    // from "intentional dev push".
    batch?: number;
  }): Promise<string>;
  recordEnd(
    journalId: string,
    args: {
      success: boolean;
      statementsExecuted: number;
      error?: unknown;
      summary?: MigrationJournalSummary;
    }
  ): Promise<void>;
}

// Per-dialect statement execution. The pipeline owns pushSchema
// invocation; the executor just runs DDL inside the transaction.
// Implementation in services/drizzle-push-service.ts (refactored).
export interface DrizzleStatementExecutor {
  executeStatements(tx: unknown, statements: string[]): Promise<void>;
}

// F10 PR 3: re-export the Notifier interface so the pipeline's deps
// list can declare it without a deeper import path. Concrete
// implementations live under runtime/notifications/.
export type { Notifier } from "../../../runtime/notifications/types";

// Re-export resolution types so consumers can import everything from one place.
export type {
  ClassificationResult,
  ClassifierEvent,
  DestructiveDropEvent,
  Resolution,
  ResolutionKind,
} from "./resolution/types";
