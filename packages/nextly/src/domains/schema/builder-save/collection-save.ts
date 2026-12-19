/**
 * What a Schema Builder save of a collection writes, and in development runs.
 *
 * One writer for every save of a collection, whichever surface made it (the
 * admin, a plugin's `ctx.services.collections`, the `CollectionsHandler`):
 *
 * 1. the history checks `nextly migrate` runs first: an applied file edited or
 *    missing, or an attempt left unfinished, refuses the save before anything
 *    is written;
 * 2. the migration and snapshot `migrate:create` would write for the
 *    collection alone, into `db.migrationsDir`. A collection whose table the
 *    database has and no snapshot records is adopted first: a file describing
 *    the table as it stands, so a fresh database replays it;
 * 3. once they are in place, the collection's whole definition, into the
 *    definition file (`db.uiSchemaFile`), replaced in one rename: a save
 *    stopped before it leaves the definition as it was;
 * 4. in development, each new file run through the runner `nextly migrate`
 *    records with, so it is recorded applied with its checksum and `nextly
 *    migrate` has nothing left to do. Outside development nothing runs, and
 *    the deploy's `nextly migrate` applies the files.
 *
 * A save whose statements fail where nothing of them applied leaves no file
 * and puts the definition back; one that failed part-way (MySQL, which
 * commits each statement) keeps its files for `nextly migrate:resolve`, and
 * says so. The registry row is the caller's: written once this returns, or,
 * passed as `inLastTransaction`, in the transaction that records the files.
 *
 * @module domains/schema/builder-save/collection-save
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import { serializeUiSchema } from "../../../cli/utils/ui-schema-writer";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  RefusedPartwayPublicData,
  ValidationPublicData,
} from "../../../errors/public-data";
import {
  type UiSchemaEntity,
  type UiSchemaManifest,
  uiSchemaManifest,
} from "../../../schemas/_zod/ui-schema";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import type { AddressKind } from "../../../shared/address-rule";
import {
  closeHoldingConnection,
  holdEntityOnConnection,
} from "../../dynamic-collections/services/dynamic-collection-registry-service";
import { builderColumnIsUnique } from "../../dynamic-collections/services/dynamic-collection-schema-service";
import type { EntityRef } from "../../dynamic-collections/services/entity-hold";
import {
  resolveFieldGroupStorageNames,
  underNaming,
  type FieldGroupNaming,
} from "../../field-groups/services/field-group-storage-names";
import {
  fieldGroupRegistryUnreadable,
  readStoredFieldGroupTables,
} from "../../field-groups/services/field-group-stored-tables";
import {
  COMPANION_KEY_COLUMNS,
  COMPANION_LOCALE_COLUMN,
  COMPANION_OPTIONAL_STRUCTURAL_COLUMNS,
  COMPANION_PARENT_COLUMN,
  COMPANION_STRUCTURAL_COLUMNS,
} from "../../i18n/companion-columns";
import { appLanguageOrder } from "../../i18n/configured-locales";
import { joinRetries } from "../../i18n/migration/archive-preflight";
import {
  companionUniqueIndexName,
  translatedColumnNames,
} from "../../i18n/migration/companion-unique-indexes";
import { ddlType } from "../../i18n/migration/ddl-types";
import { ensureI18nArchive } from "../../i18n/migration/ensure-archive";
import { fieldToLocalizedColumnSpec } from "../../i18n/migration/field-to-column-spec";
import {
  fieldsTranslatedThrough,
  retypedCompanionColumns,
} from "../../i18n/migration/plan-companion-type-change";
import {
  mainTableFields,
  storesPerLanguage,
} from "../../i18n/per-language-storage";
import {
  companionColumnNames,
  companionTableExists,
  liveColumnsOf,
} from "../../i18n/runtime/companion-io";
import { hasTranslationColumn } from "../../i18n/shared-structure";
import type { VersionsWhereCondition } from "../../versions/db-api";
import { snapshotRecord } from "../../versions/shared-publish-base";
import { WORKING_DRAFT_SHAPE } from "../../versions/versions-repository";
import { busyTableBounds, type BusyTableBounds } from "../busy-table/bounds";
import { type BusyTableRun, runUnitInTries } from "../busy-table/run-unit";
import { boundedStopRecord } from "../busy-table/stopped-record";
import { unresolvedAttempts } from "../events/migration-state";
import { SchemaEventsRepository } from "../events/schema-events-repository";
import type { FieldMoveRequest, MoveEntity } from "../field-moves/check-move";
import { movesFileFacts, planMovingEntity } from "../field-moves/entity-moves";
import { keptValuesOf, type KeptValues } from "../field-moves/kept-values";
import {
  heldValueAt,
  holdsValueAt,
  repeatedValuesAt,
  type MoveColumn,
} from "../field-moves/move-statements";
import { movedColumnSentences } from "../field-moves/moved-column-facts";
import type { EntityMoves } from "../field-moves/plan-moves";
import { checksumOf } from "../migrate/applied-checksums";
import { migrationDriftError, type DriftItem } from "../migrate/drift-error";
import {
  applyFailedError,
  assertNotPartiallyApplied,
  isConcurrentRun,
  reconcileFile,
  recordAlreadyApplied,
  recordRunInTransaction,
  runRecordedAttempt,
  snapshotsEquivalent,
  toDriftItem,
} from "../migrate/drift-reconcile";
import { groupMigrationFiles } from "../migrate/migration-groups";
import { refuseRequiredColumnsOverNulls } from "../migrate/required-column-guard";
import { resolveMigration } from "../migrate/resolve";
import { marksNoTransaction, splitSqlStatements } from "../migrate/split-sql";
import { parseSqlSections } from "../migrate/sql-sections";
import { tablesChangedIn } from "../migrate/statement-targets";
import {
  appMigrationInputs,
  type AppMigrationInputsArgs,
  type HeldEntity,
} from "../migrate-create/app-migration-inputs";
import {
  buildDesiredSnapshotFromConfig,
  generateMigration,
  type AddedStatements,
  type GenerateArgs,
} from "../migrate-create/generate";
import {
  isOlderFormatSnapshot,
  type LatestSnapshot,
  loadLatestSnapshot,
  newestSnapshotName,
  parseSnapshotFile,
} from "../migrate-create/snapshot-io";
import {
  assertWriterHold,
  isWriterOvertaken,
  WRITER_HOLD_LOST_REASON,
} from "../migrate-create/writer-hold";
import { readRecordedElementsOn } from "../ownership/dependent-elements";
import { describes } from "../ownership/recorded-drift";
import {
  databaseRemovedElementsSources,
  fieldOfColumn,
  readingOthersElements,
  refuseRemovingOthersElements,
  withoutOthersElements,
} from "../ownership/removed-elements";
import {
  countRowsBreakingNotNull,
  querySqlRows,
} from "../pipeline/classifier/count-helpers";
import { diffSnapshots } from "../pipeline/diff/diff";
import { introspectLiveSnapshot } from "../pipeline/diff/introspect-live";
import type {
  ColumnSpec,
  ForeignKeySpec,
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../pipeline/diff/types";
import {
  readForeignKeyTargets,
  readIndexColumns,
  readIndexUniqueness,
  readUniqueIndexesByColumn,
  uniqueIndexNames,
} from "../pipeline/live-table-facts";
import { validateDefaultValue } from "../pipeline/pre-cleanup/validate-default";
import type { RenameCandidate } from "../pipeline/pushschema-pipeline-interfaces";
import { builtByFor } from "../pipeline/registered-collections";
import { generateStatements } from "../pipeline/sql-templates/index";
import { plainMysqlEquivalents } from "../pipeline/sql-templates/mysql-live-restate";
import type {
  ColumnResolution,
  PerLanguageColumn,
} from "../pipeline/sql-templates/resolution-statements";
import { identifierKey } from "../rename-target";
import {
  classifyFieldKind,
  columnsDeclaredBy,
  fieldsStoredOnRow,
  getColumnDescriptor,
  junctionTableNameFor,
  toSnakeCase,
  usesJunctionTable,
  type ColumnOrigin,
} from "../services/field-column-descriptor";
import {
  refuseUniqueOnList,
  uniquenessCanBeAnIndex,
  uniquenessNotEnforceableError,
} from "../services/index-name";
import { loadUiSchema } from "../ui-schema/loader";
import { uiToMinimal } from "../ui-schema/merge";
import { mutateManifest, type ManifestKind } from "../ui-schema/mutate";
import {
  entityLabel,
  fieldTypeChangesOf,
  perLanguageAfter,
  perLanguageBefore,
  refuseFieldTypeChanges,
} from "../value-conversion/type-change/field-type-changes";

import { asBuilderSaveDrift } from "./builder-save-drift";
import {
  type ConfirmedDeletion,
  type DeletionHold,
  deletionHoldOf,
  isDeletionCountRefusal,
} from "./deletion-counts";
import {
  recordFileRoadSave,
  type FileRoadSaveEvent,
} from "./file-road-journal";
import { nextSteps, partlyAppliedChange } from "./landing-push";
import {
  defaultLanguage,
  entriesToSettleBeforeChange,
  keptPerLanguage,
  madeRequired,
  perLanguageColumn,
  fillValueOf,
  refuseDeleteAtThreshold,
  sourceColumn,
} from "./per-language-answers";
import {
  type SaveHoldScope,
  saveHoldScope,
  withRegistryTable,
} from "./save-hold";
import {
  type LeftSave,
  openSaveRecords,
  recordSaveStarted,
  refuseBesideLeftSaves,
  standingRecordHandle,
  withSaveRecords,
  type StartedSave,
} from "./save-in-progress";
import { lockSchemaSaver, recordSchemaSave } from "./schema-activity";
import {
  appliedFieldsOf,
  appliedRenames,
  askedChanges,
  fieldsWith,
  judgeStoppedSave,
  standsAs,
  stoppedSaveError,
  withSettleFailure,
  type StoppedChange,
} from "./stopped-save";

/** What the writer works with: the app's database, config and folders. */
export interface CollectionSaveDeps {
  adapter: DrizzleAdapter;
  /** The config the app runs with, plugin contributions folded in. */
  config: AppMigrationInputsArgs["config"];
  deferredExtends?: AppMigrationInputsArgs["deferredExtends"];
  /** The project root, which `db.uiSchemaFile` is resolved against. */
  projectRoot: string;
  /** Absolute path to `db.migrationsDir`. */
  migrationsDir: string;
  /**
   * The database the app's saves write to, as a save's record that it is in progress names it
   * (`savedDatabase`). Unknown where not given, which the commands reading the record take as
   * this machine's database.
   */
  database?: string;
  /** Whether a save runs its migration here: in development. */
  applies: boolean;
  logger: {
    info(m: string): void;
    warn(m: string): void;
    error(m: string): void;
  };
}

/**
 * What the app's service registration knows of a save's writer: everything
 * but the database, the logger and whether saves run here, which the service
 * saving supplies.
 */
export type BuilderSaveSetup = Omit<
  CollectionSaveDeps,
  "adapter" | "logger" | "applies"
>;

/** One save of one collection. */
export interface CollectionSave {
  /**
   * The kind of entity saved: a collection when absent. The writer reads
   * everything that tells the kinds apart from `SAVE_KINDS`.
   */
  kind?: AddressKind;
  slug: string;
  /** The collection as it stood before the save; null for a create. */
  previous: UiSchemaEntity | null;
  /** The collection after the save; null when the save deletes it. */
  entity: UiSchemaEntity | null;
  /** The change in a word or two, for the file name: `create`, `update`, `delete`. */
  change: string;
  /**
   * The columns whose conversion the person confirmed in the save's review
   * (`previewCollectionSave`): a save converts no column it was not shown to.
   */
  acknowledgedConversions?: readonly string[];
  /**
   * How many values of each removed field the person confirmed deleting, in the save's review.
   * Where given, the save counts them again in the file that deletes them, with other writes held
   * on PostgreSQL and SQLite, and deletes only where every count still matches
   * (`deletionHoldOf`); absent, it deletes as it always has.
   */
  confirmedDeletions?: readonly ConfirmedDeletion[];
  /**
   * The registry row's migration status before the save, where the caller read the row: a field
   * type change while the definition still awaits its migration is refused, since the columns do
   * not hold what the definition says yet. Absent, the history checks are what stand for it.
   */
  migrationStatus?: string | null;
  /**
   * The statements that take the collection's many-to-many junction tables
   * from before the save to after it, and back
   * (`DynamicCollectionService.junctionStatements`): written into the change's
   * file, since the generator writes no junction table.
   */
  junctions?: { up: readonly string[]; down: readonly string[] };
  /**
   * The collection's relationship foreign keys before the save and after it
   * (`DynamicCollectionService.relationshipForeignKeys`), which the column
   * mapping does not describe: a table the save creates is declared with
   * them, and an existing one has each removed or changed key dropped and
   * each new or changed one added, as the Builder's own DDL does. SQLite
   * cannot alter a key, so there, as in the Builder, only a new table gets
   * them.
   */
  keys?: {
    before: readonly ForeignKeySpec[];
    after: readonly ForeignKeySpec[];
  };
  /**
   * The person's answer, field by field, to rows that do not fit a field this
   * save makes required: fill them with a value, or delete them. Written into
   * the change's file between the column's creation and its NOT NULL, and
   * named in the review (`previewCollectionSave`). Making the field optional
   * instead is the definition's own business, and needs nothing here.
   */
  resolutions?: ReadonlyArray<
    | { column: string; kind: "fill"; value: unknown }
    | { column: string; kind: "delete_nonconforming" }
  >;
  /**
   * A Single's one row given the default each field new to its table states (`singleRowFills`):
   * written into the change's file as a fill, and the column left as its field declares it.
   * Accepted for a Single alone, whose table holds one row; a collection's rows are settled only
   * by the person's own answer (`resolutions`).
   */
  rowFills?: ReadonlyArray<{ column: string; value: unknown }>;
  /**
   * The other collections deleted with this one: gone from the definition
   * the save writes, so the links between them do not hold this one's delete
   * back. Each still gets a migration of its own.
   */
  removedTogether?: readonly string[];
  /** The fields the person renamed, by name: written as renames, keeping their values. */
  renamedFields?: ReadonlyArray<{ from: string; to: string }>;
  /**
   * The fields the person moved into or out of a group, by path before and after: each entry's
   * value is carried to where the field now is by the file's own statements (`planEntityMoves`),
   * and a move that cannot keep them is refused before anything is written.
   */
  moves?: readonly FieldMoveRequest[];
  /**
   * Who uses each field group, by slug, as the person saving may know them: a move into or out of
   * one is refused naming them (`checkMove`). Read for a save that moves fields only.
   */
  fieldGroupUsers?: MoveEntity["fieldGroupUsers"];
  /** Override the clock for tests. */
  now?: Date;
}

/** What tells one kind's save apart from another's. */
interface SaveKind {
  kind: AddressKind;
  /** The definition's list of the kind, which is also the generator's. */
  manifest: ManifestKind;
  /** How the kind's table is named (`uiToMinimal`). */
  prefix: "dc_" | "single_" | typeof STORAGE_FORMAT.tablePrefix;
  /** The column rule the kind's Builder creator applies (`builtByFor`). */
  builtBy: ColumnOrigin;
}

/**
 * Each kind's save, as the writer reads it. One table, so a save of a Single
 * or a field group takes its definition list, table name and column rule from
 * the same place a collection's does, and nothing in the writer names a kind
 * on its own.
 */
const SAVE_KINDS: Record<AddressKind, SaveKind> = {
  collection: {
    kind: "collection",
    manifest: "collections",
    prefix: "dc_",
    builtBy: builtByFor("collection", true),
  },
  single: {
    kind: "single",
    manifest: "singles",
    prefix: "single_",
    builtBy: builtByFor("single", true),
  },
  fieldGroup: {
    kind: "fieldGroup",
    manifest: "components",
    prefix: STORAGE_FORMAT.tablePrefix,
    builtBy: builtByFor("fieldGroup", true),
  },
};

/** Where an entity of `kind` is kept: its definition's list and its table's prefix. */
export function saveKindOf(kind: AddressKind): {
  manifest: SaveKind["manifest"];
  prefix: SaveKind["prefix"];
  builtBy: SaveKind["builtBy"];
} {
  const { manifest, prefix, builtBy } = SAVE_KINDS[kind];
  return { manifest, prefix, builtBy };
}

/** The kind of entity `save` writes. */
function kindOf(save: CollectionSave): SaveKind {
  return SAVE_KINDS[save.kind ?? "collection"];
}

/** What a save wrote. */
export interface CollectionSaveResult {
  /** The migration files the save wrote, in run order. */
  files: string[];
  /** Whether they were run and recorded applied here. */
  applied: boolean;
  /**
   * Where they were kept, recorded applied nowhere (`applied` false): the one a
   * `migrate:resolve` checks against the database (`checkedFileOf`), or null where none has a
   * snapshot.
   */
  checked?: string | null;
  /**
   * With `journal: "caller"`, where the file ran here: the save's journal row, left for the
   * caller to write once its own check of the create has decided how it went
   * (`recordFileRoadOutcome`). Absent where no file ran, so no row is owed.
   */
  journalEvent?: FileRoadSaveEvent;
  /**
   * Where a push stopped part way and settling what of it applied failed: that failure, for the
   * caller to tell after the push's own (`partWayPush`). The save is left as far as it got.
   */
  settleFailure?: unknown;
}

/**
 * Write the save's definition and migration and, in development, run it. See
 * the module comment for the order and what a failure leaves.
 */
export async function writeCollectionSave(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  options: {
    /**
     * The history checks ran already (`checkSaveHistory`), before work the
     * caller did first.
     */
    historyChecked?: boolean;
    /**
     * What applies the change in development instead of the file's
     * statements: a translated collection's push, which carries its values
     * across a translation change as the file's companions cannot yet. Once
     * it has run, each written file is recorded applied where the database
     * stands as its snapshot says, and the save is refused, its files kept,
     * where it does not.
     *
     * It answers `"partly-applied"` where it changed the database and then
     * failed part way: the files are kept, as the change they describe has
     * partly run, and recorded applied nowhere, so the next `nextly migrate`
     * names them rather than the database holding a change no file records.
     */
    appliedBy?: () => Promise<void | "partly-applied" | "unchanged">;
    /**
     * Outside development, the change made here once its files are written,
     * as a field group's or a Single's own DDL makes it (a collection's
     * leaves it to the deploy's `nextly migrate`). A failure withdraws the
     * files, as one in development does, so the deploy never applies a change
     * that was refused; `"partly-applied"` keeps them, recorded nowhere.
     */
    appliedAfter?: () => Promise<void | "partly-applied">;
    /**
     * In development, work done inside the transaction that records the save's files applied,
     * after their ledger rows: a caller's registry write, so the ledger rows and the registry row
     * commit or roll back together. It joins that transaction through the adapter, as
     * `nextly migrate`'s registry rows do (`writesInFileTransaction`).
     *
     * Where the file runs, that is the last file's own transaction, so the change commits with
     * them too, and a failed write is withdrawn as a failed statement is (`undoUnapplied`); a file
     * run outside a transaction has none to join, and the work then runs on its own after the
     * file. Where a push applies the change (`appliedBy`), it is the transaction that records the
     * pushed files (`recordWhatWasPushed`): the push has committed by then, so a failure there
     * keeps the files, recorded applied nowhere, and is thrown as a change that failed part way.
     */
    inLastTransaction?: () => Promise<void>;
    /**
     * With `appliedBy`, the push builds the whole table again from the definition (a Single's
     * save over its missing table): a table the database lacks is then the push's to build, not
     * drift. Anywhere else a missing table is drift, as `nextly migrate` judges it.
     */
    buildsWholeTable?: boolean;
    /**
     * The caller's registry write for a save that stopped part way, once it is settled to what of
     * it the database holds (`settleStoppedSave`): handed the report, it writes the entity's row
     * with the fields the report names applied (`appliedFieldsOf`). Where it is given, a part-way
     * stop the settle can judge is recorded as far as it got and thrown as the report; where it
     * is not, or the stop cannot be judged, its files are kept as before.
     */
    onSettled?: (report: readonly StoppedChange[]) => Promise<void>;
    /**
     * The caller's work that writes ahead of the save's own writes (a field leaving translation's
     * archive): run once every check the save makes before anything is written has passed (its
     * history, its plan, its type changes, the translations table's drift), and before the first
     * write, so a save refused by any of them has written nothing.
     */
    beforeWrite?: () => Promise<void>;
    /**
     * The caller's hold of the collection for a save that deletes values (`saveHoldScope`),
     * kept past this save until the caller has written the registry row, and let go by it. Absent,
     * the save keeps its own, let go when it returns.
     */
    holdScope?: SaveHoldScope | undefined;
    /**
     * Who writes the journal row of a save that runs its file: the save, in the file's last
     * transaction (the default), or `"caller"`, for a create whose caller checks the table the
     * file built after the save returns and can still record it failed. The save then writes no
     * row and hands back its event (`journalEvent`), and the caller records the outcome its check
     * decides, so the row never says done for a create the registry records as failed.
     */
    journal?: "caller";
  } = {}
): Promise<CollectionSaveResult> {
  // A drift refusal leaves the save's files withdrawn, so it is told with the Builder's way on.
  try {
    return await writeCollectionSaveOnce(deps, save, options);
  } catch (error) {
    throw asBuilderSaveDrift(error);
  }
}

/** `writeCollectionSave`'s save, made once. */
async function writeCollectionSaveOnce(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  options: Parameters<typeof writeCollectionSave>[2] = {}
): Promise<CollectionSaveResult> {
  // The save's hold where it deletes values, the caller's or, without one, its own until it returns.
  const scope = options.holdScope ?? saveHoldScope(deps.logger);
  try {
    return await writeCollectionSaveHeld(deps, save, options, scope);
  } finally {
    if (options.holdScope === undefined) await scope.end();
  }
}

/** `writeCollectionSave`'s save, made once, its hold taken through `scope` where it deletes values. */
async function writeCollectionSaveHeld(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  options: NonNullable<Parameters<typeof writeCollectionSave>[2]>,
  scope: SaveHoldScope
): Promise<CollectionSaveResult> {
  // The save's record that it is in progress is cleared when this scope ends, or the caller's
  // where one is open around it (`withSaveRecords`), as its outcome allows.
  return withSaveRecords(async () => {
    const bounds = boundsFor(deps);
    // The save's journal row on the file road: its id, chosen once so a write tried again
    // writes it once, and when the save began, the row's start.
    const journalEvent = { id: randomUUID(), startedAt: Date.now() };
    // The save's activity row, written with the caller's registry write in the
    // transaction that records the files where they run in one, so the row
    // commits with the save or not at all (`schema-activity`).
    const inLastTransaction = async () => {
      await recordSchemaSave(deps.adapter, save);
      await options.inLastTransaction?.();
    };
    const written = await writeSave(deps, save, {
      ...options,
      // The file runs here, planned from the history: a translations table
      // the history does not describe would meet statements written for
      // another one.
      runsFile: deps.applies && options.appliedBy === undefined,
      pushes: deps.applies && options.appliedBy !== undefined,
    });
    // Once a push has run, the database changed outside the files: they stay.
    let pushed = false;
    try {
      if (deps.applies && options.appliedBy !== undefined) {
        // Judged before the push, as the file road's reconcile judges a file before its statements:
        // a push over a table the history does not describe would change it and leave the files
        // unrecordable.
        await refuseDriftBeforePush(deps, written.files, written.table, {
          buildsWholeTable: options.buildsWholeTable === true,
        });
        // The counts the person confirmed, compared just before the push: no transaction of the
        // save's holds a push's statements, so on MySQL the collection is held from the count
        // until the push has ended (`comparedThenApplied`).
        const { appliedBy } = options;
        const applied = await comparedThenApplied(
          deps,
          save,
          written.table,
          () => appliedBy(),
          scope
        );
        // `"unchanged"`: nothing was pushed (an update of settings alone), so a failure recording
        // the files leaves nothing applied, and they are withdrawn as before any change.
        pushed = applied !== "unchanged";
        if (applied === "partly-applied") {
          return await afterPartWayPush(deps, save, written, options.onSettled);
        }
        await recordWhatWasPushed(deps, written, inLastTransaction, pushed);
      } else if (deps.applies) {
        // A translated entity's file archives the languages it takes out of translation into
        // `nextly_i18n_archive`, which a database `nextly migrate` has not prepared lacks. Made
        // ready here, under the schema lock the file's statements run under.
        if (save.previous?.localized === true) {
          await ensureI18nArchive(
            deps.adapter,
            deps.adapter.getCapabilities().dialect
          );
        }
        // Where the caller writes the registry row after the file, the hold lasts until it does.
        const hold = await heldForFileRoad(
          deps,
          deletionHoldOfSave(deps, save, written.table),
          scope,
          options.inLastTransaction !== undefined
        );
        await scope.during(() =>
          runWritten(
            deps,
            written.files,
            written.table,
            bounds,
            // A save that runs its file writes no journal row through a push, so its own is
            // written here, in the file's last transaction, and lists a create as an edit is:
            // after the save's other writes there, so one that fails leaves no row behind it.
            // A caller that records the outcome itself (`journal: "caller"`) is handed the event.
            async () => {
              await inLastTransaction();
              if (options.journal !== "caller") {
                await recordFileRoadSave(deps.adapter, save, journalEvent);
              }
            },
            hold
          )
        );
        if (options.journal === "caller") {
          return { ...(await finishedResult(deps, written)), journalEvent };
        }
      } else {
        pushed = await applyAfterWrite(deps, save, written, scope, options);
      }
      return finishedResult(deps, written);
    } catch (error) {
      if (!pushed) {
        await settleOrUndoThenThrow(
          deps,
          save,
          written,
          error,
          options.onSettled
        );
      }
      throw error;
    }
  }, deps.logger);
}

/**
 * Outside development, once the save's files are written: the caller's own
 * change made where it makes one (`appliedAfter`), with the counts the person
 * confirmed compared just before it, as before a push, and held the same way
 * on MySQL (`comparedThenApplied`); otherwise the files wait for the deploy's
 * `nextly migrate`. Either way the save is made, with no transaction of its
 * own to record it in, so its activity row is written once it has
 * (`schema-activity`); one whose change failed part way is not recorded.
 * Answers whether the database was changed outside the files.
 */
async function applyAfterWrite(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: WrittenSave,
  scope: SaveHoldScope,
  options: NonNullable<Parameters<typeof writeCollectionSave>[2]>
): Promise<boolean> {
  const { appliedAfter } = options;
  if (appliedAfter === undefined) {
    await recordSchemaSave(deps.adapter, save);
    return false;
  }
  const applied = await comparedThenApplied(
    deps,
    save,
    written.table,
    () => appliedAfter(),
    scope
  );
  if (applied === "partly-applied") written.started.left();
  else await recordSchemaSave(deps.adapter, save);
  return true;
}

/** What `writeSave` wrote, as the settle of a stopped save reads it. */
type WrittenSave = Awaited<ReturnType<typeof writeSave>>;

/**
 * After a save whose files did not all apply: a file that stopped part way is settled to what of
 * it applied, where the caller records the registry row of it (`settleThenThrow`); one this cannot
 * judge, or any other failure, has what the save wrote withdrawn or kept as before
 * (`undoThenThrow`). Throws in every case.
 */
async function settleOrUndoThenThrow(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: WrittenSave,
  error: unknown,
  onSettled: ((report: readonly StoppedChange[]) => Promise<void>) | undefined
): Promise<never> {
  if (onSettled !== undefined && partlyApplied(error)) {
    await settleThenThrow(deps, save, written, error, onSettled);
  }
  return undoThenThrow(error, [
    { files: written.names, undo: () => written.undo(error, true) },
  ]);
}

/**
 * Settle a save whose file stopped part way (`settleStoppedSave`) and throw the report of it, the
 * record that it is in progress cleared. Where the stop cannot be judged nothing is written and
 * this returns, for the caller's own handling. Where what the settle writes fails, the save is
 * left as far as it got, its record kept for the next settle, and the stop's own failure is thrown
 * with the settle's after it (`withSettleFailure`), never in its place.
 */
async function settleThenThrow(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: WrittenSave,
  failure: unknown,
  onSettled: (report: readonly StoppedChange[]) => Promise<void>
): Promise<void> {
  let report: StoppedChange[] | undefined;
  try {
    report = await settleStoppedSave(deps, save, written, onSettled);
  } catch (settleFailure) {
    written.started.left();
    deps.logger.error(
      `The save of "${save.slug}" stopped part way, and recording what of it applied failed: ${
        settleFailure instanceof Error
          ? settleFailure.message
          : String(settleFailure)
      }`
    );
    throw withSettleFailure(failure, settleFailure);
  }
  if (report === undefined) return;
  written.started.settled();
  throw stoppedSaveError(save.slug, report, failure);
}

/**
 * After a push that changed the database and then failed part way: the save settled to what of it
 * applied and the report thrown, where the caller records the registry row of it (`onSettled`).
 * Where it does not, or the stop cannot be judged, the files are kept recorded applied nowhere, for
 * the push's own failure to name (`partWayPush`); where the settle's writes fail, they are kept
 * with that failure (`settleFailure`), for the caller to tell after the push's own. Either way
 * nothing records what committed, so the record that the save is in progress stays.
 */
async function afterPartWayPush(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: WrittenSave,
  onSettled: ((report: readonly StoppedChange[]) => Promise<void>) | undefined
): Promise<CollectionSaveResult> {
  let report: StoppedChange[] | undefined;
  try {
    report =
      onSettled === undefined
        ? undefined
        : await settleStoppedSave(deps, save, written, onSettled);
  } catch (settleFailure) {
    written.started.left();
    return { ...(await keptResult(deps, written)), settleFailure };
  }
  if (report === undefined) {
    written.started.left();
    return keptResult(deps, written);
  }
  written.started.settled();
  // The push's own failure stays with its caller, which the report replaces: it names the field
  // changes, and the push's statements stay in the log of the push.
  throw stoppedSaveError(save.slug, report, undefined);
}

/**
 * What the settle of a stopped save reads of the save's write: its files, its table, and its
 * record, which it amends to say what it writes before writing it. A save's own write, or the
 * record of one the process left part-way (`standingRecordHandle`).
 */
type StoppedWrite = {
  files: SaveFiles;
  table: string;
  started: Pick<StartedSave, "filesWritten" | "rewriting">;
};

/** A stopped save judged (`judgedStop`): each change applied or not, and the entity with the applied ones. */
type JudgedStop = NonNullable<Awaited<ReturnType<typeof judgedStop>>>;

/**
 * Settle a save that stopped part way to what of it the database holds. Each change the save asked
 * for is judged from the entity's live table (`judgeStoppedSave`), and the shape that judgement
 * arrives at is proven against the whole table before anything is written. Then the save's file
 * and snapshot are replaced by a file written for exactly the changes that applied, and the
 * definition is brought to that shape. The file is compared with the live table again and recorded
 * applied, the ledger's attempt at the stopped file cleared, and the row written by `onSettled`,
 * the caller's registry write, all in one transaction. Answers the report.
 *
 * Undefined, with nothing written, where the save is not one this can judge (`judgeableStop`), or
 * the table stands as no judgement explains. A failure reading what it judges from is answered
 * the same way, as nothing has been written yet. The stopped file and its snapshot are set aside,
 * not deleted, until the replacement is recorded. Any later failure, the transaction's included,
 * puts them and the definition back as the save left them, so the stop stays as it was for
 * `nextly migrate:resolve`, and is thrown; one overtaken by another writer once the folder holds
 * something new keeps them set aside instead, named in its refusal.
 */
async function settleStoppedSave(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: StoppedWrite,
  onSettled: (report: readonly StoppedChange[]) => Promise<void>,
  options: {
    /** The judgement, where the caller made it already (`judgeLeftStop`). */
    judged?: JudgedStop;
    /**
     * Leave the definition file as it is: one edited since the save stopped, which the settle never
     * writes over. The replacement and its snapshot are written for what applied, so the next
     * `migrate:create` plans the difference.
     */
    keepDefinition?: boolean;
    /**
     * Keep the stopped file set aside once the replacement is recorded, rather than remove it:
     * `nextly migrate`'s settle, which removes no migration file, writing for a save stopped inside
     * its file under a name no listing reads, for the person to compare and remove.
     */
    keepAside?: boolean;
  } = {}
): Promise<StoppedChange[] | undefined> {
  const stop = options.judged ?? (await judgedOrNone(deps, save, written));
  if (stop === undefined) return undefined;
  const definitionPath = resolve(deps.projectRoot, deps.config.db.uiSchemaFile);
  // The definition as the save left it, put back where the replacement cannot be recorded.
  const definitionLeft = await readIfPresent(definitionPath);
  const stopped = written.files.change;
  const replacement: string[] = [];
  // The folder once the stopped file is set aside: an overtaken settle puts it back only where
  // nothing is new against this, so nothing of the settle's can be standing beside it.
  let sqlAside: string[] = [];
  let snapshotsAside: string[] = [];
  // Only while the save still holds the migration folder: one stalled past its lease while it
  // judged the stop, with another writer since, moves nothing in it, and is refused with the stop
  // left as the save left it.
  await assertWriterHold(deps.migrationsDir);
  // Puts the record back as the stop left it, once it has been brought to the replacement.
  let recordBack: (() => Promise<void>) | undefined;
  try {
    // Set aside, never deleted, while the settle's outcome is uncertain: under a name no migration
    // listing reads, so a stop or an overtaking writer anywhere after leaves it on disk.
    for (const filename of stopped) await setAside(deps, filename);
    sqlAside = await sqlFiles(deps.migrationsDir);
    snapshotsAside = await snapshotFiles(deps.migrationsDir);
    const settled = settledSaveOf(save, stop.applied, stop.report);
    const plan = await planSave(deps, settled);
    // The record says what the settle writes before it writes it: the applied shape, and the
    // moment the replacement is named for. A process stopped after the definition's write then
    // leaves a record a later settle judges against what is there, not the shape first asked for.
    recordBack = await written.started.rewriting({
      definitionAfter: serializeUiSchema(plan.next),
      filesAt: (settled.now ?? new Date()).toISOString(),
    });
    const files = await writeFiles(deps, settled, plan, async names => {
      replacement.push(...names);
      await written.started.filesWritten(names);
    });
    // The definition once the replacement and its snapshot are in place, as every save writes it,
    // and only while the save still holds the migration folder: never one edited since the stop.
    await writeDefinitionUnlessKept(
      deps,
      definitionPath,
      plan.next,
      options.keepDefinition === true,
      definitionLeft
    );
    // Compared with the live table before it is recorded, as a pushed save's files are.
    const units = await verifiedUnits(deps, files, plan.table);
    // The replacement recorded applied, the ledger's attempt at the stopped file cleared and the
    // registry row written, in one transaction: the registry write joins it through the adapter,
    // so a failure of any of them records none, and the stop is put back as it was.
    await deps.adapter.transaction(async tx => {
      const repo = new SchemaEventsRepository(
        tx.getDrizzle(),
        deps.adapter.getCapabilities().dialect
      );
      await recordUnits(units, repo);
      for (const filename of stopped) {
        await settleAttempts(deps, repo, filename);
      }
      await onSettled(stop.report);
    });
  } catch (error) {
    // The record as the stop left it, with the save it describes, wherever the stop is left: put
    // back, or set aside for the stop to be settled again.
    const recordPutBack = () =>
      recordBack?.().catch((recordError: unknown) => {
        deps.logger.error(
          `The stopped save's record could not be put back: ${
            recordError instanceof Error
              ? recordError.message
              : String(recordError)
          }`
        );
      });
    // Overtaken by another writer, the folder may hold the settle's replacement, published before
    // its generation was refused and so never named, or the other writer's files, and nothing
    // tells them apart: the stopped file stays set aside, with the record that the save is in
    // progress, for the stop to be settled again with nothing lost. Only where nothing is new
    // since it was set aside is it put back. Any other failure puts it back.
    const keptAside =
      isWriterOvertaken(error) &&
      (replacement.length > 0 ||
        (await folderGrewSince(deps, sqlAside, snapshotsAside)));
    if (keptAside) {
      await recordPutBack();
      throw keptAsideError(error, stopped);
    }
    await putBack(
      deps,
      { definition: definitionLeft, files: stopped },
      replacement,
      definitionPath
    );
    await recordPutBack();
    throw error;
  }
  await afterReplacementRecorded(deps, stopped, options.keepAside === true);
  return stop.report;
}

/**
 * The stopped save judged (`judgedStop`), or undefined where it cannot be, a failure to read logged.
 * Not judged where the entity keeps translatable values per language: a save that stops while its
 * process lives is left as it is there, its files kept.
 */
async function judgedOrNone(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  written: StoppedWrite
): Promise<JudgedStop | undefined> {
  const keptPerLanguage = [save.previous, save.entity].some(
    entity => entity !== null && storesPerLanguage(entity)
  );
  if (keptPerLanguage) return undefined;
  try {
    return await judgedStop(deps, save, written.files, written.table);
  } catch (error) {
    deps.logger.warn(
      `The save of "${save.slug}" stopped part way, and what of it applied could not be judged: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return undefined;
  }
}

/** The definition written held (`writeDefinitionHeld`), unless the settle keeps the one standing. */
async function writeDefinitionUnlessKept(
  deps: CollectionSaveDeps,
  definitionPath: string,
  next: Parameters<typeof writeDefinitionHeld>[2],
  kept: boolean,
  /** The definition as this settle found it, before the replacement was written. */
  asFound: string | undefined
): Promise<void> {
  if (kept) return;
  // Read again at the write: one edited while the replacement was written is kept as it is, and
  // differs from what the database now holds, which the next `migrate:create` plans.
  if ((await readIfPresent(definitionPath)) !== asFound) {
    deps.logger.warn(
      `${definitionPath} was changed while the stopped save was settled, so it is left as it is.`
    );
    return;
  }
  await writeDefinitionHeld(deps, definitionPath, next);
}

/**
 * Once the replacement is recorded: the stopped files set aside go, or stay set aside where the
 * settle keeps them (`keepAside`). One that cannot be removed is no migration any listing reads,
 * and is named in the log.
 */
async function afterReplacementRecorded(
  deps: CollectionSaveDeps,
  stopped: readonly string[],
  keepAside: boolean
): Promise<void> {
  if (keepAside) {
    deps.logger.warn(
      `The stopped migration is kept set aside as ${stopped.map(asideName).join(", ")}, beside the file written for what of it applied: no migration listing reads it.`
    );
    return;
  }
  for (const filename of stopped) {
    await dropAside(deps, filename).catch((error: unknown) =>
      deps.logger.warn(
        `The stopped migration set aside as ${asideName(filename)} could not be removed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    );
  }
}

/** The name a stopped migration file is set aside under: one no migration listing reads. */
function asideName(filename: string): string {
  return `${filename}.stopped`;
}

/**
 * Set a stopped migration file and its snapshot aside, under names no listing reads: kept on disk,
 * never deleted, for a settle that removes no migration file (`nextly migrate`'s).
 */
export async function setAside(
  deps: Pick<CollectionSaveDeps, "migrationsDir">,
  filename: string
): Promise<void> {
  await rename(
    join(deps.migrationsDir, filename),
    join(deps.migrationsDir, asideName(filename))
  );
  const snapshot = snapshotPathOf(deps, filename);
  if (existsSync(snapshot)) await rename(snapshot, asideName(snapshot));
}

/** Put a stopped migration file and its snapshot back from where they were set aside. */
export async function restoreAside(
  deps: Pick<CollectionSaveDeps, "migrationsDir">,
  filename: string
): Promise<void> {
  await rename(
    join(deps.migrationsDir, asideName(filename)),
    join(deps.migrationsDir, filename)
  );
  const snapshot = snapshotPathOf(deps, filename);
  if (existsSync(asideName(snapshot))) {
    await rename(asideName(snapshot), snapshot);
  }
}

/** Remove a stopped migration file and its snapshot from where they were set aside. */
async function dropAside(
  deps: CollectionSaveDeps,
  filename: string
): Promise<void> {
  await rm(join(deps.migrationsDir, asideName(filename)), { force: true });
  await rm(asideName(snapshotPathOf(deps, filename)), { force: true });
}

/**
 * The refusal of a settle another writer overtook once the folder held something new: the stopped
 * migration kept set aside, named, beside whatever the folder now holds.
 */
function keptAsideError(error: unknown, stopped: readonly string[]): unknown {
  if (!NextlyError.is(error)) return error;
  return NextlyError.serviceUnavailable({
    publicMessage:
      "Another migration writer took this project's migration files while a Builder save that " +
      `stopped part way was being settled. Its stopped migration was kept, set aside as ${stopped
        .map(asideName)
        .join(
          ", "
        )}, beside the files the folder now holds. Compare the newest migrations with ` +
      "it, then rename it back or remove it, and save again.",
    logContext: {
      reason: WRITER_HOLD_LOST_REASON,
      keptAside: stopped.map(asideName),
    },
    cause: error,
  });
}

/**
 * Put a stopped save back as it left itself, after a settle that could not record its
 * replacement: the replacement's files removed, the stopped file and its snapshot renamed back from
 * where they were set aside, and the definition as the save wrote it. A failure here is logged; the settle's own is what is
 * thrown.
 */
async function putBack(
  deps: CollectionSaveDeps,
  left: { definition: string | undefined; files: readonly string[] },
  replacement: readonly string[],
  definitionPath: string
): Promise<void> {
  try {
    for (const filename of replacement) {
      await removeFileAndSnapshot(deps, filename);
    }
    for (const filename of left.files) await restoreAside(deps, filename);
    if (left.definition === undefined) {
      await rm(definitionPath, { force: true });
    } else {
      await writeAtomically(definitionPath, left.definition);
    }
  } catch (error) {
    deps.logger.error(
      `The stopped save's files could not all be put back: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

/**
 * A save the process left part-way inside its migration file on MySQL, which keeps each schema
 * statement it ran, judged from the live tables as a save that stops while its process lives is
 * (`judgedStop`): from what its record names (the entity before and after it, the fields it
 * renames) and its one file. Undefined where it cannot be judged, which leaves the save as it is.
 *
 * - `none`: no change it asked for stands, the table as it started;
 * - `all`: every change stands, only the recording left undone;
 * - `partial`: some stand, which `settle` writes the file and snapshot for, in the stopped file's
 *   place, recorded applied, the definition and the registry row brought to that shape, as for a
 *   save that stopped while its process lived (`settleStoppedSave`).
 */
export async function judgeLeftStop(
  deps: CollectionSaveDeps,
  stopped: {
    kind: AddressKind;
    slug: string;
    previous: UiSchemaEntity;
    entity: UiSchemaEntity;
    renamed: ReadonlyArray<{ from: string; to: string }> | undefined;
    file: string;
    /** Keep the stopped file set aside once the replacement is recorded (`settleStoppedSave`). */
    keepAside?: boolean;
  }
): Promise<LeftStop | undefined> {
  const save: CollectionSave = {
    kind: stopped.kind,
    slug: stopped.slug,
    previous: stopped.previous,
    entity: stopped.entity,
    change: "update",
    ...(stopped.renamed === undefined
      ? {}
      : { renamedFields: stopped.renamed }),
  };
  const files: SaveFiles = { adopt: undefined, change: [stopped.file] };
  let judged: JudgedStop | undefined;
  let table: string;
  try {
    table = await saveTableOf(deps, save);
    judged = await judgedStop(deps, save, files, table);
  } catch (error) {
    deps.logger.warn(
      `A Builder save of "${stopped.slug}" stopped part way, and what of it applied could not be judged: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return undefined;
  }
  if (judged === undefined) return undefined;
  const stop = judged;
  const applied = stop.report.filter(change => change.applied).length;
  if (applied === 0) return { kind: "none", report: stop.report };
  if (applied === stop.report.length) {
    return { kind: "all", report: stop.report };
  }
  return {
    kind: "partial",
    report: stop.report,
    settle: async (record, options) => {
      const report = await settleStoppedSave(
        deps,
        save,
        {
          files,
          table,
          started: standingRecordHandle(deps.adapter, deps.projectRoot, record),
        },
        () => options.writeRow(stop.applied),
        {
          judged: stop,
          keepDefinition: options.keepDefinition,
          keepAside: stopped.keepAside === true,
        }
      );
      // Judged already, so a settle that writes nothing returned no report: none to give.
      if (report === undefined) {
        throw NextlyError.internal({
          logContext: { reason: "left-stop-unsettled", slug: stopped.slug },
        });
      }
      return report;
    },
  };
}

/** What `judgeLeftStop` found of a save the process left part-way inside its file. */
export type LeftStop =
  | { kind: "none"; report: readonly StoppedChange[] }
  | { kind: "all"; report: readonly StoppedChange[] }
  | {
      kind: "partial";
      report: readonly StoppedChange[];
      /**
       * Settle it to what applied: `writeRow` brings the registry row to the applied entity, in
       * the transaction that records the replacement. `keepDefinition` leaves a definition edited
       * since the stop as it is.
       */
      settle(
        record: LeftSave,
        options: {
          writeRow: (applied: UiSchemaEntity) => Promise<void>;
          keepDefinition: boolean;
        }
      ): Promise<readonly StoppedChange[]>;
    };

/**
 * The stopped save judged (`settleStoppedSave`): each change it asked for, applied or not, and the
 * entity with exactly the applied ones, proven to be how the live table stands. Undefined where it
 * cannot be judged.
 */
async function judgedStop(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  files: SaveFiles,
  table: string
): Promise<{ report: StoppedChange[]; applied: UiSchemaEntity } | undefined> {
  const judgeable = judgeableStop(save, files);
  if (judgeable === undefined) return undefined;
  const { previous, entity } = judgeable;
  const asked = askedChanges(
    previous.fields,
    entity.fields,
    save.renamedFields
  );
  if (asked.length === 0) return undefined;
  const current = await loadUiSchema({
    projectRoot: deps.projectRoot,
    uiSchemaFile: deps.config.db.uiSchemaFile,
  });
  const desired = (fields: UiSchemaEntity["fields"]) =>
    desiredTable(deps, save, current, { ...entity, fields }, table);
  // Every change is laid over the entity's own settings as the save asks them: a save whose
  // settings change what the table holds (a status column, say) is not judged.
  const before = await desired(previous.fields);
  if (
    before === undefined ||
    !standsAs(before, await desiredTable(deps, save, current, previous, table))
  ) {
    return undefined;
  }
  const withEach = new Map<string, TableSpec>();
  for (const change of asked) {
    const alone = await desired(
      fieldsWith(
        previous.fields,
        entity.fields,
        asked,
        c => c.field === change.field
      )
    );
    if (alone !== undefined) withEach.set(change.field, alone);
  }
  // Judged against the shapes the save starts from and ends at, which describe what of the table is
  // the entity's own: an element a record names another owner's that either describes stays in.
  const after = await desired(entity.fields);
  const live = await liveJudgedTable(deps, table, storesPerLanguage(entity), [
    before,
    ...(after === undefined ? [] : [after]),
  ]);
  const report = judgeStoppedSave({ asked, live, before, withEach });
  if (report === undefined) return undefined;
  const applied = {
    ...entity,
    fields: appliedFieldsOf(previous.fields, entity.fields, report),
  };
  // The definition with what landed must still be one the manifest schema accepts: a setting the
  // save asked for that names a field that did not land (the title it uses, say) would write a
  // definition no later load reads. Such a stop is left as it stopped (`uiSchemaManifest`, the
  // same reference checks every load runs).
  if (
    !uiSchemaManifest.safeParse(
      withEntity(current, kindOf(save), save.slug, applied)
    ).success
  ) {
    return undefined;
  }
  // The whole table proven, not only the parts each change reaches.
  if (!standsAs(live, await desired(applied.fields))) return undefined;
  return { report, applied };
}

/**
 * The entity before and after a stopped save, where the stop is one its tables' shape alone can
 * judge: an update of one file that does not change where its translatable values are kept,
 * carrying no junction or key statements of its own, and no change of rows (`ownRowChanges`): a
 * fill or delete of rows, which MySQL commits as it runs, so rows it changed before a later
 * statement failed stay changed whatever the table's shape reads as, or a field's move, whose
 * values may stand at either place whatever the shape reads as. A field with
 * no name that holds fields (a group with no name) keeps its fields on the table's row, by their
 * own names, which the judgement does not reach: a save changing one is not judged.
 */
function judgeableStop(
  save: CollectionSave,
  files: SaveFiles
): { previous: UiSchemaEntity; entity: UiSchemaEntity } | undefined {
  const { previous, entity } = save;
  if (previous === null || entity === null) return undefined;
  const oneFile = files.adopt === undefined && files.change.length === 1;
  const changesRows = carriesItsOwnRows(save) || ownRowChanges(save);
  if (!oneFile || changesRows || pastItsTable(previous, entity)) {
    return undefined;
  }
  return { previous, entity };
}

/**
 * Whether a save carries statements of its own beyond the generator's: junction tables, keys,
 * fills or deletes of rows.
 */
function carriesItsOwnRows(save: CollectionSave): boolean {
  const statements = [
    ...(save.junctions?.up ?? []),
    ...(save.junctions?.down ?? []),
    ...(save.resolutions ?? []),
    ...(save.rowFills ?? []),
  ];
  const keysChange =
    save.keys !== undefined &&
    JSON.stringify(save.keys.before) !== JSON.stringify(save.keys.after);
  return statements.length > 0 || keysChange;
}

/**
 * What a settle after the process stopped judges a save by, kept in its record: the fields it
 * renames, and whether its files carry statements of their own, which its tables cannot say were
 * made (`SaveInProgress.renamed`, `ownStatements`).
 */
function stopFactsOf(save: CollectionSave): {
  renamed?: ReadonlyArray<{ from: string; to: string }>;
  ownStatements: boolean;
} {
  return {
    ...(save.renamedFields === undefined
      ? {}
      : { renamed: save.renamedFields }),
    ownStatements: carriesItsOwnRows(save) || ownRowChanges(save),
  };
}

/**
 * Whether a save's files change rows of their own: a fill or a delete of the rows a field it makes
 * required has no value for (`resolutions`, `rowFills`), or a moved field's values. The registry
 * row and the stored schema version every file writes are bookkeeping, not counted.
 */
function ownRowChanges(save: CollectionSave): boolean {
  return (
    (save.resolutions ?? []).length > 0 ||
    (save.rowFills ?? []).length > 0 ||
    (save.moves ?? []).length > 0
  );
}

/**
 * Whether a failed save's own row changes may have stayed whatever its failure says: on MySQL, a
 * save whose file changes rows of its own (`ownRowChanges`). MySQL commits a row statement the
 * moment a schema statement after it starts, so a failure there keeps it; the migration runner runs
 * such a file as one transaction and reports the failure as rolled back whole (its attempt recorded
 * `rolled_back`, no statements counted), so its word is not taken. Such a file is kept, never
 * withdrawn, failing closed where the failure came before the rows changed. Narrowed once the
 * runner reports the statements it made lasting.
 */
function rowsMayHaveStayed(
  deps: CollectionSaveDeps,
  save: CollectionSave
): boolean {
  return (
    deps.adapter.getCapabilities().dialect === "mysql" && ownRowChanges(save)
  );
}

/**
 * Whether a save reaches past what the judgement reads of the entity's tables: a change of where
 * it keeps its translatable values, which moves every such column between its main table and its
 * translations table at once, or the fields a field with no name keeps on the row. The
 * translations table itself is read beside the main one (`desiredTable`, `liveJudgedTable`).
 */
function pastItsTable(
  previous: UiSchemaEntity,
  entity: UiSchemaEntity
): boolean {
  const unnamed = (e: UiSchemaEntity) =>
    JSON.stringify(e.fields.filter(f => f.name === undefined));
  // Asked of where the entity keeps its translatable values (`storesPerLanguage`), not of its
  // translation switch alone: with values kept per language, an entity not translated still keeps
  // its translatable fields' columns in its translations table.
  return (
    storesPerLanguage(previous) !== storesPerLanguage(entity) ||
    unnamed(previous) !== unnamed(entity)
  );
}

/**
 * The entity's table as the one field-to-column mapping declares `entity`, the rest of the
 * definition as `current` has it: what a migration written for that entity leaves.
 */
async function desiredTable(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  current: UiSchemaManifest,
  entity: UiSchemaEntity,
  table: string
): Promise<TableSpec | undefined> {
  const kind = kindOf(save);
  const inputs = await appMigrationInputs({
    ...(await inputsArgs(deps, save)),
    manifest: withEntity(current, kind, save.slug, entity),
  });
  const declared = inputs[kind.manifest].find(c => c.slug === save.slug);
  if (declared === undefined) return undefined;
  const placed = (list: ManifestKind) =>
    list === kind.manifest ? [declared] : [];
  const dialect = deps.adapter.getCapabilities().dialect;
  const main = buildDesiredSnapshotFromConfig(
    placed("collections"),
    placed("singles"),
    placed("components"),
    dialect,
    inputs.latest?.data.snapshot
  ).tables.find(t => t.name === table);
  if (main === undefined || !storesPerLanguage(entity)) return main;
  // An entity that keeps its translatable values per language has their columns in its
  // translations table: each one as the companion's own derive declares it (always nullable, a
  // translation's column), judged beside the main table's under a name of its own. A repeater or a
  // group holding text has one there too, beside its structure on the main table.
  const translated = declared.fields.flatMap(field => {
    if (!hasTranslationColumn(field, true)) return [];
    const column = fieldToLocalizedColumnSpec(field, dialect, kind.builtBy);
    return column === null
      ? []
      : [
          {
            name: translationsColumnName(column.name),
            type: ddlType(column, dialect),
            nullable: true,
          },
        ];
  });
  return { ...main, columns: [...main.columns, ...translated] };
}

/**
 * How a translations-table column is named in the judged table (`desiredTable`,
 * `liveJudgedTable`): after its table, so no main-table column shares its name.
 */
function translationsColumnName(column: string): string {
  return `_locales.${column}`;
}

/**
 * The entity's table as the database has it, as the judgement reads it: the main table, and for an
 * entity that keeps its translatable values per language (`perLanguage`) its translations table's
 * own columns beside it (`translationsColumnName`), its structural ones left out as no field makes
 * them. Undefined where the main table is not there.
 */
async function liveJudgedTable(
  deps: CollectionSaveDeps,
  table: string,
  perLanguage: boolean,
  /**
   * The tables it is judged against, where it is: an element another owner's record names is kept
   * where one of them describes it (`liveTables`' `describedIn`), and left out otherwise.
   */
  describedIn?: readonly TableSpec[]
): Promise<TableSpec | undefined> {
  const translations = `${table}_locales`;
  const live = await liveTables(
    deps,
    perLanguage ? [table, translations] : [table],
    describedIn === undefined
      ? {}
      : { describedIn: [{ tables: [...describedIn] }] }
  );
  const main = live.tables.find(t => t.name === table);
  if (main === undefined || !perLanguage) return main;
  const structural = new Set(
    [
      ...COMPANION_STRUCTURAL_COLUMNS,
      ...COMPANION_OPTIONAL_STRUCTURAL_COLUMNS,
    ].map(column => column.toLowerCase())
  );
  const columns = (
    live.tables.find(t => t.name === translations)?.columns ?? []
  ).filter(column => !structural.has(column.name.toLowerCase()));
  return {
    ...main,
    columns: [
      ...main.columns,
      ...columns.map(column => ({
        ...column,
        name: translationsColumnName(column.name),
      })),
    ],
  };
}

/**
 * The save as far as it applied: the entity with the applied changes alone, the renames of those
 * changes, and a moment of its own, so its file runs after the history's. A judged save carries no
 * fill and no row values (`judgeableStop`).
 */
function settledSaveOf(
  save: CollectionSave,
  applied: UiSchemaEntity,
  report: readonly StoppedChange[]
): CollectionSave {
  const { renamedFields } = save;
  return {
    ...save,
    entity: applied,
    now: new Date(),
    ...(renamedFields === undefined
      ? {}
      : {
          renamedFields: appliedRenames(renamedFields, report),
        }),
  };
}

/**
 * Withdraw what failed saves wrote, each of `undos` tried in turn, then
 * rethrow `error`, the failure that called for it. Where a withdrawal fails
 * too, the error thrown instead keeps that failure's message and cause and
 * names every file the failed withdrawals may have left: hidden, they would be
 * applied by the next `nextly migrate` for a save the person was told failed.
 */
export async function undoThenThrow(
  error: unknown,
  undos: ReadonlyArray<{
    files: readonly string[];
    undo: () => Promise<void>;
  }>
): Promise<never> {
  const left: string[] = [];
  for (const { files, undo } of undos) {
    try {
      await undo();
    } catch {
      left.push(...files);
    }
  }
  if (left.length === 0) throw error;
  throw new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: `${NextlyError.is(error) ? error.publicMessage : "The save failed."} What it wrote could not all be withdrawn, and may remain: ${left.join(", ")}, with the definition file as the save left it. Remove them and restore the definition before the next \`nextly migrate\`.`,
    logContext: { reason: "save-files-left", files: left },
    ...(error instanceof Error ? { cause: error } : {}),
  });
}

/**
 * A save written and not run: its definition and files are in place, and the
 * caller runs them, or withdraws them, once its own work has settled.
 */
export interface PreparedCollectionSave {
  /** The migration files written, in run order. */
  files: string[];
  /**
   * In development, run the files as `nextly migrate` runs them. A failure
   * keeps them, with the definition, for `nextly migrate` to finish from.
   */
  run(): Promise<void>;
  /** Remove the files and their snapshots, and put the definition back. */
  withdraw(): Promise<void>;
}

/**
 * Write the save's definition and migration, run nothing, and hand back how
 * to run or withdraw them: for a caller that changes the database itself
 * between the two, as a delete tears down what a collection holds. Every file
 * exists before that work starts, so a failure writing one leaves the
 * database as it was.
 */
export async function prepareCollectionSave(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  options: { historyChecked?: boolean } = {}
): Promise<PreparedCollectionSave> {
  // Read before anything is written, and so before the caller's own work between the two (a
  // delete's teardown): a bound out of range refuses the save while it still changes nothing.
  const bounds = boundsFor(deps);
  // The save ends after this returns, once the caller runs or withdraws it: its record is
  // cleared then, or by the caller's scope where one is open around it.
  const records = openSaveRecords(deps.logger);
  let written: Awaited<ReturnType<typeof writeSave>>;
  try {
    written = await records.run(() => writeSave(deps, save, options));
  } catch (error) {
    await records.end(false);
    throw error;
  }
  return {
    files: [...written.names],
    run: async () => {
      if (deps.applies) {
        await runWritten(deps, written.files, written.table, bounds);
      }
      await records.end(true);
    },
    withdraw: async () => {
      await written.undo(undefined, false);
      await records.end(false);
    },
  };
}

/**
 * The save's checks, its definition and its files, written: what every save
 * does before anything runs. A failure writing a file removes what was
 * written and puts the definition back. `undo` does the same afterwards for
 * the files that did not apply (`undoUnapplied`).
 */
async function writeSave(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  options: {
    historyChecked?: boolean;
    runsFile?: boolean;
    /** The change is applied by a push (`appliedBy`), which reaches the translations table too. */
    pushes?: boolean;
    /** The push builds the whole table again, its translations table with it (`buildsWholeTable`). */
    buildsWholeTable?: boolean;
    /** Run once the checks below have passed, before the first write (`writeCollectionSave`). */
    beforeWrite?: () => Promise<void>;
  }
): Promise<{
  files: SaveFiles;
  names: readonly string[];
  table: string;
  /** Withdraw what did not apply; `ran` says whether any statement may have run (`writeSave`). */
  undo(error: unknown, ran: boolean): Promise<void>;
  /** The save's record that it is in progress, told how the save ended. */
  started: StartedSave;
}> {
  if (options.historyChecked !== true) await checkSaveHistory(deps);
  const plan = await planSave(deps, save);
  const after = serializeUiSchema(plan.next);
  // A save left part-way refuses this one before anything is written, the work the caller does
  // first (`beforeWrite`) included: a save refused as not started has written nothing. Its own
  // entity's record too, where that record refuses it; the same save again goes on, told by the
  // definition it writes.
  await refuseBesideLeftSaves({
    adapter: deps.adapter,
    projectRoot: deps.projectRoot,
    kind: kindOf(save).kind,
    slug: save.slug,
    definitionAfter: after,
    notify: line => deps.logger.warn(line),
  });
  // Each field whose type the save changes is judged over the values its column holds, before any
  // file is written: a blocked change, or a lossy one not consented to, refuses the save.
  await refuseSaveTypeChanges(deps, save, plan.table);
  refuseUnconfirmedConversions(plan, save);
  refuseUnenforceableUniques(deps, save, plan.table);
  // A move that cannot keep its values is refused here, before the definition is written.
  await judgedMovesOf(deps, save, plan.table);
  await settledRows(deps, save, plan.table);
  // The translations table is judged before anything is written wherever the change reaches it:
  // the file's statements are planned from the history's record of it, and a push changes it too,
  // after which only the main table is compared (`recordWhatWasPushed`).
  if (options.runsFile === true || options.pushes === true) {
    await refuseCompanionDrift(deps, save, plan.table, {
      runsFile: options.runsFile === true,
      buildsWholeTable: options.buildsWholeTable === true,
    });
  }
  // Every check before the first write has passed: what the caller writes ahead of the save.
  await options.beforeWrite?.();

  const definitionPath = resolve(deps.projectRoot, deps.config.db.uiSchemaFile);
  const before = await readIfPresent(definitionPath);
  // The moment the save's files are named for, fixed before the record so the record can say it:
  // a settle after a stop takes a file the record had not named yet only where it is of this one.
  const filesAt = save.now ?? new Date();
  // Recorded before the first write, so a process stopped at any write after it leaves a record
  // of the save and of the definition it started from.
  const started = await recordSaveStarted({
    adapter: deps.adapter,
    projectRoot: deps.projectRoot,
    kind: kindOf(save).kind,
    slug: save.slug,
    definitionFile: definitionPath,
    definitionBefore: before,
    // What the save writes and what its files chain from, so a settle after a stop can tell its
    // write from a later edit, and the files' starting point from the newest one applied.
    definitionAfter: after,
    startedFrom:
      (await newestSnapshotName(join(deps.migrationsDir, "meta"))) ?? null,
    filesAt: filesAt.toISOString(),
    // A save that leaves its files for `nextly migrate` is not judged from its tables.
    applies: deps.applies,
    ...stopFactsOf(save),
    database: deps.database,
    notify: line => deps.logger.warn(line),
  });
  // The migration files there before the save: one the save left that is not among them, and not
  // named as written (a file its generation could not take back), keeps the record. Read before
  // anything of the save is written, so a read that fails has changed nothing.
  let sqlBefore: string[];
  // And the snapshots, so a save overtaken as its generation published tells what it placed.
  let snapshotsBefore: string[];
  try {
    sqlBefore = await sqlFiles(deps.migrationsDir);
    snapshotsBefore = await snapshotFiles(deps.migrationsDir);
  } catch (error) {
    // Nothing of the save is written yet: there is nothing to settle, so the record clears with
    // the save's failure.
    started.withdrawn();
    throw error;
  }

  const names: string[] = [];
  // Whether the save has replaced the definition, so a withdrawal puts it back only then: one that
  // failed before its write leaves the file it never touched alone.
  let definitionReplaced = false;
  // `ran` says whether any of the save's statements may have run: before they did (a file or the
  // definition not written, a prepared save withdrawn), no row of the save can have changed, so
  // its files are withdrawn whatever it carries.
  const undo = async (error: unknown, ran: boolean) => {
    // Only a save that withdrew everything it wrote has nothing left to settle.
    if (
      (await undoUnapplied(
        deps,
        names,
        definitionReplaced ? { before } : undefined,
        definitionPath,
        error,
        ran && rowsMayHaveStayed(deps, save)
      )) === "withdrawn" &&
      (await sqlFiles(deps.migrationsDir)).every(file =>
        sqlBefore.includes(file)
      )
    ) {
      started.withdrawn();
    }
  };
  try {
    const files = await writeFiles(
      deps,
      { ...save, now: filesAt },
      plan,
      async written => {
        names.push(...written);
        // Named in the record as soon as known, so a settle after a stop finds them by name.
        await started.filesWritten(written);
      }
    );
    // The definition last, once the migration files and their snapshots are in place, and only
    // while the save still holds the migration folder: a save stopped or failed before it leaves
    // the definition as it was, so nothing says the change happened that no migration records.
    try {
      await writeDefinitionHeld(deps, definitionPath, plan.next);
    } catch (error) {
      // A rename the file system made and then reported failed leaves the new definition in place:
      // read back, it counts as replaced, so a withdrawal puts the old one back.
      definitionReplaced = await holdsText(
        definitionPath,
        serializeUiSchema(plan.next)
      );
      throw error;
    }
    definitionReplaced = true;
    return { files, names, table: plan.table, undo, started };
  } catch (error) {
    if (isWriterOvertaken(error)) {
      // Another writer took the folder: what the save put there stays, since a migration file in
      // the folder may already be applied. The record stays with it, for the save to be compared
      // and made again. Only a save whose folder holds nothing new has nothing to settle, and its
      // record goes: its generation may have published a file and been refused after, before
      // naming it, so the folder is what is read, not the files named.
      const placed =
        names.length > 0 ||
        (await folderGrewSince(deps, sqlBefore, snapshotsBefore));
      if (placed) started.left();
      else started.withdrawn();
      throw overtakenSaveError(error, names);
    }
    return undoThenThrow(error, [
      { files: names, undo: () => undo(error, false) },
    ]);
  }
}

/**
 * Whether the migration folder holds a migration file or a snapshot it did not hold before the
 * save, whoever wrote it: a folder that cannot be read is taken as having grown.
 */
async function folderGrewSince(
  deps: CollectionSaveDeps,
  sqlBefore: readonly string[],
  snapshotsBefore: readonly string[]
): Promise<boolean> {
  try {
    const sql = await sqlFiles(deps.migrationsDir);
    const snapshots = await snapshotFiles(deps.migrationsDir);
    return (
      sql.some(file => !sqlBefore.includes(file)) ||
      snapshots.some(file => !snapshotsBefore.includes(file))
    );
  } catch {
    return true;
  }
}

/** The `logContext` mark of a save overtaken once its definition was already in place. */
const DEFINITION_LEFT_IN_PLACE = "definitionLeftInPlace";

/**
 * Write the save's definition as the folder's writer: in full, then put in place only once the
 * hold on the migration folder is checked to be still the save's, and checked again once it is in
 * place, as `publishHeld` checks after a migration's files. A save stalled past its lease after
 * its files, with another writer gone ahead from its snapshot, changes no definition; one stalled
 * between the check and the rename finds it out after, and is refused with the definition left
 * as it wrote it.
 */
async function writeDefinitionHeld(
  deps: CollectionSaveDeps,
  definitionPath: string,
  next: UiSchemaManifest
): Promise<void> {
  await writeAtomically(definitionPath, serializeUiSchema(next), () =>
    assertWriterHold(deps.migrationsDir)
  );
  try {
    await assertWriterHold(deps.migrationsDir);
  } catch (error) {
    if (!isWriterOvertaken(error)) throw error;
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "Another migration writer took this project's migration files as this change wrote " +
        "its definition. The save's migration files and its definition were left in place, " +
        "since a migration file may already be applied. Compare the newest migrations with " +
        "the definition, delete the one `nextly migrate:status` does not show applied where " +
        "two make the same change, then save again.",
      logContext: {
        reason: WRITER_HOLD_LOST_REASON,
        [DEFINITION_LEFT_IN_PLACE]: true,
      },
      ...(error instanceof Error ? { cause: error } : {}),
    });
  }
}

/**
 * The refusal of a save another writer overtook: it names the files the save left in the folder,
 * where it wrote any, and says the definition was not changed. One overtaken once its definition
 * was in place says so itself, and is passed on.
 */
function overtakenSaveError(error: unknown, left: readonly string[]): unknown {
  if (left.length === 0 || !NextlyError.is(error)) return error;
  if (error.logContext?.[DEFINITION_LEFT_IN_PLACE] === true) return error;
  return NextlyError.serviceUnavailable({
    publicMessage:
      "Another migration writer took this project's migration files while this change was " +
      `being saved, after it wrote ${left.join(", ")}. They were left in place, since a ` +
      "migration file may already be applied, and the definition was not changed. Compare " +
      "the newest migrations, delete the one `nextly migrate:status` does not show applied " +
      "where two make the same change, then save again.",
    logContext: { reason: WRITER_HOLD_LOST_REASON, left: [...left] },
    cause: error,
  });
}

/**
 * Refuse the save's blocked and lossy field type changes, judged over the values the entity's
 * table holds (`refuseFieldTypeChanges`). A create or a delete changes no field's type. The fields
 * are the whole lists, so a field a group with no name holds is judged by its own name. Where an
 * earlier save's file for the table is not applied yet (outside development, before the deploy's
 * `nextly migrate`), the columns do not hold what the definition says, and a type change is
 * refused until it is.
 */
async function refuseSaveTypeChanges(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<void> {
  if (save.previous === null || save.entity === null) return;
  const kind = kindOf(save);
  const dialect = deps.adapter.getCapabilities().dialect;
  const previous = save.previous.fields as unknown as FieldDefinition[];
  const next = save.entity.fields as unknown as FieldDefinition[];
  const renamed = new Map(
    (save.renamedFields ?? []).map(r => [r.from, r.to] as const)
  );
  // A field group keeps its fields on its component rows, where a many-to-many has a column.
  const componentRow = kind.kind === "fieldGroup" ? { componentRow: true } : {};
  // Asked only of a save that changes a field's type, so no other save reads its folder.
  const changes = fieldTypeChangesOf({
    previous,
    next,
    renamed,
    dialect,
    builtBy: kind.builtBy,
    ...componentRow,
    // A field inside a named group or a repeater too, held in its container's column.
    nested: true,
  });
  if (changes.length === 0) return;
  const translatedBefore = perLanguageBefore(save.previous, table, previous);
  const translatedAfter = perLanguageAfter(save.entity, next);
  await refuseFieldTypeChanges(deps.adapter.getDrizzle(), dialect, {
    label: entityLabel(kind.kind, save.slug),
    table,
    ...translatedBefore,
    ...translatedAfter,
    // The save's file gives a translated field's translations column its new type where that
    // column changes on this database (`retypes`), so only a column it leaves behind is refused.
    // Only a collection's save runs that file (in development) or leaves it for `nextly migrate`:
    // a Single's or field group's save in production is applied by its push, which changes no
    // translations column's type, so theirs stays refused whatever the file carries.
    ...(kind.kind === "collection"
      ? await retypedBySaveFile(deps, {
          slug: save.slug,
          table,
          next,
          translatedAfter: translatedAfter.translatedAfter ?? new Set(),
          dialect,
          builtBy: kind.builtBy,
        })
      : {}),
    previous,
    next,
    renamed,
    ...(await migrationStatusOf(deps, save, table)),
    // No consent is taken here: a lossy type change is refused until the save clears the
    // consented values before it converts the column.
    builtBy: kind.builtBy,
    ...componentRow,
  });
}

/**
 * The fields whose translations column a collection's save's own file gives the new type: those
 * `migrate:create` plans its `retypes` file for, from the folder's newest snapshot, which the file
 * is written after (`fieldsTranslatedThrough`, then `retypedCompanionColumns`), so the save counts
 * on no column's new type the file does not carry. None where that snapshot records no fields for
 * the collection, or does not keep its column in the translations table.
 */
async function retypedBySaveFile(
  deps: CollectionSaveDeps,
  args: {
    slug: string;
    table: string;
    next: readonly FieldDefinition[];
    translatedAfter: ReadonlySet<string>;
    dialect: SupportedDialect;
    builtBy: ColumnOrigin;
  }
): Promise<{ retypedTranslations: ReadonlySet<string> }> {
  const latest = await loadLatestSnapshot(join(deps.migrationsDir, "meta"));
  const fields = fieldsTranslatedThrough({
    previousTable: latest?.data.snapshot.tables.find(
      t => t.name === args.table
    ),
    recorded: latest?.data.entities?.collections[args.slug]?.settings.fields,
    next: args.next,
    translatedAfter: field => args.translatedAfter.has(field.name),
    dialect: args.dialect,
    builtBy: args.builtBy,
  });
  return {
    retypedTranslations: new Set(
      retypedCompanionColumns({
        fields,
        dialect: args.dialect,
        builtBy: args.builtBy,
      }).map(column => column.field)
    ),
  };
}

/**
 * The status the save's entity is judged under: the registry row's, where the caller read it;
 * `pending` where a file not yet applied changes the table; none otherwise.
 */
async function migrationStatusOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<{ migrationStatus?: string | null }> {
  if (save.migrationStatus !== undefined) {
    return { migrationStatus: save.migrationStatus };
  }
  return (await unappliedFileChanges(deps, table))
    ? { migrationStatus: "pending" }
    : {};
}

/**
 * Whether a migration file in the folder that is not recorded applied changes `table`, or may: one
 * whose statements name tables this reading cannot tell is taken as changing it.
 */
async function unappliedFileChanges(
  deps: CollectionSaveDeps,
  table: string
): Promise<boolean> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const repo = new SchemaEventsRepository(deps.adapter.getDrizzle(), dialect);
  const applied = new Set(
    (await repo.listFileApplies())
      .filter(row => row.status === "applied")
      .map(row => row.filename)
  );
  for (const filename of await sqlFiles(deps.migrationsDir)) {
    if (applied.has(filename)) continue;
    const tables = tablesChangedBy(await unitOf(deps, filename), dialect);
    if (
      tables === undefined ||
      tables.some(name => name.toLowerCase() === table.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Puts each of `names` (every entry of `from` when none are given) into the
 * empty folder `to`, as a hard link to the same file where the system allows
 * one, else as a copy that keeps the file's change time.
 *
 * For a save's preview, which generates into a folder of its own holding the
 * project's history. Copying every snapshot, each a copy of the whole schema,
 * took most of a preview's time on a long history; a link is a name, not a
 * copy. Safe because generating never writes into a file that exists: it
 * creates new ones (`wx`, a rename over a temporary) and removes its own. A
 * link is the same file, so the history's readers answer it from what they
 * read of the folder itself (`readUnchanged`). A symbolic link and a folder are
 * copied as before: a hard link to a symbolic link with a relative target would
 * resolve that target from the scratch folder, where it does not lead.
 */
async function mirrorFiles(
  from: string,
  to: string,
  names?: readonly string[]
): Promise<void> {
  const wanted = names === undefined ? undefined : new Set(names);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (wanted !== undefined && !wanted.has(entry.name)) continue;
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (!entry.isFile()) {
      await cp(source, target, { recursive: true, preserveTimestamps: true });
      continue;
    }
    try {
      await link(source, target);
    } catch (error) {
      // Another device (a temporary folder on its own file system) or a
      // file system without hard links: a copy, keeping the change time.
      if (!["EXDEV", "EPERM", "ENOTSUP", "EMLINK"].includes(errorCode(error))) {
        throw error;
      }
      await cp(source, target, { preserveTimestamps: true });
    }
  }
}

/** The system error code `error` carries, or "" where it carries none. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

/**
 * What the save would write, generated as the save generates it into a
 * scratch folder holding the latest snapshots, with nothing written where the
 * app reads: the files, and each column the save also brings to the one
 * field-to-column mapping, as a line the person reads before confirming.
 */
export async function previewCollectionSave(
  deps: CollectionSaveDeps,
  save: CollectionSave
): Promise<CollectionSavePreview> {
  const plan = await planSave(deps, save);
  const scratch = await mkdtemp(join(tmpdir(), "nextly-save-preview-"));
  try {
    const meta = join(deps.migrationsDir, "meta");
    if (existsSync(meta)) {
      await mkdir(join(scratch, "meta"));
      await mirrorFiles(meta, join(scratch, "meta"));
      // And each snapshot's migration file beside it: a snapshot counts as
      // written only with its file there (`recordedSnapshotNames`), so
      // without them the preview would start from no snapshot at all.
      await mirrorFiles(
        deps.migrationsDir,
        scratch,
        await sqlFiles(deps.migrationsDir)
      );
    }
    const files = await writeFiles(
      { ...deps, migrationsDir: scratch },
      save,
      plan,
      () => Promise.resolve()
    );
    const names = [
      ...(files.adopt === undefined ? [] : [files.adopt]),
      ...files.change,
    ];
    const conversions = plan.adoption?.conversions ?? [];
    const planned = await judgedMovesOf(deps, save, plan.table);
    const moved = await moveSentencesOf(deps, planned);
    return {
      adopts: plan.adoption !== null,
      conversions,
      notices: [
        ...conversions.map(conversionNotice),
        ...(await settledRows(deps, save, plan.table)).map(resolutionNotice),
        ...moved.values(),
      ],
      files: await Promise.all(
        names.map(async name => ({
          name,
          sql: await readFile(join(scratch, name), "utf-8"),
        }))
      ),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** A column a save brings from how an earlier version made it to the one mapping. */
export interface ColumnConversion {
  table: string;
  /** The key a save confirms the conversion by (`acknowledgedConversions`). */
  column: string;
  from: string;
  to: string;
  /**
   * What the conversion does, in plain words ("adds an index on created_at"): the review's line
   * and the refusal's both read it as it is, so a conversion is worded in one place.
   */
  change: string;
  /**
   * Whether it deletes stored values (it removes a column or a table), which the review shows as
   * the data loss it is before the person confirms it.
   */
  deletesValues: boolean;
}

/** What a save would do, for the person to review before confirming it. */
export interface CollectionSavePreview {
  /** Whether the save first adopts a table no snapshot records. */
  adopts: boolean;
  /** Each column the save also converts, beyond the person's change. */
  conversions: ColumnConversion[];
  /** One line per conversion, as the review shows it. */
  notices: string[];
  /** The files the save would write, in run order. */
  files: { name: string; sql: string }[];
}

/** How the definition stands, what it becomes, and any adoption the save makes first. */
interface SavePlan {
  current: UiSchemaManifest;
  next: UiSchemaManifest;
  table: string;
  adoption: Adoption | null;
}

/** A table to adopt as the database has it, and what bringing it to the mapping converts. */
interface Adoption {
  table: TableSpec;
  conversions: ColumnConversion[];
}

/**
 * The table a save writes, named as the generator names it (`uiToMinimal`, and for a field group
 * the table its registry row names, or for a new one the naming the site's storage is on), so the
 * scope is the table the migration writes.
 */
async function saveTableOf(
  deps: CollectionSaveDeps,
  save: CollectionSave
): Promise<string> {
  const kind = kindOf(save);
  const derived = uiToMinimal(collectionOf(save), kind.prefix).tableName;
  const fieldGroups =
    kind.kind === "fieldGroup" ? await fieldGroupStorageOf(deps) : undefined;
  return fieldGroups === undefined
    ? derived
    : (fieldGroups.tables?.get(save.slug) ??
        underNaming(fieldGroups.naming, derived));
}

async function planSave(
  deps: CollectionSaveDeps,
  save: CollectionSave
): Promise<SavePlan> {
  const kind = kindOf(save);
  const current = withPreviousRecorded(
    await loadUiSchema({
      projectRoot: deps.projectRoot,
      uiSchemaFile: deps.config.db.uiSchemaFile,
    }),
    save
  );
  const table = await saveTableOf(deps, save);
  return {
    current,
    next: (save.removedTogether ?? []).reduce(
      (manifest, slug) => withEntity(manifest, kind, slug, null),
      withEntity(current, kind, save.slug, save.entity)
    ),
    table,
    adoption: await adoptionFor(deps, save, current, table),
  };
}

/**
 * The adoption a save of an existing collection makes first, where its table
 * is in the database and in no snapshot: the table as the database has it,
 * and every difference between that and how the one field-to-column mapping
 * declares the collection as it stood, which the change then converts.
 */
async function adoptionFor(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  current: UiSchemaManifest,
  table: string
): Promise<Adoption | null> {
  if (save.previous === null || !(await needsAdopting(deps, table))) {
    return null;
  }
  const dialect = deps.adapter.getCapabilities().dialect;
  // Without what other owners built there (`liveTable`): a plugin's recorded column or index is
  // not the app's to bring up to date, and read as part of the table it would be offered for
  // removal as something an earlier version left. No snapshot describes this table, so none of
  // those elements is one its history has.
  const live = (await liveTable(deps, table)).tables.find(
    t => t.name === table
  );
  if (live === undefined) return null;
  const kind = kindOf(save);
  const inputs = await appMigrationInputs({
    ...(await inputsArgs(deps, save, [save.previous])),
    manifest: withEntity(current, kind, save.slug, save.previous),
  });
  const declared = inputs[kind.manifest].find(c => c.slug === save.slug);
  const placed = (list: ManifestKind) =>
    declared !== undefined && list === kind.manifest ? [declared] : [];
  const mapped =
    declared === undefined
      ? undefined
      : buildDesiredSnapshotFromConfig(
          placed("collections"),
          placed("singles"),
          placed("components"),
          dialect,
          // A field group's table is declared with the type column it has: one the storage
          // migration moved carries `_field_group_type` under any name, which no name tells.
          kind.manifest === "components" ? { tables: [live] } : undefined
        ).tables.find(t => t.name === table);
  return {
    table: live,
    conversions:
      mapped === undefined
        ? []
        : diffSnapshots({ tables: [live] }, { tables: [mapped] }).map(op => ({
            ...conversionOf(table, op),
            ...whatItDoes(op),
          })),
  };
}

/** The columns an index covers, or what it covers when it is over an expression. */
const indexedOn = (index: { columns: string[] }) =>
  index.columns.length > 0 ? index.columns.join(", ") : "an expression";

/** What a conversion does: its words, and whether it deletes stored values. */
type WhatItDoes = Pick<ColumnConversion, "change" | "deletesValues">;
/** A difference that keeps every stored value. */
const keeps = (change: string): WhatItDoes => ({
  change,
  deletesValues: false,
});
/** A difference that deletes stored values: a column or a table removed. */
const deletes = (change: string): WhatItDoes => ({
  change,
  deletesValues: true,
});

/**
 * What each kind of difference does: in plain words, completing "Saving brings it up to date:", and
 * whether it deletes stored values. Keyed by every operation type, so a new one cannot reach the
 * review unworded or unjudged.
 */
const WHAT_EACH_DOES: {
  [K in Operation["type"]]: (op: Extract<Operation, { type: K }>) => WhatItDoes;
} = {
  add_table: op => keeps(`creates the table ${op.table.name}`),
  drop_table: op => deletes(`removes the table ${op.tableName}`),
  rename_table: op => keeps(`renames the table ${op.fromName} to ${op.toName}`),
  add_column: op => keeps(`adds the column ${op.column.name}`),
  drop_column: op => deletes(`removes the column ${op.columnName}`),
  rename_column: op => keeps(`renames ${op.fromColumn} to ${op.toColumn}`),
  change_column_type: op =>
    keeps(`changes ${op.columnName} from ${op.fromType} to ${op.toType}`),
  change_column_nullable: op =>
    keeps(
      op.toNullable
        ? `lets ${op.columnName} be empty`
        : `requires a value in ${op.columnName}`
    ),
  change_column_default: op =>
    keeps(
      op.toDefault === undefined
        ? `removes the default of ${op.columnName}`
        : `sets the default of ${op.columnName} to ${op.toDefault}`
    ),
  change_column_collation: op =>
    keeps(`makes ${op.columnName} compare letter for letter`),
  add_index: op =>
    keeps(
      `adds ${op.index.unique ? "a unique index" : "an index"} on ${indexedOn(op.index)}`
    ),
  drop_index: op =>
    keeps(
      `removes the ${op.index.unique ? "unique index" : "index"} on ${indexedOn(op.index)}`
    ),
  add_check: op => keeps(`adds the check ${op.check.name}`),
  drop_check: op => keeps(`removes the check ${op.check.name}`),
  add_foreign_key: op =>
    keeps(
      `adds a reference from ${op.foreignKey.columns.join(", ")} to ${op.foreignKey.referencesTable}`
    ),
  drop_foreign_key: op =>
    keeps(
      `removes the reference from ${op.foreignKey.columns.join(", ")} to ${op.foreignKey.referencesTable}`
    ),
  change_foreign_key_action: op =>
    keeps(
      `changes what ${op.columnName} does when the ${op.referencesTable} row it points to is deleted or updated`
    ),
};

/** What `op` does: a conversion's `change` and `deletesValues`. */
function whatItDoes(op: Operation): WhatItDoes {
  const judge = WHAT_EACH_DOES[op.type] as (op: Operation) => WhatItDoes;
  return judge(op);
}

/** One difference between an adopted table and the mapping, as a conversion keyed for confirming. */
function conversionOf(
  table: string,
  op: Operation
): Omit<ColumnConversion, keyof WhatItDoes> {
  switch (op.type) {
    case "change_column_type":
      return { table, column: op.columnName, from: op.fromType, to: op.toType };
    case "change_column_nullable":
      return {
        table,
        column: op.columnName,
        from: op.fromNullable ? "nullable" : "not null",
        to: op.toNullable ? "nullable" : "not null",
      };
    case "change_column_default":
      return {
        table,
        column: op.columnName,
        from: op.fromDefault ?? "no default",
        to: op.toDefault ?? "no default",
      };
    case "add_column":
      // Named by the column it adds, so the review says which, and each is confirmed on its own:
      // a field group made before the fields inside its groups with no name were stored lacks one
      // per such field, which the mapping now declares.
      return {
        table,
        column: op.column.name,
        from: "missing, as an earlier version made the table",
        to: `added as Nextly declares it (${op.column.nullable ? "nullable" : "not null"})`,
      };
    default:
      return {
        table,
        column: "columnName" in op ? String(op.columnName) : table,
        from: "as an earlier version made it",
        to: `as Nextly declares it (${op.type.replace(/_/g, " ")})`,
      };
  }
}

/** A resolution with the rows it settles here. */
interface SettledRows {
  column: string;
  rows: number;
  resolution: NonNullable<CollectionSave["resolutions"]>[number];
}

/**
 * Each resolution checked and counted against the rows as they stand: a fill
 * value the field's type takes, on a field that is not unique (one value
 * cannot fill a unique column's rows), and a delete within the threshold the
 * Builder's push path keeps. A field the table does not have yet counts every
 * row. Refused before anything is written.
 */
/**
 * The saved field an answer names, found where the answer was matched (`saveOfSchemaChange`):
 * among the row's fields, those inside a group with no name included.
 */
function answeredField(
  save: CollectionSave,
  column: string
): UiSchemaEntity["fields"][number] | undefined {
  return fieldsStoredOnRow(save.entity?.fields ?? []).find(
    f => f.name === column
  );
}

/**
 * Refuses a save's row fills that are not a Single's fields new to its table, each with a value
 * the field takes, before anything is written. A row fill is the default a field states, given to
 * a Single's one row; a collection, whose rows only the person's answer settles, is refused one
 * whoever passes it, and a column the table already has keeps the values it holds.
 */
async function refuseRowFillsOutsideSingle(
  save: CollectionSave,
  live: TableSpec | undefined
): Promise<void> {
  const refusal = (path: string, code: string, message: string) =>
    NextlyError.validation({ errors: [{ path, code, message }] });
  for (const fill of save.rowFills ?? []) {
    if (save.kind !== "single") {
      throw refusal(
        fill.column,
        "ROW_FILL_NOT_SINGLE",
        "Only a Single's row is filled with a field's default; a collection's rows are settled by the answer given for them."
      );
    }
    const field = answeredField(save, fill.column);
    if (field === undefined) {
      throw refusal(
        fill.column,
        "RESOLUTION_FIELD_UNKNOWN",
        `${fill.column} is not a field of the saved Single.`
      );
    }
    const column = toSnakeCase(fill.column);
    if (live?.columns.some(c => c.name === column) === true) {
      throw refusal(
        fill.column,
        "ROW_FILL_NOT_NEW",
        `${fill.column} is already a column of the Single, so its value is kept rather than filled.`
      );
    }
    // Judged by the entry validator every write of the Single answers to, as a Single's PATCH
    // judges the default it fills: a value its own rules refuse would be refused by every write.
    const { validateEntryData, NOT_AN_ENTRY_WRITE } = await import(
      "../../../shared/lib/entry-validation"
    );
    const issues = await validateEntryData(
      { [fill.column]: fill.value },
      [field],
      // The schema's own default, judged as the schema is saved: no one writes
      // a document, so no caller is judged.
      { mode: "create", write: NOT_AN_ENTRY_WRITE }
    );
    if (issues.length > 0) {
      throw refusal(
        `fields.${fill.column}`,
        "DEFAULT_FAILS_FIELD_RULES",
        `The default "${fill.column}" states would fill the entry this Single already holds, ` +
          `but the field's own rules refuse it. ${issues[0]?.message ?? ""} Change the default or the ` +
          `rule, then save again.`
      );
    }
  }
}

/**
 * The fills and deletes a save's file writes between a column's creation and its NOT NULL: the
 * person's answers, and a Single's row fills (`CollectionSave.rowFills`) as fills, each a column
 * of `table`. A structured value (a JSON, chips or plugin JSON field's) is written as the JSON
 * text its column stores. A field kept per language settles its entries' default-language rows in
 * the translations table instead (`perLanguageColumnOf`), and its column is made NOT NULL nowhere.
 */
function fileResolutions(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): { resolutions?: ColumnResolution[] } {
  const answers = [
    ...(save.resolutions ?? []),
    ...(save.rowFills ?? []).map(fill => ({
      column: fill.column,
      kind: "fill" as const,
      // A date is written as the moment it names (`fillValueOf`), as the PATCH road's fill
      // stores it; never the text it was stated in.
      value: fillValueOf(answeredField(save, fill.column)?.type, fill.value),
    })),
  ];
  if (answers.length === 0) return {};
  return {
    resolutions: answers.map(r => {
      const perLanguage = perLanguageColumnOf(deps, save, table, r.column);
      return {
        ...r,
        // The person's answer for a date kept per language too, as the push stores it.
        ...(perLanguage !== undefined && r.kind === "fill"
          ? { value: fillValueOf(answeredField(save, r.column)?.type, r.value) }
          : {}),
        tableName: table,
        columnName: toSnakeCase(r.column),
        ...(r.kind === "fill" && storesJson(save, r.column)
          ? { json: true }
          : {}),
        ...(perLanguage === undefined ? {} : { perLanguage }),
      };
    }),
  };
}

/**
 * Where an answer for field `name` settles rows, where the field is kept per language after the
 * save (`keptPerLanguage`): the save's translations table, in the default language, whose value a
 * required field kept per language needs. Undefined where the field's column is the main table's.
 */
function perLanguageColumnOf(
  deps: Pick<CollectionSaveDeps, "config">,
  save: CollectionSave,
  table: string,
  name: string
): PerLanguageColumn | undefined {
  if (save.entity === null) return undefined;
  if (!keptPerLanguage(save.entity.localized, save.entity.fields).has(name)) {
    return undefined;
  }
  return perLanguageColumn(
    table,
    defaultLanguage(deps.config.localization?.defaultLocale)
  );
}

async function settledRows(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<SettledRows[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const db = deps.adapter.getDrizzle();
  const exists = await deps.adapter.tableExists(table);
  const live = exists
    ? (await introspectLiveSnapshot(db, dialect, [table])).tables[0]
    : undefined;
  await refuseRowFillsOutsideSingle(save, live);
  const settled: SettledRows[] = [];
  for (const resolution of save.resolutions ?? []) {
    const field = answeredFieldOrRefuse(save, resolution.column);
    refuseUnfitFill(field, resolution, dialect);
    // Counted where the field's values are kept: its translations table's default-language rows
    // for a field kept per language, its column of the main table otherwise; read under the name
    // the save renames it from, which is the one the database still has.
    const perLanguage = perLanguageColumnOf(
      deps,
      save,
      table,
      resolution.column
    );
    const source = sourceColumn(
      save.renamedFields,
      toSnakeCase(resolution.column)
    );
    const rows =
      perLanguage === undefined
        ? await settledOnMainTable(deps, {
            table,
            exists,
            live,
            field,
            resolution,
            source,
          })
        : await settledPerLanguage(deps, save, {
            table,
            perLanguage,
            resolution,
            source,
          });
    if (resolution.kind === "delete_nonconforming") {
      refuseDeleteAtThreshold(rows, {
        field: resolution.column,
        ...(perLanguage === undefined ? {} : { locale: perLanguage.locale }),
      });
    }
    settled.push({ column: resolution.column, rows, resolution });
  }
  return settled;
}

/** The saved collection's field an answer names; refused where it names none. */
function answeredFieldOrRefuse(
  save: CollectionSave,
  column: string
): UiSchemaEntity["fields"][number] {
  const field = answeredField(save, column);
  if (field === undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: column,
          code: "RESOLUTION_FIELD_UNKNOWN",
          message: `${column} is not a field of the saved collection.`,
        },
      ],
    });
  }
  return field;
}

/** Refuses a fill one value cannot make: of a unique field, or of a value its type does not take. */
function refuseUnfitFill(
  field: UiSchemaEntity["fields"][number],
  resolution: NonNullable<CollectionSave["resolutions"]>[number],
  dialect: SupportedDialect
): void {
  if (resolution.kind !== "fill") return;
  // Unique by its Unique mark, or as a relationship stored one-to-one (`builderColumnIsUnique`):
  // one value would repeat across the rows it fills either way.
  if (builderColumnIsUnique(field)) {
    throw NextlyError.validation({
      errors: [
        {
          path: resolution.column,
          code: "FILL_ON_UNIQUE_FIELD",
          message: `${resolution.column} is unique, so one value cannot fill its rows. Make it optional, or delete the rows that do not fit.`,
        },
      ],
    });
  }
  const valid = validateDefaultValue(
    { name: resolution.column, type: field.type },
    resolution.value,
    dialect
  );
  if (!valid.success) {
    throw NextlyError.validation({
      errors: [
        {
          path: resolution.column,
          code: "INVALID_DEFAULT_FOR_TYPE",
          message: valid.error ?? "The fill value does not fit the field.",
        },
      ],
    });
  }
}

/** The refusal of an answer for field `name`, which the save does not ask. */
function answerNotAsked(name: string): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: name,
        code: "RESOLUTION_NOT_ASKED",
        message: `This save does not make ${name} required, so it has no rows to fill or delete.`,
      },
    ],
  });
}

/** How many rows of the main table an answer for a field with a column there settles. */
async function settledOnMainTable(
  deps: CollectionSaveDeps,
  args: {
    table: string;
    exists: boolean;
    live: TableSpec | undefined;
    field: UiSchemaEntity["fields"][number];
    resolution: NonNullable<CollectionSave["resolutions"]>[number];
    /** The field's column as the database still names it (`sourceColumn`). */
    source: string;
  }
): Promise<number> {
  const liveColumn = args.live?.columns.find(c => c.name === args.source);
  // An answer settles rows that do not fit a field this save makes
  // required: one required now whose column is new, or nullable as it
  // stands. Any other would delete or fill rows, and the generator would
  // make the column NOT NULL, for a change the save does not make. A renamed
  // field is judged and counted by the column it is renamed from.
  if (args.field.required !== true || liveColumn?.nullable === false) {
    throw answerNotAsked(args.resolution.column);
  }
  if (!args.exists) return 0;
  return (
    await countRowsBreakingNotNull(
      deps.adapter.getDrizzle(),
      deps.adapter.getCapabilities().dialect,
      {
        table: args.table,
        column: liveColumn === undefined ? null : args.source,
      }
    )
  ).total;
}

/**
 * How many entries an answer for a field kept per language settles, as the tables stand before the
 * save (`entriesToSettleBeforeChange`). Refused where the save does not make the field required
 * (`madeRequired`): its translations column is nullable whatever the field says, so whether the
 * answer is asked is read from the definition before and after the save.
 */
async function settledPerLanguage(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  args: {
    table: string;
    perLanguage: PerLanguageColumn;
    resolution: NonNullable<CollectionSave["resolutions"]>[number];
    /** The field's column as the database still names it (`sourceColumn`). */
    source: string;
  }
): Promise<number> {
  const name = args.resolution.column;
  if (
    !madeRequired(
      save.previous?.fields,
      save.entity?.fields,
      name,
      save.renamedFields
    )
  ) {
    throw answerNotAsked(name);
  }
  return entriesToSettleBeforeChange(
    {
      db: deps.adapter.getDrizzle(),
      dialect: deps.adapter.getCapabilities().dialect,
    },
    args
  );
}

/** Whether field `name` of the saved collection keeps its value as JSON. */
function storesJson(save: CollectionSave, name: string): boolean {
  // Found as the answer it serializes was: among the row's fields, inside a group with no name too.
  const field = answeredField(save, name);
  return (
    field !== undefined &&
    classifyFieldKind(field as FieldDefinition, kindOf(save).builtBy) === "json"
  );
}

/** The line the review shows for a resolution. */
function resolutionNotice({ column, rows, resolution }: SettledRows): string {
  const counted = `${rows} ${rows === 1 ? "row" : "rows"}`;
  return resolution.kind === "fill"
    ? `This save fills ${counted} with '${String(resolution.value)}' in ${column}.`
    : `This save also deletes ${counted} here, and the rows that don't fit on every database the migration reaches.`;
}

/**
 * Refuses a field marked unique whose column, by the Builder's column rule,
 * the database cannot key (an unbounded MySQL TEXT): the generator leaves such
 * an index out, so the save would claim a uniqueness nothing enforces. The
 * Builder's own DDL refuses it with the same error.
 *
 * Only the fields whose columns are on the main table are judged here. A
 * translated field kept per language has its column in the companion, where
 * its uniqueness is a per-language index on an expression rather than on the
 * column, so a MySQL TEXT there can carry it; whether the server can create
 * that index is judged by `refuseUnindexableTranslatedUnique`.
 */
function refuseUnenforceableUniques(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): void {
  const dialect = deps.adapter.getCapabilities().dialect;
  const entity = save.entity;
  if (entity === null) return;
  // A list marked unique is refused as declared, before the fields are narrowed to the main
  // table's: a translated one, or one inside a named group, asks the same of no index.
  refuseUniqueOnList(table, entity.fields, dialect);
  // The row holds the fields inside a group with no name as columns (`fieldsStoredOnRow`), an
  // entry's and a field group's instance's alike, so a unique one among them is judged as one
  // beside the group is.
  for (const field of fieldsStoredOnRow(
    mainTableFields(entity, entity.fields)
  )) {
    // A group with no name only lays fields out and has no column to key.
    const name = field.name;
    if (field.unique !== true || name === undefined) continue;
    if (toSnakeCase(name) === "slug") continue;
    const column = getColumnDescriptor(
      field as FieldDefinition,
      dialect,
      kindOf(save).builtBy
    );
    if (column === null) continue;
    if (!uniquenessCanBeAnIndex(column.dialectType, dialect)) {
      throw uniquenessNotEnforceableError(
        table,
        { name, type: field.type },
        dialect
      );
    }
  }
}

/** The line the review and the refusal show for a conversion, around its `change` as it is. */
function conversionNotice(conversion: ColumnConversion): string {
  return `${conversion.table} was made by an earlier Nextly version. This save brings it up to date: ${conversion.change}.`;
}

/**
 * Refuses a save that would convert a column the caller did not acknowledge:
 * the Builder changes only what it said it would, so each conversion is named
 * in the review (`previewCollectionSave`) and confirmed before it is written.
 */
function refuseUnconfirmedConversions(
  plan: SavePlan,
  save: CollectionSave
): void {
  if (save.entity === null) return;
  const acknowledged = new Set(save.acknowledgedConversions ?? []);
  const unconfirmed = (plan.adoption?.conversions ?? []).filter(
    c => !acknowledged.has(c.column)
  );
  if (unconfirmed.length === 0) return;
  throw new NextlyError({
    code: "NEXTLY_SCHEMA_CONVERSION_UNCONFIRMED",
    publicMessage: `${unconfirmed.map(conversionNotice).join(" ")} Review the save and confirm the conversion to write it.`,
    logContext: { columns: unconfirmed.map(c => c.column) },
  });
}

/**
 * How the generator judges the save's fields joining translation: worded for
 * the Builder, and knowing which of them an earlier apply of the same change
 * already moved here and which of those the save narrows (`joinRetries`), as
 * the push's preflight judges them. The file is generated before that push runs, so without it a retry
 * the push would finish, or refuse with how to finish it, is refused first as
 * a first attempt, in the words for code.
 */
async function joiningJudgementOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<NonNullable<GenerateArgs["joiningJudgement"]>> {
  return {
    slug: save.slug,
    surface: "builder",
    retries:
      save.previous !== null && save.entity !== null
        ? await joinRetries({
            adapter: deps.adapter,
            tableName: table,
            // The Builder's column rule, which made the entity's tables.
            builtBy: kindOf(save).builtBy,
            oldFields: namedFields(save.previous),
            newFields: namedFields(save.entity),
          })
        : { moved: new Set(), narrowed: new Set() },
  };
}

/** The collection's fields that carry a column's name; a layout field has none. */
function namedFields(entity: UiSchemaEntity) {
  return entity.fields.flatMap(f =>
    f.name === undefined ? [] : [{ ...f, name: f.name }]
  );
}

/** The files a save writes, adopt first. */
interface SaveFiles {
  adopt: string | undefined;
  change: string[];
}

/**
 * Generate the save's files into `deps.migrationsDir`: the adoption, where
 * there is one, then the change, a millisecond later so it runs after.
 */
async function writeFiles(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  plan: SavePlan,
  onWritten: (names: string[]) => Promise<void>
): Promise<SaveFiles> {
  // An adopted collection's address and sibling fields predate those rules.
  const held =
    plan.adoption !== null && save.previous !== null
      ? { held: [save.previous] }
      : {};
  const now = save.now ?? new Date();
  let adopt: string | undefined;
  if (plan.adoption !== null && save.previous !== null) {
    const adopted = await generateFor(deps, {
      ...held,
      manifest: withEntity(
        plan.current,
        kindOf(save),
        save.slug,
        save.previous
      ),
      save,
      name: `${migrationSlug(save.slug)}_adopt`,
      table: plan.table,
      now,
      tablesAsTheyStand: [plan.adoption.table],
    });
    await onWritten(adopted);
    if (adopted.length > 1) {
      // A translated collection's companion table is written as files of its
      // own, with no snapshot to adopt it against.
      throw new NextlyError({
        code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
        publicMessage: `${save.slug} is translated, and its table was made by an earlier Nextly version with no migration recording it. Record it first: run \`nextly migrate:create\`, then \`nextly migrate:resolve --applied <file>\` for each file it writes, and save again.`,
      });
    }
    adopt = adopted[0];
  }
  // Each conversion to the one mapping in a file of its own, run before the
  // change: a stored value one cannot take stops it at its first statement,
  // before the person's change has touched the table.
  let offset = adopt === undefined ? 0 : 1;
  const convert: string[] = [];
  // A delete converts nothing: the table goes.
  if (
    (plan.adoption?.conversions.length ?? 0) > 0 &&
    save.previous !== null &&
    save.entity !== null
  ) {
    convert.push(
      ...(await generateFor(deps, {
        ...held,
        manifest: withEntity(
          plan.current,
          kindOf(save),
          save.slug,
          save.previous
        ),
        save,
        name: `${migrationSlug(save.slug)}_convert`,
        table: plan.table,
        now: new Date(now.getTime() + offset),
      }))
    );
    await onWritten(convert);
    offset += 1;
  }
  const change = await generateFor(deps, {
    ...held,
    manifest: plan.next,
    save,
    joiningJudgement: await joiningJudgementOf(deps, save, plan.table),
    name: `${migrationSlug(save.slug)}_${save.change}`,
    table: plan.table,
    now: new Date(now.getTime() + offset),
    ...(await movesOf(deps, save, plan.table)),
    ...fileResolutions(deps, save, plan.table),
    ...(save.keys === undefined
      ? {}
      : { newTableKeys: new Map([[plan.table, save.keys.after]]) }),
    // An existing table's keys before and after, which SQLite changes by rebuilding the table
    // (`foreignKeysOfExistingTables`); PostgreSQL and MySQL take the appended statements.
    ...(save.keys === undefined ||
    save.entity === null ||
    save.previous === null
      ? {}
      : { existingTableKeys: new Map([[plan.table, save.keys]]) }),
  });
  await onWritten(change);
  return { adopt, change: [...convert, ...change] };
}

/**
 * The history checks `nextly migrate` makes before its first write, asked as
 * they are asked there: through the command's own module, loaded on first use
 * as boot loads it. A refusal reaches the person saving as a conflict with the
 * text the command prints, naming what to settle.
 *
 * Asked by a Builder save, and by the settle of a save the process left
 * part-way before its first write (`settleLeftSaves`). That settle resolves the
 * left saves' own stopped attempts, so an unresolved attempt at one of the
 * files it settles (`settling`) is not refused; any other one is.
 */
export async function checkSaveHistory(
  deps: Pick<CollectionSaveDeps, "adapter" | "migrationsDir" | "logger">,
  options: {
    /** The files of the left saves the caller settles. */
    settling?: ReadonlySet<string>;
    /** What refuses, as the message names it. */
    command?: string;
  } = {}
): Promise<void> {
  const [
    {
      assertAppliedFilesPresent,
      assertAppliedFilesUnchanged,
      refuseUnresolvedAppAttempts,
    },
    { CliError },
  ] = await Promise.all([
    import("../../../cli/commands/migrate"),
    import("../../../cli/errors/cli-error"),
  ]);
  const args = {
    adapter: deps.adapter,
    db: deps.adapter.getDrizzle(),
    dialect: deps.adapter.getCapabilities().dialect,
    migrationsDir: deps.migrationsDir,
    logger: commandLogger(deps.logger),
    command: options.command ?? "the Schema Builder save",
  };
  try {
    await refuseUnresolvedAppAttempts(args).catch((error: unknown) => {
      if (!onlySettledAttempts(error, options.settling)) throw error;
    });
    await assertAppliedFilesUnchanged(args);
    await assertAppliedFilesPresent(args);
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    const text =
      error instanceof CliError
        ? `${error.what} ${error.next}`
        : error.publicMessage;
    throw new NextlyError({
      code: "NEXTLY_MIGRATION_HISTORY_REFUSED",
      publicMessage: text,
      logContext: { refusedBy: error.code },
      cause: error,
    });
  }
}

/**
 * Whether `error` refuses only over unresolved attempts at `settling`, the files of the saves left
 * part-way the caller settles: the stops it is there to resolve. A refusal naming any other file,
 * or none, is the history's, and stands.
 */
function onlySettledAttempts(
  error: unknown,
  settling: ReadonlySet<string> | undefined
): boolean {
  if (settling === undefined || !NextlyError.is(error)) return false;
  const attempts = (
    error.logContext as { attempts?: ReadonlyArray<{ filename?: unknown }> }
  )?.attempts;
  return (
    Array.isArray(attempts) &&
    attempts.length > 0 &&
    attempts.every(
      a => typeof a.filename === "string" && settling.has(a.filename)
    )
  );
}

/**
 * A logger in the command's shape for the history checks, which say only what
 * they find (`info`, `warn`, `error`); the rest of the command's output has no
 * reader here.
 */
function commandLogger(logger: CollectionSaveDeps["logger"]) {
  const none = () => {};
  return {
    debug: none,
    info: (m: string) => logger.info(m),
    warn: (m: string) => logger.warn(m),
    error: (m: string) => logger.error(m),
    success: (m: string) => logger.info(m),
    newline: none,
    divider: none,
    header: none,
    item: none,
    keyValue: none,
    table: none,
    spinner: () => ({ stop: none }),
    setOptions: none,
    getOptions: () => ({}),
  };
}

/**
 * `manifest` holding the collection as it stood before the save, where the
 * file does not: one an earlier version made, which the file never recorded.
 * Taken as it stands, without the checks a change is put through, so the
 * change is then judged against what already existed rather than as new.
 */
function withPreviousRecorded(
  manifest: UiSchemaManifest,
  save: CollectionSave
): UiSchemaManifest {
  const list = kindOf(save).manifest;
  if (
    save.previous === null ||
    manifest[list].some(c => c.slug === save.slug)
  ) {
    return manifest;
  }
  return { ...manifest, [list]: [...manifest[list], save.previous] };
}

/**
 * The definition with the `kind` entity `slug` replaced by `entity`, or
 * removed where it is null.
 */
function withEntity(
  manifest: UiSchemaManifest,
  kind: SaveKind,
  slug: string,
  entity: UiSchemaEntity | null
): UiSchemaManifest {
  return entity === null
    ? mutateManifest(manifest, { type: "delete", kind: kind.manifest, slug })
    : mutateManifest(manifest, {
        type: "upsert",
        kind: kind.manifest,
        entity,
        // The Builder's own save, which judged the workflow it names before writing it.
        ownsWorkflowKeys: true,
      });
}

/** Whether `path` reads as `text` now; a file that cannot be read does not. */
async function holdsText(path: string, text: string): Promise<boolean> {
  try {
    return (await readIfPresent(path)) === text;
  } catch {
    return false;
  }
}

/** A file's text, or undefined where there is none. */
async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Replace `path` with `text` in one rename, so a reader never sees half a
 * file, and a write that fails leaves the old one whole. `beforePlace` runs
 * once the text is written in full and before it replaces `path`: a refusal
 * there leaves `path` as it was.
 */
export async function writeAtomically(
  path: string,
  text: string,
  beforePlace?: () => Promise<void>
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { encoding: "utf-8", flag: "wx" });
    await beforePlace?.();
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The collection a save is about: as it becomes, or as it was when deleted. */
function collectionOf(save: CollectionSave): UiSchemaEntity {
  const entity = save.entity ?? save.previous;
  if (entity === null) {
    throw new NextlyError({
      code: "INTERNAL_ERROR",
      publicMessage: "A collection save names no collection.",
      logContext: { slug: save.slug },
    });
  }
  return entity;
}

/**
 * Where the translations table of `table`, and the main table's translated columns, differ from
 * what the newest snapshot records of them (`recordedTable`), for `refuseCompanionDrift`, and for
 * a settle judging whether a left save's translations table stands where a snapshot says.
 *
 * The table's presence is a fact of its own: one holding only its structural columns has no
 * translated column to tell it from a missing one, and a file planned from a history that records
 * none creates it again. Names are compared as the dialect compares them (`identifierKey`), since
 * MySQL and SQLite take `TITLE` and `title` for one column, and the file's statements would too.
 *
 * A push plans the database as it stands (`pushTarget`, absent where the save runs its file, which
 * is planned from the history), so three things are not counted for one:
 * - A translated column the main table keeps. Unattended provisioning (boot, `db:sync`, the
 *   development reload) keeps such columns by design, and the push restores a kept column's value
 *   rather than adding the column again, as a file would.
 * - A translations column the save's target translates. A field joining translation takes a
 *   column already there, judging its definition (`judgeCompanionColumns`), as one an earlier
 *   apply moved or an unattended reconcile added.
 * - The translations table itself, where the save turns translation on: an enable an earlier
 *   apply left half-applied is finished. Its columns are still judged, against none recorded.
 */
export async function companionDriftItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  table: string,
  recordedTable: TableSpec,
  pushTarget: PushTarget | undefined
): Promise<DriftItem[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const companion = `${table}_locales`;
  const presence = await companionPresenceItems(
    deps,
    companion,
    recordedTable,
    pushTarget
  );
  if (presence !== undefined) return presence;
  const taken = new Set([...(pushTarget?.columns ?? [])].map(key));

  // Every column the history records on the translations table: the translated values, and the
  // overlay of each repeater or group keeping its text per language (`overlayColumns`), which
  // stands there beside its structure on the main table. An overlay is no drift; taken for one,
  // the advice to drop what the history does not record would delete its text.
  const recorded = [
    ...(recordedTable.localizedColumns ?? []),
    ...(recordedTable.overlayColumns ?? []),
  ];
  const recordedKeys = new Set(recorded.map(key));
  // The structural columns by the same key, so `_LOCALE` is the structural `_locale` where the
  // dialect compares without case.
  const structural = new Set([...COMPANION_STRUCTURAL_COLUMNS].map(key));
  const live = (await companionColumnNames(deps.adapter, table)).filter(
    column => !structural.has(key(column))
  );
  const liveKeys = new Set(live.map(key));
  const onMain =
    pushTarget === undefined
      ? await translatedColumnsKeptOnMain(deps, table, recordedTable)
      : [];
  return [
    ...live
      .filter(
        column => !recordedKeys.has(key(column)) && !taken.has(key(column))
      )
      .map(column => ({
        kind: "+" as const,
        detail: `${companion}.${column} present in DB`,
      })),
    ...recorded
      .filter(column => !liveKeys.has(key(column)))
      .map(column => ({
        kind: "-" as const,
        detail: `${companion}.${column} absent from DB`,
      })),
    ...onMain.map(column => ({
      kind: "+" as const,
      detail: `${table}.${column} present in DB`,
    })),
    ...(await companionIndexDriftItems(deps, companion, recordedTable)),
  ];
}

/**
 * The translations table's presence against the history, for `companionDriftItems`: the drift to
 * name where it stands against the record, none where it is absent and recorded absent (nothing
 * more to judge), and undefined where its columns are to be judged.
 *
 * The snapshot records a translations table as a list of its translated columns, empty where it
 * holds none, and an untranslated table as none. A translated table recorded without the list has
 * none too, or, in a snapshot from before empty lists were written, may have one the migration
 * files made; `migrate:create` asks those files then, so its presence is not judged. A push takes
 * one already there where it turns translation on (judged by its structure, `companionShapeItems`,
 * then its columns against none recorded), and a push building the whole table again builds a
 * missing one with it.
 */
async function companionPresenceItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  companion: string,
  recordedTable: TableSpec,
  pushTarget: PushTarget | undefined
): Promise<DriftItem[] | undefined> {
  const recordedExists =
    recordedTable.localized !== true
      ? false
      : recordedTable.localizedColumns !== undefined || undefined;
  const liveExists = await companionTableExists(deps.adapter, companion);
  if (recordedExists === undefined || recordedExists === liveExists) {
    return liveExists ? undefined : [];
  }
  if (liveExists && pushTarget?.translated === true) {
    // Taken as the enable's own only where it has a translations table's structure: a table made
    // by hand, or left without its keys, would meet writes that match rows on them.
    const shape = await companionShapeItems(deps, companion);
    return shape.length > 0 ? shape : undefined;
  }
  if (!liveExists && pushTarget?.buildsWholeTable === true) return [];
  return [
    {
      kind: liveExists ? "+" : "-",
      detail: `${companion} ${liveExists ? "present in" : "absent from"} DB`,
    },
  ];
}

/**
 * A translated column the main table holds too, where the history records it on the translations
 * table alone: a file turning translation off would add it to the main table again. Asked only
 * where the save runs its file (`companionDriftItems`).
 */
async function translatedColumnsKeptOnMain(
  deps: Pick<CollectionSaveDeps, "adapter">,
  table: string,
  recordedTable: TableSpec
): Promise<string[]> {
  const recorded = recordedTable.localizedColumns ?? [];
  if (recorded.length === 0) return [];
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const recordedKeys = new Set(recorded.map(key));
  const recordedOnMain = new Set(recordedTable.columns.map(c => key(c.name)));
  return (await liveColumnsOf(deps.adapter, table))
    .map(c => c.name)
    .filter(
      column =>
        recordedKeys.has(key(column)) && !recordedOnMain.has(key(column))
    );
}

/**
 * The per-language unique indexes of the translated columns the history records, where the
 * database holds another set: a recorded one missing, not unique, or standing on whole columns
 * other than its column and the language (`-`), or one under a translated column's index name the
 * history does not record (`+`). An index of that name on `(title, _parent)` lets a title repeat
 * within a language, and the file, which drops it by name and creates the right one, could fail
 * on the create after its earlier statements committed. A text column's index is an expression
 * (PostgreSQL, MySQL) or partial (SQLite), whose column the catalog does not name, so one of
 * those under the name is taken as the per-language index. The file drops and creates
 * these indexes by name, without asking the database first, so it would fail part way over either.
 * Only the translated columns' own index names are judged: the table's structural indexes are not
 * the history's to record here.
 */
async function companionIndexDriftItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  companion: string,
  recordedTable: TableSpec
): Promise<DriftItem[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const db = deps.adapter.getDrizzle();
  const indexes = await readIndexUniqueness(db, dialect, companion);
  const liveAny = new Set([...indexes.keys()].map(key));
  const liveUnique = new Set([...uniqueIndexNames(indexes)].map(key));
  // What each index stands on, where it stands on whole columns, by the same keys. An expression
  // or partial index is not among them.
  const keysOf = new Map(
    [...(await readIndexColumns(db, dialect, companion))].map(
      ([name, columns]) => [key(name), columns.map(key).sort()] as const
    )
  );
  const perLanguage = (name: string, column: string): boolean => {
    if (!liveUnique.has(key(name))) return false;
    const keys = keysOf.get(key(name));
    return (
      keys === undefined ||
      keys.join("\u0000") ===
        [key(column), key(COMPANION_LOCALE_COLUMN)].sort().join("\u0000")
    );
  };
  const recordedUnique = new Set(
    (recordedTable.uniqueLocalizedColumns ?? []).map(entry =>
      key(typeof entry === "string" ? entry : entry.column)
    )
  );
  return (recordedTable.localizedColumns ?? []).flatMap(
    (column): DriftItem[] => {
      const name = companionUniqueIndexName(companion, column);
      if (recordedUnique.has(key(column))) {
        return perLanguage(name, column)
          ? []
          : [
              {
                kind: "-" as const,
                detail: `${companion} index ${name} absent from DB`,
              },
            ];
      }
      return liveAny.has(key(name))
        ? [
            {
              kind: "+" as const,
              detail: `${companion} index ${name} present in DB`,
            },
          ]
        : [];
    }
  );
}

/**
 * Refuse a save whose translations table (`<table>_locales`) is not, in the
 * database, what the migration history records of it, before anything is
 * written: the save's file is planned from that record, and run over another
 * table it would fail part way or translate the wrong columns. The refusal is
 * the one `nextly migrate` gives a database that matches neither end of a
 * migration (`NEXTLY_MIGRATION_DRIFT`), naming each column the database has
 * that the history does not (`+`) and each it lacks (`-`). A translated
 * column the main table holds as well, which the history records on the
 * translations table alone, is drift too where the save runs its file:
 * turning translation off would add it to the main table again. So are a
 * translations table there or missing against the history, and a
 * per-language unique index that is (`companionDriftItems`).
 *
 * Judged only for a save that is translated before or after, and only where
 * the snapshot records the table and says which of its tables were
 * translated: a table no snapshot records is adopted from the database, and a
 * snapshot from before that record says nothing of its translations table.
 *
 * Judged, as `nextly migrate` judges a file, against both ends: the newest
 * snapshot this database's ledger reaches (`newestReachedSnapshot`) and the
 * newest in the folder. They differ where an earlier save stopped part way and
 * kept its files, recorded applied nowhere: the table then stands between the
 * two, and only one that matches neither is drift. The differences named are
 * the applied history's.
 */
async function refuseCompanionDrift(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string,
  road: { runsFile: boolean; buildsWholeTable: boolean }
): Promise<void> {
  if (save.previous?.localized !== true && save.entity?.localized !== true) {
    return;
  }
  const pushTarget = road.runsFile
    ? undefined
    : pushTargetOf(deps, save, road.buildsWholeTable);
  const metaDir = join(deps.migrationsDir, "meta");
  const reached = await newestReachedSnapshot(deps);
  const newestName = await newestSnapshotName(metaDir);
  const newest =
    newestName === undefined
      ? null
      : ((await snapshotEnd(metaDir, newestName)) ?? null);
  const ends = (
    reached?.filename === newest?.filename ? [reached] : [reached, newest]
  ).filter(
    (end): end is LatestSnapshot => end !== null && recordsTranslations(end)
  );
  // A table no end records is adopted from the database: nothing judges it.
  if (!ends.some(end => recordedTableOf(end, table) !== undefined)) return;
  let named: { snapshot: LatestSnapshot; items: DriftItem[] } | undefined;
  for (const end of ends) {
    // An end that does not record the table (a history from before the entity, or a kept delete)
    // says it has no translations table: a match only where there is none.
    const recordedTable = recordedTableOf(end, table);
    const items =
      recordedTable === undefined
        ? await companionPresentItems(deps, table)
        : await companionDriftItems(deps, table, recordedTable, pushTarget);
    if (items.length === 0) return;
    named ??= { snapshot: end, items };
  }
  if (named === undefined) return;
  const migration = named.snapshot.filename.replace(/\.snapshot\.json$/, "");
  throw migrationDriftError({
    migration,
    file: join(deps.migrationsDir, `${migration}.sql`),
    driftItems: named.items,
  });
}

/** What a push takes as it finds it (`companionDriftItems`): the save's translated target. */
interface PushTarget {
  /** Whether the save leaves the entity translated. */
  translated: boolean;
  /** The translations columns of the fields the save leaves translated. */
  columns: ReadonlySet<string>;
  /** Whether the push builds the whole table again, its translations table with it. */
  buildsWholeTable: boolean;
}

/** The push's target of `save`, its translated columns named by the kind's column rule. */
function pushTargetOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  buildsWholeTable: boolean
): PushTarget {
  const entity = save.entity;
  const translated = entity?.localized === true;
  return {
    translated,
    buildsWholeTable,
    columns: new Set(
      entity === null
        ? []
        : translatedColumnNames({
            // The definition file's fields, read as the save's other checks read them.
            fields: entity.fields as unknown as FieldDefinition[],
            entityLocalized: translated,
            dialect: deps.adapter.getCapabilities().dialect,
            builtBy: kindOf(save).builtBy,
          })
    ),
  };
}

/** Whether `end` says which of its tables were translated, so it can judge a translations table. */
function recordsTranslations(end: LatestSnapshot): boolean {
  return (
    end.data.translatedFieldsRecorded === true ||
    end.data.snapshot.tables.some(t => t.localized === true)
  );
}

/** `table` as `end` records it, where it does. */
function recordedTableOf(
  end: LatestSnapshot,
  table: string
): TableSpec | undefined {
  return end.data.snapshot.tables.find(t => t.name === table);
}

/** The translations table of `table`, where it stands: drift against an end recording none. */
async function companionPresentItems(
  deps: CollectionSaveDeps,
  table: string
): Promise<DriftItem[]> {
  const companion = `${table}_locales`;
  return (await companionTableExists(deps.adapter, companion))
    ? [{ kind: "+", detail: `${companion} present in DB` }]
    : [];
}

/**
 * Where a translations table standing in the database lacks the structure every translated write
 * relies on: each structural column a healthy one must have (`COMPANION_STRUCTURAL_COLUMNS` less
 * `COMPANION_OPTIONAL_STRUCTURAL_COLUMNS`, the field group plan's rule), a primary key of exactly
 * `(_parent, _locale)`, the target a translated write matches rows on, and the key columns as the
 * translations table's create makes them (`buildCompanionCreateStatement`): `_parent` NOT NULL, of
 * the main table's `id` type, referencing that `id`; `_locale` NOT NULL and text.
 *
 * Its twin is the structural check in `field-groups/services/reconcile-field-group-plan.ts`: both
 * derive from those constants and `COMPANION_KEY_COLUMNS` in `i18n/companion-columns.ts`, so a
 * change to what a healthy translations table must have changes both.
 */
async function companionShapeItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  companion: string
): Promise<DriftItem[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const spec = (await liveTables(deps, [companion])).tables.find(
    t => t.name === companion
  );
  const columns = spec?.columns ?? [];
  const present = new Set(columns.map(c => key(c.name)));
  const missing = [...COMPANION_STRUCTURAL_COLUMNS]
    .filter(column => !COMPANION_OPTIONAL_STRUCTURAL_COLUMNS.has(column))
    .filter(column => !present.has(key(column)))
    .map(column => ({
      kind: "-" as const,
      detail: `${companion}.${column} absent from DB`,
    }));
  const liveKey = columns.filter(c => c.primaryKey === true).map(c => c.name);
  const keyMatches =
    liveKey.length === COMPANION_KEY_COLUMNS.length &&
    COMPANION_KEY_COLUMNS.every(column =>
      liveKey.some(name => key(name) === key(column))
    );
  return [
    ...missing,
    ...(keyMatches
      ? []
      : [
          {
            kind: "?" as const,
            detail: `${companion} has the primary key (${liveKey.join(", ") || "none"}) in DB, not (${COMPANION_KEY_COLUMNS.join(", ")})`,
          },
        ]),
    ...(await keyColumnItems(deps, companion, columns)),
    ...(await parentForeignKeyItems(deps, companion)),
  ];
}

/**
 * Where `_parent` or `_locale` stands otherwise than the translations table's create makes it:
 * nullable, `_parent` of another type than the main table's `id`, or `_locale` not text. Types are
 * compared as the same introspection reads both tables.
 */
async function keyColumnItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  companion: string,
  columns: readonly ColumnSpec[]
): Promise<DriftItem[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const main = companion.replace(/_locales$/, "");
  const columnOf = (name: string) =>
    columns.find(c => key(c.name) === key(name));
  const items: DriftItem[] = [];
  for (const name of COMPANION_KEY_COLUMNS) {
    const column = columnOf(name);
    if (column?.nullable === true) {
      items.push({
        kind: "?",
        detail: `${companion}.${name} is nullable in DB`,
      });
    }
  }
  const mainId = (await liveTables(deps, [main])).tables
    .find(t => t.name === main)
    ?.columns.find(c => key(c.name) === key("id"));
  const parent = columnOf(COMPANION_PARENT_COLUMN);
  if (
    parent !== undefined &&
    mainId !== undefined &&
    parent.type.toLowerCase() !== mainId.type.toLowerCase()
  ) {
    items.push({
      kind: "?",
      detail: `${companion}.${COMPANION_PARENT_COLUMN} is ${parent.type} in DB, not ${mainId.type} as ${main}.id`,
    });
  }
  const locale = columnOf(COMPANION_LOCALE_COLUMN);
  if (locale !== undefined && !/char|text/i.test(locale.type)) {
    items.push({
      kind: "?",
      detail: `${companion}.${COMPANION_LOCALE_COLUMN} is ${locale.type} in DB, not text`,
    });
  }
  return items;
}

/** Where `_parent` does not reference the main table, as the translations table's create makes it. */
async function parentForeignKeyItems(
  deps: Pick<CollectionSaveDeps, "adapter">,
  companion: string
): Promise<DriftItem[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const main = companion.replace(/_locales$/, "");
  const targets = await readForeignKeyTargets(
    deps.adapter.getDrizzle(),
    dialect,
    companion
  );
  // A target as the catalog names it, without quotes or a schema.
  const bare = (target: string) =>
    target.replace(/"/g, "").split(".").pop() ?? target;
  const parentTargets = [...targets]
    .filter(([column]) => key(column) === key(COMPANION_PARENT_COLUMN))
    .flatMap(([, list]) => list);
  return parentTargets.some(target => key(bare(target)) === key(main))
    ? []
    : [
        {
          kind: "-",
          detail: `${companion} foreign key ${COMPANION_PARENT_COLUMN} → ${main} absent from DB`,
        },
      ];
}

/**
 * `name`'s snapshot as an end a translations table is judged against: undefined where there is no
 * such file, and null where it cannot judge one. An older-format snapshot a template starts from
 * is read as tables made untranslated (`templateStartFor`), so it says nothing of a translations
 * table, and the parser refuses it as it stands.
 */
async function snapshotEnd(
  metaDir: string,
  name: string
): Promise<LatestSnapshot | null | undefined> {
  const content = await readIfPresent(join(metaDir, name));
  if (content === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Not JSON: `parseSnapshotFile` says so.
  }
  if (isOlderFormatSnapshot(parsed)) return null;
  return { filename: name, data: parseSnapshotFile(content, name) };
}

/**
 * The newest snapshot this database's history reaches: the newest at or before the newest file the
 * ledger records applied. A file after that one is recorded applied nowhere. A pushed save refused
 * part-way keeps its files so, and the database then stands between the applied history and that
 * file's target: judged against the kept file, the table the save left would read as drift, and
 * no later save could get past it. Where the ledger records no file applied, the newest snapshot
 * stands. Null where the end cannot judge a translations table (`snapshotEnd`).
 *
 * Read by migration, as the runner groups the folder (`groupMigrationFiles`): a migration written
 * only as a dialect's variant (`<name>.mysql.sql`) is recorded under its base name, and its
 * snapshot is the base name's.
 */
async function newestReachedSnapshot(
  deps: CollectionSaveDeps
): Promise<LatestSnapshot | null> {
  const metaDir = join(deps.migrationsDir, "meta");
  const migrations = [
    ...groupMigrationFiles(await sqlFiles(deps.migrationsDir)).keys(),
  ].sort((a, b) => a.localeCompare(b));
  const repo = new SchemaEventsRepository(
    deps.adapter.getDrizzle(),
    deps.adapter.getCapabilities().dialect
  );
  let reached = -1;
  for (let at = migrations.length - 1; at >= 0; at -= 1) {
    if (await repo.isFileApplied(`${migrations[at]}.sql`)) {
      reached = at;
      break;
    }
  }
  const candidates =
    reached === -1 ? migrations : migrations.slice(0, reached + 1);
  for (const migration of [...candidates].reverse()) {
    const end = await snapshotEnd(metaDir, `${migration}.snapshot.json`);
    if (end !== undefined) return end;
  }
  return null;
}

/** A slug as a migration name spells it. */
const migrationSlug = (slug: string) => slug.replace(/-/g, "_");

/**
 * Whether the collection's table is in the database and in no snapshot: a
 * table an earlier Builder made, which the folder cannot replay until a file
 * describes it.
 */
async function needsAdopting(
  deps: CollectionSaveDeps,
  table: string
): Promise<boolean> {
  const latest = await loadLatestSnapshot(join(deps.migrationsDir, "meta"));
  if (latest?.data.snapshot.tables.some(t => t.name === table) === true) {
    return false;
  }
  return deps.adapter.tableExists(table);
}

type MovesFacts = Pick<
  GenerateArgs,
  "valueMoves" | "refilledColumns" | "valuesMovedIn"
>;

/** The facts of a save's moves the generator takes, each left out where the moves have none. */
function movesFacts(args: MovesFacts): MovesFacts {
  const facts: MovesFacts = {};
  if ((args.valueMoves?.length ?? 0) > 0) facts.valueMoves = args.valueMoves;
  if ((args.refilledColumns?.length ?? 0) > 0) {
    facts.refilledColumns = args.refilledColumns;
  }
  if ((args.valuesMovedIn?.length ?? 0) > 0) {
    facts.valuesMovedIn = args.valuesMovedIn;
  }
  return facts;
}

/**
 * The field a column or table the save removes belongs to, read from the fields before the save:
 * the field whose column it is, or the many-to-many whose join table it is. None where it is
 * neither (a translations table, say), and the refusal then names the table alone.
 */
function fieldOfRemoval(
  save: CollectionSave,
  table: string,
  dialect: SupportedDialect
): (removedTable: string, column?: string) => string | undefined {
  const previous = (save.previous?.fields ??
    []) as unknown as FieldDefinition[];
  const builtBy = kindOf(save).builtBy;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return (removedTable, column) =>
    column === undefined
      ? previous.find(
          field =>
            usesJunctionTable(field) &&
            same(junctionTableNameFor(table, field), removedTable)
        )?.name
      : fieldOfColumn(previous, column, dialect, builtBy);
}

/**
 * Generate the collection's migration from `manifest` into the folder, and
 * name every file the run wrote (its main file and any companion beside it),
 * in run order.
 */
async function generateFor(
  deps: CollectionSaveDeps,
  args: {
    manifest: UiSchemaManifest;
    save: CollectionSave;
    name: string;
    table: string;
    now: Date;
    tablesAsTheyStand?: TableSpec[];
    appended?: { up: AddedStatements; down: AddedStatements };
    /** Columns the save drops whose values its moves copied first (`movesOf`). */
    valueMoves?: GenerateArgs["valueMoves"];
    /** Columns the save adds that its moves fill last (`movesOf`). */
    refilledColumns?: GenerateArgs["refilledColumns"];
    /** The table whose values the save's moves carry, where they carry any (`movesOf`). */
    valuesMovedIn?: GenerateArgs["valuesMovedIn"];
    newTableKeys?: ReadonlyMap<string, readonly ForeignKeySpec[]>;
    existingTableKeys?: GenerateArgs["foreignKeysOfExistingTables"];
    resolutions?: readonly ColumnResolution[];
    /** Collections the database holds that no snapshot records (`appMigrationInputs`). */
    held?: readonly UiSchemaEntity[];
    /** How the collection's fields joining translation are judged (`joiningJudgementOf`). */
    joiningJudgement?: GenerateArgs["joiningJudgement"];
  }
): Promise<string[]> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const inputs = await appMigrationInputs({
    ...(await inputsArgs(deps, args.save, args.held)),
    manifest: args.manifest,
  });
  const before = new Set(await sqlFiles(deps.migrationsDir));
  const snapshotsBefore = new Set(await snapshotFiles(deps.migrationsDir));
  // A generation that fails part-way may have written some of its files (the
  // SQL before its snapshot, the main file before a companion): each is
  // removed before the failure travels, so nothing of a refused save is left
  // for `nextly migrate` to apply.
  const removeWritten = async () => {
    for (const file of await sqlFiles(deps.migrationsDir)) {
      if (!before.has(file)) {
        await rm(join(deps.migrationsDir, file), { force: true });
      }
    }
    for (const file of await snapshotFiles(deps.migrationsDir)) {
      if (!snapshotsBefore.has(file)) {
        await rm(join(deps.migrationsDir, "meta", file), { force: true });
      }
    }
  };
  const generated = generateMigration({
    name: args.name,
    dialect,
    migrationsDir: deps.migrationsDir,
    collections: inputs.collections,
    singles: inputs.singles,
    components: inputs.components,
    // The starting point the inputs were checked against, read once.
    previous: inputs.latest,
    // The names the site's storage is on, which the save named its field groups under: a history
    // on the other names is refused, naming the step between them, rather than planned across.
    fieldGroupNaming: inputs.fieldGroupNaming,
    // Every permission the config declares, by owner, from the same entities and by the same
    // record `migrate:create` writes (`appMigrationInputs`), a departed plugin's kept. Left out,
    // the snapshot carried the previous one's record forward, without the permissions of an
    // entity this save made or removed, and the next `migrate:create` wrote a migration of that
    // difference alone.
    permissions: inputs.permissions,
    metadataUpserts: inputs.metadataUpserts,
    previousMetadataUpserts: inputs.previousMetadataUpserts,
    appStream: inputs.appStream,
    defaultLocale: deps.config.localization?.defaultLocale,
    // The site's order, which decides the value a field leaving translation keeps, from the same
    // source the save's own push reads (`appLanguageOrder`: the configuration's where it declares
    // the languages, Settings' otherwise), the configuration's where that has no answer.
    languageOrder:
      appLanguageOrder() ??
      deps.config.localization?.locales.map(locale => locale.code),
    onWarning: message => deps.logger.warn(message),
    // An older unique index still holding a column whose field stops being unique, read from this
    // database, so the file drops it too and every database it runs on ends the same.
    liveUniqueIndexes: tableName =>
      readUniqueIndexesByColumn(deps.adapter.getDrizzle(), dialect, tableName),
    scope: {
      kind: kindOf(args.save).kind,
      slug: args.save.slug,
      tables: new Set([args.table]),
    },
    ...(args.tablesAsTheyStand === undefined
      ? {}
      : { tablesAsTheyStand: args.tablesAsTheyStand }),
    ...(args.appended === undefined
      ? {}
      : { appendedStatements: args.appended }),
    ...movesFacts(args),
    ...(args.newTableKeys === undefined
      ? {}
      : { foreignKeysOfNewTables: args.newTableKeys }),
    ...(args.existingTableKeys === undefined
      ? {}
      : { foreignKeysOfExistingTables: args.existingTableKeys }),
    ...(args.resolutions === undefined
      ? {}
      : { resolutions: args.resolutions }),
    ...(args.joiningJudgement === undefined
      ? {}
      : { joiningJudgement: args.joiningJudgement }),
    decideRenames: candidates =>
      Promise.resolve(renamesOf(candidates, args.save.renamedFields ?? [])),
    // Every file's deletions, in run order, judged before any is written: a column or table the
    // save removes takes with it no element another owner built there (`removed-elements.ts`).
    judgeDeletions: deletions =>
      refuseRemovingOthersElements({
        deletions,
        dialect,
        entity: entityLabel(kindOf(args.save).kind, args.save.slug),
        sources: databaseRemovedElementsSources(deps.adapter, dialect),
        fieldOf: fieldOfRemoval(args.save, args.table, dialect),
      }),
    now: args.now,
  });
  let result: Awaited<typeof generated>;
  try {
    result = await generated;
  } catch (error) {
    // Overtaken by another writer, the generation put nothing of its own in
    // the folder, and what is new there is that writer's: it stays.
    if (!isWriterOvertaken(error)) await removeWritten();
    throw error;
  }
  if (result === null) return [];
  return (await sqlFiles(deps.migrationsDir)).filter(f => !before.has(f));
}

/**
 * What the save's change file carries beyond what the generator writes: its
 * junction statements (`placedJunctions`) and, for a table that exists, its
 * relationship keys' changes (`keyChanges`), each side's drops first and
 * adds last.
 */
function addedStatements(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string,
  moves: EntityMoves = NO_MOVES
): { up: AddedStatements; down: AddedStatements } {
  const junctions =
    save.junctions === undefined
      ? emptyAdded()
      : placedJunctions(save, save.junctions);
  const keys =
    save.keys === undefined || save.entity === null || save.previous === null
      ? emptyAdded()
      : keyChanges(deps.adapter.getCapabilities().dialect, table, save.keys);
  // The moves' stops lead the file, then a move's copy into a group, before any drop; its copy out
  // of one ends it, after every add; each way down the other way round.
  return {
    up: {
      first: [
        ...moves.up.stops,
        ...moves.up.first,
        ...keys.up.first,
        ...junctions.up.first,
      ],
      last: [...junctions.up.last, ...keys.up.last, ...moves.up.last],
    },
    down: {
      first: [
        ...moves.down.stops,
        ...moves.down.first,
        ...keys.down.first,
        ...junctions.down.first,
      ],
      last: [...junctions.down.last, ...keys.down.last, ...moves.down.last],
    },
  };
}

const NO_MOVES: EntityMoves = {
  up: { stops: [], first: [], last: [] },
  down: { stops: [], first: [], last: [] },
  movedColumns: [],
  refilledColumns: [],
};

/**
 * The change file's added statements and the columns its moves drop, with the save's moves
 * planned between the definitions before and after it: a move refused here stops the save before
 * anything is written.
 */
async function movesOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<{
  appended: { up: AddedStatements; down: AddedStatements };
  valueMoves: NonNullable<GenerateArgs["valueMoves"]>;
  refilledColumns: NonNullable<GenerateArgs["refilledColumns"]>;
  valuesMovedIn: NonNullable<GenerateArgs["valuesMovedIn"]>;
}> {
  const moves = plannedMovesOf(deps, save, table);
  // The header names each dropped column as the move it is, with what the group does not carry.
  const sentences = await moveSentencesOf(deps, moves);
  return {
    appended: addedStatements(deps, save, table, moves),
    ...movesFileFacts(moves, table, sentences),
  };
}

/**
 * What each column `moves` drops had that its group does not carry, by column
 * (`movedColumnSentences`), read from the table each is dropped from: the entity's own, or its
 * language table for a field kept per language.
 */
async function moveSentencesOf(
  deps: CollectionSaveDeps,
  moves: EntityMoves
): Promise<Map<string, string>> {
  const byTable = new Map<string, EntityMoves["movedColumns"]>();
  for (const moved of moves.movedColumns) {
    byTable.set(moved.table, [...(byTable.get(moved.table) ?? []), moved]);
  }
  const sentences = new Map<string, string>();
  for (const [table, moved] of byTable) {
    const read = await movedColumnSentences(
      deps.adapter.getDrizzle(),
      deps.adapter.getCapabilities().dialect,
      table,
      moved
    );
    for (const [column, sentence] of read) sentences.set(column, sentence);
  }
  return sentences;
}

/**
 * The save's moves planned between its definitions before and after (`planEntityMoves`), or the
 * refusal of the first that cannot keep its values. A save that creates or deletes the entity
 * moves nothing.
 */
/**
 * Refuses a move while a working draft of the collection holds a value at the field's old place:
 * the move rewrites each entry's row, not a draft's snapshot, which keeps the field where it was,
 * so publishing that draft would drop the pending change (its reads prune a path the definition
 * no longer has). It names the field and how many entries, read before anything is written; once
 * the drafts are published or discarded, the move goes ahead.
 */
async function refuseMovesUnderWorkingDrafts(
  deps: CollectionSaveDeps,
  save: CollectionSave
): Promise<void> {
  if (save.moves === undefined || save.moves.length === 0) return;
  const scope = draftScopeOf(save);
  const drafts = await deps.adapter.select<{
    entryId: string;
    snapshot: unknown;
  }>(VERSIONS_TABLE, {
    where: { and: [...scope.where, ...WORKING_DRAFT_SHAPE] },
  });
  const { holds } = scope;
  for (const move of save.moves) {
    const entries = new Set(
      drafts
        .filter(draft => holds(snapshotRecord(draft.snapshot), move.from))
        .map(draft => draft.entryId)
    );
    if (entries.size === 0) continue;
    const name = move.from.at(-1) ?? "This field";
    const count = entries.size === 1 ? "1 entry" : `${entries.size} entries`;
    throw NextlyError.validation({
      errors: [
        {
          path: move.to.join("."),
          code: "FIELD_MOVE_REFUSED",
          message: `${name} has unpublished changes in a working draft of ${count}, which keeps it where it was. Publish or discard those drafts first, then move ${name}.`,
        },
      ],
      logContext: {
        slug: save.slug,
        field: move.from.join("."),
        drafts: entries.size,
      },
    });
  }
}

/**
 * Where a save's working drafts are, and how a moved path is looked for in one. A collection's and
 * a Single's drafts are their own; a field group's values sit in the drafts of every entity that
 * uses it, under a path this save does not know, so every working draft is read and the moved path
 * looked for at any depth: refused where it may be held, not missed.
 */
function draftScopeOf(save: CollectionSave): {
  where: VersionsWhereCondition[];
  holds: (values: Record<string, unknown>, path: readonly string[]) => boolean;
} {
  if (save.kind === "fieldGroup") {
    return { where: [], holds: holdsKeyAtPathAnywhere };
  }
  return {
    where: [
      {
        column: "scopeKind",
        op: "=",
        value: save.kind === "single" ? "single" : "collection",
      },
      { column: "scopeSlug", op: "=", value: save.slug },
    ],
    holds: holdsKeyAtPath,
  };
}

/** Whether a document's values hold `path`'s key, a null included, at any depth (`holdsKeyAtPath`). */
function holdsKeyAtPathAnywhere(
  values: Record<string, unknown>,
  path: readonly string[]
): boolean {
  if (holdsKeyAtPath(values, path)) return true;
  return Object.values(values).some(value =>
    (Array.isArray(value) ? value : [value]).some(
      item =>
        item !== null &&
        typeof item === "object" &&
        holdsKeyAtPathAnywhere(item as Record<string, unknown>, path)
    )
  );
}

/**
 * Whether a document's values hold `path`'s key, a null included, or a group on the way to it
 * cleared to null: a working draft that clears the field, itself or with its group, may be a
 * pending clear, which the move would drop as it drops a value. The file's own stop asks the same
 * (`workingDraftsStop`).
 */
function holdsKeyAtPath(
  values: Record<string, unknown>,
  path: readonly string[]
): boolean {
  let at: unknown = values;
  for (const key of path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) {
      return false;
    }
    at = (at as Record<string, unknown>)[key];
    // The field's key holding null, or a group above it cleared with it.
    if (at === null) return true;
  }
  return at !== undefined;
}

/**
 * The row columns a save's moves carry into a group, as the save plans them (`plannedMovesOf`):
 * their values are copied by its file before the column goes, so they are not drops. A move the
 * planner refuses is refused here, before anything is written.
 */
export function movedColumnsOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): string[] {
  return plannedMovesOf(deps, save, table).movedColumns.map(
    moved => moved.column
  );
}

function plannedMovesOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): EntityMoves {
  if (
    save.moves === undefined ||
    save.moves.length === 0 ||
    save.previous === null ||
    save.entity === null
  ) {
    return NO_MOVES;
  }
  const planned = planMovingEntity(
    {
      // A collection when the save names no kind.
      kind: save.kind ?? "collection",
      slug: save.slug,
      before: (save.previous.fields ?? []) as FieldDefinition[],
      after: (save.entity.fields ?? []) as FieldDefinition[],
      moves: save.moves,
      ...(save.fieldGroupUsers === undefined
        ? {}
        : { fieldGroupUsers: save.fieldGroupUsers }),
      // Where the values are stored, not whether the entity is translated: under per-language
      // storage a shared entity keeps its translatable fields in the language table too.
      localized: storesPerLanguage(save.entity),
      renames: save.renamedFields ?? [],
      table,
      // A field group's table is made by its own generator; a Single's by the collection's.
      builtBy: save.kind === "fieldGroup" ? "fieldGroup" : "collection",
      // The settings the save's definition keeps, which may name a field the save moves.
      ...(save.entity.admin === undefined ? {} : { admin: save.entity.admin }),
      // The hooks it stores, whose settings name top-level fields as the admin settings do.
      ...(save.entity.hooks === undefined ? {} : { hooks: save.entity.hooks }),
      // A fill answer writes every entry's value before the copy, so it needs no stop.
      filledColumns: (save.resolutions ?? [])
        .filter(resolution => resolution.kind === "fill")
        .map(resolution => toSnakeCase(resolution.column)),
    },
    deps.adapter.getCapabilities().dialect
  );
  refuseDeletesBeforeRefill(save, planned);
  return planned;
}

/**
 * The save's moves planned (`plannedMovesOf`) and judged against the values the database holds,
 * every check counted or read before anything is written: a required field moved out with an entry
 * holding no value, a unique one with a value held twice, a value its new column would not keep,
 * and a working draft keeping the field where it was. The first that fails refuses the save.
 */
async function judgedMovesOf(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): Promise<EntityMoves> {
  const planned = plannedMovesOf(deps, save, table);
  await refuseEmptyRequiredRefills(deps, planned);
  // Repeats are counted as the column keeps the values, so once every value is one it keeps.
  await refuseUnkeptValues(deps, planned);
  await refuseRepeatedUniqueRefills(deps, planned);
  await refuseMovesUnderWorkingDrafts(deps, save);
  return planned;
}

/**
 * Refuses a unique field moved out of a group while two entries hold one value for it, as its
 * column would hold them, counted before anything is written (`repeatedValuesAt`), naming the
 * field and how many values repeat: its column is made unique, which those entries would break
 * part-way through the file. The file stops over any repeat the database it runs on holds as well
 * (`repeatedValuesStop`).
 */
async function refuseRepeatedUniqueRefills(
  deps: CollectionSaveDeps,
  planned: EntityMoves
): Promise<void> {
  const dialect = deps.adapter.getCapabilities().dialect;
  for (const refill of planned.refilledColumns) {
    if (!refill.unique) continue;
    const from = { kind: "json" as const, ...refill.source };
    // The column the values are copied into, whose conversion and comparison the count reads.
    const target: MoveColumn = {
      table: refill.table,
      dialect,
      kind: refill.kind,
      columnType: refill.columnType,
      ...(refill.precision === undefined
        ? {}
        : { precision: refill.precision }),
      ...(refill.scale === undefined ? {} : { scale: refill.scale }),
    };
    const [row] = await querySqlRows<{ count: string | number }>(
      deps.adapter.getDrizzle(),
      dialect,
      sql`SELECT COUNT(*) AS count FROM (${sql.raw(repeatedValuesAt(target, from))}) AS ${sql.identifier("repeats")}`
    );
    const repeats = Number(row?.count ?? 0);
    if (repeats === 0) continue;
    throw NextlyError.validation({
      errors: [
        {
          path: refill.field,
          code: "FIELD_MOVE_REFUSED",
          message: `${refill.field} is unique where it moves to, and ${repeats} of its ${repeats === 1 ? "values is" : "values are"} held by more than one entry in the group it moves out of. Give each entry its own value, or clear the repeats, then move it.`,
        },
      ],
      logContext: { table: refill.table, column: refill.column, repeats },
    });
  }
}

/**
 * Refuses a required field moved out of a group while some entry's group holds no value for it,
 * counted before anything is written: the file would add its column, fill it and make it
 * required, and on MySQL, which keeps the statements a refusal stops after, the column would
 * stay behind.
 */
async function refuseEmptyRequiredRefills(
  deps: CollectionSaveDeps,
  planned: EntityMoves
): Promise<void> {
  const dialect = deps.adapter.getCapabilities().dialect;
  for (const refill of planned.refilledColumns) {
    if (!refill.required) continue;
    const held = holdsValueAt(
      refill.source.column,
      refill.source.keys,
      dialect
    );
    const [row] = await querySqlRows<{ count: string | number }>(
      deps.adapter.getDrizzle(),
      dialect,
      // Counted on the table the field moves in: the entity's own, or its language table.
      sql`SELECT COUNT(*) AS count FROM ${sql.identifier(refill.table)} WHERE NOT (${sql.raw(held)})`
    );
    const empty = Number(row?.count ?? 0);
    if (empty === 0) continue;
    throw NextlyError.validation({
      errors: [
        {
          path: refill.field,
          code: "FIELD_MOVE_REFUSED",
          message: `${empty} ${empty === 1 ? "entry holds" : "entries hold"} no value for ${refill.field} in the group it moves out of, and it is required. Give ${empty === 1 ? "that entry" : "those entries"} a value first, or move it as optional.`,
        },
      ],
      logContext: { table: refill.table, column: refill.column, empty },
    });
  }
}

/** How many entries a check of moved values reads at a time. */
const DATE_CHECK_PAGE = 500;

/** How many of the entries holding a value their column would not keep a refusal names. */
const NAMED_ENTRIES = 3;

/**
 * Refuses a field moved out of a group while some entry's group holds a value its column would
 * not keep as the same value (`keptValuesOf`, one rule per column kind). It names the field and
 * the entries, read before anything is written. The copy would otherwise change the value without
 * saying so (a rounded decimal, MySQL's rounded seconds, a checkbox value read as false), write
 * nothing for that entry on SQLite, roll the file back on PostgreSQL, or stop part-way on MySQL.
 */
async function refuseUnkeptValues(
  deps: CollectionSaveDeps,
  planned: EntityMoves
): Promise<void> {
  const dialect = deps.adapter.getCapabilities().dialect;
  for (const refill of planned.refilledColumns) {
    const kept = keptValuesOf(refill, dialect);
    if (kept === undefined) continue;
    // Read on the table the field moves in, as the required count is.
    const unkept = await unkeptEntries(
      deps,
      refill.table,
      refill.source,
      kept.keeps
    );
    if (unkept.count === 0) continue;
    const { count } = unkept;
    const named = unkept.first.join(", ");
    const more =
      count > NAMED_ENTRIES ? ` and ${count - NAMED_ENTRIES} more` : "";
    throw NextlyError.validation({
      errors: [
        {
          path: refill.field,
          code: "FIELD_MOVE_REFUSED",
          message: `${count} ${count === 1 ? "entry holds" : "entries hold"} a ${kept.noun} for ${refill.field} its own column would not keep as the same ${kept.noun} (${named}${more}). ${kept.ask(count === 1 ? "it" : "each")}, then move the field.`,
        },
      ],
      logContext: {
        table: refill.table,
        column: refill.column,
        unkept: count,
      },
    });
  }
}

/**
 * How many entries' groups hold a value at `source` its column would not keep (`keeps`), and the
 * first ids of them a refusal names, read a page at a time in id order.
 */
async function unkeptEntries(
  deps: CollectionSaveDeps,
  table: string,
  source: { column: string; keys: readonly string[] },
  keeps: KeptValues["keeps"]
): Promise<{ count: number; first: string[] }> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const held = holdsValueAt(source.column, source.keys, dialect);
  const value = heldValueAt(source.column, source.keys, dialect);
  const id = sql.identifier("id");
  // Counted, with only the ids a refusal names kept: a table of millions holds no list of them.
  const unkept = { count: 0, first: [] as string[] };
  // The last id read, as the driver gave it, so the next page starts past it whatever its type.
  let after: unknown;
  for (;;) {
    const past = after === undefined ? sql`` : sql` AND ${id} > ${after}`;
    const rows = await querySqlRows<{
      id: unknown;
      type: unknown;
      text: unknown;
    }>(
      deps.adapter.getDrizzle(),
      dialect,
      sql`SELECT ${id} AS id, ${sql.raw(value.type)} AS type, ${sql.raw(value.text)} AS text FROM ${sql.identifier(table)} WHERE ${sql.raw(held)}${past} ORDER BY ${id} LIMIT ${DATE_CHECK_PAGE}`
    );
    for (const row of rows) {
      if (keeps(row)) continue;
      unkept.count += 1;
      if (unkept.first.length < NAMED_ENTRIES)
        unkept.first.push(String(row.id));
    }
    if (rows.length < DATE_CHECK_PAGE) return unkept;
    after = rows[rows.length - 1].id;
  }
}

/**
 * Refuses deleting the entries without a value in a column a move fills from its group: the
 * file runs that delete before the values arrive, when every entry is without one. A fill is
 * kept: it runs first, and the copy then writes over it each value the group held.
 */
function refuseDeletesBeforeRefill(
  save: CollectionSave,
  planned: EntityMoves
): void {
  const refilled = new Set(planned.refilledColumns.map(c => c.column));
  const deleting = (save.resolutions ?? []).find(
    r =>
      r.kind === "delete_nonconforming" && refilled.has(toSnakeCase(r.column))
  );
  if (deleting === undefined) return;
  throw NextlyError.validation({
    errors: [
      {
        path: deleting.column,
        code: "FIELD_MOVE_REFUSED",
        message: `${deleting.column} takes its values from the group it moves out of, so no entries are deleted for it in the same save. Give the entries without a value one, or move it as optional.`,
      },
    ],
  });
}

const emptyAdded = (): { up: AddedStatements; down: AddedStatements } => ({
  up: { first: [], last: [] },
  down: { first: [], last: [] },
});

/**
 * The statements changing an existing table's relationship keys from
 * `before` to `after`, rendered by the generator's own templates: a key that
 * went or changed is dropped before the generated statements (before its
 * column can go), and one that came or changed is added after them (once its
 * column exists). The down undoes each the other way round. None on SQLite,
 * which cannot alter a key in place: there the generator rebuilds the table
 * with its keys after the change (`foreignKeysOfExistingTables`).
 */
function keyChanges(
  dialect: SupportedDialect,
  table: string,
  keys: NonNullable<CollectionSave["keys"]>
): { up: AddedStatements; down: AddedStatements } {
  if (dialect === "sqlite") return emptyAdded();
  const same = (a: ForeignKeySpec, b: ForeignKeySpec) =>
    JSON.stringify(a) === JSON.stringify(b);
  const kept = keys.before.filter(k => keys.after.some(a => same(k, a)));
  // A key that another on the same columns, under a new name, replaces: dropped with the adds,
  // after its replacement, so the columns are never left unkeyed (MySQL commits each statement).
  const replaced = (
    from: readonly ForeignKeySpec[],
    to: readonly ForeignKeySpec[]
  ) =>
    from.filter(
      k =>
        !kept.some(c => same(k, c)) &&
        to.some(
          a =>
            !kept.some(c => same(a, c)) &&
            a.name !== k.name &&
            a.columns.join("\u0000") === k.columns.join("\u0000")
        )
    );
  const upKept = [...kept, ...replaced(keys.before, keys.after)];
  const downKept = [...kept, ...replaced(keys.after, keys.before)];
  const between = (
    from: readonly ForeignKeySpec[],
    to: readonly ForeignKeySpec[]
  ) =>
    generateStatements(
      diffSnapshots(
        { tables: [{ name: table, columns: [], foreignKeys: [...from] }] },
        { tables: [{ name: table, columns: [], foreignKeys: [...to] }] }
      ),
      dialect,
      []
    );
  return {
    up: {
      first: between(keys.before, upKept),
      last: between(upKept, keys.after),
    },
    down: {
      first: between(keys.after, downKept),
      last: between(downKept, keys.before),
    },
  };
}

/**
 * Where a save's junction statements go in its file. A delete drops each
 * junction before the table it links, and its down recreates them after it;
 * every other save changes them once the table stands, and its down undoes
 * them before the table changes back.
 */
function placedJunctions(
  save: CollectionSave,
  junctions: NonNullable<CollectionSave["junctions"]>
): { up: AddedStatements; down: AddedStatements } {
  const none: readonly string[] = [];
  return save.entity === null
    ? {
        up: { first: junctions.up, last: none },
        down: { first: none, last: junctions.down },
      }
    : {
        up: { first: none, last: junctions.up },
        down: { first: junctions.down, last: none },
      };
}

/**
 * Where the site's field groups are stored, read from the database the save writes to, so the
 * migration it writes names each group's table and registry as the database holds them: the table
 * each registry row names, and the naming a group the registry does not hold yet is created under.
 * A registry that is there but cannot be read refuses the save, rather than naming tables it cannot see.
 */
async function fieldGroupStorageOf(deps: CollectionSaveDeps): Promise<{
  naming: FieldGroupNaming;
  tables: ReadonlyMap<string, string> | undefined;
}> {
  const naming = (await resolveFieldGroupStorageNames(deps.adapter)).naming;
  const stored = await readStoredFieldGroupTables(deps.adapter);
  if (!stored.usable) throw fieldGroupRegistryUnreadable(stored.reason);
  return { naming, tables: stored.tables };
}

/** What `appMigrationInputs` is asked with for this app, its definition aside. */
async function inputsArgs(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  held: readonly UiSchemaEntity[] = []
): Promise<AppMigrationInputsArgs> {
  const { kind } = kindOf(save);
  const fieldGroups = await fieldGroupStorageOf(deps);
  return {
    fieldGroupNaming: fieldGroups.naming,
    ...(fieldGroups.tables === undefined
      ? {}
      : { fieldGroupTables: fieldGroups.tables }),
    ...(held.length === 0
      ? {}
      : { held: held.map((entity): HeldEntity => ({ kind, entity })) }),
    judged: { kind, slug: save.slug },
    config: deps.config,
    ...(deps.deferredExtends === undefined
      ? {}
      : { deferredExtends: deps.deferredExtends }),
    projectRoot: deps.projectRoot,
    migrationsDir: deps.migrationsDir,
    dialect: deps.adapter.getCapabilities().dialect,
    logger: deps.logger,
  };
}

/** Each candidate accepted exactly where the person renamed that field. */
function renamesOf(
  candidates: readonly RenameCandidate[],
  renamed: ReadonlyArray<{ from: string; to: string }>
): { candidate: RenameCandidate; accepted: boolean }[] {
  const pairs = new Set(
    renamed.map(r => `${toSnakeCase(r.from)}\u0000${toSnakeCase(r.to)}`)
  );
  return candidates.map(candidate => ({
    candidate,
    // A renamed field group's rows are moved by the save's own statements (`writerRelations`,
    // from the detector the push runs too), so the generator is told not to move them again.
    accepted:
      candidate.fieldGroupTables === undefined &&
      pairs.has(`${candidate.fromColumn}\u0000${candidate.toColumn}`),
  }));
}

/** The snapshot files beside the migrations, in `meta/` (a missing folder has none). */
async function snapshotFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(join(dir, "meta")))
      .filter(f => f.endsWith(".snapshot.json"))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The folder's migration files, in run order. */
async function sqlFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(f => f.endsWith(".sql")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * The bounds a save that applies waits for a busy table within, as `nextly migrate` waits: the
 * environment's (`NEXTLY_LOCK_TIMEOUT`, `NEXTLY_LOCK_TIMEOUT_TOTAL`). Read first, so a bound out of
 * range refuses the save before it writes or removes anything; undefined where the save applies
 * nothing.
 */
function boundsFor(deps: CollectionSaveDeps): BusyTableBounds | undefined {
  return deps.applies ? busyTableBounds({ env: process.env }) : undefined;
}

/**
 * Run each written file as `nextly migrate` runs it, recorded in the ledger:
 * one with a snapshot through the reconcile, judged on the collection's table
 * alone; a companion with none, as written. An adoption is recorded applied
 * with the change's first file, through the handle that file's row is written
 * on, so a change that fails leaves the adoption unrecorded too; with no
 * change, it is reconciled alone, against the table it describes.
 */
async function runWritten(
  deps: CollectionSaveDeps,
  files: SaveFiles,
  table: string,
  boundsRead: BusyTableBounds | undefined,
  inLastTransaction?: () => Promise<void>,
  /** The count of what the save deletes, checked in the file that deletes it (`deletionHoldOf`). */
  hold?: SaveDeletionHold
): Promise<void> {
  const db = deps.adapter.getDrizzle();
  const dialect = deps.adapter.getCapabilities().dialect;
  const repo = new SchemaEventsRepository(db, dialect);
  const bounds = boundsRead ?? busyTableBounds({ env: process.env });
  // The record of a file a busy table stopped waits for the ledger table one try at most.
  const recordStopped = boundedStopRecord(deps.adapter, bounds.tryMs);
  const applied: string[] = [];
  // The file being run, so the last one's transaction also takes `inLastTransaction`.
  let running: string | undefined;
  const executeSql = (
    sql: string,
    unit: { source: string; transaction: boolean },
    after: (db: unknown, statementsExecuted: number) => Promise<void>
  ) => {
    // The last file's transaction also records the save, with its activity row.
    const recordsTheSave =
      inLastTransaction !== undefined && running === ordered.at(-1);
    // In each file that deletes removed fields' values, for the values in the tables it is the
    // last to change: before its first statement and inside its transaction, on every try.
    return runHeld(deps, hold, holdIn.get(unit.source), held =>
      runUnitInTries(
        deps.adapter,
        splitSqlStatements(sql, dialect, unit),
        unit,
        recordsTheSave
          ? async (handle: unknown, statementsExecuted: number) => {
              await after(handle, statementsExecuted);
              await inLastTransaction();
            }
          : after,
        {
          bounds,
          notify: line => deps.logger.warn(line),
          appliedBefore: () => [...applied],
          ...saverLockedFirst(deps, held, recordsTheSave && unit.transaction),
        }
      )
    );
  };
  const ordered =
    files.change.length === 0 && files.adopt !== undefined
      ? [files.adopt]
      : files.change;
  let pendingAdoption =
    files.change.length === 0 || files.adopt === undefined
      ? undefined
      : await unitOf(deps, files.adopt);
  // Each held table's count, in the last file that changes the table: the one whose statements
  // delete its values, after any file that converts it. That file's transaction holds the count
  // until the values are gone.
  const holdIn =
    hold === undefined
      ? new Map<string, readonly string[]>()
      : await deletingFilesOf(deps, ordered, hold);
  let before = await scopedSnapshotBefore(deps, ordered[0], table);
  if (await ranAsOneUnit()) return;
  for (const filename of ordered) {
    // A column made required over rows that would break it, refused before
    // any statement, as `nextly migrate` refuses it. Asked outside the
    // judgement of what stayed: nothing of the file has run, so the refusal
    // is thrown as it is. Inside it, a MySQL file whose tables the judgement
    // cannot name (a column restated through a prepared statement) was taken
    // as part-way, and a refusal that ran nothing was reported as a failure
    // whose statements stayed applied, its files kept for `migrate:resolve`.
    try {
      await refuseBeforeAnyStatement(filename);
      running = filename;
      await runJudgingWhatStayed(deps, table, filename, () => runOne(filename));
    } catch (error) {
      // A file failing, or refused before its first statement, after one of this save was applied,
      // which only a run file by file meets (MySQL, or a file outside a transaction): the database
      // holds part of the save. The files already run stay recorded applied, this one and those
      // after it are kept, recorded nowhere, and the failure says so with what to run next, as a
      // push that failed part way says it.
      // A count that changed, or the collection held elsewhere, is refused before the file's first
      // statement, inside its run, and the file's runner reports it as the file failing: given
      // back as the refusal it is. On a try resumed past statements of the file that committed
      // (MySQL), statements stayed: the part-way failure is given back, naming them, so the file
      // is kept rather than withdrawn.
      const refusal = holdRefusalOf(error) ?? error;
      if (applied.length > 0) {
        const kept = ordered.slice(applied.length);
        throw partlyAppliedChange(
          laterFileFailure(error),
          kept,
          await checkedFileOf(deps, kept)
        );
      }
      throw firstFileFailure(error, refusal);
    }
    applied.push(filename);
  }

  /**
   * On SQLite and PostgreSQL, a save of several files, each run in a transaction, runs them as one
   * unit: their statements in order in ONE transaction on one connection, each file's ledger rows
   * written in it after the last statement (`recordRunInTransaction`), then the caller's
   * `inLastTransaction`. A later file's failure then takes the earlier ones back with it, as the
   * push's single transaction does, and the save's files are withdrawn with nothing of them
   * applied; a busy table's tries restart the whole save. The history is judged once, before
   * anything runs: the database must stand where the save starts (`before`). Anything else is left
   * to the file-by-file run below, which judges each file against the live table: a database
   * standing elsewhere, MySQL, which commits each schema statement as it runs, and a save with a
   * file marked to run outside a transaction. Answers whether it ran the save.
   */
  async function ranAsOneUnit(): Promise<boolean> {
    if (ordered.length < 2 || dialect === "mysql") return false;
    const units = await Promise.all(
      ordered.map(filename => unitOf(deps, filename))
    );
    if (units.some(unit => !unit.transaction)) return false;
    if (!snapshotsEquivalent(await liveTable(deps, table), before)) {
      return false;
    }
    for (const unit of units) {
      await assertNotPartiallyApplied(unit, dialect, repo, "rerun");
      await refuseBeforeAnyStatement(unit.filename);
    }
    const parts = await Promise.all(
      units.map(async unit => ({
        unit,
        statements: splitSqlStatements(unit.sql, dialect, {
          transaction: true,
        }),
        hasSnapshot: (await snapshotOf(deps, unit.filename)) !== null,
      }))
    );
    // A table adopted first is recorded applied with the first file a snapshot describes, as the
    // file-by-file run records it.
    const adoptedWith = parts.findIndex(part => part.hasSnapshot);
    const adoption = pendingAdoption;
    try {
      // Every file runs in this one transaction, the deleting one among them. It records the
      // save where `inLastTransaction` is given, so the person saving is locked first.
      await runHeld(deps, hold, "whole", held =>
        runUnitInTries(
          deps.adapter,
          parts.flatMap(part => part.statements),
          { source: ordered.join(", "), transaction: true },
          async handle => {
            for (const [index, part] of parts.entries()) {
              await recordRunInTransaction(
                {
                  file: part.unit,
                  dialect,
                  repo,
                  ...(index === adoptedWith && adoption !== undefined
                    ? {
                        recordApplied: (held: unknown) =>
                          recordAlreadyApplied(adoption, repo.boundTo(held)),
                      }
                    : {}),
                },
                handle,
                part.statements.length,
                undefined
              );
            }
            await inLastTransaction?.();
          },
          {
            bounds,
            notify: line => deps.logger.warn(line),
            appliedBefore: () => [],
            ...saverLockedFirst(deps, held, inLastTransaction !== undefined),
          }
        )
      );
    } catch (error) {
      // A lost race, a busy table's stop, and a count that changed are thrown as they are, as a
      // file run alone throws them; any other failure names the file whose statement the database
      // refused.
      if (passesThroughAsIs(error)) throw error;
      throw applyFailedError(fileRefusedIn(parts, error), error);
    }
    return true;
  }

  async function refuseBeforeAnyStatement(filename: string): Promise<void> {
    const file = await unitOf(deps, filename);
    await refuseRequiredColumnsOverNulls(
      db,
      dialect,
      splitSqlStatements(file.sql, dialect, {
        transaction: file.transaction,
      }),
      filename
    );
  }

  async function runOne(filename: string): Promise<void> {
    const file = await unitOf(deps, filename);
    const target = await snapshotOf(deps, filename);
    if (target === null) {
      await runRecordedAttempt({
        file,
        dialect,
        repo,
        executeSql,
        recordStopped,
      });
      return;
    }
    const scopedTarget = onlyTable(target, table);
    const adoption = pendingAdoption;
    await reconcileFile({
      file,
      before,
      target: scopedTarget,
      live: await liveTable(deps, table),
      dialect,
      repo,
      executeSql,
      recordStopped,
      ...(adoption === undefined
        ? {}
        : {
            recordApplied: (handle: unknown) =>
              recordAlreadyApplied(adoption, repo.boundTo(handle)),
          }),
    });
    pendingAdoption = undefined;
    before = scopedTarget;
  }
}

/**
 * The file whose statement the database refused, of a save run as one unit: the one holding the
 * statement a driver's error quotes ("Failed query: ..."), the database's own message naming it
 * whole. The last file where none is found.
 */
function fileRefusedIn(
  parts: readonly {
    unit: { filename: string };
    statements: readonly string[];
  }[],
  error: unknown
): string {
  const said: string[] = [];
  for (
    let cause: unknown = error;
    cause instanceof Error;
    cause = cause.cause
  ) {
    said.push(cause.message);
  }
  const text = said.join("\n");
  const holding = parts.find(part =>
    part.statements.some(statement => text.includes(statement.trim()))
  );
  return (holding ?? parts[parts.length - 1]).unit.filename;
}

/**
 * Run one file, and where it fails, say whether any of it stayed: every table
 * the file's statements change (the collection's own, its translations table,
 * a junction) as it stood before the file, compared with how it stands after
 * the failure. MySQL commits each schema statement as it runs, so a file that
 * failed at a later statement keeps the earlier ones whatever the error says;
 * such a failure is thrown as part-way, so its files are kept for `nextly
 * migrate:resolve`. One that changed nothing is thrown as it was. A file whose
 * tables cannot all be named, run where its statements commit one by one, is
 * taken as part-way: what it may have kept cannot be compared.
 */
async function runJudgingWhatStayed(
  deps: CollectionSaveDeps,
  table: string,
  filename: string,
  run: () => Promise<void>
): Promise<void> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const file = await unitOf(deps, filename);
  const named = tablesChangedBy(file, dialect);
  const tables = named ?? [table];
  const unknown =
    named === undefined && (dialect === "mysql" || !file.transaction);
  const before = await liveTables(deps, [table, ...tables]);
  try {
    await run();
  } catch (error) {
    if (
      !unknown &&
      snapshotsEquivalent(before, await liveTables(deps, [table, ...tables]))
    ) {
      throw error;
    }
    throw new NextlyError({
      code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
      publicMessage: `${filename} failed part-way, and the statements before the failure stayed applied: ${NextlyError.is(error) ? error.publicMessage : String(error)} Settle it with \`nextly migrate:resolve\` before saving again.`,
      logContext: { reason: "partially-applied", file: filename },
      ...(error instanceof Error ? { cause: error } : {}),
    });
  }
}

/** First words of a statement that changes no table. */
const TABLELESS_STATEMENTS = new Set([
  "SET",
  "PRAGMA",
  "SELECT",
  "BEGIN",
  "START",
  "COMMIT",
]);

/**
 * The tables a file's statements change (`tablesChangedIn`), or undefined
 * when one that may change a table names none this reading can tell.
 */
function tablesChangedBy(
  file: { sql: string; transaction: boolean },
  dialect: SupportedDialect
): string[] | undefined {
  const tables = new Set<string>();
  const statements = splitSqlStatements(file.sql, dialect, {
    transaction: file.transaction,
  });
  // A MySQL nullability change or rename is written as a prepared run built
  // from the live column; read as the one ALTER TABLE it amounts to, so its
  // table is named. Any other PREPARE stays unread.
  for (const statement of dialect === "mysql"
    ? plainMysqlEquivalents(statements)
    : statements) {
    const first = /^\s*([A-Za-z]+)/.exec(statement)?.[1]?.toUpperCase();
    if (first !== undefined && TABLELESS_STATEMENTS.has(first)) continue;
    const changed = tablesChangedIn(statement, dialect);
    if (changed === undefined) return undefined;
    for (const name of changed) tables.add(name);
  }
  return [...tables];
}

/**
 * The tables of `names` the database has now, as the app's history would describe them: without
 * the elements another owner built there, which the owner record keeps (`withoutOthersElements`).
 * Compared with that history, such an element would otherwise read as drift.
 *
 * With `describedIn`, an element a record names is left out only where none of those snapshots
 * describes one of its kind and name (`describes`): a settle comparing the tables with its history
 * keeps what that history itself describes. The save's own callers pass none, as there a difference
 * the history records is what stops a save planning a drop of a departed plugin's column. `subject`
 * names what was not changed where the record cannot be read.
 */
export async function liveTables(
  deps: Pick<CollectionSaveDeps, "adapter">,
  names: readonly string[],
  options: {
    describedIn?: readonly NextlySchemaSnapshot[];
    subject?: string;
  } = {}
): Promise<NextlySchemaSnapshot> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const unique = [...new Set(names)];
  const present: string[] = [];
  for (const name of unique) {
    if (await deps.adapter.tableExists(name)) present.push(name);
  }
  const snapshot = await introspectLiveSnapshot(
    deps.adapter.getDrizzle(),
    dialect,
    present
  );
  return withoutOthersElements(
    {
      ...snapshot,
      tables: snapshot.tables.filter(t => unique.includes(t.name)),
    },
    // A record that cannot be read refuses the save, never read as none.
    (
      await readingOthersElements(
        options.subject ?? `The save of ${present.join(", ")}`,
        () => readRecordedElementsOn(deps.adapter, present)
      )
    ).filter(
      element =>
        !(options.describedIn ?? []).some(snapshot =>
          describes(snapshot, element.table, element)
        )
    )
  );
}

/** The collection's table as the database has it now, alone, as `liveTables` reads it. */
async function liveTable(
  deps: CollectionSaveDeps,
  table: string
): Promise<NextlySchemaSnapshot> {
  return onlyTable(await liveTables(deps, [table]), table);
}

/**
 * The fields of an entity's registry row whose columns its tables do not hold as the row declares
 * them: a column missing, or standing with another type, nullability or default. Read from the main
 * table and, where the entity keeps translatable values per language, its translations table, each
 * column as the entity's own derive declares it (`desiredTable`). The comparison behind the entry
 * writes and reads held while a Builder save stands left part-way (`left-save-fields`), whichever
 * road changed the tables and whether the row was written before them or not at all. A field held
 * on the row by a group with no name is read by its own name, as the row stores it. Undefined
 * where the entity's table cannot be declared from `registered`.
 */
export async function fieldsNotServed(
  deps: CollectionSaveDeps,
  entity: { kind: AddressKind; slug: string; registered: UiSchemaEntity }
): Promise<ServedComparison | undefined> {
  const { registered } = entity;
  const save: CollectionSave = {
    kind: entity.kind,
    slug: entity.slug,
    previous: registered,
    entity: registered,
    change: "update",
  };
  const current = await loadUiSchema({
    projectRoot: deps.projectRoot,
    uiSchemaFile: deps.config.db.uiSchemaFile,
  });
  const table = await saveTableOf(deps, save);
  const desired = await desiredTable(deps, save, current, registered, table);
  if (desired === undefined) return undefined;
  // Read against the registry row's own shape: a column it declares that a record names another
  // owner's is still the entity's, and compared.
  const live = await liveJudgedTable(
    deps,
    table,
    storesPerLanguage(registered),
    [desired]
  );
  const dialect = deps.adapter.getCapabilities().dialect;
  const builtBy = kindOf(save).builtBy;
  const declared = new Map(desired.columns.map(c => [c.name, c]));
  const standing = new Map((live?.columns ?? []).map(c => [c.name, c]));
  const unserved: UnservedField[] = [];
  const required: string[] = [];
  // Every declared column a field makes, so the rest are the entity's own (its status, a
  // translations table's structural columns).
  const ofFields = new Set<string>();
  for (const field of fieldsStoredOnRow(registered.fields)) {
    if (typeof field.name !== "string") continue;
    // The field's columns as the declared table holds them: on the main table, or in the
    // translations table for one kept per language.
    const translated = fieldToLocalizedColumnSpec(field, dialect, builtBy);
    const columns = [
      ...columnsDeclaredBy([field]),
      ...(translated === null ? [] : [translationsColumnName(translated.name)]),
    ].flatMap(name => {
      const column = declared.get(name);
      return column === undefined ? [] : [column];
    });
    for (const column of columns) ofFields.add(column.name);
    const missing = columns.some(column => !standing.has(column.name));
    const differs = columns.some(column => {
      const live = standing.get(column.name);
      return (
        live !== undefined &&
        !standsAs(
          { name: table, columns: [live] },
          { name: table, columns: [column] }
        )
      );
    });
    if (missing || differs) unserved.push({ field: field.name, missing });
    const demanded = columns.some(column => {
      const live = standing.get(column.name);
      return live !== undefined && mustBeGiven(live) && !mustBeGiven(column);
    });
    if (demanded) required.push(field.name);
  }
  // A column of the entity's own the tables lack, which every read selects: no field to hold
  // answers it. One they have beyond the row's is harmless, as nothing selects it.
  const shapeServed = [...declared.keys()].every(
    name => ofFields.has(name) || standing.has(name)
  );
  return { unserved, required, shapeServed };
}

/** Whether a row cannot be inserted without `column`: one that may not be empty, with no default. */
function mustBeGiven(column: TableSpec["columns"][number]): boolean {
  return !column.nullable && column.default === undefined;
}

/**
 * What the comparison found (`fieldsNotServed`): each field whose columns the tables do not hold as
 * declared, those of them a new row must be given that the declaration lets it leave out, and whether
 * the entity's own columns beyond its fields are all there. A column of no field of the row's says
 * nothing: it may be one a hook or a plugin added, which they give.
 */
export interface ServedComparison {
  unserved: UnservedField[];
  required: string[];
  shapeServed: boolean;
}

/** A field of a registry row its tables do not hold as declared (`fieldsNotServed`). */
export interface UnservedField {
  field: string;
  /** Whether a column it declares is not there at all, so a read selecting it would fail. */
  missing: boolean;
}

/**
 * Refuse a save that applies its change by a push (`appliedBy`) where the collection's table is
 * not, in the database, what the history before the save's files records of it: a column added by
 * hand, say. Asked before the push, as the file road's reconcile asks before a file's statements
 * (`reconcileFile`), with the same baseline (`scopedSnapshotBefore`) and the same refusal
 * (`NEXTLY_MIGRATION_DRIFT`, naming each difference). Pushed over such a table, the change would
 * stand in the database while no file could be recorded for it. A save that adopts its table
 * writes a file describing the table as it stands, so it has nothing to judge.
 *
 * As the reconcile judges a file, the table is drift only where it matches neither end: what the
 * history before the files records, nor what the save's own newest snapshot says it becomes. A
 * table already standing as the save will leave it (a rename an earlier apply made, or a join or
 * an enable that moved the main table's column before it stopped) is one `nextly migrate` records
 * without running a statement, and the push leaves it as it is.
 *
 * Neither can leave the push's change unrecorded, so two differences are not judged:
 * - A table the database lacks, where the push builds it whole (`buildsWholeTable`: a Single's
 *   save over its missing table plans the whole table again). The table it leaves is compared
 *   with the save's file before anything is recorded (`recordWhatWasPushed`). Elsewhere a missing
 *   table is drift: a collection table dropped outside the saves would otherwise come back empty
 *   and be recorded as if nothing had happened.
 * - A translated column the main table keeps (`withoutKeptTranslatedColumns`).
 */
async function refuseDriftBeforePush(
  deps: CollectionSaveDeps,
  files: SaveFiles,
  table: string,
  push: { buildsWholeTable: boolean }
): Promise<void> {
  const first = files.change[0];
  if (files.adopt !== undefined || first === undefined) return;
  if (push.buildsWholeTable && !(await deps.adapter.tableExists(table))) {
    return;
  }
  const before = await scopedSnapshotBefore(deps, first, table);
  const standing = await liveTable(deps, table);
  const live = withoutKeptTranslatedColumns(deps, standing, before, table);
  if (snapshotsEquivalent(live, before)) return;
  // Compared as it stands: a column the save moves into translation is still judged, so one given
  // a default by hand is drift at either end.
  const after = await savedTargetOf(deps, files, table);
  if (after !== null && snapshotsEquivalent(standing, after)) return;
  const migration = first.replace(/\.sql$/, "");
  throw migrationDriftError({
    migration,
    file: join(deps.migrationsDir, first),
    driftItems: diffSnapshots(before, live).map(toDriftItem),
  });
}

/**
 * `table` as the save's newest change file with a snapshot says the save leaves it, or null where
 * none has one: the end `recordWhatWasPushed` compares the pushed table with.
 */
async function savedTargetOf(
  deps: CollectionSaveDeps,
  files: SaveFiles,
  table: string
): Promise<NextlySchemaSnapshot | null> {
  for (const filename of [...files.change].reverse()) {
    const snapshot = await snapshotOf(deps, filename);
    if (snapshot !== null) return onlyTable(snapshot, table);
  }
  return null;
}

/**
 * `live` without the columns of `table` that `before` records as translated (on the translations
 * table alone) and the main table keeps as well. Unattended provisioning (boot, `db:sync`, the
 * development reload) seeds a translations table without dropping the columns it copied from, by
 * design, and a push plans the database as it stands: it restores a kept column's value rather
 * than adding the column again. Names are compared as the dialect compares them.
 */
function withoutKeptTranslatedColumns(
  deps: CollectionSaveDeps,
  live: NextlySchemaSnapshot,
  before: NextlySchemaSnapshot,
  table: string
): NextlySchemaSnapshot {
  const recorded = before.tables.find(t => t.name === table);
  if (recorded?.localizedColumns === undefined) return live;
  const dialect = deps.adapter.getCapabilities().dialect;
  const key = (name: string) => identifierKey(dialect, name);
  const onMain = new Set(recorded.columns.map(c => key(c.name)));
  const kept = new Set(
    recorded.localizedColumns.map(key).filter(name => !onMain.has(name))
  );
  if (kept.size === 0) return live;
  return {
    ...live,
    tables: live.tables.map(t =>
      t.name !== table
        ? t
        : { ...t, columns: t.columns.filter(c => !kept.has(key(c.name))) }
    ),
  };
}

/**
 * Record each written file applied after a push applied its change: one with
 * a snapshot where the collection's table stands as that snapshot says, and a
 * companion, which describes what the push itself did to the translation
 * tables. Where the table does not, the save is refused naming the file, and
 * nothing is recorded for it or after it. The ledger rows are written in one
 * transaction with the caller's `inLastTransaction` after them.
 */
async function recordWhatWasPushed(
  deps: CollectionSaveDeps,
  written: WrittenSave,
  inLastTransaction: (() => Promise<void>) | undefined,
  /** Whether the push changed the database; false for one that pushed nothing. */
  changed: boolean
): Promise<void> {
  const units = await verifiedUnits(deps, written.files, written.table);
  const dialect = deps.adapter.getCapabilities().dialect;
  try {
    // The ledger rows and the caller's work commit or roll back together.
    await deps.adapter.transaction(async ctx => {
      await recordUnits(
        units,
        new SchemaEventsRepository(ctx.getDrizzle(), dialect)
      );
      await inLastTransaction?.();
    });
  } catch (error) {
    // Nothing was pushed: the caller withdraws the files, as for a failure before any change.
    if (!changed) throw error;
    // The push committed before this: the database holds the change, and nothing records it, so
    // the files stay, named with the steps that finish it.
    written.started.left();
    const kept = await keptResult(deps, written);
    throw partlyAppliedChange(error, kept.files, kept.checked);
  }
}

/** A written file, read for recording, with the snapshot beside it. */
type WrittenUnit = {
  filename: string;
  file: Awaited<ReturnType<typeof unitOf>>;
  target: NextlySchemaSnapshot | null;
};

/**
 * The written files, in run order, once the collection's table is found to stand as the newest of
 * them with a snapshot says (`recordWhatWasPushed`): where it does not, the save is refused naming
 * the file. Reads the live table, so it is asked before any transaction that records them opens.
 */
async function verifiedUnits(
  deps: CollectionSaveDeps,
  files: SaveFiles,
  table: string
): Promise<WrittenUnit[]> {
  const ordered = [
    ...(files.adopt === undefined ? [] : [files.adopt]),
    ...files.change,
  ];
  const units: WrittenUnit[] = [];
  for (const filename of ordered) {
    units.push({
      filename,
      file: await unitOf(deps, filename),
      target: await snapshotOf(deps, filename),
    });
  }
  // The table after the push is what the change's newest file with a
  // snapshot records (`checkedFileOf`). Compared before anything is
  // recorded, so a mismatch records no file.
  const checked = await checkedFileOf(deps, files.change);
  const verified = units.find(u => u.filename === checked);
  if (verified?.target != null) {
    const live = await liveTable(deps, table);
    const expected = onlyTable(verified.target, table);
    if (!snapshotsEquivalent(live, expected)) {
      throw new NextlyError({
        code: "NEXTLY_MIGRATION_DRIFT",
        // The change landed, so its files are kept: the steps that finish it are a part-way
        // push's (`nextSteps`), checking the file compared here, the registry brought in step by
        // the `nextly migrate` after them.
        publicMessage: `The database does not stand as ${verified.filename} says after the save's change was applied, so the save's ${ordered.length === 1 ? "file" : "files"} ${ordered.join(", ")} ${ordered.length === 1 ? "was" : "were"} kept and not recorded applied. Compare the table with ${verified.filename}. ${nextSteps(ordered, verified.filename)}`,
        logContext: {
          file: verified.filename,
          keptFiles: [...ordered],
          differences: diffSnapshots(expected, live).length,
        },
      });
    }
  }
  return units;
}

/** Record each of `units` applied, in order, on `repo`: a transaction's, where they commit with it. */
async function recordUnits(
  units: readonly WrittenUnit[],
  repo: SchemaEventsRepository
): Promise<void> {
  for (const { filename, file } of units) {
    await recordAlreadyApplied({ filename, sha256: file.sha256 }, repo);
  }
}

/**
 * The run's `before`, `beforeResume` and `settled` for a save's deletion hold (`hold`), counting
 * the removed fields stored in `tables` (every one where `"whole"`), or none without one.
 *
 * On PostgreSQL and SQLite the count holds the tables itself (`deletionHoldOf`). On MySQL, whose
 * schema statements commit on their own, the collection is held instead, on the try's own
 * connection, before the count (`holdEntityOnConnection`): an entry write that already read
 * the collection's registry row commits first and is counted, and one that starts after waits at
 * the collection's named locks until the try is over, then meets the new shape. The locks belong
 * to the connection, so `settled` lets them go there, however the try ends.
 *
 * A MySQL try that ends waiting after statements that committed is resumed past them, and its hold
 * ended with it, so a resumed try takes the hold again and counts again before its statements
 * (`beforeResume`): the removed fields whose column still stands, a field an earlier try dropped
 * having been counted under that try's hold.
 */
function triedHoldOf(
  deps: CollectionSaveDeps,
  hold: SaveDeletionHold | undefined,
  /** The tables this run's files change, whose removed fields it counts; `"whole"`, every one. */
  tables: readonly string[] | "whole" | undefined,
  /** Told the connection a release failed on, to close once the try's transaction has ended. */
  leftHeld: (connection: string) => void
): {
  before?: (db: unknown) => Promise<void>;
  beforeResume?: (db: unknown) => Promise<void>;
  settled?: (db: unknown) => Promise<void>;
} {
  if (hold === undefined || tables === undefined) return {};
  const scope = tables === "whole" ? undefined : tables;
  const check = scope === undefined ? hold.check : hold.checkIn(scope);
  if (check === undefined) return {};
  if (deps.adapter.getCapabilities().dialect !== "mysql") {
    return { before: check };
  }
  const standing = hold.standingIn(scope);
  if (hold.heldOutside === true) {
    // Held through the save's scope on a connection of its own for the whole run
    // (`heldForFileRoad`): each try counts, and a resumed try counts again what still stands.
    return {
      before: check,
      beforeResume: async db => {
        try {
          await standing(db);
        } catch (error) {
          throw resumedRefusal(error);
        }
      },
    };
  }
  const { entity } = hold;
  // This try's hold: `before` (or `beforeResume`) and `settled` run in turn, one pair per try.
  let held: Awaited<ReturnType<typeof holdEntityOnConnection>> | undefined;
  return {
    before: async db => {
      held = await holdEntityOnConnection(deps.adapter, db, entity);
      await check(db);
    },
    beforeResume: async db => {
      // A resumed try runs past statements an earlier try made durable, so a refusal here comes
      // after part of the file landed, schema or data: told as part-way (`refusedPartway`), with
      // the step to settle it, so the file is kept rather than withdrawn. Any other failure, a
      // wait that ends the try among them, goes on as it is.
      try {
        held = await holdEntityOnConnection(deps.adapter, db, entity);
        await standing(db);
      } catch (error) {
        throw resumedRefusal(error);
      }
    },
    settled: async () => {
      const releasing = held;
      held = undefined;
      // A release that fails is told and passed over, so the try ends as its statements did. Its
      // connection may still hold the locks, so it is closed once the try's transaction has ended
      // (`runHeld`) rather than going back to the pool held.
      await releasing?.release().catch((error: unknown) => {
        deps.logger.warn(
          `'${entity.kind}:${entity.slug}': its hold for the save could not be let go on the migration's connection (${error instanceof Error ? error.message : String(error)}); that connection is closed once the migration's try is over.`
        );
        leftHeld(releasing.connection);
      });
    },
  };
}

/**
 * A failure met by a resumed MySQL try, which runs past statements an earlier try made durable: a
 * hold's refusal there comes after part of the file landed, schema or data, so it is told as
 * part-way (`refusedPartway`), with the step to settle it, and the file is kept rather than
 * withdrawn. Any other failure, a wait that ends the try among them, goes on as it is.
 */
function resumedRefusal(error: unknown): unknown {
  const refusal = holdRefusalOf(error);
  return NextlyError.is(refusal)
    ? refusedPartway(
        refusal,
        "What of its migration file ran stayed applied, so the file is kept: settle it with `nextly migrate:resolve` before saving again."
      )
    : error;
}

/** The hooks a unit's tries run around its statements (`BusyTableRun`). */
type TryHooks = Pick<
  BusyTableRun,
  "before" | "beforeResume" | "settled" | "reopened"
>;

/**
 * `held`, the hooks of the try whose transaction records the save, with the account of the person
 * saving locked first (`lockSchemaSaver`), as every recorded change locks it before the rows it
 * changes: before the hold's own `before` or `beforeResume`, and so before the file's first
 * statement. On MySQL a schema statement commits the transaction and lets the lock go, so it is
 * taken again where the transaction opens again for the statements after it (`reopened`).
 *
 * `held` as it is where the try does not record the save (`recordsTheSave` false), and for a unit
 * run outside a transaction, which the caller passes as false too: it holds nothing for the lock
 * to come before, and its row is written on its own after it.
 */
function saverLockedFirst(
  deps: CollectionSaveDeps,
  held: ReturnType<typeof triedHoldOf>,
  recordsTheSave: boolean
): TryHooks {
  if (!recordsTheSave) return held;
  const locked = (db: unknown) => lockSchemaSaver(deps.adapter, db);
  const { before, beforeResume } = held;
  return {
    ...held,
    before: async db => {
      await locked(db);
      await before?.(db);
    },
    beforeResume: async db => {
      await locked(db);
      await beforeResume?.(db);
    },
    reopened: locked,
  };
}

/**
 * `run`, a unit run in tries, given the hold's hooks for the removed fields stored in `tables`
 * (`triedHoldOf`); once it has ended, however it ended, each connection a release failed on is
 * closed (`closeHoldingConnection`), its transaction over by then.
 */
async function runHeld<T>(
  deps: CollectionSaveDeps,
  hold: SaveDeletionHold | undefined,
  tables: Parameters<typeof triedHoldOf>[2],
  run: (hooks: ReturnType<typeof triedHoldOf>) => Promise<T>
): Promise<T> {
  const leftHeld: string[] = [];
  try {
    return await run(
      triedHoldOf(deps, hold, tables, connection => {
        leftHeld.push(connection);
      })
    );
  } finally {
    for (const connection of leftHeld) {
      await closeHoldingConnection(deps.adapter, connection);
    }
  }
}

/**
 * The save's hold for its file road, where it deletes values (`hold`), and the hold its file's
 * tries count under:
 *
 * - PostgreSQL and SQLite: taken through `scope` here, from before the file's count until the
 *   caller has written the registry row, so an entry write that waited meets the definition the
 *   save recorded (`heldOutside`).
 * - MySQL, where the row is written in the file's last transaction (`registryInFile`): the file's
 *   try holds the collection on its own connection instead (`triedHoldOf`), until that
 *   transaction ends with the row written.
 * - MySQL, where the caller writes the row after the file (a translations table brought in step
 *   after it): taken through `scope` here, as on the other databases, on a session of its own
 *   outside the pool, and the tries only count, so no write lands between the file and the row.
 */
async function heldForFileRoad(
  deps: CollectionSaveDeps,
  hold: SaveDeletionHold | undefined,
  scope: SaveHoldScope,
  registryInFile: boolean
): Promise<SaveDeletionHold | undefined> {
  if (hold === undefined) return undefined;
  if (deps.adapter.getCapabilities().dialect === "mysql" && registryInFile) {
    // Resolved before the try, which holds the collection on the connection its own statements
    // run on (`withRegistryTable`).
    return {
      ...hold,
      entity: await withRegistryTable(deps.adapter, hold.entity),
    };
  }
  await scope.take(deps.adapter, hold.entity);
  return { ...hold, heldOutside: true };
}

/**
 * `apply` under the save's count and hold (`countedThroughApply`), for the save's deletion hold,
 * the hold taken through `scope`, the save's.
 */
function comparedThenApplied<T>(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string,
  apply: () => Promise<T>,
  scope: SaveHoldScope
): Promise<T> {
  return countedThroughApply(
    deps.adapter,
    entityOfSave(save),
    deletionHoldOfSave(deps, save, table),
    apply,
    deps.logger,
    scope
  );
}

/**
 * `apply` (a push, or the change a caller makes outside a migration file) once the count of what
 * it deletes is compared with the one the person confirmed (`DeletionHold.compare`), where there
 * is a count (`hold`); without one, `apply` alone.
 *
 * `entity` is held first (`SaveHoldScope.take`), from before the count: `apply` runs on
 * connections of its own, and an entry write waits at the hold wherever it runs, so a write under
 * way at the count is counted, and one sent after it meets the new shape. Through `scope`, the
 * caller that writes the registry row after `apply` keeps the hold until it is written, and lets
 * it go; without one, it is let go once `apply` has ended, however it ended.
 */
export async function countedThroughApply<T>(
  adapter: DrizzleAdapter,
  entity: EntityRef,
  hold: DeletionHold | undefined,
  apply: () => Promise<T>,
  /** Told a release that failed, which changes nothing of what `apply` did. */
  logger: { warn(message: string): void },
  scope?: SaveHoldScope
): Promise<T> {
  if (hold === undefined) return apply();
  const held = scope ?? saveHoldScope(logger);
  try {
    await held.take(adapter, entity);
    // On SQLite the count takes a turn on the one connection, as a transaction: one the flow has
    // open when the hold is taken has ended first, so its writes are counted.
    await (adapter.getCapabilities().dialect === "sqlite"
      ? adapter.transaction(tx => hold.compare(tx.getDrizzle()))
      : hold.compare(adapter.getDrizzle()));
    return await held.during(apply);
  } finally {
    if (scope === undefined) await held.end();
  }
}

/**
 * The failure of a save's file after an earlier file of the save applied: a hold's refusal
 * (`holdRefusalOf`) told as part-way (`refusedPartway`), any other failure as it is. The files
 * kept and the steps to settle them follow it (`partlyAppliedChange`).
 */
function laterFileFailure(error: unknown): unknown {
  const refusal = holdRefusalOf(error);
  return NextlyError.is(refusal) ? refusedPartway(refusal) : error;
}

/**
 * A hold's refusal met where part of the save's change has already landed, told as the part-way
 * failure it is: `NEXTLY_MIGRATION_PARTIALLY_APPLIED`, with the refusal as its cause. Its message
 * says why the save stopped and never the refusal's own "save again" or "try again in a moment":
 * what ran stayed applied, and a save made before that is settled meets it. The refusal's code and
 * issues go under `publicData.refused`, not at the top, where a client shows them in the message's
 * place. `then`, the step to settle it, follows where the caller adds none after it.
 */
function refusedPartway(refusal: NextlyError, then?: string): NextlyError {
  const issues = (
    refusal.publicData as Partial<ValidationPublicData> | undefined
  )?.errors;
  const publicData: RefusedPartwayPublicData = {
    refused: {
      code: refusal.code,
      ...(issues === undefined ? {} : { errors: issues }),
    },
  };
  return new NextlyError({
    code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
    publicMessage: `The save stopped part way, after part of it had applied: ${refusedBecause(refusal)}.${then === undefined ? "" : ` ${then}`}`,
    publicData,
    logMessage: refusal.logMessage,
    logContext: { reason: "partially-applied", refusedAs: refusal.code },
    cause: refusal,
  });
}

/**
 * Why a hold refused a save (`holdRefusalOf`), in words that hold once part of it applied: each
 * field whose count changed, by the counts its refusal logged, or the collection held elsewhere.
 */
function refusedBecause(refusal: NextlyError): string {
  if (!isDeletionCountRefusal(refusal)) {
    return "the collection was being changed elsewhere";
  }
  const fields =
    (
      refusal.logContext as
        | {
            fields?: readonly {
              field: string;
              counted: number | null;
              confirmed: number;
            }[];
          }
        | undefined
    )?.fields ?? [];
  if (fields.length === 0) {
    return "the count of what it deletes changed, so those values were not deleted";
  }
  return fields
    .map(({ field, counted, confirmed }) =>
      counted === null
        ? `the values of ${field} could not be counted again, so they were not deleted`
        : `${field} now holds ${String(counted)} value(s), not the ${String(confirmed)} confirmed, so they were not deleted`
    )
    .join("; ");
}

/**
 * The failure a save gives back when its first file fails: the part-way failure itself where
 * statements of the file stayed (`partlyApplied`), so the file is kept for the operator to finish,
 * else `refusal`, the hold's refusal it carries or the failure as it is.
 */
function firstFileFailure(error: unknown, refusal: unknown): unknown {
  return partlyApplied(error) ? error : refusal;
}

/**
 * Whether a failure of the save's one unit reaches the caller as it is, as a file run alone throws
 * it: a lost race, a busy table's stop, a collection held elsewhere, and a count that changed
 * (`isDeletionCountRefusal`). Any other names the file whose statement the database refused.
 */
function passesThroughAsIs(error: unknown): boolean {
  return (
    isConcurrentRun(error) ||
    NextlyError.isCode(error, "NEXTLY_TABLE_BUSY") ||
    // The collection held elsewhere past the hold's wait, on MySQL (`triedHoldOf`): nothing of
    // the save ran.
    NextlyError.isCode(error, "COLLECTION_BEING_CHANGED") ||
    isDeletionCountRefusal(error)
  );
}

/**
 * The refusal the deletion hold made before a file's first statement in `error`, itself or as the
 * cause a file's runner wrapped it in (`applyFailedError`): a count that changed
 * (`isDeletionCountRefusal`), or the collection held elsewhere past the hold's wait on MySQL
 * (`triedHoldOf`). Undefined for any other failure.
 */
function holdRefusalOf(error: unknown): unknown {
  const isHoldRefusal = (candidate: unknown): boolean =>
    isDeletionCountRefusal(candidate) ||
    NextlyError.isCode(candidate, "COLLECTION_BEING_CHANGED");
  if (isHoldRefusal(error)) return error;
  const cause = NextlyError.is(error) ? error.cause : undefined;
  return isHoldRefusal(cause) ? cause : undefined;
}

/**
 * The count of what `save` deletes, checked in the file that deletes it: built from the fields
 * before and after it and the counts the person confirmed (`deletionHoldOf`); undefined where the
 * save carries none.
 */
function deletionHoldOfSave(
  deps: CollectionSaveDeps,
  save: CollectionSave,
  table: string
): SaveDeletionHold | undefined {
  const hold = deletionHoldOf({
    dialect: deps.adapter.getCapabilities().dialect,
    tableName: table,
    localized: save.previous?.localized === true,
    previous: (save.previous?.fields ?? []) as unknown as FieldDefinition[],
    next: (save.entity?.fields ?? []) as unknown as FieldDefinition[],
    renamed: save.renamedFields,
    confirmed: save.confirmedDeletions,
    // Where the kind keeps a removed many-to-many's values: a field group in its own row.
    builtBy: SAVE_KINDS[save.kind ?? "collection"].builtBy,
  });
  return hold === undefined
    ? undefined
    : { ...hold, entity: entityOfSave(save) };
}

/** The entity `save` is of, as its hold names it. */
function entityOfSave(save: CollectionSave): EntityRef {
  return { kind: save.kind ?? "collection", slug: save.slug };
}

/** A save's deletion hold, with the entity it holds (`triedHoldOf`). */
interface SaveDeletionHold extends DeletionHold {
  readonly entity: EntityRef;
  /**
   * Held through the save's scope on a connection of its own for the whole file run
   * (`heldForFileRoad`), so a MySQL try takes no hold of its own and only counts.
   */
  readonly heldOutside?: boolean;
}

/**
 * Where a file-by-file run of `ordered` counts what `hold` deletes: the held tables each file counts,
 * each in the last file whose statements change it (`fileDeletingFrom`), which deletes its values
 * after any file that converts it. A file whose tables hold no removed field's values is left out.
 */
async function deletingFilesOf(
  deps: CollectionSaveDeps,
  ordered: readonly string[],
  hold: DeletionHold
): Promise<Map<string, readonly string[]>> {
  const deleting = await fileDeletingFrom(deps, ordered, hold.tables);
  const tablesByFile = new Map<string, string[]>();
  for (const [table, filename] of deleting) {
    tablesByFile.set(filename, [...(tablesByFile.get(filename) ?? []), table]);
  }
  // A file whose tables hold no removed field's values counts nothing.
  for (const [filename, tables] of tablesByFile) {
    if (hold.checkIn(tables) === undefined) tablesByFile.delete(filename);
  }
  return tablesByFile;
}

/**
 * The file of `ordered` each of `tables` is counted in: the last whose statements name it. A file
 * whose tables cannot be named may change any, and takes a table no file names; a table neither
 * names is counted in the first file, so its count is still taken.
 */
async function fileDeletingFrom(
  deps: CollectionSaveDeps,
  ordered: readonly string[],
  tables: readonly string[]
): Promise<Map<string, string>> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const named = new Map<string, string>();
  let unnamed: string | undefined;
  for (const filename of ordered) {
    const changed = tablesChangedBy(await unitOf(deps, filename), dialect);
    if (changed === undefined) {
      unnamed ??= filename;
      continue;
    }
    const lower = new Set(changed.map(table => table.toLowerCase()));
    for (const table of tables) {
      if (lower.has(table.toLowerCase())) named.set(table, filename);
    }
  }
  const fallback = unnamed ?? ordered[0];
  const deleting = new Map<string, string>();
  for (const table of tables) {
    const filename = named.get(table) ?? fallback;
    if (filename !== undefined) deleting.set(table, filename);
  }
  return deleting;
}

/**
 * A save's result where its files were kept, recorded applied nowhere: the files, and the one a
 * `migrate:resolve` checks against the database (`checkedFileOf`).
 */
async function keptResult(
  deps: CollectionSaveDeps,
  written: { names: readonly string[]; files: SaveFiles }
): Promise<CollectionSaveResult> {
  return {
    files: [...written.names],
    applied: false,
    checked: await checkedFileOf(deps, written.files.change),
  };
}

/**
 * A save's result once its change was made: its files recorded applied in development, and
 * elsewhere kept, recorded nowhere, and named as a part-way failure names them (`keptResult`).
 */
async function finishedResult(
  deps: CollectionSaveDeps,
  written: { names: readonly string[]; files: SaveFiles }
): Promise<CollectionSaveResult> {
  if (!deps.applies) return keptResult(deps, written);
  return { files: [...written.names], applied: true };
}

/**
 * Of a save's change files, in run order, the one a `migrate:resolve` checks against the database:
 * the newest with a snapshot, which describes the table as the change leaves it. A translations
 * table's file, which may come after it, has none, and the adoption describes the table before the
 * change, so neither is it. Null where none has a snapshot.
 */
async function checkedFileOf(
  deps: CollectionSaveDeps,
  files: readonly string[]
): Promise<string | null> {
  for (const filename of [...files].reverse()) {
    if ((await snapshotOf(deps, filename)) !== null) return filename;
  }
  return null;
}

/** A written file as the runner takes it. */
async function unitOf(deps: CollectionSaveDeps, filename: string) {
  const path = join(deps.migrationsDir, filename);
  const content = await readFile(path, "utf-8");
  return {
    filename,
    sql: parseSqlSections(content).upSql,
    path,
    sha256: checksumOf(content),
    transaction: !marksNoTransaction(content),
  };
}

/** The snapshot beside `filename`, or null where it has none. */
async function snapshotOf(
  deps: CollectionSaveDeps,
  filename: string
): Promise<NextlySchemaSnapshot | null> {
  const text = await readIfPresent(
    join(
      deps.migrationsDir,
      "meta",
      filename.replace(/\.sql$/, ".snapshot.json")
    )
  );
  if (text === undefined) return null;
  return (JSON.parse(text) as { snapshot: NextlySchemaSnapshot }).snapshot;
}

/**
 * The collection's table as the snapshot before the save's first file
 * records it: the newest snapshot of a file older than that one.
 */
async function scopedSnapshotBefore(
  deps: CollectionSaveDeps,
  first: string | undefined,
  table: string
): Promise<NextlySchemaSnapshot> {
  const older = (await sqlFiles(deps.migrationsDir)).filter(
    f => first === undefined || f < first
  );
  for (const filename of older.reverse()) {
    const snapshot = await snapshotOf(deps, filename);
    if (snapshot !== null) return onlyTable(snapshot, table);
  }
  return { tables: [] };
}

/** `snapshot` holding only `table`, where it has it. */
function onlyTable(
  snapshot: NextlySchemaSnapshot,
  table: string
): NextlySchemaSnapshot {
  return { ...snapshot, tables: snapshot.tables.filter(t => t.name === table) };
}

/**
 * After a failed save: where nothing the save wrote applied, remove every
 * file it wrote, with its snapshot, and put the definition back as it was
 * where the save replaced it. A file that failed part-way stays, with the
 * definition it was written from, for `nextly migrate:resolve` to settle. Where an earlier file of the save
 * applied and a later one failed with nothing of it applied, the database is
 * part of the way to the new definition: every file and the new definition
 * stay, the failed file's attempt is settled, and `nextly migrate` runs the
 * rest once the cause is fixed.
 */
async function undoUnapplied(
  deps: CollectionSaveDeps,
  written: readonly string[],
  /** The definition's text before the save replaced it; undefined where it never did. */
  definition: { before: string | undefined } | undefined,
  definitionPath: string,
  error: unknown,
  /** Whether rows the save changed may have stayed whatever the failure says (`rowsMayHaveStayed`). */
  rowsStayed = false
): Promise<"withdrawn" | "kept"> {
  if (partlyApplied(error)) {
    deps.logger.error(
      "The save's migration failed part-way, so its files stay for `nextly migrate:resolve`."
    );
    return "kept";
  }
  if (rowsStayed) {
    deps.logger.error(
      "The save's migration failed after its own row changes may have been made lasting, so its files stay for `nextly migrate:resolve`."
    );
    return "kept";
  }
  const repo = new SchemaEventsRepository(
    deps.adapter.getDrizzle(),
    deps.adapter.getCapabilities().dialect
  );
  const applied: string[] = [];
  if (deps.applies) {
    for (const filename of written) {
      if (await repo.isFileApplied(filename)) applied.push(filename);
    }
  }
  if (applied.length > 0) {
    for (const filename of written) {
      if (!applied.includes(filename)) {
        await settleAttempts(deps, repo, filename);
      }
    }
    deps.logger.error(
      `${applied.join(", ")} applied before the save failed, so the save's files and its definition stay: \`nextly migrate\` runs the rest once the cause is fixed.`
    );
    return "kept";
  }
  for (const filename of written) {
    await settleAttempts(deps, repo, filename);
    await removeFileAndSnapshot(deps, filename);
  }
  if (definition !== undefined) {
    if (definition.before === undefined) {
      await rm(definitionPath, { force: true });
    } else {
      await writeAtomically(definitionPath, definition.before);
    }
  }
  return "withdrawn";
}

/** Remove a migration file the save wrote, and its snapshot. */
async function removeFileAndSnapshot(
  deps: CollectionSaveDeps,
  filename: string
): Promise<void> {
  await rm(join(deps.migrationsDir, filename), { force: true });
  await rm(snapshotPathOf(deps, filename), { force: true });
}

/** Where the snapshot of the migration file `filename` is kept. */
function snapshotPathOf(
  deps: Pick<CollectionSaveDeps, "migrationsDir">,
  filename: string
): string {
  return join(
    deps.migrationsDir,
    "meta",
    filename.replace(/\.sql$/, ".snapshot.json")
  );
}

/**
 * Record that a removed file's failed attempt left nothing behind, as
 * `nextly migrate:resolve --failed-cleanup` records it. A file run outside a
 * transaction (MySQL's DDL) keeps a failed attempt in the ledger even when its
 * first statement failed; left standing, it would refuse every later save as
 * an attempt this build cannot judge. A file run in a transaction left none.
 */
async function settleAttempts(
  deps: CollectionSaveDeps,
  repo: SchemaEventsRepository,
  filename: string
): Promise<void> {
  await settleRemovedFileAttempts(deps.adapter, repo, filename);
}

/**
 * `settleAttempts` for a caller with the adapter alone: a settle that removes a stopped save's
 * files clears their failed attempts as the save's own withdrawal does.
 */
export async function settleRemovedFileAttempts(
  adapter: DrizzleAdapter,
  repo: SchemaEventsRepository,
  filename: string
): Promise<void> {
  // Only an attempt still unresolved needs clearing: one that ended with nothing applied (a
  // busy table's tries that ran out, say) resolved itself, and there is nothing to clear.
  if (
    unresolvedAttempts(filename, await repo.findFileApplies(filename))
      .length === 0
  ) {
    return;
  }
  const removed = () =>
    Promise.reject(
      new NextlyError({
        code: "INTERNAL_ERROR",
        publicMessage: "A removed migration file has nothing to read.",
      })
    );
  await resolveMigration({
    mode: "failed-cleanup",
    filename,
    dialect: adapter.getCapabilities().dialect,
    repo,
    // Read only by the other modes; the file is being removed.
    fileExists: () => Promise.resolve(false),
    loadTargetSnapshot: removed,
    marksNoTransaction: removed,
    fileChecksum: removed,
    introspectLive: removed,
  });
}

/** Whether the error says some of a file's statements stayed applied. */
export function partlyApplied(error: unknown): boolean {
  if (!NextlyError.is(error)) return false;
  if (keptPart(error)) return true;
  const cause = (error as { cause?: unknown }).cause;
  return NextlyError.is(cause) && keptPart(cause);
}

/**
 * Whether `error` says statements of the file stayed: a part-way failure, or a busy table's tries
 * that stopped after statements had committed (on MySQL, or outside a transaction), which the
 * stop's outcome says, whatever the schema shows: a committed row change leaves none.
 */
function keptPart(error: NextlyError): boolean {
  if (error.code === "NEXTLY_MIGRATION_PARTIALLY_APPLIED") return true;
  if (error.code !== "NEXTLY_TABLE_BUSY") return false;
  const outcome = (
    error.logContext as
      | { stop?: { outcome?: { kind?: unknown; restUndone?: unknown } } }
      | undefined
  )?.stop?.outcome;
  // Read failing closed: an outcome that does not say nothing was kept keeps the files.
  if (outcome?.kind === "nothing-changed") return false;
  return !(outcome?.kind === "no-retry" && outcome.restUndone === true);
}
