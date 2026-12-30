// F11 PR 3: orchestrator for `nextly migrate:create`.
//
// Pure orchestration — no I/O beyond the snapshot-io and file-write
// helpers. Composes:
//
//   1. Load latest snapshot from migrations/meta/ (or EMPTY_SNAPSHOT).
//   2. Build desired snapshot from nextly.config.ts (collections,
//      singles, components, optional user_ext).
//   3. diffSnapshots(prev, cur) → Operation[].
//   4. RegexRenameDetector.detect(ops) → RenameCandidate[].
//   5. Prompt operator via clack (or auto-accept/decline non-interactively).
//   6. Apply rename decisions to operations:
//      - Accept: replace matching (drop_column, add_column) pair with
//        a rename_column op.
//      - Decline: leave as drop + add.
//   7. Generate per-statement SQL via sql-templates/.
//   8. Write paired migrations/<ts>_<slug>.sql + migrations/meta/<ts>_<slug>.snapshot.json.
//
// Returns null when no operations remain (after rename collapsing) and no
// entity's settings changed: a settings change alone is written as a
// migration with no table statements, beside its snapshot.
// The CLI then says "No schema changes detected" and exits 0, since nothing
// to do is a finished run; a failure exits 1.

import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import {
  type FieldGroupNaming,
  recordedFieldGroupTable,
} from "../../field-groups/services/field-group-storage-names";
import { chooseTypeColumns } from "../../field-groups/storage/resolve-storage-names";
import {
  holdsOneStructure,
  isFieldLocalized,
} from "../../i18n/classify-fields";
import type { JoinRetries } from "../../i18n/migration/archive-preflight";
import { carriedDefinition } from "../../i18n/migration/carried-definition";
import {
  type CompanionHistory,
  companionHistoryKey,
  readCompanionHistory,
} from "../../i18n/migration/companion-history";
import { uniqueTranslatedColumns } from "../../i18n/migration/companion-unique-indexes";
import {
  companionSpecShell,
  deriveCompanionSpec,
  deriveCompanionTableSpec,
} from "../../i18n/migration/derive-companion-spec";
import { disableKeepingOverlaysRefusal } from "../../i18n/migration/disable-keeping-overlays";
import { planFieldAddedToTranslationMigration } from "../../i18n/migration/field-added-to-translation";
import { planFieldJoinsTranslationMigration } from "../../i18n/migration/field-joins-translation";
import {
  type LeavingTranslationRefusal,
  moveKeepsEveryValue,
  refusalsForFieldsJoiningTranslation,
  refusalsForFieldsLeavingTranslation,
  refusalsForMovedJoinsNarrowed,
  refusalsForTranslatedFieldRenamedAndReshaped,
  storageDiffers,
  type TranslationSurface,
} from "../../i18n/migration/field-leaves-translation-rules";
import { fieldToLocalizedColumnSpec } from "../../i18n/migration/field-to-column-spec";
import { copyLiveness } from "../../i18n/migration/generate-down";
import { buildOverlaySeedStatements } from "../../i18n/migration/generate-up";
import {
  planCompanionMigration,
  type CompanionMigrationPlan,
} from "../../i18n/migration/plan-companion-migration";
import {
  fieldsTranslatedThrough,
  planCompanionTypeChange,
} from "../../i18n/migration/plan-companion-type-change";
import {
  type FieldLeavesFile,
  type FieldLeavesMigrationPlan,
  planFieldLeavesTranslationMigration,
} from "../../i18n/migration/plan-field-leaves-migration";
import {
  planTranslatedUniqueMigration,
  type TranslatedUniquePlan,
} from "../../i18n/migration/plan-translated-unique-migration";
import { KIND_NAMES } from "../../i18n/migration/resolve-entity-table";
import type { I18nTransitionKind } from "../../i18n/migration/transition-state";
import type {
  CompanionMigrationSpec,
  LeavingSettingsSpec,
  LocalizedColumnSpec,
} from "../../i18n/migration/types";
import {
  companionMigrationPath,
  prepareCompanionMigrationFile,
  type WriteCompanionMigrationOpts,
} from "../../i18n/migration/write-migration-file";
import {
  describePerLanguageMove,
  type PerLanguageMove,
} from "../../i18n/per-language-move-guidance";
import {
  perLanguageStorageEnabled,
  publishesPerLanguage,
  storesPerLanguage,
} from "../../i18n/per-language-storage";
import {
  keepsTranslationsInside,
  type StructuredField,
} from "../../i18n/shared-structure";
import { resolveSingleTableName } from "../../singles/services/resolve-single-table-name";
import type { MovedTranslationColumns } from "../field-moves/entity-moves";
import type { LeftBehindPlace } from "../field-moves/left-behind";
import type { Deletion } from "../migrate/data-loss-consent";
import { coveredEntity, type CoveredEntity } from "../migrate/entity-coverage";
import { mergedBy } from "../migrate/history-line";
import { compareMigrationBaseNames } from "../migrate/migration-order";
import { storedNamesDroppedIn } from "../migrate/stored-names";
import type { GoingWithColumn } from "../ownership/going-indexes";
import { leftoverDropsToRecord } from "../ownership/index-drop-targets";
import {
  nothingToWrite,
  pendingChangesOf,
  recordsForTheFirstTime,
  SETTINGS_NOT_RECORDED_NOTICE,
} from "../pending/pending-changes";
import { migrationCompanionSwitches } from "../pipeline/companion-shape-switches";
import {
  buildDesiredTableFromComponentFields,
  buildDesiredTableFromFields,
  type DeclaredIndex,
} from "../pipeline/diff/build-from-fields";
import { diffSnapshots } from "../pipeline/diff/diff";
import type {
  ColumnSpec,
  ForeignKeySpec,
  IndexSpec,
  NextlySchemaSnapshot,
  Operation,
  RenameColumnOp,
  TableSpec,
} from "../pipeline/diff/types";
import { withForeignKeysLiftedForTypeChanges } from "../pipeline/foreign-key-lift";
import {
  columnsByTable,
  keptScopeFields,
  withKeptScopeFields,
} from "../pipeline/kept-scope-fields";
import { operationsToJudge } from "../pipeline/moved-to-companion";
import type { RenameCandidate } from "../pipeline/pushschema-pipeline-interfaces";
import { builtByFor } from "../pipeline/registered-collections";
import { conversionForRename } from "../pipeline/rename-conversion";
import { RegexRenameDetector } from "../pipeline/rename-detector";
import { refuseSwitchesWithRename } from "../pipeline/several-references-refusal";
import { renderedType } from "../pipeline/sql-templates/create-table-body";
import { quoteIdent } from "../pipeline/sql-templates/identifier-quoting";
import { generateStatements } from "../pipeline/sql-templates/index";
import {
  resolutionStatements,
  type ColumnResolution,
} from "../pipeline/sql-templates/resolution-statements";
import { sqliteTableRebuildStatements } from "../pipeline/sql-templates/sqlite-rebuild";
import { schemaVersionStoreSql } from "../schema-version";
import {
  columnsDeclaredBy,
  toSnakeCase,
  type ColumnOrigin,
} from "../services/field-column-descriptor";
import { identifierCaseRules } from "../utils/resolve-catalog-name";
import { resolveCollectionTableName } from "../utils/resolve-table-name";

import {
  appStreamSnapshots,
  NO_APP_STREAM_TABLES,
  type AppStreamSnapshots,
  type AppStreamTables,
} from "./app-stream";
import {
  NO_CODE_MOVES,
  planCodeMoves,
  withoutMovedColumns,
  type CodeMovesPlan,
} from "./code-moves";
import { withCyclicForeignKeysSplit } from "./cyclic-foreign-keys";
import {
  describePermissionChange,
  permissionsForRun,
  type PermissionChange,
  type PermissionRecord,
} from "./declared-permissions";
import { buildInverseOperations } from "./down-generator";
import { droppedJunctions, junctionDropsPlaced } from "./dropped-junctions";
import {
  droppedTranslations,
  translationsDropsPlaced,
} from "./dropped-translations";
import {
  describeSettingsChange,
  recordedSettingsOf,
  settingsChangesFor,
  settingsRecordOf,
  type EntitySettingsChange,
  type EntitySettingsRecord,
  type RecordedEntitySettings,
} from "./entity-settings";
import {
  contributionsUnderCurrentNames,
  currentNamesOf,
  fieldGroupNamingOfRun,
  refuseChangesToTransition,
  snapshotUnderCurrentNames,
} from "./field-group-names-transition";
import { planFieldGroupRenames } from "./field-group-renames";
import {
  formatFieldGroupTransitionFile,
  formatMigrationFile,
  formatSnapshotRecordFile,
  migrationBaseName,
  slugify,
} from "./format-file";
import { goingIndexStatements } from "./going-index-drops";
import { withIndexesLiftedForTextWidenings } from "./indexed-text-widening";
import {
  leftoverUniqueStatements,
  type LiveUniqueIndexes,
} from "./leftover-unique-indexes";
import { perLanguageMovesIn } from "./per-language-moves";
import {
  fileStatements,
  judgedDeletions,
  mainFileStatements,
  refuseDeletionsBeforeReads,
  type ReadInRun,
  type RemovedEntity,
} from "./planned-deletions";
import {
  pluginOwnersOf,
  withDepartedPluginParts,
  type PluginOwnersInput,
} from "./plugin-owners";
import type { RenameDecision } from "./prompt-renames";
import { refuseColumnRenamedTwice } from "./rename-pairing";
import {
  scopedOwners,
  scopedSettingsChanges,
  scopedSettingsRecord,
  scopedStream,
  type GenerateScope,
} from "./scope";
import {
  withoutUnrecordedCollations,
  withUnrecordedCollations,
} from "./snapshot-collations";
import {
  EMPTY_SNAPSHOT,
  loadLatestSnapshot,
  newestSnapshotName,
  prepareSnapshot,
  snapshotPathOf,
  snapshotRecordsFieldGroups,
  type GoingIndexDrop,
  type SnapshotFile,
} from "./snapshot-io";
import {
  assertWriterHold,
  holdInBuilderChange,
  prepareAll,
  prepareWhole,
  publishHeld,
  type PreparedFile,
  startMovedError,
  underWriterHold,
} from "./writer-hold";
import {
  besideFileCaptures,
  mainMigrationCaptures,
  type WrittenFile,
} from "./written-files";

/**
 * A field as its entity declares it.
 *
 * Carried whole, never projected. The column descriptor, the index rules and
 * the localization classifier read keys beyond the ones named here — `virtual`
 * and `options` (a virtual group, a short or long text, a float number, a
 * many-to-many), `dbType`/`precision`/`scale`, `validation` — and dev push
 * hands them the declared field. A projection built here had to be extended
 * every time one of those readers learned a new key, and each key it missed
 * became a column `migrate:create` wrote and dev push did not, which
 * `migrate:check` then could not see because it read the same projection.
 */
export interface MinimalConfigField {
  name: string;
  type: string;
  required?: boolean;
  hasMany?: boolean;
  relationTo?: string | string[];
  unique?: boolean;
  index?: boolean;
  localized?: boolean;
  virtual?: boolean;
  options?: unknown;
  [key: string]: unknown;
}

/**
 * Minimal collection / single / component shape we read from
 * `nextly.config.ts`. The full ConfigCollection has many more
 * attributes; we only need slug + tableName + fields + status for
 * diffing.
 */
export interface MinimalConfigEntity {
  slug: string;
  tableName: string;
  fields: MinimalConfigField[];
  /**
   * Compound indexes declared in the entity's config.
   *
   * Carried here because this mapper feeds BOTH `migrate:create` and
   * `migrate:check`. Dropping it from one would make the generator write an
   * index the checker then reports as drift, on every run.
   */
  indexes?: readonly DeclaredIndex[];
  /**
   * Whether the entity has Nextly's built-in Draft/Published lifecycle
   * enabled (`defineCollection({ status: true })` /
   * `defineSingle({ status: true })`). When true, the desired snapshot
   * includes the system `status` column so migrate:create emits the
   * column on first sync, and migrate:check correctly detects drift
   * when this flag flips. Components don't carry status — leave unset.
   */
  status?: boolean;
  /**
   * Whether content-localization is enabled for this collection, single, OR component
   * (`defineCollection({ localized: true })` / `defineSingle` / `defineFieldGroup`). When
   * true, fields resolved as translatable are omitted from the main-table desired snapshot
   * and relocated to the migration-owned companion `_locales` table (i18n Option B).
   */
  localized?: boolean;
  /**
   * The entity's declaration, as the snapshot records its settings: from the
   * code-first config (`toMinimalEntities`) or the Builder's manifest. Every
   * entity `migrate:create` hands in carries it, so each snapshot records every
   * entity's settings; one without it contributes no record, and a run in
   * which none carries one writes a snapshot that says nothing about settings.
   */
  settings?: RecordedEntitySettings;
  /**
   * The entity's table as the newest migration recorded it, set for an entity a plugin no longer in
   * the configuration leaves (`departedPluginEntities`). Its declaration says only what its fields
   * map to, so what the departed plugin's hooks added to the table, what the app's hooks added there,
   * and the storage of the plugin's own field types, which nothing registers any more, would all
   * read as removed or retyped. `planRun` describes the table as recorded instead
   * (`recordedTablesOf`), and what configured hooks contribute is still added on top.
   */
  recordedTable?: TableSpec;
}

export interface GenerateArgs {
  /** Slug-cased migration name (CLI's --name=<value>). */
  name: string;
  /**
   * Keep nothing a plugin's scope holds back from a type switched off: the
   * migration drops the columns those fields kept. Set by `nextly prune` on a
   * site that keeps migration files, once the data-loss consent agrees.
   */
  releaseHeldBack?: boolean;
  dialect: SupportedDialect;
  /** Absolute path to the `migrations/` directory. */
  migrationsDir: string;
  /** From `nextly.config.ts`. */
  collections: MinimalConfigEntity[];
  singles: MinimalConfigEntity[];
  components: MinimalConfigEntity[];
  /**
   * The latest snapshot as the caller already read it
   * (`AppMigrationInputs.latest`), null where the folder has none. Given, the
   * migration starts from it, so the caller's checks and the generator read
   * one starting point: for a project made from a template, the tables the
   * template's entities were taken as made with. Absent, the folder is read.
   */
  previous?: { data: SnapshotFile; filename?: string } | null;
  /**
   * UI-built metadata-row upserts (spec §4.12.7), keyed by data-table name.
   * Each is appended to the generated SQL when an operation touches its table
   * or the entity's settings changed: the row is how a Builder entity's
   * settings reach a deployed registry.
   */
  metadataUpserts?: { tableName: string; sql: string }[];
  /**
   * The same upserts built from the PREVIOUS snapshot's record of each Builder
   * entity, so a migration that writes a row for its settings alone can write
   * it back on the way down.
   */
  previousMetadataUpserts?: { tableName: string; sql: string }[];
  /**
   * Default locale for localized collections (from `config.localization.defaultLocale`).
   * Used as the `_locale` value when seeding existing rows into the companion table on
   * an enable transition. Defaults to `"en"` when omitted.
   */
  defaultLocale?: string;
  /**
   * The site's languages in the configuration's order. With each language's own publish state, it
   * decides the language a field leaving translation takes its shared value from (`copyLiveness`);
   * omitted, the default language's, else the first by code.
   */
  languageOrder?: readonly string[];
  /**
   * Where to say what this run could not check, for the operator to act on. A warning never stops
   * the run; a refusal throws.
   */
  onWarning?: (message: string) => void;
  /**
   * The extension schema the APP's stream owns: the tables it declares through
   * `db.schema.extend`, and the elements it contributes to tables another owner
   * declares.
   *
   * Without it the generator only ever saw collections, singles and
   * components, so a table an app declared through the documented extend hook
   * was created by development bootstrap and silently absent from every
   * migration — the one difference migrations exist to prevent. A PLUGIN's own
   * tables are not here: those ride the plugin's module, which
   * `migrate:create --plugin` writes.
   */
  appStream?: AppStreamTables;
  /**
   * The caller's answer to which detected drop-and-add pairs are renames, for a
   * caller that already knows (a Schema Builder save, from the change the person
   * made). Given, it decides every candidate and the terminal prompt is never
   * loaded, so a run inside the app's server cannot wait on a terminal; absent,
   * the operator is asked (`promptRenames`). A candidate it returns no decision
   * for is declined.
   */
  decideRenames?: (
    candidates: readonly RenameCandidate[]
  ) => Promise<RenameDecision[]>;
  /**
   * The one entity this migration is for (`scope.ts`): the file changes only
   * its tables, and the snapshot is the latest one with only its tables and
   * settings replaced. Absent, the migration covers everything the config and
   * the latest snapshot differ on, as `migrate:create` writes it.
   */
  scope?: GenerateScope;
  /**
   * Every permission the configuration declares, by owner
   * (`declared-permissions.ts`), which every snapshot records. A change to an
   * app's or a plugin's alone is a migration of its own. Absent, the latest
   * snapshot's record is carried forward (`permissionsForRun`).
   */
  permissions?: PermissionRecord;
  /**
   * Tables to describe as the database has them rather than as their entity's
   * declaration maps them: a Schema Builder save adopting a table an earlier
   * version made writes a file that describes it exactly, so recording it
   * applied claims nothing the database does not hold. Each replaces the
   * declared table of its name.
   */
  tablesAsTheyStand?: readonly TableSpec[];
  /**
   * Statements the caller adds to the file, which no snapshot describes: a
   * Schema Builder save's many-to-many junction tables, which the snapshot
   * leaves out as every drift check does. Each side says which run before the
   * generated statements (a junction dropped before the table it links) and
   * which after (one created once that table exists). Part of the file before
   * it is written, so its checksum and its snapshot's hash cover them.
   */
  appendedStatements?: {
    up: AddedStatements;
    down: AddedStatements;
  };
  /**
   * Columns the file drops whose values its appended statements copied elsewhere first (a field
   * moved into a group). Judged as deletions, as `nextly migrate` judges the file, with the
   * reason that says they are moves.
   */
  valueMoves?: readonly { table: string; column: string; reason: string }[];
  /**
   * Columns the file adds whose values its appended statements bring last (a field moved out of a
   * group): added without NOT NULL, and made required, as the newest snapshot has them, once the
   * values are in.
   */
  refilledColumns?: readonly { table: string; column: string }[];
  /**
   * The tables whose values the appended statements move between places (a field moved into, out
   * of or between groups): a change of those tables, named in the file's header with their
   * registry rows, though no operation may name them.
   */
  valuesMovedIn?: readonly string[];
  /**
   * The columns of an entity's translations table that the appended statements add and drop, by
   * the entity's main table: a move of text kept for each language adds its destination's column
   * and drops its source's. They are there once the statements run, so no companion file adds
   * one again, and neither is paired with another as a rename.
   */
  translationColumnsMoved?: readonly MovedTranslationColumns[];
  /**
   * Foreign keys a table this file creates is declared with, by table: a
   * Schema Builder collection's relationship keys, which the column mapping
   * does not describe. Rendered into the table's CREATE, as the Builder
   * creates it, and left out of the snapshot, where a collection's foreign
   * keys stay untracked. A table that already exists is left alone.
   */
  foreignKeysOfNewTables?: ReadonlyMap<string, readonly ForeignKeySpec[]>;
  /**
   * The relationship keys a table that already exists holds before this file and after it, by
   * table: every Schema Builder save of an existing table. Read on SQLite only, which changes a key
   * by rebuilding its table: the two sides are set on the previous and desired snapshots, so the
   * diff plans any key change, and a rebuild of the table, for that or for a column change, keeps
   * every key the table keeps. PostgreSQL and
   * MySQL alter a key in place, through the statements the caller appends. Left out of the
   * snapshot, as the keys of a new table are.
   */
  foreignKeysOfExistingTables?: ReadonlyMap<
    string,
    {
      before: readonly ForeignKeySpec[];
      after: readonly ForeignKeySpec[];
    }
  >;
  /**
   * The person's answer to rows that do not fit a column this migration makes
   * required: fill them, or delete them (`resolution-statements`). The column
   * is created or kept nullable, the statement runs, then it is made NOT NULL,
   * all in this file, so every database it reaches is settled the same way.
   */
  resolutions?: readonly ColumnResolution[];
  /**
   * How one entity's fields joining translation are judged, from a writer
   * that knows more than the snapshots: the surface its refusals are worded
   * for, and the retries its database shows (`joinRetries`), fields whose
   * values an earlier apply of the same change already moved into the
   * translations table. A retry the change narrows is refused with how to
   * finish the earlier change; any other is written, its values copied into
   * a column that holds them. Without it, every joining field is judged as
   * joining for the first time, worded for code.
   *
   * The surface words the entity's refusals of fields leaving translation
   * too, so a Schema Builder save names the Builder's steps for both.
   */
  joiningJudgement?: {
    slug: string;
    surface: TranslationSurface;
    retries: JoinRetries;
  };
  /**
   * `migrate:create`: look for fields moved into or out of a group since the latest snapshot's
   * record of each declaration, ask about each (`planCodeMoves`), and carry the accepted ones'
   * values in the file. Without a terminal, `acceptAll` (`--accept-moves`) answers every one;
   * otherwise each is declined. Absent (a Schema Builder save, which is told its moves and hands
   * their statements in as `appendedStatements`), none are looked for.
   */
  codeMoves?: {
    acceptAll: boolean;
    /**
     * What the accepted moves of text kept for each language leave at each field's old path, read
     * from the database the migration is for (`leftBehindNotices`), said as a warning. Absent, or
     * answering nothing where no database is reached, nothing is said.
     */
    leftBehind?: (places: readonly LeftBehindPlace[]) => Promise<string[]>;
  };
  /** Skip interactive prompts (non-TTY / CI). */
  nonInteractive?: boolean;
  /** Only meaningful with nonInteractive=true. Default = decline. */
  autoAcceptRenames?: boolean;
  /**
   * `--record-snapshot`: write a migration that changes nothing, whose snapshot records which fields are
   * translated, for a config with nothing to migrate. Refuses a config that has something; returns
   * null when the latest snapshot already records them.
   */
  recordSnapshot?: boolean;
  /**
   * The field-group names `components` were resolved under. Omitted, the newest snapshot's (the
   * history's) naming; given and different from it, the run is refused, naming the transition
   * step (`refuseNamingAgainstHistory`). A project's first migration records it, else legacy.
   */
  fieldGroupNaming?: FieldGroupNaming;
  /**
   * `--field-group-names=current`: write the file that moves the history to the current
   * field-group names, holding no statement, whose snapshot is the newest one under those names.
   * Refused while the config has another change to migrate; returns null when the history is
   * already on the current names (`field-group-names-transition.ts`).
   */
  fieldGroupTransition?: boolean;
  /**
   * The columns `<tableName>_locales` has in the database, empty when there is no such table. Read
   * only by `recordSnapshot`, which records which fields are translated as the database holds them
   * (`refuseTranslatedStorageNotHeld`); every other run stays offline.
   */
  liveCompanionColumns?:
    | ((tableName: string) => Promise<readonly string[]>)
    | undefined;
  /**
   * The unique indexes the database the file is written against holds, by column. Read only for a
   * column whose field stops being unique, so the file also drops an older unique index still
   * holding it under a name Nextly did not make (`leftoverUniqueDrops`), and the run names it
   * through `onWarning`. Absent, the file drops only Nextly's own index.
   */
  liveUniqueIndexes?: LiveUniqueIndexes;
  /**
   * Override the timestamp for tests. Production callers omit and get
   * `new Date()`.
   */
  now?: Date;
  /**
   * `--dry-run`: plan the migration exactly as a real run does, prompts included, and write
   * nothing. The result names the files the real run would write.
   */
  dryRun?: boolean;
  /**
   * Plan the run to report what it would write, without the refusals that stop writing its file
   * (an unrecorded translation, translation turned off beside other changes, a moved value's
   * undeclared language): the changes they concern are still planned and named, and
   * `migrate:create` refuses them when it writes.
   */
  reportOnly?: boolean;
  /**
   * Decides whether the deletions the plan makes (`plannedDeletions`) may be written, called once
   * the plan is final and before any file is written, a dry run's included. `migrate:create` lists
   * them, counts them where it can read the database, and asks or refuses as the data-loss consent
   * says; it throws to refuse, and nothing is written. Not called when nothing is deleted. Without
   * it (a Schema Builder save, which confirms its deletions in its own review) the file is written
   * with its destructive mark.
   *
   * It answers with the indexes of plugins no longer in the configuration that go with a column the
   * plan removes (`refuseRemovingOthersElements`): on SQLite the file drops each the history does
   * not record before its own statements, and its snapshot records where each stood
   * (`going-index-drops.ts`).
   */
  judgeDeletions?: (
    deletions: readonly Deletion[]
  ) => Promise<readonly GoingWithColumn[] | void>;
}

/** A translation-table migration file a run writes beside the main one, by what it is for. */
export interface CompanionFileOf {
  kind: WriteCompanionMigrationOpts["kind"];
  entity: I18nTransitionKind;
  /** The slug of the entity the file is about. */
  slug: string;
  /** Where the file is written; on a dry run, where it would be. */
  path: string;
}

export interface GenerateResult {
  /** Where the migration is written; on a dry run, where it would be. */
  sqlPath: string;
  /** Where its snapshot is written; on a dry run, where it would be. */
  snapshotPath: string;
  /** The migration's text, as it is written to `sqlPath`. */
  sqlContent: string;
  /**
   * The translation-table migration files written beside the migration, in the order they are
   * written; on a dry run, the ones that would be.
   */
  companionFiles: CompanionFileOf[];
  /** Operation count AFTER rename collapsing. */
  operationCount: number;
  /** How many renames the file applies, main-table, translations-table and field-group alike. */
  renamesAccepted: number;
  /**
   * Each entity whose settings changed since the previous snapshot, whether or
   * not this migration changes its table. Empty when only tables changed.
   */
  settingsChanges: EntitySettingsChange[];
  /** Each app's or plugin's added and removed permissions; empty when none changed. */
  permissionChanges: PermissionChange[];
  /** What the migration deletes, as its header names it; empty when it deletes nothing. */
  deletions: Deletion[];
  /**
   * Every file the run writes, with what each migration captures (`written-files.ts`), in the
   * order `nextly migrate` runs them: the files that run before the migration, the migration with
   * its snapshot, then the files that run after it. On a dry run, the ones it would write.
   */
  written: WrittenFile[];
}

/** The table an operation acts on (for correlating metadata upserts). */
export function operationTableName(op: Operation): string {
  switch (op.type) {
    case "add_table":
      return op.table.name;
    case "rename_table":
      return op.toName;
    default:
      return op.tableName;
  }
}

/**
 * `declared` with the fields a plugin's scope holds back from a type switched
 * off, kept while `previous` has their columns. Planned from the declared
 * fields alone, a companion planner dropped a translated kept field's unique
 * index when its type was switched off, and added its column again when it
 * was switched on.
 */
function withKeptScopeFieldsOf(
  declared: GenerateArgs,
  previous: NextlySchemaSnapshot | undefined
): GenerateArgs {
  const kept = columnsByTable(previous ?? EMPTY_SNAPSHOT, declared.dialect);
  const keep = <T extends MinimalConfigEntity>(
    kind: "collection" | "single",
    entity: T
  ): T => {
    const fields = keptScopeFields(kind, entity, kept).filter(
      field =>
        declared.releaseHeldBack !== true ||
        storedApartFrom(field, kept.names.get(entity.tableName))
    );
    return fields.length === 0
      ? entity
      : { ...entity, fields: [...entity.fields, ...fields] };
  };
  return {
    ...declared,
    collections: declared.collections.map(entity => keep("collection", entity)),
    singles: declared.singles.map(entity => keep("single", entity)),
  };
}

/**
 * Whether none of `field`'s columns is on the type's own table, as a
 * translated kept field's is in its translations table. Releasing what is
 * held back drops only a type's own table's columns, since a migration never
 * drops a translations table's column: such a field stays kept, or the
 * snapshot would forget the column the database still holds.
 */
function storedApartFrom(
  field: { name?: unknown; type?: unknown; options?: unknown },
  main: ReadonlySet<string> | undefined
): boolean {
  return ![...columnsDeclaredBy([field])].some(column => main?.has(column));
}

/**
 * `args` with only the scoped entity among its entities and only its tables'
 * registry rows, so every planner plans for it alone and the entity headers
 * name only it; `args` itself without a scope.
 */
function withScopedEntities(args: GenerateArgs): GenerateArgs {
  const { scope } = args;
  if (scope === undefined) return args;
  const only = (kind: GenerateScope["kind"], list: MinimalConfigEntity[]) =>
    kind === scope.kind ? list.filter(e => e.slug === scope.slug) : [];
  const rows = (upserts: GenerateArgs["metadataUpserts"]) =>
    upserts?.filter(row => scope.tables.has(row.tableName));
  return {
    ...args,
    collections: only("collection", args.collections),
    singles: only("single", args.singles),
    components: only("fieldGroup", args.components),
    metadataUpserts: rows(args.metadataUpserts),
    previousMetadataUpserts: rows(args.previousMetadataUpserts),
  };
}

/**
 * The app stream's snapshots as a run with `scope` writes them: unchanged
 * without one; with one, every table outside it as the latest snapshot file
 * (`latest`) has it (`scopedStream`).
 */
function streamInScope(
  scope: GenerateScope | undefined,
  stream: AppStreamSnapshots,
  latest: SnapshotFile | null
): AppStreamSnapshots {
  if (scope === undefined) return stream;
  return scopedStream(scope, stream, {
    snapshot: latest?.snapshot ?? EMPTY_SNAPSHOT,
    ...(latest?.contributions === undefined
      ? {}
      : { contributions: latest.contributions }),
  });
}

/**
 * The one entity a scoped run saves, and whether it is still declared, as the permission record
 * reads it (`permissionsForRun`); nothing for a run with no scope.
 */
function permissionScopeOf(args: GenerateArgs): {
  scope?: { kind: GenerateScope["kind"]; slug: string; present: boolean };
} {
  const { scope } = args;
  if (scope === undefined) return {};
  const declared = [...args.collections, ...args.singles, ...args.components];
  return {
    scope: {
      kind: scope.kind,
      slug: scope.slug,
      present: declared.some(entity => entity.slug === scope.slug),
    },
  };
}

/**
 * The settings record the run writes and the settings changes it names. With
 * a scope, every other entity keeps its entry in the record and is named in no
 * change: it is not among the run's entities, which would otherwise read as
 * its removal (`scopedSettingsRecord`).
 */
function settingsInScope(
  args: GenerateArgs,
  latest: SnapshotFile | null
): {
  settingsRecord: EntitySettingsRecord | undefined;
  changedSettings: EntitySettingsChange[];
} {
  // A configuration declaring no collection, Single or field group records
  // that it declares none: an empty record, never a missing one, which reads
  // as a snapshot written before declarations were recorded and would stop
  // this migration applying after the database's registry record.
  const declaresNone =
    args.collections.length === 0 &&
    args.singles.length === 0 &&
    args.components.length === 0;
  const desired =
    settingsRecordOf(args) ??
    (declaresNone
      ? { collections: {}, singles: {}, fieldGroups: {} }
      : undefined);
  const changes = settingsChangesFor(
    args,
    latest === null ? null : latest.entities
  );
  if (args.scope === undefined) {
    return { settingsRecord: desired, changedSettings: changes };
  }
  return {
    settingsRecord: scopedSettingsRecord(args.scope, latest?.entities, desired),
    changedSettings: scopedSettingsChanges(args.scope, changes),
  };
}

/** A column as `table.column`, for matching operations against resolutions. */
const columnKey = (table: string, column: string) => `${table}\u0000${column}`;

/**
 * `operations` with each settled column left nullable — its creation made
 * nullable, its change to NOT NULL taken out — and the changes that make each
 * NOT NULL once its rows are settled, for the columns `desired` declares NOT
 * NULL. A column filled for an optional field (a Single's row given the
 * field's default) stays nullable after its fill, as its field declares it.
 */
function settledColumns(
  operations: readonly Operation[],
  resolutions: readonly ColumnResolution[],
  desired: readonly TableSpec[]
): {
  operations: Operation[];
  tighten: Operation[];
  columns: ReadonlySet<string>;
} {
  const columns = new Set(
    resolutions.map(r => columnKey(r.tableName, r.columnName))
  );
  if (columns.size === 0) {
    return { operations: [...operations], tighten: [], columns };
  }
  const kept = operations.flatMap((op): Operation[] => {
    if (
      op.type === "add_column" &&
      columns.has(columnKey(op.tableName, op.column.name))
    ) {
      return [{ ...op, column: { ...op.column, nullable: true } }];
    }
    if (
      op.type === "change_column_nullable" &&
      !op.toNullable &&
      columns.has(columnKey(op.tableName, op.columnName))
    ) {
      return [];
    }
    return [op];
  });
  const required = (r: ColumnResolution) =>
    desired
      .find(table => table.name === r.tableName)
      ?.columns.find(column => column.name === r.columnName)?.nullable ===
    false;
  const tighten = resolutions.filter(required).map(
    (r): Operation => ({
      type: "change_column_nullable",
      tableName: r.tableName,
      columnName: r.columnName,
      fromNullable: true,
      toNullable: false,
    })
  );
  return { operations: kept, tighten, columns };
}

/**
 * `tables` with each of `columns` (`columnKey`) nullable, as the file leaves them before they are
 * made required: a column whose rows the person settled, and one a move fills from a group. On
 * SQLite a table rebuilt before that copies its rows into this shape, so a column still to be
 * filled declared NOT NULL there would refuse every row.
 */
function withColumnsNullable(
  tables: readonly TableSpec[],
  columns: ReadonlySet<string>
): TableSpec[] {
  if (columns.size === 0) return [...tables];
  return tables.map(table => ({
    ...table,
    columns: table.columns.map(column =>
      columns.has(columnKey(table.name, column.name))
        ? { ...column, nullable: true }
        : column
    ),
  }));
}

/**
 * `tables` with each main-table column an ENABLE file of this run moves still declared, as the
 * previous snapshot records it. The ENABLE file runs after the main file and copies those values
 * into the translations table before it drops them, so the main file leaves them where they are:
 * `stripRelocatedDrops` takes out their drops, and this keeps them in the shape a table the main
 * file rebuilds (SQLite) copies its rows into. Without it, a rebuild built from the desired
 * table, which no longer holds them, would drop the values before the ENABLE file reads them.
 */
function withRelocatedColumnsKept(
  tables: readonly TableSpec[],
  companionPlans: readonly CompanionPlanEntry[],
  previous: NextlySchemaSnapshot
): TableSpec[] {
  const kept = new Map<string, string[]>();
  for (const { plan } of companionPlans) {
    if (plan.kind !== "enable") continue;
    const onMain =
      plan.spec.columnsOnMain ?? plan.spec.columns.map(column => column.name);
    kept.set(plan.spec.mainTable, [
      ...(kept.get(plan.spec.mainTable) ?? []),
      ...onMain,
    ]);
  }
  if (kept.size === 0) return [...tables];
  return tables.map(table => {
    const names = kept.get(table.name);
    const before = previous.tables.find(t => t.name === table.name);
    if (names === undefined || before === undefined) return table;
    const declared = new Set(table.columns.map(column => column.name));
    const restored = before.columns.filter(
      column => names.includes(column.name) && !declared.has(column.name)
    );
    return restored.length === 0
      ? table
      : { ...table, columns: [...table.columns, ...restored] };
  });
}

/**
 * The tables and columns a translation file reads values from, at run index `file`: a move into
 * the translations table (`enable`, `joins`) reads the main table's columns, and a move out of it
 * (`disable`, `archive`, `shared`) reads the translations table. The other kinds read no values.
 */
function readsOfCompanionFile(
  spec: CompanionMigrationSpec,
  kind: WriteCompanionMigrationOpts["kind"],
  file: number
): ReadInRun[] {
  switch (kind) {
    case "enable":
    case "joins":
      return (spec.columnsOnMain ?? spec.columns.map(c => c.name)).map(
        column => ({ file, table: spec.mainTable, column })
      );
    case "disable":
      return [{ file, table: spec.companionTable }];
    case "archive":
    case "shared":
      return spec.columns.map(column => ({
        file,
        table: spec.companionTable,
        column: column.name,
      }));
    default:
      return [];
  }
}

/** The `columnKey` of each column in `refilled`, a move's or a joining field's. */
function columnKeysOf(
  refilled: readonly { table: string; column: string }[] | undefined
): Set<string> {
  return new Set((refilled ?? []).map(r => columnKey(r.table, r.column)));
}

/**
 * `desired` with each table `previous` lacks declared with its keys from
 * `keys`: the diff then creates it with them. Only the desired side changes,
 * so the snapshot written beside the file, built separately, keeps them
 * untracked.
 */
function withKeysOfNewTables(
  desired: NextlySchemaSnapshot,
  previous: NextlySchemaSnapshot,
  keys: ReadonlyMap<string, readonly ForeignKeySpec[]> | undefined
): NextlySchemaSnapshot {
  if (keys === undefined || keys.size === 0) return desired;
  const existing = new Set(previous.tables.map(t => t.name));
  return {
    ...desired,
    tables: desired.tables.map(table => {
      const declared = keys.get(table.name);
      return existing.has(table.name) || declared === undefined
        ? table
        : { ...table, foreignKeys: [...declared] };
    }),
  };
}

/**
 * `snapshot` with the keys `keys` gives each table on one side (`foreignKeysOfExistingTables`).
 * Set even where both sides hold the same keys: they plan no key change then, but a rebuild of the
 * table for another change (a column's type or nullability) is made from these specs, and must
 * carry the keys the table keeps rather than be refused for dropping them.
 */
function withKeysOfExistingTables(
  snapshot: NextlySchemaSnapshot,
  keys: GenerateArgs["foreignKeysOfExistingTables"],
  side: "before" | "after"
): NextlySchemaSnapshot {
  if (keys === undefined || keys.size === 0) return snapshot;
  return {
    ...snapshot,
    tables: snapshot.tables.map(table => {
      const change = keys.get(table.name);
      return change === undefined
        ? table
        : { ...table, foreignKeys: [...change[side]] };
    }),
  };
}

/** Statements a caller adds to one side of a file, before and after the generated ones. */
export interface AddedStatements {
  first: readonly string[];
  last: readonly string[];
}

/**
 * The tables to describe as the history recorded them: each departed plugin's entity's table
 * (`MinimalConfigEntity.recordedTable`), where the run still names it as recorded (a field group
 * moved to other names this run is built from its fields, as before), then the caller's own, which
 * win for a table both name.
 */
function recordedTablesOf(
  args: Pick<
    GenerateArgs,
    "collections" | "singles" | "components" | "tablesAsTheyStand"
  >
): TableSpec[] {
  const recorded = [
    ...args.collections,
    ...args.singles,
    ...args.components,
  ].flatMap(entity =>
    entity.recordedTable?.name === entity.tableName
      ? [entity.recordedTable]
      : []
  );
  // Later wins in `withTablesAsTheyStand`, so the caller's own are last.
  return [...recorded, ...(args.tablesAsTheyStand ?? [])];
}

/** `snapshot` with each of `tables` in place of the table of its name. */
function withTablesAsTheyStand(
  snapshot: NextlySchemaSnapshot,
  tables: readonly TableSpec[] | undefined
): NextlySchemaSnapshot {
  if (tables === undefined || tables.length === 0) return snapshot;
  const byName = new Map(tables.map(t => [t.name, t]));
  return {
    ...snapshot,
    tables: snapshot.tables.map(t => byName.get(t.name) ?? t),
  };
}

/** A rename candidate's identity: its table and the two columns it pairs. */
const renameKey = (c: RenameCandidate) =>
  `${c.tableName}\u0000${c.fromColumn}\u0000${c.toColumn}`;

/**
 * Which rename candidates are renames: the caller's answer where it gives one
 * (`decideRenames`), else the operator's. The prompt is loaded only when it
 * asks, so a caller inside the app's server never loads the terminal UI.
 */
async function renameDecisions(
  candidates: RenameCandidate[],
  args: Pick<
    GenerateArgs,
    "decideRenames" | "nonInteractive" | "autoAcceptRenames"
  >
): Promise<RenameDecision[]> {
  if (args.decideRenames !== undefined) {
    // Only a pair the detector found can be a rename: a decision naming any
    // other would rename a column the operations never drop and add.
    const detected = new Map(candidates.map(c => [renameKey(c), c]));
    return (await args.decideRenames(candidates)).flatMap(decision => {
      const candidate = detected.get(renameKey(decision.candidate));
      return candidate === undefined
        ? []
        : [{ candidate, accepted: decision.accepted }];
    });
  }
  const { promptRenames } = await import("./prompt-renames");
  return promptRenames(candidates, {
    nonInteractive: args.nonInteractive,
    autoAccept: args.autoAcceptRenames,
  });
}

/**
 * What one run of `migrate:create` plans before it asks about a rename or writes a file: the latest
 * snapshot and the configuration's desired one, the diff between them with every companion,
 * translation and move file planned around it, and the settings and permissions that change. One
 * computation, so a report of the changes not yet in a migration names what this run would write.
 * Null where a `--record-snapshot` run has nothing to record.
 */
export async function planRun(requested: GenerateArgs) {
  // Scoped, every planner below sees the scoped entity alone.
  const scoped = withScopedEntities(requested);
  const metaDir = resolve(scoped.migrationsDir, "meta");
  // Single clock for the whole run so the main file and its companions share a
  // deterministic base timestamp (companions get a strictly-later one below).
  const now = scoped.now ?? new Date();

  // 1. Load previous state.
  const previous =
    scoped.previous === undefined
      ? await loadLatestSnapshot(metaDir)
      : scoped.previous;
  // The history's field-group naming holds for every file but the transition, which moves it;
  // null when the transition has nothing to move.
  const fieldGroupNaming = fieldGroupNamingOfRun(previous, scoped);
  if (fieldGroupNaming === null) return null;

  // Taken once, here, so the table diff and every companion planner below
  // see the same fields (`withKeptScopeFieldsOf`).
  // Reassigned once below, where the moves made in code join the ones the caller gave.
  let args = withKeptScopeFieldsOf(scoped, previous?.data.snapshot);

  // 2. Build desired snapshot from config. Localized collections omit their
  //    translatable columns here (they live in the companion `_locales` table).
  //    The app stream's extension tables are folded into BOTH sides, since a
  //    table the app contributes to is compared over its owner's current
  //    declaration rather than over the copy the last snapshot froze.
  // What each plugin added to entity and core tables, as the history records it (`plugin-owners.ts`).
  const ownersInput: PluginOwnersInput = {
    previousOwners: previous?.data.owners,
    previousContributions: previous?.data.contributions,
    tables: args.appStream,
  };
  // And what a plugin no longer configured added there is kept as recorded, on both the desired
  // side and the snapshot written, so no migration drops it and no check reads it as a change.
  const unscoped = withDepartedPluginParts(
    appStreamSnapshots({
      previous: previous?.data.snapshot ?? EMPTY_SNAPSHOT,
      previousContributions: previous?.data.contributions ?? {},
      desired: withTablesAsTheyStand(
        // Read beside the tables the last migration left: a field group's discriminator is the column
        // its table was recorded with, which its name alone cannot say.
        buildDesiredSnapshotFromConfig(
          // A container keeping one structure has its main column nullable however it is declared
          // (`buildDesiredTableFromFields`), so one leaving whole translation is added to rows that
          // get their structure from the data step after the migrations, in every run.
          args.collections,
          args.singles,
          args.components,
          args.dialect,
          previous?.data.snapshot,
          // Held-back fields were kept above, and released where asked (`withKeptScopeFieldsOf`).
          { keepHeldBack: false }
        ),
        // Each departed plugin's entity as recorded, then the caller's tables as they stand.
        recordedTablesOf(args)
      ),
      tables: args.appStream ?? NO_APP_STREAM_TABLES,
    }),
    ownersInput
  );
  // Scoped, every table outside the scope stays as the latest snapshot has it.
  const stream = streamInScope(args.scope, unscoped, previous?.data ?? null);
  // Which plugin added each element of the tables the snapshot this run writes holds; scoped, the
  // tables outside the scope keep the latest file's record, as they keep its copy of each table.
  const pluginOwners = scopedOwners(
    args.scope,
    previous?.data.owners,
    pluginOwnersOf(stream.written, ownersInput)
  );
  const existingKeys =
    args.dialect === "sqlite" ? args.foreignKeysOfExistingTables : undefined;
  const previousSnapshot = withKeysOfExistingTables(
    stream.previous,
    existingKeys,
    "before"
  );
  const desiredSnapshot = withKeysOfExistingTables(
    withKeysOfNewTables(
      stream.desired,
      previousSnapshot,
      args.foreignKeysOfNewTables
    ),
    existingKeys,
    "after"
  );

  // 2a. Plan companion `_locales` migrations for localized collections, singles, AND
  //     components (i18n Option B: companions are migration-owned, emitted as
  //     snapshot-less .sql). All three derive their companion the same way — from the
  //     entity's table name — so a single planner call over the merged list covers them.
  // Tagged rather than concatenated: the kind is half of the transition marker's key, so an entry
  // that lost track of which list it came from could not name the record it belongs to.
  // What the companion files left: each companion's columns, and which companions exist; and
  // whether the previous snapshot says which tables were translated without them.
  const {
    records: companionHistory,
    snapshotSays,
    signOfTranslation,
  } = await readTranslationRecords(args, previous?.data ?? null);
  // Nothing to record, whatever else the config holds: the snapshot already says which tables
  // are translated. Decided before any planner, whose refusals and warnings are about a change
  // this run does not make. A never-translated project's older snapshot doesn't say so itself,
  // and turning translation on there is refused until it does, so it records.
  if (args.recordSnapshot === true && snapshotSays) return null;
  const entities = [
    ...args.collections.map(e => tagged(e, "collection")),
    ...args.singles.map(e => tagged(e, "single")),
    ...args.components.map(e => tagged(e, "fieldGroup")),
  ];
  if (args.reportOnly !== true) {
    refuseUnrecordedTranslations(args, { snapshotSays, signOfTranslation });
  }
  // What the snapshot this run writes says of each translated table's companion: read from the
  // database for `--record-snapshot`, carried forward otherwise (`writtenTranslations`).
  const written = await writtenTranslations(args, {
    written: stream.written,
    entities,
    previousSnapshot,
    history: companionHistory,
  });
  // Fields moved into or out of a group in code. The diff reads each as a delete and an add; an
  // accepted one is carried as the Schema Builder carries a move, its values copied to the new
  // place first, and from here on is a move as one the caller gave would be. Asked before the
  // translations table's renames, so a column a move adds or drops is never offered as one.
  const codeMoves = await movesMadeInCode(args, {
    entities,
    previous: previous?.data.entities,
    previousSnapshot,
  });
  args = withCodeMoves(args, codeMoves);
  const moved = movedColumnsByTable(args);
  // A translated field renamed: its column in the translations table is
  // renamed where the rename is accepted, as a main-table column is.
  const companionRenames = await companionRenameDecisions(
    entities,
    previousSnapshot,
    previous?.data.entities,
    args,
    companionHistory,
    moved
  );
  const companionPlans = planCompanionMigrations(
    entities,
    previousSnapshot,
    args.dialect,
    args.defaultLocale ?? "en",
    companionHistory,
    companionRenames,
    args.languageOrder,
    desiredSnapshot,
    moved
  );

  // 3. Diff. A snapshot written before collations were recorded is read as
  // holding the table's default, so a column that must now compare exactly
  // (MySQL's slug) is moved by the first ordinary file after the upgrade. A
  // record-only run changes nothing, so it reads the snapshot as it is.
  let operations = diffSnapshots(
    args.recordSnapshot === true
      ? previousSnapshot
      : withUnrecordedCollations(previousSnapshot, desiredSnapshot),
    desiredSnapshot
  );
  // The drops a companion file makes are stripped below; the refusal of an undeclared language
  // names them as the moves they are, so it reads the diff as it stands here.
  const diffed = operations;

  // 3a. On an ENABLE transition the diff wants to DROP the localized columns
  //     from the main table — but the companion migration already relocates them
  //     (create + seed + drop). Strip those drops so we don't drop twice.
  operations = stripRelocatedDrops(operations, companionPlans);
  if (args.reportOnly !== true) {
    refuseTurnOffBesideOtherChanges(operations, companionPlans);
  }

  // 3b. Fields that stop being translated while their entity stays translated. The diff above gives
  //     the main table their columns; these files move the values around that migration.
  const fieldLeavesPlans = planFieldsLeavingTranslation(
    entities,
    previousSnapshot,
    args.dialect,
    args.defaultLocale ?? "en",
    companionHistory,
    args.onWarning ?? (() => {}),
    desiredSnapshot,
    args.joiningJudgement,
    args.languageOrder
  );

  // 3c. Shared fields that become translated while their entity stays translated. The diff above
  //     drops their main columns; these files move the values to the companion before it does.
  const fieldJoinsPlans = planFieldsJoiningTranslation(
    entities,
    previousSnapshot,
    args.dialect,
    args.defaultLocale ?? "en",
    companionHistory,
    args.joiningJudgement
  );

  // A file that moves existing values between a main table and its companion records the language
  // they are in. Under `experimental.perLanguageStorage` a site may declare no languages and keep
  // them in Settings instead, which a migration file cannot depend on, since the database the
  // developer reaches is not the one the file runs against. So such a file is refused until the
  // config names its default.
  if (args.reportOnly !== true) {
    refuseUndeclaredSeedLanguage(
      args.defaultLocale,
      {
        seeds: companionPlans.some(entry => entry.plan.kind === "enable"),
        moves: fieldLeavesPlans.length + fieldJoinsPlans.length > 0,
      },
      () => perLanguageMovesIn(diffed, args, args.dialect)
    );
  }

  // 3d. Translated fields that become or stop being unique within each language. Their companion
  //     indexes are dropped before the main file and created after every other file.
  const uniquePlans = planTranslatedUniqueMigrations(
    entities,
    previousSnapshot,
    args.dialect,
    args.defaultLocale ?? "en"
  );

  // 3d'. Fields translated before the change and after it whose translations column takes another
  //      type on this database: that column takes it in a file of its own, ahead of the main file,
  //      so `nextly migrate` judges each language's value before either runs.
  const retypesPlans = planTranslatedTypeChanges(
    entities,
    previousSnapshot,
    previous?.data.entities,
    args.dialect,
    args.defaultLocale
  );

  // Whether any companion file is written beside the main one.
  const hasCompanions = [
    companionPlans,
    fieldLeavesPlans,
    fieldJoinsPlans,
    uniquePlans,
    retypesPlans,
  ].some(plans => plans.length > 0);

  // 3e. Settings: what the declarations say beyond their columns. A change to
  //     one alone changes no table, so without this the run returned "no
  //     changes" and the setting never reached a deployed database. Compared
  //     with the previous snapshot's record; a previous snapshot that predates
  //     the record says nothing about settings, so each entity is named as
  //     recorded for the first time (`settingsChanges`).
  const { settingsRecord, changedSettings } = settingsInScope(
    args,
    previous?.data ?? null
  );
  const hasSettingsChanges = changedSettings.length > 0;
  // 3f. Permissions: every one the configuration declares, by owner. A plugin release that only
  //     adds or removes one changes no table and no setting, so it is a change of its own too.
  const { record: permissionRecord, changes: changedPermissions } =
    permissionsForRun({
      given: args.permissions,
      latest: previous === null ? null : previous.data.permissions,
      ...permissionScopeOf(args),
    });
  // What a run writes a file for even when no table changes. A move of values is a change of its
  // own though no table's shape changes with it: a field's values moved between two groups,
  // whose columns both stand.
  const changesBeyondTables =
    hasSettingsChanges || changedPermissions.length > 0 || movesValues(args);
  return {
    args,
    metaDir,
    now,
    diffed,
    previous,
    stream,
    previousSnapshot,
    desiredSnapshot,
    entities,
    written,
    companionPlans,
    companionRenames,
    codeMoves,
    operations,
    fieldLeavesPlans,
    fieldJoinsPlans,
    uniquePlans,
    retypesPlans,
    hasCompanions,
    settingsRecord,
    changedSettings,
    permissionRecord,
    changedPermissions,
    changesBeyondTables,
    movesValues: movesValues(args),
    fieldGroupNaming,
    pluginOwners,
  };
}

/** What `planRun` plans for a run that writes something. */
export type PlannedRun = NonNullable<Awaited<ReturnType<typeof planRun>>>;

/**
 * Run the migrate:create orchestration. Returns null if no operations
 * remain (config matches latest snapshot; the CLI exits 0 for that).
 */
export async function generateMigration(
  requested: GenerateArgs
): Promise<GenerateResult | null> {
  // Before anything is planned: a writer another has overtaken stops here.
  await refuseStaleStart(requested);
  const planned = await planRun(requested);
  if (planned === null) return null;
  let { operations } = planned;
  const {
    args,
    metaDir,
    now,
    previous,
    stream,
    previousSnapshot,
    desiredSnapshot,
    entities,
    written,
    companionPlans,
    companionRenames,
    codeMoves,
    fieldLeavesPlans,
    fieldJoinsPlans,
    uniquePlans,
    retypesPlans,
    hasCompanions,
    settingsRecord,
    changedSettings,
    permissionRecord,
    changedPermissions,
    changesBeyondTables,
    fieldGroupNaming,
    pluginOwners,
  } = planned;

  // Not the per-language unique indexes: a snapshot from before the record has none of them, so
  // each reads as new, and recording them is the record's own work. Counted, they would leave a
  // project with a translated unique field no way to record.
  const pendingTables = [
    ...operations.map(operationTableName),
    ...[
      ...companionPlans,
      ...fieldLeavesPlans.map(({ plan }) => plan.shared),
      ...fieldJoinsPlans.map(({ plan }) => plan),
      ...retypesPlans.map(({ plan }) => plan),
    ].map(({ spec }) => spec.mainTable),
  ];
  const record: Omit<MigrationPair, "sqlContent"> = {
    startedFrom: startOf(previous),
    // Without the collations the starting snapshot never recorded, so the
    // next ordinary file still moves those columns.
    written: withoutUnrecordedCollations(written, previousSnapshot),
    contributions: stream.contributions,
    owners: pluginOwners,
    entities: settingsRecord,
    permissions: permissionRecord,
    metaDir,
    now,
    fieldGroupNaming,
  };
  const recorded = await recordedUnlessChanged(args, {
    pendingTables,
    hasSettingsChanges: changesBeyondTables,
    record,
    previous,
  });
  if (recorded !== undefined) return recorded;
  // Nothing to write: the same answer every report of the changes not yet in a migration reads.
  const pending = pendingChangesOf(planned);
  if (nothingToWrite(pending)) return null;
  // Settings an earlier snapshot never recorded are recorded now, as `migrate:check` says.
  if (recordsForTheFirstTime(pending)) {
    args.onWarning?.(SETTINGS_NOT_RECORDED_NOTICE);
  }

  // 4-6. Rename detection + prompt + apply — only meaningful when the main table
  //      itself changed. A localization-only run has no main-table ops to rename.
  let decisions: RenameDecision[] = [];
  if (operations.length > 0) {
    const detector = new RegexRenameDetector();
    // A joining field's main column goes to the companion, not to another main column, so its
    // drop is no rename source.
    // A moved column's values travel with its move, so it is no rename source or target either.
    const candidates = detector.detect(
      operationsToJudge(
        withoutMovedColumns(operations, codeMoves),
        fieldJoinsPlans.flatMap(({ plan }) =>
          plan.spec.columns.map(column => ({
            tableName: plan.spec.mainTable,
            columnName: column.name,
          }))
        )
      ),
      args.dialect
    );
    decisions = await renameDecisions(candidates, args);
    operations = applyRenameDecisions(
      operations,
      decisions,
      args.dialect,
      previousSnapshot
    );
    // A relation renamed and switched between storage shapes at once is refused, as the apply
    // refuses it: the rename carries its values to the new name in the shape they had.
    refuseSwitchesWithRename({
      operations,
      previous: previousSnapshot,
      next: desiredSnapshot,
    });
  }
  // 4-6, field groups. A renamed field-group field changes no column, so the diff above holds
  //      nothing for it; each pair that may hold the same rows is asked about as a column rename
  //      is, and an accepted one re-keys its stored rows to the new name (`planFieldGroupRenames`).
  //      Every field group's table is looked up in the whole configuration, a scoped run's too.
  const groupRenames = await planFieldGroupRenames({
    entities,
    previous: previous?.data.entities,
    groupTables: new Map(requested.components.map(c => [c.slug, c.tableName])),
    dialect: args.dialect,
    decide: candidates => renameDecisions(candidates, args),
  });
  // A MySQL column widened into TEXT under a whole-column index cannot be altered while the index
  // stands, so the index is lifted around the change and made again by prefix; a unique index, or
  // one the snapshot cannot rule out, is refused before any file is written
  // (`withIndexesLiftedForTextWidenings`).
  operations = withIndexesLiftedForTextWidenings({
    operations,
    previous: previousSnapshot,
    dialect: args.dialect,
  });
  if (operations.length === 0 && !hasCompanions && !changesBeyondTables) {
    return null;
  }

  // 6a. A Required or Unique field leaving translation gets its main column without the setting:
  //     created with it, every row would hold NULL or one placeholder before the `shared` file
  //     copies the default language's values in. That file applies the settings after the copy.
  const heldSettings = fieldLeavesPlans.map(({ held }) => held);
  operations = withSettingsHeldBack(operations, heldSettings);
  // A column a move fills from its group is added nullable; it is made required after the fill.
  operations = restoredNullable(operations, args.refilledColumns);

  // 7. Generate UP SQL per op, a foreign-key cycle's keys split out of the
  // table operations that cannot carry them (see `withCyclicForeignKeysSplit`),
  // and — on MySQL — every existing key a type change covers lifted around it,
  // as dev push lifts them. The DOWN below inverts these ops, so it lifts the
  // same keys around the reverse change.
  operations = withCyclicForeignKeysSplit(
    withForeignKeysLiftedForTypeChanges(
      operations,
      previousSnapshot.tables,
      args.dialect
    ),
    args.dialect,
    previousSnapshot.tables
  );
  // Rendered as a list, not one statement per operation: on SQLite a check
  // or foreign-key change is a rebuild of its table to the schema the list
  // leads to — the desired side for the UP, the previous side for the DOWN.
  // A column whose rows the person settled (`resolutions`) is created, or
  // kept, nullable; the fill or delete runs; then it is made NOT NULL.
  const settled = settledColumns(
    operations,
    args.resolutions ?? [],
    desiredSnapshot.tables
  );
  // 7'. A field that stops being unique on an older table that also holds its column unique under
  //     a name Nextly did not make: that index is dropped too, by name and only where it stands, so
  //     every database the file runs on ends with the column no longer unique. Named to the run,
  //     since it may be one the user made. Dropped after the operations, Nextly's own drop and a
  //     rename among them, and before any rows are filled: a fill writes one value into every row
  //     it settles, which an index still holding the column unique refuses. Nothing goes back on the
  //     way down: Nextly's own index makes the column unique again.
  const leftoverUnique = await leftoverUniqueStatements({
    operations,
    desired: desiredSnapshot.tables,
    dialect: args.dialect,
    read: args.liveUniqueIndexes,
    onWarning: args.onWarning,
  });
  // A column a move fills from its group is filled by the statements appended after these, so a
  // table either list rebuilds holds it nullable until then, as its own add does.
  const refilled = columnKeysOf(args.refilledColumns);
  // A table rebuilt here keeps the columns a later ENABLE file of this run moves, so their values
  // are still there when it copies them (`withRelocatedColumnsKept`).
  const rebuiltTo = withRelocatedColumnsKept(
    desiredSnapshot.tables,
    companionPlans,
    previousSnapshot
  );
  const sqlStatements = [
    ...generateStatements(
      settled.operations,
      args.dialect,
      // A table rebuilt here is rebuilt to the shape this file leaves it in: the settings held back.
      tablesWithSettingsHeldBack(
        withColumnsNullable(
          rebuiltTo,
          new Set([...settled.columns, ...refilled])
        ),
        heldSettings
      )
    ),
    ...leftoverUnique.statements,
    // Each answer's statements, but an answer for a field kept per language whose translations
    // table a companion file of this run changes: that file runs after this one, so it carries them.
    ...(args.resolutions ?? [])
      .filter(r => companionFileSettling(r, companionPlans) === undefined)
      .flatMap(r => resolutionStatements(r, args.dialect)),
    ...generateStatements(
      settled.tighten,
      args.dialect,
      tablesWithSettingsHeldBack(
        withColumnsNullable(rebuiltTo, refilled),
        heldSettings
      )
    ),
  ];

  // 7a. Generate DOWN SQL by inverting the RESOLVED ops (renames preserved).
  // Inverting the resolved ops — not re-diffing — keeps a forward rename as a
  // reverse rename rather than a data-losing drop+add. Object-removing ops
  // recover their original spec from previousSnapshot.
  const refilledDown = refilledOnTheWayDown(fieldJoinsPlans, args.valueMoves);
  const inverseOps = withCyclicForeignKeysSplit(
    restoredNullable(
      buildInverseOperations(operations, previousSnapshot),
      refilledDown
    ),
    args.dialect,
    desiredSnapshot.tables
  );
  // A table the DOWN rebuilds holds each column it refills nullable until its values are back, as
  // the column's own add does; each is made required again once they are in.
  const downSqlStatements = generateStatements(
    inverseOps,
    args.dialect,
    withColumnsNullable(previousSnapshot.tables, columnKeysOf(refilledDown))
  );
  // 7a'. A translated table this file drops takes its translations table with it, dropped first
  //      so nothing references the main table when it goes; the DOWN makes it again, empty, once
  //      the main table is back (`droppedTranslations`). The snapshot records no translations
  //      table, so the diff above never drops one.
  const translations = droppedTranslations({
    operations,
    previous: previousSnapshot,
    previousEntities: previous?.data.entities,
    dialect: args.dialect,
    defaultLocale: args.defaultLocale ?? "en",
  });
  sqlStatements.splice(
    0,
    sqlStatements.length,
    ...translationsDropsPlaced(sqlStatements, translations.up, args.dialect)
  );
  downSqlStatements.push(...translations.down);
  // 7a''. A removed entity's own many-to-many tables go before the tables they link, and come back,
  //       empty, with the DOWN (`droppedJunctions`): no snapshot records one either.
  const junctions = droppedJunctions({
    operations,
    previous: previousSnapshot,
    previousEntities: previous?.data.entities,
    // Every entity declared, not only a scoped run's: a link table another one names stays.
    remaining: {
      collections: requested.collections,
      singles: requested.singles,
    },
    droppedAlready: tablesDroppedByCaller(args),
    dialect: args.dialect,
  });
  sqlStatements.splice(
    0,
    sqlStatements.length,
    ...junctionDropsPlaced(sqlStatements, junctions.up, args.dialect)
  );
  downSqlStatements.push(...junctions.down);
  // A renamed field group's rows move once its tables are as the file leaves them, and move back
  // before the DOWN takes those tables back.
  sqlStatements.push(...groupRenames.up);
  downSqlStatements.unshift(...groupRenames.down);

  // 7b. Append UI metadata-row upserts for any UI-built table this migration
  //     touches (§4.12.7), and for any whose entity's settings changed: the row
  //     is where a Builder entity's settings live, so it travels with them.
  const touched = new Set([
    ...operations.map(operationTableName),
    // A table whose values the appended statements move, though no operation may name it: a
    // field's values moved between two of its groups.
    ...valuesMovedIn(args),
    // A renamed field group's parent changes with it, though no statement names that table.
    ...groupRenames.parentTables,
  ]);
  const rows = registryRowsFor(
    touched,
    tablesOfSettingsChanges(changedSettings, args),
    args,
    args.dialect
  );
  const added = args.appendedStatements;
  // Where the file's own statements start, once the caller's first statements and the companion
  // guards below lead it: an index that goes with a column is dropped there, after every check that
  // can stop the file and before the column's drop.
  let ownStatementsAt = 0;
  if (added !== undefined) {
    ownStatementsAt += added.up.first.length;
    sqlStatements.unshift(...added.up.first);
    sqlStatements.push(...added.up.last);
    downSqlStatements.unshift(...added.down.first);
    downSqlStatements.push(...added.down.last);
  }
  // A column whose field moved into a group comes back nullable on the way down, its values
  // copied back from the group last: it is made required again once they are in.
  downSqlStatements.push(
    ...requiredOnceRefilled(args.valueMoves, args.dialect, previousSnapshot)
  );
  // Each column a move out of a group added is made required once the group's values are in.
  sqlStatements.push(
    ...requiredOnceRefilled(args.refilledColumns, args.dialect, desiredSnapshot)
  );
  // The registry rows come once every value is where the new definition reads it: on MySQL,
  // where each statement stands as it runs, a run stopped before them keeps the definition that
  // still reads the values where they are.
  sqlStatements.push(...rows.up);
  downSqlStatements.push(...rows.down);

  // 7c. A translated relation whose shape changed keeps its values on the entity's companion,
  //     which the diff above does not reach: its guards lead the file, before any DDL, and its
  //     conversions follow (`migrationCompanionSwitches`).
  const companionSwitches = migrationCompanionSwitches({
    entities,
    previous: previous === null ? null : previous.data.entities,
    dialect: args.dialect,
  });
  ownStatementsAt += companionSwitches.up.guards.length;
  sqlStatements.unshift(...companionSwitches.up.guards);
  sqlStatements.push(...companionSwitches.up.rest);
  downSqlStatements.unshift(...companionSwitches.down.guards);
  downSqlStatements.push(...companionSwitches.down.rest);

  /*
   * 8. Compose file content + write both files.
   *
   * 🔴 The entity headers name what this migration CHANGES, not everything the
   * config describes. The header is the only per-file record of which entities
   * a migration carries, and `migrate` reads it to decide whether a registry
   * row is still waiting on something — a header listing the whole manifest
   * makes every migration look like it touches every entity, which answers that
   * question the same way for all of them and so answers it for none.
   *
   * Matched on the EXACT table name. A prefix match looks like it would also
   * catch companion tables, and catches unrelated entities instead: a
   * collection whose table is `dc_posts_archive` shares the `dc_posts_` prefix
   * with `dc_posts`, so editing the archive would name `posts` as well and hold
   * a dashboard it has nothing to do with. Over-naming fails in the expensive
   * direction here — a withheld row is an empty dashboard with nothing on
   * screen to explain it.
   *
   * A localization transition is not covered by THIS header and does not need
   * to be: those are emitted as their own companion `.sql` files, which carry
   * their own header naming the entity by kind.
   *
   * 🔴 An entity REMOVED from the config cannot be named, because the filter
   * runs over the config as it is now and the entity is no longer in it — so a
   * migration that drops its table declares scope and omits the entity whose
   * table it drops. Naming it needs the previous entity manifest, which no
   * caller passes; the previous SNAPSHOT holds tables, not slugs, so the
   * mapping is not recoverable here. The consequence is under-naming, which
   * leaves such a row promoted as it was before rather than withheld — the
   * cheap direction, and the reason this is recorded rather than guessed at.
   */
  const namesTouched = (entity: MinimalConfigEntity): boolean =>
    touched.has(entity.tableName);

  const collectionSlugs = args.collections
    .filter(namesTouched)
    .map(c => c.slug)
    .sort();
  const singleSlugs = args.singles
    .filter(namesTouched)
    .map(c => c.slug)
    .sort();
  const componentSlugs = args.components
    .filter(namesTouched)
    .map(c => c.slug)
    .sort();
  // 9. Emit the snapshot-less companion `.sql` files around the main migration, ordered by kind:
  //    - ENABLE / create-only: the companion's FK references the main table, so it must run
  //      strictly AFTER the main file — give each a timestamp a few ms later.
  //    - DISABLE: the companion migration RE-ADDS the formerly-localized columns to the main
  //      table, so any main-migration DDL that references a restored column (e.g. an index on a
  //      now-shared field) must run AFTER it — give each a timestamp a few ms BEFORE the main
  //      file so `nextly migrate` restores the column before the main migration indexes it.
  const disablePlans = companionPlans.filter(p => p.plan.kind === "disable");
  const forwardPlans = companionPlans.filter(p => p.plan.kind !== "disable");
  // `plan.spec` rather than the entry's: an ENABLE narrows `columnsOnMain` to what the previous
  // main table really held, and the header has to describe the statements that were emitted.
  //    - A field leaving translation: its ARCHIVE file runs before the main file, so an archive that
  //      refuses the values stops the run before the main table changes; its SHARED file runs after
  //      it, once the main table has the column to copy into.
  //    - A translated field's per-language unique index that goes: first of all, before any
  //      file drops or renames a column it keys on.
  // A field unique before and after leaving translation has its per-language index dropped by a
  // file that runs before the move's archive file, so that file carries the move's settings too and
  // is checked before its drop.
  const leavingSettingsByTable = new Map(
    fieldLeavesPlans.map(({ plan, entity, settings }) => [
      `${entity}|${plan.archive.spec.mainTable}`,
      settings,
    ])
  );
  const beforeMain = [
    ...uniquePlans.flatMap(({ spec, plan, entity }) =>
      plan.drops === null
        ? []
        : [
            {
              spec: withLeavingSettings(
                spec,
                leavingSettingsByTable.get(`${entity}|${spec.mainTable}`)
              ),
              kind: "unique" as const,
              entity,
              ...plan.drops,
            },
          ]
    ),
    ...disablePlans.map(({ plan, entity }) => ({
      spec: plan.spec,
      kind: "disable" as const,
      entity,
      upSql: plan.upSql,
      downSql: plan.downSql,
    })),
    ...fieldLeavesPlans.map(({ plan, entity, settings }) => ({
      // Its header names the settings the move applies, for `nextly migrate`'s pre-check.
      spec: withLeavingSettings(plan.archive.spec, settings),
      kind: "archive" as const,
      entity,
      upSql: plan.archive.upSql,
      downSql: plan.archive.downSql,
    })),
    //    - A field becoming translated: its JOINS file runs before the main file, which drops the
    //      field's main column, so the value is on the companion first.
    ...fieldJoinsPlans.map(({ plan, entity }) => ({
      spec: plan.spec,
      kind: "joins" as const,
      entity,
      upSql: plan.upSql,
      downSql: plan.downSql,
    })),
    //    - A translated field taking another type: its RETYPES file runs before the main file, so
    //      the change is judged in every language before either runs, after a dropped per-language
    //      index's file, which the column it retypes no longer carries.
    ...retypesPlans.map(({ plan, entity }) => ({
      spec: plan.spec,
      kind: "retypes" as const,
      entity,
      upSql: plan.upSql,
      downSql: plan.downSql,
    })),
  ];
  // Every companion file in the order it is written, so a dry run reports the files a real run
  // writes from the same list.
  const companionFiles: Array<{
    spec: CompanionMigrationSpec;
    opts: WriteCompanionMigrationOpts;
  }> = [];
  beforeMain.forEach(({ spec, ...file }, i) => {
    companionFiles.push({
      spec,
      opts: {
        ...file,
        now: new Date(now.getTime() - (beforeMain.length - i)),
      },
    });
  });
  forwardPlans.forEach(({ plan, entity }, i) => {
    // The answers it settles (`companionFileSettling`).
    const settled = (args.resolutions ?? []).filter(
      r => companionFileSettling(r, companionPlans) === plan
    );
    companionFiles.push({
      spec: plan.spec,
      opts: {
        // `none` plans are filtered out by the planner, so the kind is always writable here.
        kind: plan.kind === "none" ? "create-only" : plan.kind,
        entity,
        // After its own statements, its answers: their column is there by then, added by this file
        // where the field is new.
        upSql: settled
          .flatMap(r => resolutionStatements(r, args.dialect))
          .reduce(joinSql, plan.upSql),
        downSql: plan.downSql,
        ...answeringIn(settled),
        now: new Date(now.getTime() + i + 1),
      },
    });
  });
  fieldLeavesPlans.forEach(({ plan, entity, settings }, i) => {
    // Recorded again here, so a run that stopped between the two files is checked before this one.
    companionFiles.push({
      spec: withLeavingSettings(plan.shared.spec, settings),
      opts: {
        kind: "shared",
        entity,
        upSql: plan.shared.upSql,
        downSql: plan.shared.downSql,
        now: new Date(now.getTime() + forwardPlans.length + i + 1),
      },
    });
  });
  //    - A translated field's per-language unique index that is new: last, once every column it
  //      keys on exists.
  const createsAfter = forwardPlans.length + fieldLeavesPlans.length;
  uniquePlans
    .flatMap(({ spec, plan, entity }) =>
      plan.creates === null
        ? []
        : [
            {
              // Its header names the fields it indexes, for `nextly migrate`'s pre-check.
              spec: { ...spec, unique: plan.creates.unique },
              entity,
              upSql: plan.creates.upSql,
              downSql: plan.creates.downSql,
            },
          ]
    )
    .forEach(({ spec, ...file }, i) => {
      companionFiles.push({
        spec,
        opts: {
          ...file,
          kind: "unique",
          now: new Date(now.getTime() + createsAfter + i + 1),
        },
      });
    });
  // 8a. What the files delete, judged as `nextly migrate` will judge them (`judgedDeletions`):
  //     every file this run writes, in the order they run, before any is written. A refusal
  //     throws and nothing is written; the main file's header names its own.
  const judged = judgedDeletions({
    files: [
      ...companionFiles
        .slice(0, beforeMain.length)
        .map(({ opts }) => fileStatements(opts.upSql, args.dialect)),
      mainFileStatements(sqlStatements, args.dialect),
      ...companionFiles
        .slice(beforeMain.length)
        .map(({ opts }) => fileStatements(opts.upSql, args.dialect)),
    ],
    main: beforeMain.length,
    dialect: args.dialect,
    previous: previousSnapshot,
    plan: {
      operations,
      declinedRenames: decisions
        .filter(decision => !decision.accepted)
        .map(decision => decision.candidate),
      resolutions: args.resolutions,
      removedEntities: removedEntitiesOf(
        args,
        previous === null ? undefined : previous.data.entities,
        new Set(previous?.data.snapshot.tables.map(table => table.name))
      ),
      entities: coveredEntitiesOf(
        args,
        previous === null ? undefined : previous.data.entities,
        previous === null
          ? undefined
          : new Set(previous.data.snapshot.tables.map(table => table.name))
      ),
      translationMoves: [
        ...(args.valueMoves ?? []),
        ...companionPlans.flatMap(({ plan: { kind, spec } }) =>
          kind === "enable"
            ? spec.columns.map(column => ({
                table: spec.mainTable,
                column: column.name,
                reason: `translation turned on for ${spec.collection}; its values move to ${spec.companionTable} first`,
              }))
            : kind === "disable"
              ? [
                  {
                    table: spec.companionTable,
                    reason: `translation turned off for ${spec.collection}; the default language's values move back and the others are kept in the archive`,
                  },
                ]
              : []
        ),
        ...fieldLeavesPlans.flatMap(({ plan: { archive } }) =>
          archive.spec.columns.map(column => ({
            table: archive.spec.companionTable,
            column: column.name,
            reason: `${column.name} stops being translated in ${archive.spec.collection}; its other languages are kept in the archive`,
          }))
        ),
        ...fieldJoinsPlans.flatMap(({ plan: { spec } }) =>
          spec.columns.map(column => ({
            table: spec.mainTable,
            column: column.name,
            reason: `${column.name} becomes translated in ${spec.collection}; its values move to ${spec.companionTable} first`,
          }))
        ),
      ],
    },
  });
  // 8b. No file may delete what a later file of the run reads: each translation file's move reads
  //     its values where they stand, so an earlier file dropping them would lose them.
  refuseDeletionsBeforeReads(
    judged.perFile,
    companionFiles.flatMap(({ spec, opts }, index) =>
      readsOfCompanionFile(
        spec,
        opts.kind,
        index < beforeMain.length ? index : index + 1
      )
    )
  );
  // On SQLite, each removed plugin's index that goes with a column and that the history does not
  // record is dropped before the file's own statements, and the snapshot records where it stood.
  let goingIndexDrops: GoingIndexDrop[] = [];
  if (judged.all.length > 0) {
    const going = await args.judgeDeletions?.(judged.all);
    const drops = goingIndexStatements({
      going: going ?? [],
      previous: previousSnapshot,
      dialect: args.dialect,
    });
    sqlStatements.splice(ownStatementsAt, 0, ...drops.up);
    goingIndexDrops = drops.drops;
  }

  const sqlContent = formatMigrationFile({
    name: args.name,
    dialect: args.dialect,
    sqlStatements,
    downSqlStatements,
    collections: collectionSlugs,
    singles: singleSlugs,
    components: componentSlugs,
    hasUserExt: false, // F11 PR 3 doesn't model user_ext in migrate:create yet (out of scope).
    settingsChanges: changedSettings.map(describeSettingsChange),
    permissionChanges: changedPermissions.map(describePermissionChange),
    ...answeringIn(
      (args.resolutions ?? []).filter(
        r => companionFileSettling(r, companionPlans) === undefined
      )
    ),
    deletions: judged.main,
    leftoverUniqueDrops: leftoverUnique.dropped,
    // A junction table the caller adds is a table this file changes.
    changesNoTable:
      operations.length === 0 &&
      groupRenames.up.length === 0 &&
      (added?.up.first.length ?? 0) + (added?.up.last.length ?? 0) === 0,
    // A disable puts its table's columns back itself, before this file.
    tableChangesInCompanionFiles: disablePlans.length > 0,
    now,
  });

  const { sqlPath, snapshotPath } = await writeMigrationPair(args, {
    startedFrom: startOf(previous),
    companions: companionFiles.map(
      ({ spec, opts }) =>
        () =>
          prepareCompanionMigrationFile(args.migrationsDir, spec, opts)
    ),
    metaDir,
    now,
    sqlContent,
    written,
    contributions: stream.contributions,
    owners: pluginOwners,
    entities: settingsRecord,
    permissions: permissionRecord,
    fieldGroupNaming,
    goingIndexDrops,
    leftoverUniqueDrops: leftoverDropsToRecord(
      leftoverUnique.dropped,
      previousSnapshot,
      written,
      args.dialect
    ),
  });

  const writtenCompanions = companionFiles.map(({ spec, opts }) => ({
    kind: opts.kind,
    entity: opts.entity,
    slug: spec.collection,
    path: companionMigrationPath(args.migrationsDir, spec, opts),
  }));
  const besideFiles = writtenCompanions.map((file, i) => ({
    path: file.path,
    captures: besideFileCaptures({
      ...file,
      table: companionFiles[i].spec.mainTable,
      // The main file sits after the ones that run before it.
      deletions: judged.perFile[i < beforeMain.length ? i : i + 1] ?? [],
    }),
  }));
  return {
    sqlPath,
    snapshotPath,
    sqlContent,
    companionFiles: writtenCompanions,
    operationCount: operations.length,
    renamesAccepted: renamesApplied(
      decisions,
      companionRenames,
      groupRenames.accepted
    ),
    settingsChanges: changedSettings,
    permissionChanges: changedPermissions,
    deletions: judged.all,
    // What each file captures, from the changes its statements were written from and, for what it
    // deletes, from the statements themselves.
    written: [
      ...besideFiles.slice(0, beforeMain.length),
      {
        path: sqlPath,
        captures: mainMigrationCaptures({
          operations: [
            ...operations,
            ...leftoverUnique.drops,
            ...companionSwitches.ops,
          ],
          tableOf: operationTableName,
          moves: pendingChangesOf(planned).perLanguageMoves,
          valueMoves: [
            // The accepted moves', the code's and the caller's alike (`withCodeMoves`).
            ...(args.valueMoves ?? []),
            ...groupRenames.valueMoves,
          ],
          deletions: judged.main,
          settings: changedSettings,
          permissions: changedPermissions,
          entities: capturedEntitiesOf(args, previous?.data),
          dialect: args.dialect,
        }),
      },
      { path: snapshotPath, captures: [] },
      ...besideFiles.slice(beforeMain.length),
    ],
  };
}

/**
 * Each entity the run's changes can belong to, with every table it owns, a plugin's among them:
 * the ones the run declares, then the ones only the latest snapshot records, which the migration
 * removes. A table two of them have as their own is the declared one's.
 */
function capturedEntitiesOf(
  args: GenerateArgs,
  previous: SnapshotFile | undefined
): CoveredEntity[] {
  const declared = new Set(
    [...args.collections, ...args.singles, ...args.components].map(
      entity => entity.tableName
    )
  );
  const entities = coveredEntitiesOf(
    args,
    previous?.entities,
    new Set(previous?.snapshot.tables.map(table => table.name)),
    { everySource: true }
  );
  const byTable = new Map<string, CoveredEntity>();
  for (const entity of [
    ...entities.filter(({ table }) => declared.has(table)),
    ...entities.filter(({ table }) => !declared.has(table)),
  ]) {
    if (!byTable.has(entity.table)) byTable.set(entity.table, entity);
  }
  return [...byTable.values()];
}

/**
 * Stops a run that has no business planning, before it plans: one that
 * stalled while another writer took the folder, or whose starting snapshot,
 * read by its caller before it held the folder, is no longer the newest. A
 * Builder save takes its hold here where it has none yet. A dry run, which
 * writes nothing, is not asked; a run with no writer's hold is asked again,
 * under one, as it writes (`writeMigrationPair`).
 */
async function refuseStaleStart(requested: GenerateArgs): Promise<void> {
  if (requested.dryRun === true) return;
  await holdInBuilderChange(requested.migrationsDir);
  await assertWriterHold(requested.migrationsDir);
  // One the generator reads itself, below, is the newest by its reading.
  if (requested.previous === undefined) return;
  await refuseMovedFrom(requested.migrationsDir, startOf(requested.previous));
}

/**
 * The snapshot file a run starts from, as the checks of it read it: its name,
 * undefined where it starts from none, and null where the caller gave a
 * starting point without saying which file it is, which cannot be checked.
 */
function startOf(
  previous: NonNullable<GenerateArgs["previous"]> | null
): string | undefined | null {
  return previous === null ? undefined : (previous.filename ?? null);
}

/**
 * Where a migration's snapshot places it in the project's line, from the
 * snapshot file its run started from (`startOf`): its parent is that
 * migration (none for a run that started from none), and it records a merge
 * of every other branch end in the folder as it is written (`mergedBy`).
 * Nothing is recorded where the run cannot say what it started from.
 */
async function lineFrom(
  migrationsDir: string,
  startedFrom: string | undefined | null
): Promise<{ parent: string | null; merges: string[] } | undefined> {
  if (startedFrom === null) return undefined;
  const parent = startedFrom?.replace(/\.snapshot\.json$/, "") ?? null;
  return { parent, merges: await mergedBy(migrationsDir, parent) };
}

/**
 * Refuses where the newest snapshot in the folder is no longer `startedFrom`,
 * the one this run reads as its starting point: another writer has written a
 * migration since, and this run's would be a second from the snapshot it
 * read. Asked under the hold, when the run begins and again as it writes.
 */
async function refuseMovedFrom(
  migrationsDir: string,
  startedFrom: string | undefined | null
): Promise<void> {
  if (startedFrom === null) return;
  const newest = await newestSnapshotName(resolve(migrationsDir, "meta"));
  if (newest !== startedFrom) throw startMovedError(newest);
}

/**
 * What says how each entity's companion stood before this run (`TranslationRecords`), and whether
 * the previous snapshot says so itself (`snapshotSays`, `recordsTranslatedFields`). A project that
 * shows no sign of translation was never translated through its migrations, so its snapshot has
 * nothing left unsaid either, and an entity it turns translated now is planned as the first. The
 * signs: a localization file, or an entity the previous snapshot's settings record declares
 * translated, as when this edit turns its translation off.
 */
async function readTranslationRecords(
  args: Pick<GenerateArgs, "migrationsDir">,
  previous: SnapshotFile | null
): Promise<{
  records: TranslationRecords;
  snapshotSays: boolean;
  signOfTranslation: boolean;
}> {
  // A table the previous snapshot holds with no list of translated columns leaves the answer to
  // whether its companion is there to the files (`previousTranslation`), so the files' answer is
  // checked against the snapshots for it: a companion dropped with its entity by a delete since
  // is gone, though no companion file says so, and the entity made again under the same table
  // starts with none (`readCompanionHistory`).
  const unlisted = new Set(
    (previous?.snapshot.tables ?? [])
      .filter(table => table.localizedColumns === undefined)
      .map(table => table.name)
  );
  const fileHistory = await readCompanionHistory(args.migrationsDir, {
    recheck: mainTable => unlisted.has(mainTable),
  });
  const snapshotSays = recordsTranslatedFields(previous);
  const signOfTranslation = fileHistory.anyFile || declaredTranslated(previous);
  return {
    records: {
      ...fileHistory,
      snapshotRecords: snapshotSays || !signOfTranslation,
    },
    snapshotSays,
    signOfTranslation,
  };
}

/** Whether `previous`'s settings record declares any entity translated. */
function declaredTranslated(previous: SnapshotFile | null): boolean {
  const record = previous?.entities;
  if (record === undefined) return false;
  return [record.collections, record.singles, record.fieldGroups].some(byKind =>
    Object.values(byKind).some(entity => entity.settings.localized === true)
  );
}

/**
 * Refuses every run but a recording one in a project whose translations no record settles: the
 * latest snapshot predates the record of translated fields (`snapshotSays`), and the project shows
 * a sign of translation (`signOfTranslation`). Planned without the record, any change may move a
 * field between translated and shared on a guess, and lose its values; `--record-snapshot` reads
 * them from the database once, and every run after it plans from the record.
 */
function refuseUnrecordedTranslations(
  args: Pick<GenerateArgs, "recordSnapshot" | "name">,
  project: { snapshotSays: boolean; signOfTranslation: boolean }
): void {
  if (args.recordSnapshot === true || project.snapshotSays) return;
  if (!project.signOfTranslation) return;
  throw new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage:
      "`nextly migrate:create` can't tell which fields are translated, so it wrote nothing. " +
      "The latest snapshot was written before snapshots recorded which fields are translated, and the project has translations: planning a change on a guess could lose their values. " +
      "To record them, put the config back as it was at the last migration and run `nextly migrate:create --record-snapshot` against a database that has applied every migration, " +
      `then make your changes again and run \`nextly migrate:create --name ${slugify(args.name)}\`.`,
    logContext: { reason: "translations-unrecorded" },
  });
}

/**
 * A recording run's result, or `undefined` for any other run and for a recording run that writes
 * a settings change: refused while a table change is pending (`refuseChangesToRecord`), and
 * otherwise the record migration (`recordSnapshot`). A settings change alone is written as the
 * settings-only migration it is, and its snapshot records the translated fields as every snapshot
 * does.
 */
async function recordedUnlessChanged(
  args: GenerateArgs,
  run: {
    pendingTables: readonly string[];
    hasSettingsChanges: boolean;
    record: Omit<MigrationPair, "sqlContent">;
    /** The newest snapshot the run started from. */
    previous: { data: SnapshotFile; template?: true } | null | undefined;
  }
): Promise<GenerateResult | undefined> {
  // `--field-group-names=current`: the move to the current names, and nothing else.
  if (args.fieldGroupTransition === true) {
    const history = historyWithNothingToRename(run.previous);
    const changed = run.pendingTables.length > 0 || run.hasSettingsChanges;
    if (changed && history !== undefined) {
      return transitionFromHistory(args, run.record, history);
    }
    refuseChangesToTransition({
      tables: run.pendingTables,
      beyondTables: run.hasSettingsChanges,
    });
    return transitionSnapshot(args, run.record);
  }
  if (args.recordSnapshot !== true) return undefined;
  refuseChangesToRecord(run.pendingTables);
  if (run.hasSettingsChanges) return undefined;
  return recordSnapshot(args, run.record);
}

/**
 * The snapshot this run writes, with each translated table that holds no translated column saying
 * whether its companion is there (`withEmptyCompanions`). `--record-snapshot` asks the database
 * (`heldInDatabase`), which also refuses translated fields it holds no storage for. Any other run
 * carries forward what was there before it (`previousTranslation`): a companion emptied by its last
 * field leaving stays, so a field joining translation later is moved into it, not made again.
 */
async function writtenTranslations(
  args: Pick<
    GenerateArgs,
    | "recordSnapshot"
    | "liveCompanionColumns"
    | "collections"
    | "singles"
    | "components"
  >,
  run: {
    written: NextlySchemaSnapshot;
    entities: readonly TaggedConfigEntity[];
    previousSnapshot: NextlySchemaSnapshot;
    history: TranslationRecords;
  }
): Promise<NextlySchemaSnapshot> {
  if (args.recordSnapshot === true) return heldInDatabase(args, run.written);
  const there = new Set(
    run.entities
      .filter(
        ({ entity: c, kind }) =>
          previousTranslation(c, kind, run.previousSnapshot, run.history)
            ?.companion === true
      )
      .map(({ entity: c }) => c.tableName)
  );
  return withEmptyCompanions(run.written, table => there.has(table));
}

/**
 * `written` with each translated table that has no translated column recording whether its
 * companion is there: `localizedColumns: []` where `there` says so, no list otherwise. No run wrote
 * an empty list before, so an older snapshot's tables read as they always have.
 */
function withEmptyCompanions(
  written: NextlySchemaSnapshot,
  there: (table: string) => boolean
): NextlySchemaSnapshot {
  return {
    ...written,
    tables: written.tables.map(table => {
      if (table.localized !== true) return table;
      if ((table.localizedColumns ?? []).length > 0) return table;
      const { localizedColumns: _none, ...rest } = table;
      return there(table.name) ? { ...rest, localizedColumns: [] } : rest;
    }),
  };
}

/**
 * `--record-snapshot` records which fields are translated as the database holds them, never as the
 * main table's shape suggests: read from the main table alone, an entity turned translated with only
 * new translated fields looks the same as one whose translations table is there. So each table the
 * snapshot records with translated fields must have its translations table in the database, with a
 * column for each, and one with none records whether its translations table is there
 * (`withEmptyCompanions`). Refused before anything is written otherwise, naming the entities and
 * fields, and refused when no database was read.
 */
async function heldInDatabase(
  args: Pick<
    GenerateArgs,
    "liveCompanionColumns" | "collections" | "singles" | "components"
  >,
  written: NextlySchemaSnapshot
): Promise<NextlySchemaSnapshot> {
  const read = args.liveCompanionColumns;
  const entityOf = new Map<string, string>([
    ...args.collections.map(
      e => [e.tableName, `${KIND_NAMES.collection} "${e.slug}"`] as const
    ),
    ...args.singles.map(
      e => [e.tableName, `${KIND_NAMES.single} "${e.slug}"`] as const
    ),
    ...args.components.map(
      e => [e.tableName, `${KIND_NAMES.fieldGroup} "${e.slug}"`] as const
    ),
  ]);
  const missing: string[] = [];
  const there = new Set<string>();
  for (const table of written.tables.filter(t => t.localized === true)) {
    const live = new Set(read === undefined ? [] : await read(table.name));
    if (live.size > 0) there.add(table.name);
    const absent = (table.localizedColumns ?? []).filter(c => !live.has(c));
    if (absent.length === 0) continue;
    const entity = entityOf.get(table.name) ?? `"${table.name}"`;
    missing.push(
      live.size === 0
        ? `${entity} has no translations table (${table.name}_locales)`
        : `${entity} has no column for ${absent.map(c => `"${c}"`).join(", ")} in ${table.name}_locales`
    );
  }
  if (missing.length === 0) {
    return withEmptyCompanions(written, table => there.has(table));
  }
  throw new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage:
      `--record-snapshot records which fields are translated as the database holds them, and ${missing.join("; ")}. ` +
      "Nothing was written. Run it against a database that has applied every migration, with the config as it was at the last migration.",
    logContext: { reason: "record-snapshot-storage-missing", missing },
  });
}

/**
 * Whether `previous` says which tables were translated: it says so itself
 * (`translatedFieldsRecorded`), or one of its tables is, since a snapshot that records one
 * translated table records them all. With no snapshot there is nothing to predate the record.
 */
function recordsTranslatedFields(previous: SnapshotFile | null): boolean {
  return (
    previous === null ||
    previous.translatedFieldsRecorded === true ||
    previous.snapshot.tables.some(t => t.localized === true)
  );
}

/**
 * `--record-snapshot` records the config as it was at the last migration, so it refuses a config
 * with a table change to migrate, naming the tables: a snapshot that took in a change no migration
 * made would hide it from every later run. A plain run records the fields as well, and refuses a
 * change it can't tell is safe, so it is the way forward for a change that moves no field.
 */
function refuseChangesToRecord(tables: readonly string[]): void {
  if (tables.length === 0) return;
  const named = [...new Set(tables)]
    .sort()
    .map(t => `"${t}"`)
    .join(", ");
  throw new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage:
      `--record-snapshot records the config as it was at the last migration, and the config has changes to ${named} to migrate. Nothing was written. ` +
      "Put the changes aside, run `nextly migrate:create --record-snapshot`, then make them again and run `nextly migrate:create --name <name>`.",
    logContext: { tables: [...new Set(tables)].sort() },
  });
}

/**
 * `--record-snapshot`: a migration that changes nothing, whose snapshot is the config as it is,
 * recording which fields are translated (`translatedFieldsRecorded`). The way past
 * `refuseUnrecordedTranslations`: run with the config as it was at the last migration, so
 * the snapshot records the fields as they were. Only for a snapshot that doesn't say which tables
 * are translated (`recordsTranslatedFields`) and a config with nothing to migrate
 * (`refuseChangesToRecord`).
 */
async function recordSnapshot(
  args: GenerateArgs,
  record: Omit<MigrationPair, "sqlContent">
): Promise<GenerateResult> {
  return writeUnchangedMigration(args, {
    ...record,
    sqlContent: formatSnapshotRecordFile(args.name, args.dialect, record.now),
  });
}

/**
 * Writes a migration that changes nothing in the database, and its snapshot: the record of
 * translated fields, or the move to the current field-group names. It changes nothing, so it
 * deletes nothing.
 */
async function writeUnchangedMigration(
  args: GenerateArgs,
  run: MigrationPair
): Promise<GenerateResult> {
  const { sqlPath, snapshotPath } = await writeMigrationPair(args, run);
  return {
    sqlPath,
    snapshotPath,
    sqlContent: run.sqlContent,
    companionFiles: [],
    operationCount: 0,
    renamesAccepted: 0,
    settingsChanges: [],
    permissionChanges: [],
    deletions: [],
    // It changes nothing, so neither file captures a change.
    written: [
      { path: sqlPath, captures: [] },
      { path: snapshotPath, captures: [] },
    ],
  };
}

/**
 * `--field-group-names=current`: the migration that moves the history to the current field-group
 * names. Its snapshot is the newest one with each field-group table and its type column under the
 * current names, as `nextly migrate:field-groups` leaves the database, and it records `current`;
 * its file holds no statement (`formatFieldGroupTransitionFile`). Written only once the config
 * has nothing else to migrate (`refuseChangesToTransition`), so the record is the history as it
 * stands, renamed.
 */
async function transitionSnapshot(
  args: GenerateArgs,
  record: Omit<MigrationPair, "sqlContent">
): Promise<GenerateResult> {
  const groupTables = currentNamesOf(args.components);
  return writeUnchangedMigration(args, {
    ...record,
    written: snapshotUnderCurrentNames(record.written, groupTables),
    contributions: contributionsUnderCurrentNames(
      record.contributions ?? {},
      groupTables
    ),
    // Keyed by table as the contributions are, so renamed with them.
    owners: contributionsUnderCurrentNames(record.owners ?? {}, groupTables),
    fieldGroupNaming: "current",
    sqlContent: formatFieldGroupTransitionFile(
      args.name,
      args.dialect,
      record.now
    ),
  });
}

/**
 * The newest snapshot, where the move to the current field-group names can be written from it
 * alone while the config has other changes to migrate: it records no field group
 * (`snapshotRecordsFieldGroups`), so under the current names it is the same history, and it records
 * which fields are translated, as every snapshot written now says. Undefined otherwise, and for a
 * template's older-format file, which records no settings.
 */
function historyWithNothingToRename(
  previous: { data: SnapshotFile; template?: true } | null | undefined
): SnapshotFile | undefined {
  if (previous === null || previous === undefined) return undefined;
  if (previous.template === true) return undefined;
  if (previous.data.translatedFieldsRecorded !== true) return undefined;
  if (snapshotRecordsFieldGroups(previous.data)) return undefined;
  return previous.data;
}

/**
 * `--field-group-names=current` on a history with no field group to rename, while the config has
 * other changes to migrate: the move written from the newest snapshot as it stands, its tables,
 * contributions, settings and permissions unchanged, so it changes nothing and carries none of the
 * config's changes. The next `migrate:create` writes those, planned on the current names. Without
 * it, a site whose storage moved and whose history never held a field group could neither write
 * the move (the upgrade's own changes are pending) nor apply the upgrade first (`nextly migrate`
 * holds a moved database to the move before a file that plans field groups).
 */
async function transitionFromHistory(
  args: GenerateArgs,
  record: Omit<MigrationPair, "sqlContent">,
  history: SnapshotFile
): Promise<GenerateResult> {
  return writeUnchangedMigration(args, {
    ...record,
    written: history.snapshot,
    contributions: history.contributions ?? {},
    owners: history.owners ?? {},
    entities: history.entities,
    permissions: history.permissions,
    fieldGroupNaming: "current",
    sqlContent: formatFieldGroupTransitionFile(
      args.name,
      args.dialect,
      record.now
    ),
  });
}

/** A migration's `.sql` content and what its paired snapshot records. */
interface MigrationPair {
  /** The snapshot file the run started from (`startOf`), checked again as it writes. */
  startedFrom: string | undefined | null;
  /**
   * Prepares each of the run's companion migration files, to be put in place
   * with its own in one step. Absent where the run has none.
   */
  companions?: ReadonlyArray<() => Promise<PreparedFile>>;
  sqlContent: string;
  written: NextlySchemaSnapshot;
  contributions: Parameters<typeof prepareSnapshot>[4];
  /** Which plugin added each element of an entity's or a core table (`SnapshotFile.owners`). */
  owners?: Parameters<typeof prepareSnapshot>[9];
  entities: Parameters<typeof prepareSnapshot>[5];
  permissions: Parameters<typeof prepareSnapshot>[6];
  metaDir: string;
  now: Date;
  /** The field-group names the snapshot records this point of the history on. */
  fieldGroupNaming: FieldGroupNaming;
  /** The indexes the file drops before their column (`SnapshotFile.goingIndexDrops`). */
  goingIndexDrops?: readonly GoingIndexDrop[];
  /** The older unique indexes the file drops (`SnapshotFile.leftoverUniqueDrops`). */
  leftoverUniqueDrops?: Parameters<typeof prepareSnapshot>[11];
}

/**
 * A migration's prepared files in the order `nextly migrate` runs them, which
 * is the order they are put in place: the companions named before the
 * migration file (at `sqlPath`), its snapshot and then the file itself, and
 * the companions named after it.
 */
function inRunOrder(
  files: readonly PreparedFile[],
  sqlPath: string
): PreparedFile[] {
  // By the rule the run itself sorts by, on the names it sorts.
  const nameOf = (path: string) => basename(path, ".sql");
  const isCompanion = (file: PreparedFile) =>
    file.path.endsWith(".sql") && file.path !== sqlPath;
  const runsFirst = (file: PreparedFile) =>
    compareMigrationBaseNames(nameOf(file.path), nameOf(sqlPath)) < 0;
  const companions = files
    .filter(isCompanion)
    .sort((a, b) => compareMigrationBaseNames(nameOf(a.path), nameOf(b.path)));
  return [
    ...companions.filter(runsFirst),
    ...files.filter(file => !file.path.endsWith(".sql")),
    ...files.filter(file => file.path === sqlPath),
    ...companions.filter(file => !runsFirst(file)),
  ];
}

/**
 * Writes a migration's snapshot, then its `.sql` file, named for the run's name and time: the
 * order every `migrate:create` writes them in. A dry run writes neither and returns the paths
 * they would be written at.
 */
async function writeMigrationPair(
  args: Pick<GenerateArgs, "migrationsDir" | "name" | "dryRun">,
  pair: MigrationPair
): Promise<{ sqlPath: string; snapshotPath: string }> {
  // Named as every migration file is (`migrationBaseName`).
  const baseName = migrationBaseName(pair.now, args.name);
  const sqlPath = resolve(args.migrationsDir, `${baseName}.sql`);
  // Where `writeSnapshot` puts it, by the writer's own rule.
  const snapshotPath = snapshotPathOf(pair.metaDir, baseName);
  if (args.dryRun === true) return { sqlPath, snapshotPath };
  // As the folder's holder (`publishHeld`): every file written in full
  // aside, the companions with the pair, so one that cannot be written leaves
  // no migration without it. The last checks are made, then each is put in
  // place in the order `nextly migrate` runs them (`inRunOrder`), the
  // snapshot just before its file: a reader counts a migration from its
  // `.sql` and so never finds one whose snapshot is still to come, and what
  // is in the folder part-way is the start of the run, never a companion
  // ahead of the table it points to.
  const publish = () =>
    publishHeld(
      args.migrationsDir,
      async () => {
        await mkdir(args.migrationsDir, { recursive: true });
        const files = await prepareAll([
          () => prepareWhole(sqlPath, pair.sqlContent),
          async () =>
            prepareSnapshot(
              pair.metaDir,
              baseName,
              pair.written,
              pair.sqlContent,
              pair.contributions,
              pair.entities,
              pair.permissions,
              await lineFrom(args.migrationsDir, pair.startedFrom),
              pair.fieldGroupNaming,
              pair.owners,
              pair.goingIndexDrops,
              pair.leftoverUniqueDrops
            ),
          ...(pair.companions ?? []),
        ]);
        return inRunOrder(files, sqlPath);
      },
      {
        // Still from the newest snapshot: one written since would make this a
        // second migration from the one it started at.
        stillCurrent: () =>
          refuseMovedFrom(args.migrationsDir, pair.startedFrom),
      }
    );
  // Under the hold the running writer has, or one taken here for a caller
  // with none, whose starting snapshot the last check then judges.
  await underWriterHold(args.migrationsDir, "migrate:create", publish);
  return { sqlPath, snapshotPath };
}

/**
 * The Builder registry-row upserts a migration carries: UP writes the row of
 * each table it touches and of each entity whose settings changed. A row that
 * travels only because its settings changed goes back with the rollback, so
 * DOWN writes it as the previous snapshot recorded it; a row the previous
 * snapshot has no record of has nothing to go back to.
 */
function registryRowsFor(
  touched: ReadonlySet<string>,
  settingsTables: ReadonlySet<string>,
  args: Pick<GenerateArgs, "metadataUpserts" | "previousMetadataUpserts">,
  dialect: SupportedDialect
): { up: string[]; down: string[] } {
  // A direction that writes registry rows moves the stored schema version
  // right after them, in the file's transaction: on MySQL, where the schema
  // statements before have committed, beside the rows rather than the DDL.
  const withVersion = (statements: string[]): string[] =>
    statements.length === 0
      ? statements
      : [...statements, schemaVersionStoreSql(dialect)];
  return {
    up: withVersion(
      (args.metadataUpserts ?? [])
        .filter(
          m => touched.has(m.tableName) || settingsTables.has(m.tableName)
        )
        .map(m => m.sql)
    ),
    down: withVersion(
      (args.previousMetadataUpserts ?? [])
        .filter(
          m => settingsTables.has(m.tableName) && !touched.has(m.tableName)
        )
        .map(m => m.sql)
    ),
  };
}

/** The tables of the entities whose settings changed, by kind and slug. */
function tablesOfSettingsChanges(
  changes: readonly EntitySettingsChange[],
  entities: Pick<GenerateArgs, "collections" | "singles" | "components">
): Set<string> {
  const lists = {
    collection: entities.collections,
    single: entities.singles,
    fieldGroup: entities.components,
  };
  const tables = new Set<string>();
  for (const change of changes) {
    const entity = lists[change.kind].find(e => e.slug === change.slug);
    if (entity) tables.add(entity.tableName);
  }
  return tables;
}

/**
 * Build the companion spec for a DISABLE from the columns the PREVIOUS snapshot
 * recorded, rather than from the current config's classification.
 *
 * The snapshot's `localizedColumns` is the only trustworthy statement of what the `_locales`
 * table physically holds at this point, so the restore/archive SQL is generated against exactly
 * those columns. Each recorded column still needs a DDL type, which is read from the field that
 * owns it — the fields themselves survive a disable (only the flag changes), so this resolves
 * for the realistic cases. A recorded column whose field was deleted in the same edit has no
 * type to restore and is skipped: its translations stay archived rather than emitting SQL for a
 * column that has nowhere to land.
 */
/**
 * Whether an entity's translations table held each language's own `_status` in `previous`. The
 * snapshot records no translations table, so this is read from what it keeps and from whether the
 * entity is `translated`: its translations table has `_status` exactly when it publishes each
 * language on its own (`publishesPerLanguage`), translated and Draft/Published, the latter recorded
 * by its main table's `status` column. The snapshot's `localized` marker says only that the table
 * exists: under per-language storage an untranslated entity keeps one with no `_status`.
 */
function companionHadStatus(
  previous: NextlySchemaSnapshot,
  mainTable: string,
  translated: boolean
): boolean {
  const main = previous.tables.find(t => t.name === mainTable);
  return publishesPerLanguage({
    localized: translated && main?.localized === true,
    status: main?.columns.some(col => col.name === "status") === true,
  });
}

/**
 * The fields a disable brings home and the companion columns they come from: each field whose
 * column the previous snapshot records in the companion. The snapshot, not the config, says what
 * the companion holds, so a field added in the disabling edit is not among them.
 */
function recordedCompanionFields(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  prevMain: TableSpec,
  dialect: SupportedDialect
): {
  field: MinimalConfigEntity["fields"][number];
  column: LocalizedColumnSpec;
}[] {
  const recorded = prevMain.localizedColumns ?? [];
  const out: {
    field: MinimalConfigEntity["fields"][number];
    column: LocalizedColumnSpec;
  }[] = [];
  for (const field of entity.fields) {
    const column = fieldToLocalizedColumnSpec(
      field,
      dialect,
      columnOriginOf(entity, kind)
    );
    if (column && recorded.includes(column.name)) out.push({ field, column });
  }
  return out;
}

function buildDisableSpec(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  prevMain: TableSpec,
  dialect: SupportedDialect,
  defaultLocale: string
): CompanionMigrationSpec | null {
  const columns = recordedCompanionFields(entity, kind, prevMain, dialect).map(
    r => r.column
  );
  if (columns.length === 0) return null;

  return {
    dialect,
    collection: entity.slug,
    kind,
    mainTable: prevMain.name,
    companionTable: `${prevMain.name}_locales`,
    defaultLocale,
    parentIdType: dialect === "mysql" ? "VARCHAR(36)" : "TEXT",
    columns,
    // The companion a disable drops belonged to the entity while it was translated, so it held a
    // `_status` of each language exactly when the entity is Draft/Published: the rollback lays it
    // out again as it was, not as the untranslated definition now asked for would.
    status: publishesPerLanguage({ localized: true, status: entity.status }),
  };
}

/**
 * Refuse a file that seeds or moves existing translatable values when, under
 * `experimental.perLanguageStorage`, the config declares no default language to record them in.
 */
function refuseUndeclaredSeedLanguage(
  defaultLocale: string | undefined,
  planned: { seeds: boolean; moves: boolean },
  // The text-like fields the diff moves to their per-language tables, named so the refusal reads
  // as the move it is rather than as data loss, with the way to keep them where they are.
  movesOf: () => PerLanguageMove[]
): void {
  if (defaultLocale !== undefined || !perLanguageStorageEnabled()) return;
  if (!planned.seeds && !planned.moves) return;
  const moves = movesOf();
  const named =
    moves.length === 0
      ? ""
      : "These text-like fields would move: " +
        moves.map(describePerLanguageMove).join("; ") +
        ". Nothing is lost either way. Keep them on the main table by marking each one " +
        "`localized: false` and running migrate:create again, or ";
  throw NextlyError.invalidInput({
    message:
      "This migration moves existing content into its per-language tables, which records the " +
      "language that content is in, and the config declares none. " +
      (named === ""
        ? "Declare `localization` with its defaultLocale in the config, then run migrate:create again."
        : `${named}declare \`localization\` with its defaultLocale in the config to move them on purpose, then run migrate:create again.`),
    logContext: { reason: "per-language-seed-language-undeclared", moves },
  });
}

/** A localized collection's derived companion spec paired with its planned migration. */
interface CompanionPlanEntry {
  spec: CompanionMigrationSpec;
  plan: CompanionMigrationPlan;
  /**
   * Which kind of entity the companion belongs to. Carried per entry rather than derived later
   * because the three kinds are planned from one merged list, and the transition marker written
   * for this companion is keyed by kind as well as slug.
   */
  entity: I18nTransitionKind;
  /**
   * Whether the file holds nothing but the columns a repeater's or group's text is kept in: added to
   * a translations table, or the table of an entity whose only text per language is in there.
   */
  overlays?: true;
  /**
   * A DISABLE's unique indexes on the restored columns, which it creates itself once the values
   * are back (`settingsAfterRestore`): the main migration's `add_index` for each is left out, as
   * its `add_column` is (`stripRelocatedDrops`).
   */
  restoredIndexes?: readonly string[];
}

/**
 * Plan the companion `_locales` migration for every localized entity (collection, single, OR
 * component), comparing the previous committed snapshot's main table against the new localized
 * spec. All three share the same shape — a main table with an `id` PK — so the companion
 * (`<table>_locales`, FK → main.id) is derived identically from the entity's table name.
 *
 * The transition is derived purely from the previous snapshot (companions are NOT stored in
 * snapshots — they are migration-owned):
 *   - previous main table absent           → fresh entity  → create-only companion.
 *   - previous main table HELD the columns → enabling now  → create + seed + drop.
 *   - previous main table lacked them      → already localized → none (companion exists).
 */
/**
 * Each translated entity's `unique` files (`planTranslatedUniqueMigration`): its per-language
 * unique indexes as the previous snapshot recorded them, brought to the ones its config now asks
 * for. An entity that is not translated now has no companion left to index.
 */
function planTranslatedUniqueMigrations(
  entities: TaggedConfigEntity[],
  previousSnapshot: NextlySchemaSnapshot,
  dialect: SupportedDialect,
  defaultLocale: string
): {
  entity: I18nTransitionKind;
  spec: CompanionMigrationSpec;
  plan: TranslatedUniquePlan;
}[] {
  return entities.flatMap(({ entity: c, kind }) => {
    if (!storesPerLanguage(c)) return [];
    const derive = {
      builtBy: columnOriginOf(c, kind),
      slug: c.slug,
      kind,
      dbName: c.tableName,
      fields: c.fields,
      dialect,
      defaultLocale,
      collectionLocalized: true,
      // A per-language `_status` only where each language publishes on its own.
      status: publishesPerLanguage(c),
    };
    // With no field translated now, the companion is still addressed when the previous snapshot
    // recorded per-language unique indexes on it: the last such field to leave translation takes
    // its index with it, ahead of the file that drops its column.
    const shell = companionSpecShell(derive);
    const previous = previousSnapshot.tables.find(
      t => t.name === shell.mainTable
    );
    const spec =
      deriveCompanionSpec(derive) ??
      (previous?.localized === true &&
      (previous.uniqueLocalizedColumns ?? []).length > 0
        ? shell
        : null);
    if (!spec) return [];
    const plan = planTranslatedUniqueMigration({
      spec,
      fields: c.fields,
      builtBy: columnOriginOf(c, kind),
      previous,
    });
    return plan === null ? [] : [{ entity: kind, spec, plan }];
  });
}

/** The key an entity's kind is recorded under in a snapshot's entity settings. */
const SETTINGS_KEY: Record<I18nTransitionKind, keyof EntitySettingsRecord> = {
  collection: "collections",
  single: "singles",
  fieldGroup: "fieldGroups",
};

/**
 * The `retypes` file of each translated entity whose fields, translated before this change and
 * after it under one name, have a translations column that takes another type on `dialect`. The
 * fields before the change are the ones the previous snapshot records for the entity; one it
 * records no fields for, or whose table it did not keep translated, has no file here.
 */
function planTranslatedTypeChanges(
  entities: TaggedConfigEntity[],
  previousSnapshot: NextlySchemaSnapshot,
  previousEntities: EntitySettingsRecord | undefined,
  dialect: SupportedDialect,
  /** The site's default language, recorded in the file's header; English where none is declared. */
  defaultLocale = "en"
): {
  entity: I18nTransitionKind;
  plan: NonNullable<ReturnType<typeof planCompanionTypeChange>>;
}[] {
  if (previousEntities === undefined) return [];
  return entities.flatMap(({ entity: c, kind }) => {
    if (!storesPerLanguage(c)) return [];
    const builtBy = columnOriginOf(c, kind);
    const fields = fieldsTranslatedThrough({
      previousTable: previousSnapshot.tables.find(t => t.name === c.tableName),
      recorded: previousEntities[SETTINGS_KEY[kind]][c.slug]?.settings.fields,
      next: c.fields,
      translatedAfter: to => isFieldLocalized(to, true),
      dialect,
      builtBy,
    });
    const plan = planCompanionTypeChange({
      slug: c.slug,
      kind,
      tableName: c.tableName,
      dialect,
      defaultLocale,
      fields,
      builtBy,
    });
    return plan === undefined ? [] : [{ entity: kind, plan }];
  });
}

/** Pair an entity with the kind of list it came from, which its companion's marker is keyed by. */
function tagged(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind
): TaggedConfigEntity {
  return { entity, kind };
}

interface TaggedConfigEntity {
  entity: MinimalConfigEntity;
  kind: I18nTransitionKind;
}

function planCompanionMigrations(
  entities: TaggedConfigEntity[],
  previousSnapshot: NextlySchemaSnapshot,
  dialect: SupportedDialect,
  defaultLocale: string,
  history: TranslationRecords,
  renames: ReadonlyMap<string, readonly CompanionRename[]> = new Map(),
  /** The site's languages in order, which decides the value a disable keeps (`copyLiveness`). */
  languageOrder?: readonly string[],
  /** The snapshot this run writes, whose main tables a disable puts its columns back as. */
  desiredSnapshot?: NextlySchemaSnapshot,
  /** The translations columns the caller's moves add, there once its statements run. */
  moved: MovedColumnsByTable = new Map()
): CompanionPlanEntry[] {
  const entries: CompanionPlanEntry[] = [];
  for (const { entity: c, kind: entityKind } of entities) {
    // Derive the companion spec with `collectionLocalized: true` regardless of the
    // entity's CURRENT flag. For a localized entity this describes the companion to create;
    // for one being DISABLED it is the starting point that the previous snapshot's recorded
    // column list then corrects (see below). Returns null when no field is translatable.
    const spec = deriveCompanionSpec({
      builtBy: columnOriginOf(c, entityKind),
      slug: c.slug,
      kind: entityKind,
      dbName: c.tableName,
      fields: c.fields,
      dialect,
      defaultLocale,
      collectionLocalized: true,
      // A per-language `_status` only where the entity publishes each language on its own.
      status: publishesPerLanguage(c),
    });

    // the DISABLE transition (localized `true → false`), planned by `disableEntryFor`.
    if (!storesPerLanguage(c)) {
      const disable = disableEntryFor(
        c,
        entityKind,
        spec?.mainTable ?? c.tableName,
        previousSnapshot,
        dialect,
        defaultLocale,
        languageOrder,
        desiredSnapshot
      );
      if (disable) entries.push(disable);
      continue;
    }

    if (!spec) {
      // An entity whose only per-language content is the text inside its containers: its
      // translations table holds their overlays alone.
      const prevMain = previousSnapshot.tables.find(
        t => t.name === c.tableName
      );
      const existed =
        previousTranslation(c, entityKind, previousSnapshot, history)
          ?.companion ?? false;
      if (!existed && overlayContainersOf(c).length > 0) {
        // Created with its overlay columns, empty. Planned as a fresh table: the main table's
        // container columns are its structure, never moved into it.
        const tableSpec = deriveCompanionTableSpec({
          builtBy: columnOriginOf(c, entityKind),
          slug: c.slug,
          kind: entityKind,
          dbName: c.tableName,
          fields: c.fields,
          dialect,
          defaultLocale,
          collectionLocalized: true,
          status: publishesPerLanguage(c),
        });
        if (tableSpec) {
          const plan = planCompanionMigration({
            spec: tableSpec,
            prevMainColumnNames: [],
            companionExisted: false,
          });
          if (plan.kind !== "none") {
            entries.push({
              spec: tableSpec,
              plan,
              entity: entityKind,
              overlays: true,
            });
          }
        }
        continue;
      }
      const overlaysOnly = overlaysEntryFor(
        c,
        entityKind,
        prevMain,
        dialect,
        defaultLocale,
        overlayRenamesOf(renames, c.tableName),
        moved.get(c.tableName)?.added
      );
      if (overlaysOnly) entries.push(overlaysOnly);
      continue;
    }

    const prevTable = previousSnapshot.tables.find(
      t => t.name === spec.mainTable
    );
    const prevMainColumnNames = prevTable
      ? prevTable.columns.map(col => col.name)
      : [];
    // If the table existed but the localized columns are already gone, a prior
    // migration created the companion → nothing to do (companionExisted). A field joining
    // translation still has its main column, but its move is the `joins` file's, so it does not
    // make this an enable.
    const joining = new Set(
      fieldsJoiningTranslationIn(
        { entity: c, kind: entityKind },
        previousSnapshot,
        history,
        dialect
      ).map(j => j.column.name)
    );
    const hadLocalizedColumns = spec.columns.some(
      col => prevMainColumnNames.includes(col.name) && !joining.has(col.name)
    );
    // Whether the companion was there is the record's to say (`previousTranslation`): read from
    // the main table's shape alone, an entity whose translated fields are all new looks the same
    // as one whose companion holds them, and got no companion. The shape decides only for an
    // entity no record describes.
    const previous = previousTranslation(
      c,
      entityKind,
      previousSnapshot,
      history
    );
    const companionExisted =
      previous === undefined
        ? prevTable !== undefined && !hadLocalizedColumns
        : previous.companion;

    // Each companion column created from a main column takes what that column carries
    // (`carriedDefinition`), as the previous snapshot records it.
    const carriedSpec = prevTable
      ? {
          ...spec,
          columns: spec.columns.map(col => {
            const carried = carriedDefinition(
              prevTable.columns.find(main => main.name === col.name),
              col,
              dialect
            );
            return carried ? { ...col, carried } : col;
          }),
        }
      : spec;
    const plan = planCompanionMigration({
      spec: carriedSpec,
      prevMainColumnNames,
      companionExisted,
    });
    if (plan.kind !== "none")
      entries.push({ spec: carriedSpec, plan, entity: entityKind });
    // A companion that was there and stays: the translated fields it gains.
    const adds = companionExisted
      ? addsEntryFor(
          c,
          entityKind,
          prevTable,
          joining,
          dialect,
          defaultLocale,
          (renames.get(c.tableName) ?? []).filter(r => r.overlay !== true),
          moved.get(c.tableName)?.added
        )
      : undefined;
    if (adds) entries.push(adds);
    // The overlay columns of its containers keeping text inside, after the table exists.
    const overlays = overlaysEntryFor(
      c,
      entityKind,
      prevTable,
      dialect,
      defaultLocale,
      overlayRenamesOf(renames, c.tableName),
      moved.get(c.tableName)?.added
    );
    if (overlays) entries.push(overlays);
  }
  return entries;
}

/**
 * The statements that give each restored column the settings the main table's snapshot records of
 * it, run by a disable once the values are back: Required (`nullable: false`), which a column added
 * empty could not take before the copy, and the unique indexes standing on it. The main file that
 * follows does not add the column (its `add_column` is the disable's, `stripRelocatedDrops`), and
 * the runner records it as applied only where the main table already is its target, so without
 * them the table is at neither end of that file. Rendered as a field leaving translation renders
 * them (`settingsAfterCopy`), against the main table as the disable leaves it: the previous one with
 * the restored columns and their unique indexes, which a SQLite rebuild recreates, and nothing the
 * main file adds after. The runner refuses Required over an entry left without a value, naming the
 * field (`requiredColumnCheckpoint`), and the database a unique index over repeated values.
 */
function settingsAfterRestore(
  prevMain: TableSpec,
  desiredMain: TableSpec | undefined,
  restored: readonly string[],
  dialect: SupportedDialect
): { up: string[]; down: string[]; indexes: string[] } | undefined {
  // A unique index the disable can create: every column it stands on is there once the disable
  // has run. One that also covers a column the main file adds stays the main file's.
  const there = new Set([...prevMain.columns.map(c => c.name), ...restored]);
  const allHeld = heldSettingsOf(prevMain.name, restored, desiredMain);
  const held = {
    ...allHeld,
    uniqueIndexes: allHeld.uniqueIndexes.filter(index =>
      index.columns.every(column => there.has(column))
    ),
  };
  if (
    desiredMain === undefined ||
    (held.required.size === 0 && held.uniqueIndexes.length === 0)
  ) {
    return undefined;
  }
  const names = new Set(restored);
  const kept = new Set(prevMain.columns.map(c => c.name));
  // The previous table without its translation record, which describes the companion the disable
  // drops, and with the restored columns as the snapshot records them.
  const {
    localized: _localized,
    localizedColumns: _localizedColumns,
    uniqueLocalizedColumns: _uniqueLocalizedColumns,
    ...previous
  } = prevMain;
  const afterDisable: TableSpec = {
    ...previous,
    columns: [
      ...prevMain.columns,
      ...desiredMain.columns.filter(
        c => names.has(c.name) && !kept.has(c.name)
      ),
    ],
    indexes: [...(prevMain.indexes ?? []), ...held.uniqueIndexes],
  };
  return {
    ...settingsAfterCopy(held, afterDisable, dialect, [afterDisable]),
    indexes: held.uniqueIndexes.map(index => index.name),
  };
}

/**
 * `column` with the main-table column a snapshot records for it (`restoredAs`): its type as the
 * main file renders it (`renderedType`) and its default. A disable that puts the values back on the
 * main table then leaves the column the runner checks the next main file against, where a wider
 * one (LONGTEXT for MySQL's `text`) left the table at neither end of it. Unchanged where the
 * snapshot records no such column.
 */
function withRestoredAs(
  column: LocalizedColumnSpec,
  main: ColumnSpec | undefined
): LocalizedColumnSpec {
  if (main === undefined) return column;
  return {
    ...column,
    restoredAs: {
      type: renderedType(main),
      ...(main.default === undefined ? {} : { default: main.default }),
    },
  };
}

/**
 * The `disable` file of an entity whose translation is turned off (localized `true → false`).
 *
 * Detection is gated on the previous snapshot's explicit `localized: true` marker rather
 * than inferred from column shape: a shape-only heuristic cannot tell "this collection
 * was localized" apart from "someone added fields to a non-localized collection", and
 * false-positively archiving + dropping a table is far worse than not automating a rare
 * disable. A pre-marker snapshot records no marker, so it reads as unknown and no
 * transition is emitted — that self-heals as soon as one migrate:create runs while the
 * entity is still localized.
 */
/**
 * Refuse, before any file is written, turning translation off for an entity whose repeaters or
 * groups keep their text per language: the containers with an overlay column in the previous
 * snapshot (`overlayColumns`), by the rule every road that turns translation off keeps
 * (`disableKeepingOverlaysRefusal`).
 */
function refuseDisableKeepingOverlays(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  prevMain: TableSpec
): void {
  const refusal = disableKeepingOverlaysRefusal(
    { kind, slug: entity.slug },
    prevMain.overlayColumns ?? []
  );
  if (refusal) throw refusal;
}

function disableEntryFor(
  c: MinimalConfigEntity,
  entityKind: I18nTransitionKind,
  mainTable: string,
  previousSnapshot: NextlySchemaSnapshot,
  dialect: SupportedDialect,
  defaultLocale: string,
  languageOrder?: readonly string[],
  desiredSnapshot?: NextlySchemaSnapshot
): CompanionPlanEntry | undefined {
  const prevMain = previousSnapshot.tables.find(t => t.name === mainTable);
  if (prevMain?.localized !== true) return undefined;
  refuseDisableKeepingOverlays(c, entityKind, prevMain);
  // Turning translation off moves every translated field out of it at once, so each is judged as
  // a field leaving translation alone is (`refusalsForFieldsLeavingTranslation`): one whose shared
  // column is shaped otherwise than its translated one is refused before any file is written. The
  // fields judged are the ones the disable brings home (`recordedCompanionFields`), so a field
  // added in the same edit, which the companion never held, is left to the main table's diff.
  refuseMigration(
    c,
    refusalsForFieldsLeavingTranslation({
      leaving: new Set(
        recordedCompanionFields(c, entityKind, prevMain, dialect).map(
          r => r.field.name
        )
      ),
      newFields: c.fields,
      dialect,
      builtBy: columnOriginOf(c, entityKind),
      surface: "code",
    })
  );
  // The snapshot's recorded column list is the AUTHORITATIVE description of what the
  // companion actually holds; the current config is not, because the same edit that
  // flipped the switch may also have added or unflagged fields. Restoring exactly the
  // recorded columns keeps the transition correct in both directions:
  //   - a field whose `localized: true` was removed alongside the switch is still brought
  //     home (it is in the recorded list even though it no longer classifies);
  //   - a translatable field ADDED in the same edit is left to the normal diff, instead of
  //     being restored from a companion that never had that column (which emitted SQL that
  //     failed on apply).
  const disableSpec = buildDisableSpec(
    c,
    entityKind,
    prevMain,
    dialect,
    defaultLocale
  );
  if (!disableSpec) return undefined;
  // Each column goes back to the main table as this run's snapshot records it, since the main file
  // that follows is checked against that table (`withRestoredAs`).
  const desiredMain = desiredSnapshot?.tables.find(t => t.name === mainTable);
  disableSpec.columns = disableSpec.columns.map(col =>
    withRestoredAs(
      col,
      desiredMain?.columns.find(m => m.name === col.name)
    )
  );
  // Each entry keeps the value its readers saw, as the runtime disable keeps it.
  disableSpec.liveness = copyLiveness(
    languageOrder,
    // A disable turns off translation for an entity that was translated.
    companionHadStatus(previousSnapshot, mainTable, true)
  );
  const settings = settingsAfterRestore(
    prevMain,
    desiredMain,
    disableSpec.columns.map(col => col.name),
    dialect
  );
  const plan = planCompanionMigration({
    spec: disableSpec,
    prevMainColumnNames: [],
    companionExisted: false,
    localized: false,
    previouslyLocalized: true,
    ...(settings === undefined ? {} : { afterRestore: settings }),
  });
  return plan.kind === "none"
    ? undefined
    : {
        spec: disableSpec,
        plan,
        entity: entityKind,
        ...(settings === undefined || settings.indexes.length === 0
          ? {}
          : { restoredIndexes: settings.indexes }),
      };
}

/**
 * The `adds` file of a translated entity whose companion is there before this run: its translated
 * fields with no column there yet, which the previous snapshot doesn't record in the companion
 * (`localizedColumns`) and which don't join translation (`joining`, whose column is the `joins`
 * file's). Undefined when there is none, or when the snapshot records no companion columns to
 * compare with, as one from before the record doesn't.
 */
function addsEntryFor(
  c: MinimalConfigEntity,
  entityKind: I18nTransitionKind,
  prevTable: TableSpec | undefined,
  joining: ReadonlySet<string>,
  dialect: SupportedDialect,
  defaultLocale: string,
  renamed: readonly CompanionRename[] = [],
  /** The columns the caller's moves add, ahead of this file. */
  movedIn: ReadonlySet<string> = new Set()
): CompanionPlanEntry | undefined {
  if (prevTable?.localizedColumns === undefined) return undefined;
  // A renamed column is there under its new name once the rename runs, and a moved one once the
  // move's statements have.
  const there = new Set([
    ...prevTable.localizedColumns,
    ...joining,
    ...renamed.map(r => r.to),
    ...movedIn,
  ]);
  const translated = c.fields.filter(f => isFieldLocalized(f, true));
  const isAdded = (f: (typeof translated)[number]) => {
    const column = fieldToLocalizedColumnSpec(
      f,
      dialect,
      columnOriginOf(c, entityKind)
    );
    return column != null && !there.has(column.name);
  };
  const added = translated.filter(isAdded);
  if (added.length === 0 && renamed.length === 0) return undefined;
  const renames = companionRenameStatements(
    `${c.tableName}_locales`,
    renamed,
    dialect
  );
  if (added.length === 0) {
    const spec = planFieldAddedToTranslationMigration({
      slug: c.slug,
      kind: entityKind,
      tableName: c.tableName,
      dialect,
      defaultLocale,
      status: c.status === true,
      recorded: translated,
      added: [],
      builtBy: columnOriginOf(c, entityKind),
    }).spec;
    return {
      spec,
      plan: { kind: "adds", spec, upSql: renames.up, downSql: renames.down },
      entity: entityKind,
    };
  }
  const planned = planFieldAddedToTranslationMigration({
    slug: c.slug,
    kind: entityKind,
    tableName: c.tableName,
    dialect,
    defaultLocale,
    // A per-language `_status` only where each language publishes on its own.
    status: publishesPerLanguage(c),
    recorded: translated.filter(f => !isAdded(f)),
    added,
    builtBy: columnOriginOf(c, entityKind),
  });
  // The renames first, so a column added beside them is added to the table
  // as it stands once they ran; the down undoes them last.
  return {
    spec: planned.spec,
    plan: {
      kind: "adds",
      spec: planned.spec,
      upSql: joinSql(renames.up, planned.upSql),
      downSql: joinSql(planned.downSql, renames.down),
    },
    entity: entityKind,
  };
}

/** A translated column renamed in its translations table. */
interface CompanionRename {
  from: string;
  to: string;
  /** A container's overlay column, which the overlays file renames (`overlaysEntryFor`). */
  overlay?: true;
}

/**
 * Every pair of a column `recorded` names that `now` does not and one `now` names that `recorded`
 * does not: the renames a run may be making.
 */
function renamePairs(
  recorded: readonly string[],
  now: readonly string[]
): { from: string; to: string }[] {
  const gone = recorded.filter(c => !now.includes(c));
  const added = now.filter(c => !recorded.includes(c));
  return gone.flatMap(from => added.map(to => ({ from, to })));
}

/** Two SQL texts as one, with the statement breakpoint between them. */
const joinSql = (a: string, b: string) =>
  a === "" ? b : b === "" ? a : `${a}\n--> statement-breakpoint\n${b}`;

/** The language the answers among `resolutions` are decided in, for their file's header. */
function answeringIn(resolutions: readonly ColumnResolution[]): {
  answersIn?: string;
} {
  const answersIn = resolutions.find(r => r.perLanguage !== undefined)
    ?.perLanguage?.locale;
  return answersIn === undefined ? {} : { answersIn };
}

/**
 * The companion file of this run that settles `resolution`'s rows, or undefined where the main file
 * does. An answer for a field kept per language settles rows of its translations table, so where a
 * file of this run that runs after the main one changes that table (creates it, or adds the field's
 * column), the answer runs at the end of that file, once the column is there; the last such file
 * where there are several. Any other answer, and one whose translations table no file of this run
 * changes, is the main file's, where it settles rows before its column is made required.
 */
function companionFileSettling(
  resolution: ColumnResolution,
  companionPlans: readonly CompanionPlanEntry[]
): CompanionMigrationPlan | undefined {
  if (resolution.perLanguage === undefined) return undefined;
  return companionPlans.findLast(
    ({ plan }) =>
      plan.kind !== "disable" && plan.spec.mainTable === resolution.tableName
  )?.plan;
}

/**
 * The statements renaming `renamed`'s columns in `table`, and the ones
 * renaming them back: a plain `RENAME COLUMN`, which every supported dialect
 * runs in place keeping the column's definition, and which `nextly migrate`'s
 * checks read as the rename it is.
 */
function companionRenameStatements(
  table: string,
  renamed: readonly CompanionRename[],
  dialect: SupportedDialect
): { up: string; down: string } {
  const render = (pairs: readonly CompanionRename[]) =>
    pairs
      .map(
        r =>
          `ALTER TABLE ${quoteIdent(table, dialect)} RENAME COLUMN ${quoteIdent(r.from, dialect)} TO ${quoteIdent(r.to, dialect)};`
      )
      .join("\n--> statement-breakpoint\n");
  return {
    up: render(renamed),
    down: render(renamed.map(r => ({ from: r.to, to: r.from }))),
  };
}

/**
 * The columns of the fields holding other fields (a repeater, group or component) in the
 * declaration `record` holds of the entity, by name; none where it holds no declaration.
 */
function containerColumnsDeclared(
  record: EntitySettingsRecord | undefined,
  kind: I18nTransitionKind,
  slug: string
): string[] {
  const fields = recordedSettingsOf(record, kind, slug)?.settings.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap(field => {
    if (field === null || typeof field !== "object" || Array.isArray(field)) {
      return [];
    }
    const { name, type } = field;
    return typeof name === "string" &&
      typeof type === "string" &&
      holdsOneStructure({ type })
      ? [toSnakeCase(name)]
      : [];
  });
}

/**
 * Which translated columns are renamed, by entity table: for each translated
 * entity whose translations table the previous snapshot records, every pair
 * of a column it recorded that the entity no longer translates and one it
 * translates now that was not recorded is a candidate, decided as main-table
 * renames are (`renameDecisions`). Each column takes part in one rename at
 * most: answers giving one two names are refused (`refuseColumnRenamedTwice`).
 *
 * A rename keeps the column's type, so an accepted rename whose field's
 * storage changes too (its kind, length or precision, against the column as
 * the history records it) is refused, as the Builder's own path refuses it
 * (`refusalsForTranslatedFieldRenamedAndReshaped`).
 *
 * A container keeping its text inside is a candidate the same way, by its overlay column
 * (`overlayColumns`), paired only with another container's: renamed, its structure column on the
 * main table follows the main-table rename, and its overlay keeps every language's text under the
 * new name rather than leaving it in a column no read names. An overlay holds JSON on either side,
 * so it is never refused as reshaped.
 */
async function companionRenameDecisions(
  entities: readonly TaggedConfigEntity[],
  previous: NextlySchemaSnapshot,
  previousEntities: EntitySettingsRecord | undefined,
  args: GenerateArgs,
  history: TranslationRecords,
  moved: MovedColumnsByTable = new Map()
): Promise<Map<string, CompanionRename[]>> {
  const byTable = new Map<string, CompanionRename[]>();
  for (const { entity, kind } of entities) {
    // Every entity keeping its values per language, a translated one or, under per-language
    // storage, one that is not (`storesPerLanguage`), as the companion's own plan reads it: a
    // rename of one of its text fields is its translations table's rename, not an add and a drop,
    // and its containers keep their text in overlay columns there all the same, where a rename
    // that left one behind would drop every language's text.
    if (!storesPerLanguage(entity)) continue;
    const previousTable = previous.tables.find(
      t => t.name === entity.tableName
    );
    if (
      previousTable?.localizedColumns === undefined &&
      previousTable?.overlayColumns === undefined
    ) {
      continue;
    }
    const translated = entity.localized === true;
    const containers = overlayColumnsOf(entity, kind, args.dialect);
    // An earlier release kept a container marked `localized: true` whole on the translations table,
    // and its snapshot lists that column among the translated ones. The column stays as the
    // container's overlay, so in an untranslated entity it is no text column a rename takes, nor
    // is the column of a container the previous snapshot declares and this run removes.
    const containersKnown = new Set([
      ...containers,
      ...containerColumnsDeclared(previousEntities, kind, entity.slug),
    ]);
    // A container's structure is on the main table under its overlay's own name, where a text field
    // kept per language has no column: what tells the two apart where nothing is declared. A
    // database still holding a text field's column on both is not served until `nextly migrate` has
    // moved it; taken by a baseline before that, the field's rename is not offered.
    const onMain = new Set(previousTable.columns.map(column => column.name));
    const recorded = (previousTable.localizedColumns ?? []).filter(
      column =>
        translated || (!containersKnown.has(column) && !onMain.has(column))
    );
    // Each translated field's column as the config now describes it, by name.
    const described = new Map(
      entity.fields
        .filter(f => isFieldLocalized(f, true))
        .flatMap(f => {
          const column = fieldToLocalizedColumnSpec(
            f,
            args.dialect,
            columnOriginOf(entity, kind)
          );
          return column == null ? [] : [[column.name, { field: f, column }]];
        })
    );
    const now = [...described.keys()];
    // The overlay columns, apart: one is paired only with another, never with a text's column.
    const recordedOverlays = previousTable.overlayColumns ?? [];
    const overlaysNow = containers;
    // A column a move drops gave its values to the one it adds, by the move's own statements: the
    // two are never a rename.
    const movedHere = moved.get(entity.tableName);
    const pairs = [
      ...renamePairs(recorded, now),
      ...renamePairs(recordedOverlays, overlaysNow),
    ].filter(
      ({ from, to }) =>
        movedHere?.dropped.has(from) !== true &&
        movedHere?.added.has(to) !== true
    );
    if (pairs.length === 0) continue;
    const overlayTargets = new Set(overlaysNow);
    const table = `${entity.tableName}_locales`;
    const candidates = pairs.map(
      ({ from, to }): RenameCandidate => ({
        tableName: table,
        fromColumn: from,
        toColumn: to,
        fromType: "text",
        toType: "text",
        typesCompatible: true,
        preservesValues: true,
        defaultSuggestion: "rename",
      })
    );
    // The rule a main-table column follows: answers giving a column two names are refused.
    const yes = (await renameDecisions(candidates, args))
      .filter(decision => decision.accepted)
      .map(decision => decision.candidate);
    refuseColumnRenamedTwice(yes);
    const accepted: CompanionRename[] = yes.map(candidate => ({
      from: candidate.fromColumn,
      to: candidate.toColumn,
      ...(overlayTargets.has(candidate.toColumn) ? { overlay: true } : {}),
    }));
    const recordedColumns = history.columns.get(
      companionHistoryKey(kind, entity.slug, entity.tableName)
    );
    const reshaped = accepted.find(
      r =>
        r.overlay !== true &&
        storageDiffers(
          recordedColumns?.get(r.from),
          described.get(r.to)?.column
        )
    );
    refuseMigration(
      entity,
      refusalsForTranslatedFieldRenamedAndReshaped({
        reshaped:
          reshaped === undefined
            ? undefined
            : (described.get(reshaped.to)?.field.name ?? reshaped.to),
      })
    );
    if (accepted.length > 0) byTable.set(entity.tableName, accepted);
  }
  return byTable;
}

/** One entity's fields that stop being translated, and the two files that move their values. */
interface FieldLeavesEntry {
  plan: FieldLeavesMigrationPlan;
  entity: I18nTransitionKind;
  /** The settings the main migration leaves off, which the `shared` file applies. */
  held: HeldSettings;
  /** The same settings by field, for the files' headers; undefined when the fields carry none. */
  settings: LeavingSettingsSpec | undefined;
}

/**
 * Plan the files for fields that stop being translated while their entity stays translated: those
 * translated before this change (`previousTranslation`) which the config now declares shared.
 *
 * A field that cannot leave translation in one migration (`refusalsForFieldsLeavingTranslation`)
 * refuses the whole run, naming the steps that work.
 */
function planFieldsLeavingTranslation(
  entities: TaggedConfigEntity[],
  previousSnapshot: NextlySchemaSnapshot,
  dialect: SupportedDialect,
  defaultLocale: string,
  history: TranslationRecords,
  warn: (message: string) => void,
  desiredSnapshot: NextlySchemaSnapshot,
  /** The caller's judgement of one entity, whose surface its refusals are worded for. */
  judgement: GenerateArgs["joiningJudgement"],
  languageOrder?: readonly string[]
): FieldLeavesEntry[] {
  const entries: FieldLeavesEntry[] = [];
  for (const entry of entities) {
    const { entity: c, kind } = entry;
    warnOfRenamesIntoShared(entry, previousSnapshot, history, dialect, warn);
    const leaving = fieldsLeavingTranslationIn(
      entry,
      previousSnapshot,
      history,
      dialect
    );
    if (leaving.length === 0) continue;

    // The companion's columns as the migration files left them: the only record of the shape a
    // translated field's values sit in, which the snapshot does not keep.
    const previousColumns = history.columns.get(
      companionHistoryKey(kind, c.slug, c.tableName)
    );
    warnOfUnknownShapes(c.slug, leaving, previousColumns, warn);
    const desiredMain = desiredSnapshot.tables.find(
      t => t.name === c.tableName
    );
    assertFieldsMayLeaveTranslation(
      entry,
      leaving,
      previousColumns,
      dialect,
      // A Schema Builder save's entity is worded for the Builder; any other, for code.
      judgement?.slug === c.slug ? judgement.surface : "code"
    );
    const held = heldSettingsOf(
      c.tableName,
      leaving.map(l => l.column.name),
      desiredMain
    );

    entries.push({
      entity: kind,
      held,
      settings: leavingSettingsOf(leaving, held),
      plan: planFieldLeavesTranslationMigration(
        {
          dialect,
          collection: c.slug,
          kind,
          mainTable: c.tableName,
          companionTable: `${c.tableName}_locales`,
          defaultLocale,
          // Each language's own publish state is read where the translations table the snapshot
          // records has one; otherwise every language of an entry is ranked as live.
          liveness: copyLiveness(
            languageOrder,
            companionHadStatus(
              previousSnapshot,
              c.tableName,
              c.localized === true
            )
          ),
          parentIdType: dialect === "mysql" ? "VARCHAR(36)" : "TEXT",
          columns: leaving.map(l => l.column),
          // A rollback recreates default-language rows with the main row's publishing state, when
          // both have one: Draft/Published on before this change, so the companion has `_status`,
          // and still on after it, so the main table still has `status` when the rollback runs.
          // Only where each language publishes on its own: an untranslated entity kept per
          // language under the setting publishes as a document, and its companion has no `_status`.
          status:
            publishesPerLanguage(c) &&
            previousSnapshot.tables
              .find(t => t.name === c.tableName)
              ?.columns.some(col => col.name === "status") === true,
        },
        desiredMain
          ? settingsAfterCopy(
              held,
              desiredMain,
              dialect,
              desiredSnapshot.tables
            )
          : undefined
      ),
    });
  }
  return entries;
}

/**
 * The main-table settings fields leaving translation take on after their values are copied, as
 * the desired main table has them: the columns it makes required, and its unique indexes over a
 * leaving column.
 */
interface HeldSettings {
  tableName: string;
  required: ReadonlySet<string>;
  uniqueIndexes: readonly IndexSpec[];
}

function heldSettingsOf(
  tableName: string,
  columns: readonly string[],
  desiredMain: TableSpec | undefined
): HeldSettings {
  const leaving = new Set(columns);
  return {
    tableName,
    required: new Set(
      (desiredMain?.columns ?? [])
        .filter(column => leaving.has(column.name) && !column.nullable)
        .map(column => column.name)
    ),
    uniqueIndexes: (desiredMain?.indexes ?? []).filter(
      index => index.unique && index.columns.some(name => leaving.has(name))
    ),
  };
}

/**
 * The held settings by field and column, as the archive and shared files' headers record them:
 * each Required leaving field, and each one a one-column unique index covers. An index over
 * several columns is created by the shared file as before, and judged by the database there.
 */
function leavingSettingsOf(
  leaving: readonly LeavingField[],
  held: HeldSettings
): LeavingSettingsSpec | undefined {
  const named = (l: LeavingField) => ({
    field: l.field.name,
    column: l.column.name,
  });
  const required = leaving.filter(l => held.required.has(l.column.name));
  const unique = leaving.filter(l =>
    held.uniqueIndexes.some(
      index => index.columns.length === 1 && index.columns[0] === l.column.name
    )
  );
  if (required.length === 0 && unique.length === 0) return undefined;
  return { required: required.map(named), unique: unique.map(named) };
}

/** A leaving file's spec with the settings its move applies, when there are any. */
function withLeavingSettings(
  spec: CompanionMigrationSpec,
  settings: LeavingSettingsSpec | undefined
): CompanionMigrationSpec {
  return settings === undefined ? spec : { ...spec, settings };
}

/** The main migration's operations with each held setting left off. */
function withSettingsHeldBack(
  operations: Operation[],
  held: readonly HeldSettings[]
): Operation[] {
  const byTable = new Map(held.map(h => [h.tableName, h]));
  return operations.flatMap((op): Operation[] => {
    const h = byTable.get(operationTableName(op));
    if (op.type === "add_column" && h?.required.has(op.column.name)) {
      return [{ ...op, column: { ...op.column, nullable: true } }];
    }
    if (
      op.type === "add_index" &&
      h?.uniqueIndexes.some(index => index.name === op.index.name)
    ) {
      return [];
    }
    return [op];
  });
}

/** The desired tables as the main migration leaves them: each held setting left off. */
function tablesWithSettingsHeldBack(
  tables: readonly TableSpec[],
  held: readonly HeldSettings[]
): TableSpec[] {
  const byTable = new Map(held.map(h => [h.tableName, h]));
  return tables.map(table => {
    const h = byTable.get(table.name);
    if (!h) return table;
    const heldIndexes = new Set(h.uniqueIndexes.map(index => index.name));
    return {
      ...table,
      columns: table.columns.map(column =>
        h.required.has(column.name) ? { ...column, nullable: true } : column
      ),
      ...(table.indexes
        ? { indexes: table.indexes.filter(i => !heldIndexes.has(i.name)) }
        : {}),
    };
  });
}

/**
 * The `shared` file's statements for the held settings: UP applies them after the copy, rendered
 * as the main migration renders a column change (a rebuild to the desired table on SQLite, which
 * recreates its indexes too; `SET NOT NULL` on PostgreSQL; the column restated on MySQL, which has
 * no statement for nullability alone), and DOWN drops the unique indexes first, since SQLite drops
 * no column an index covers and the main migration's DOWN drops the column.
 */
function settingsAfterCopy(
  held: HeldSettings,
  desiredMain: TableSpec,
  dialect: SupportedDialect,
  desiredTables: readonly TableSpec[]
): { up: string[]; down: string[] } {
  const tableName = held.tableName;
  const down = generateStatements(
    held.uniqueIndexes.map(index => ({
      type: "drop_index" as const,
      tableName,
      index,
    })),
    dialect,
    [...desiredTables]
  );
  if (dialect === "sqlite" && held.required.size > 0) {
    return { up: sqliteTableRebuildStatements(desiredMain), down };
  }
  const required = desiredMain.columns
    .filter(column => held.required.has(column.name))
    .map(
      (column): Operation =>
        dialect === "mysql"
          ? {
              type: "change_column_type",
              tableName,
              columnName: column.name,
              fromType: column.type,
              toType: column.type,
              nullable: false,
              ...(column.default !== undefined
                ? { columnDefault: column.default }
                : {}),
              fromNullable: true,
            }
          : {
              type: "change_column_nullable",
              tableName,
              columnName: column.name,
              fromNullable: true,
              toNullable: false,
            }
    );
  const unique = held.uniqueIndexes.map(
    (index): Operation => ({ type: "add_index", tableName, index })
  );
  return {
    up: generateStatements([...required, ...unique], dialect, [
      ...desiredTables,
    ]),
    down,
  };
}

/** A field leaving translation, with the companion column it leaves. */
interface LeavingField {
  field: MinimalConfigField;
  column: LocalizedColumnSpec;
}

/**
 * The fields of a translated entity that were translated before this change
 * (`previousTranslation`) and the config now declares shared. Empty for an entity not translated
 * now, or whose translated fields before this change no record says.
 */
function fieldsLeavingTranslationIn(
  { entity: c, kind }: TaggedConfigEntity,
  previousSnapshot: NextlySchemaSnapshot,
  history: TranslationRecords,
  dialect: SupportedDialect
): LeavingField[] {
  if (!storesPerLanguage(c)) return [];
  const previous = previousTranslation(c, kind, previousSnapshot, history);
  if (!previous || previous.columns.size === 0) return [];
  const overlays = new Set(overlayContainersOf(c));
  return c.fields.flatMap(field => {
    if (isFieldLocalized(field, true)) return [];
    // A repeater or group translated whole before keeps its column there as its overlay: it keeps
    // one structure in every language now, and the upgrade converts what it holds. It never leaves.
    if (overlays.has(field)) return [];
    const column = fieldToLocalizedColumnSpec(
      field,
      dialect,
      columnOriginOf(c, kind)
    );
    return column && previous.columns.has(column.name)
      ? [{ field, column }]
      : [];
  });
}

/**
 * An entity's companion before this change: the translated columns it held, and whether the table
 * was there at all (it outlives its last column, which a `shared` file drops).
 */
interface PreviousTranslation {
  columns: ReadonlySet<string>;
  companion: boolean;
}

const NOT_TRANSLATED: PreviousTranslation = {
  columns: new Set(),
  companion: false,
};

/**
 * What says how each entity's companion stood before this change: the migration files
 * (`readCompanionHistory`), and whether that needs no reading of them (`snapshotRecords`): the
 * previous snapshot says which tables were translated (`recordsTranslatedFields`), or the project
 * shows no sign of translation at all, no localization file and nothing translated in the config.
 */
interface TranslationRecords extends CompanionHistory {
  snapshotRecords: boolean;
}

/**
 * What an entity's companion held before this change, or `undefined` when no record says.
 *
 * The previous snapshot says first: a table with the record (`localized` and `localizedColumns`)
 * was translated with those columns, and one without it was not, when the snapshot records them
 * for every table (`snapshotRecords`). An older snapshot may not; then the companion files say,
 * replayed in order, when this entity's first file made its companion (a `create-only` or an
 * `enable`) and no file this build cannot read may be about it, before or after (`describes`).
 * Any other entity has no record: its companion, if any, may have come from outside the files.
 */
function previousTranslation(
  c: MinimalConfigEntity,
  kind: I18nTransitionKind,
  previousSnapshot: NextlySchemaSnapshot,
  history: TranslationRecords
): PreviousTranslation | undefined {
  const key = companionHistoryKey(kind, c.slug, c.tableName);
  const prevMain = previousSnapshot.tables.find(t => t.name === c.tableName);
  if (!prevMain) return NOT_TRANSLATED;
  if (prevMain.localized === true) {
    const columns = new Set(prevMain.localizedColumns ?? []);
    return {
      columns,
      // An empty list says the companion is there, holding no translated column
      // (`withEmptyCompanions`); no list at all, that there is none.
      companion:
        prevMain.localizedColumns !== undefined || history.present.has(key),
    };
  }
  if (history.snapshotRecords) return NOT_TRANSLATED;
  if (!history.describes(kind, c.slug, c.tableName)) return undefined;
  return {
    columns: new Set(history.columns.get(key)?.keys() ?? []),
    companion: history.present.has(key),
  };
}

/** One entity's fields that become translated, and the file that moves their values. */
interface FieldJoinsEntry {
  plan: FieldLeavesFile;
  entity: I18nTransitionKind;
}

/**
 * The fields of a translated entity that were shared columns of its main table before this change,
 * translated now, while its companion was there (`previousTranslation`). The mirror of
 * `fieldsLeavingTranslationIn`. A field added in this change has no main column and is not one of
 * them.
 */
function fieldsJoiningTranslationIn(
  { entity: c, kind }: TaggedConfigEntity,
  previousSnapshot: NextlySchemaSnapshot,
  history: TranslationRecords,
  dialect: SupportedDialect
): LeavingField[] {
  if (!storesPerLanguage(c)) return [];
  const prevMain = previousSnapshot.tables.find(t => t.name === c.tableName);
  const previous = previousTranslation(c, kind, previousSnapshot, history);
  if (!prevMain || !previous?.companion) return [];
  const onMain = new Set(prevMain.columns.map(col => col.name));
  return c.fields.flatMap(field => {
    if (!isFieldLocalized(field, true)) return [];
    const column = fieldToLocalizedColumnSpec(
      field,
      dialect,
      columnOriginOf(c, kind)
    );
    return column &&
      onMain.has(column.name) &&
      !previous.columns.has(column.name)
      ? [{ field, column }]
      : [];
  });
}

/**
 * Plan the `joins` file for each translated entity whose shared fields become translated
 * (`planFieldJoinsTranslationMigration`).
 */
function planFieldsJoiningTranslation(
  entities: TaggedConfigEntity[],
  previousSnapshot: NextlySchemaSnapshot,
  dialect: SupportedDialect,
  defaultLocale: string,
  history: TranslationRecords,
  judgement: GenerateArgs["joiningJudgement"]
): FieldJoinsEntry[] {
  return entities.flatMap(entry => {
    const { entity: c, kind } = entry;
    const joining = fieldsJoiningTranslationIn(
      entry,
      previousSnapshot,
      history,
      dialect
    );
    if (joining.length === 0) return [];
    const names = new Set(joining.map(j => j.field.name));
    // The fields as they were: the joining ones shared.
    const oldFields = c.fields.map(f =>
      names.has(f.name) ? { ...f, localized: false } : f
    );
    const prevMain = previousSnapshot.tables.find(t => t.name === c.tableName);
    assertFieldsMayJoinTranslation(
      { entity: { ...c, fields: oldFields }, kind },
      joining,
      prevMain,
      dialect,
      judgement?.slug === c.slug ? judgement : undefined
    );
    return [
      {
        entity: kind,
        plan: planFieldJoinsTranslationMigration({
          spec: {
            dialect,
            collection: c.slug,
            // The DOWN archives the other languages' values, recorded with the entity's kind.
            kind,
            mainTable: c.tableName,
            companionTable: `${c.tableName}_locales`,
            defaultLocale,
            parentIdType: dialect === "mysql" ? "VARCHAR(36)" : "TEXT",
            columns: joining.map(j => j.column),
            // A default-language row created for an entry takes its publishing state, when the
            // main table and the companion both have one before this change.
            // Only where each language publishes on its own: an untranslated entity kept per
            // language under the setting publishes as a document, and its companion has no
            // `_status`.
            status:
              publishesPerLanguage(c) &&
              prevMain?.columns.some(col => col.name === "status") === true,
          },
          builtBy: columnOriginOf(c, kind),
          oldFields,
          newFields: c.fields,
          // Read from the record the joining fields were found by, which plans them only while
          // the companion is there (`previousTranslation`).
          companionExists:
            previousTranslation(c, kind, previousSnapshot, history)
              ?.companion === true,
          restoreRequired: requiredAgain(
            c.tableName,
            joining.map(({ column }) => column.name),
            prevMain,
            dialect,
            previousSnapshot
          ),
        }),
      },
    ];
  });
}

/**
 * The statements that make a joining field's main column required again on the way DOWN, as the
 * previous snapshot had it, rendered as the main migration renders a column change: a table
 * rebuild on SQLite, `SET NOT NULL` on PostgreSQL, and on MySQL, which has no statement for
 * nullability alone, the column restated with its type.
 */
function requiredAgain(
  tableName: string,
  columns: readonly string[],
  prevMain: TableSpec | undefined,
  dialect: SupportedDialect,
  previousSnapshot: NextlySchemaSnapshot
): string[] {
  const ops: Operation[] = columns.flatMap(name => {
    const before = prevMain?.columns.find(c => c.name === name);
    if (!before || before.nullable) return [];
    return [
      dialect === "mysql"
        ? {
            type: "change_column_type" as const,
            tableName,
            columnName: before.name,
            fromType: before.type,
            toType: before.type,
            nullable: false,
            ...(before.default !== undefined
              ? { columnDefault: before.default }
              : {}),
            fromNullable: true,
          }
        : {
            type: "change_column_nullable" as const,
            tableName,
            columnName: before.name,
            fromNullable: true,
            toNullable: false,
          },
    ];
  });
  if (ops.length === 0) return [];
  // SQLite has no statement for nullability: the table is rebuilt to its definition as the
  // previous snapshot has it, its rows copied across, and a row with no value refuses the copy.
  if (dialect === "sqlite" && prevMain) {
    return sqliteTableRebuildStatements(prevMain, ops);
  }
  return generateStatements(ops, dialect, previousSnapshot.tables);
}

/**
 * The moves made in code since the latest snapshot, asked about and planned (`planCodeMoves`), for
 * a run that looks for them (`codeMoves`); none for any other.
 */
async function movesMadeInCode(
  args: GenerateArgs,
  run: {
    entities: readonly TaggedConfigEntity[];
    previous: EntitySettingsRecord | undefined;
    previousSnapshot: NextlySchemaSnapshot;
  }
): Promise<CodeMovesPlan> {
  const asked = args.codeMoves;
  if (asked === undefined) return NO_CODE_MOVES;
  return planCodeMoves({
    entities: run.entities,
    previous: run.previous,
    previousTables: new Set(run.previousSnapshot.tables.map(t => t.name)),
    recordedTranslationColumns: table => {
      const recorded = run.previousSnapshot.tables.find(t => t.name === table);
      return new Set([
        ...(recorded?.localizedColumns ?? []),
        ...(recorded?.overlayColumns ?? []),
      ]);
    },
    dialect: args.dialect,
    // The config's default language, or none where it names none.
    defaultLocale: args.defaultLocale,
    originOf: columnOriginOf,
    // Loaded only when there is something to ask, as the rename question is.
    decide: async candidates => {
      const { promptMoves } = await import("./prompt-moves");
      return promptMoves(candidates, {
        nonInteractive: args.nonInteractive,
        autoAccept: asked.acceptAll,
      });
    },
    interactive: args.nonInteractive !== true,
    warn: args.onWarning ?? (() => {}),
    ...(asked.leftBehind === undefined ? {} : { leftBehind: asked.leftBehind }),
  });
}

/** The caller's `translationColumnsMoved`, by main table. */
type MovedColumnsByTable = ReadonlyMap<
  string,
  { added: ReadonlySet<string>; dropped: ReadonlySet<string> }
>;

/** The translations columns the caller's moves add and drop, by main table. */
function movedColumnsByTable(
  args: Pick<GenerateArgs, "translationColumnsMoved">
): MovedColumnsByTable {
  const byTable = new Map<
    string,
    { added: Set<string>; dropped: Set<string> }
  >();
  for (const { table, added, dropped } of args.translationColumnsMoved ?? []) {
    const entry = byTable.get(table) ?? {
      added: new Set<string>(),
      dropped: new Set<string>(),
    };
    for (const column of added) entry.added.add(column);
    for (const column of dropped) entry.dropped.add(column);
    byTable.set(table, entry);
  }
  return byTable;
}

/** `args` with the moves made in code beside the ones its caller gave, where there are any. */
function withCodeMoves(args: GenerateArgs, moves: CodeMovesPlan): GenerateArgs {
  const { up, down } = moves.appended;
  const statements =
    up.first.length + up.last.length + down.first.length + down.last.length;
  if (
    statements === 0 &&
    moves.valueMoves.length === 0 &&
    moves.refilledColumns.length === 0 &&
    moves.translationColumnsMoved.length === 0
  ) {
    return args;
  }
  const given = args.appendedStatements;
  // The caller's statements keep their place around the moves': first ones first, last ones last.
  const joined = (
    mine: AddedStatements,
    theirs: AddedStatements | undefined
  ) => ({
    first: [...(theirs?.first ?? []), ...mine.first],
    last: [...mine.last, ...(theirs?.last ?? [])],
  });
  return {
    ...args,
    appendedStatements: {
      up: joined(up, given?.up),
      down: joined(down, given?.down),
    },
    valueMoves: [...(args.valueMoves ?? []), ...moves.valueMoves],
    refilledColumns: [
      ...(args.refilledColumns ?? []),
      ...moves.refilledColumns,
    ],
    valuesMovedIn: [...(args.valuesMovedIn ?? []), ...moves.valuesMovedIn],
    translationColumnsMoved: [
      ...(args.translationColumnsMoved ?? []),
      ...moves.translationColumnsMoved,
    ],
  };
}

/** The tables whose values the caller's appended statements move (`valuesMovedIn`). */
function valuesMovedIn(
  args: Pick<GenerateArgs, "valuesMovedIn">
): readonly string[] {
  return args.valuesMovedIn ?? [];
}

/** Whether the caller's appended statements move any table's values. */
function movesValues(args: Pick<GenerateArgs, "valuesMovedIn">): boolean {
  return valuesMovedIn(args).length > 0;
}

/** The columns the way down re-adds and then fills: each joining field's, and each moved field's. */
function refilledOnTheWayDown(
  joins: readonly FieldJoinsEntry[],
  moves: GenerateArgs["valueMoves"]
): { table: string; column: string }[] {
  return [
    ...joins.flatMap(({ plan }) =>
      plan.spec.columns.map(c => ({
        table: plan.spec.mainTable,
        column: c.name,
      }))
    ),
    ...(moves ?? []),
  ];
}

/**
 * The main migration's DOWN with each column whose values are copied back after it is re-added
 * made nullable: a joining field's, which the `joins` file's DOWN fills with the default
 * language's values, and a field moved into a group, which the file's own DOWN fills from the
 * group last. Added required, the column would refuse every existing row. Each is made required
 * again once the values are in (`requiredAgain`).
 */
function restoredNullable(
  inverse: Operation[],
  refilled: readonly { table: string; column: string }[] | undefined
): Operation[] {
  const keys = new Set((refilled ?? []).map(r => `${r.table}::${r.column}`));
  return inverse.map(op =>
    op.type === "add_column" &&
    keys.has(`${op.tableName}::${op.column.name}`) &&
    !op.column.nullable
      ? { ...op, column: { ...op.column, nullable: true } }
      : op
  );
}

/**
 * The statements making each of `refilled` required, as `snapshot` has it, once a move's values
 * are in (`requiredAgain`): on the way up a column a move out of a group added, against the newest
 * snapshot; on the way down one a move into a group dropped, against the previous one.
 */
function requiredOnceRefilled(
  refilled: readonly { table: string; column: string }[] | undefined,
  dialect: SupportedDialect,
  snapshot: NextlySchemaSnapshot
): string[] {
  const byTable = new Map<string, string[]>();
  for (const { table, column } of refilled ?? []) {
    byTable.set(table, [...(byTable.get(table) ?? []), column]);
  }
  return [...byTable].flatMap(([table, columns]) =>
    requiredAgain(
      table,
      columns,
      snapshot.tables.find(t => t.name === table),
      dialect,
      snapshot
    )
  );
}

/**
 * Says when a translated field leaves the config in the same change that adds a shared one, which
 * is how a rename into a shared field reads to a migration that sees names only. Its translations
 * are not moved: the new field is new to it, and the old one's values stay where they are.
 */
function warnOfRenamesIntoShared(
  { entity: c, kind }: TaggedConfigEntity,
  previousSnapshot: NextlySchemaSnapshot,
  history: TranslationRecords,
  dialect: SupportedDialect,
  warn: (message: string) => void
): void {
  if (!storesPerLanguage(c)) return;
  const prevMain = previousSnapshot.tables.find(t => t.name === c.tableName);
  const previous = previousTranslation(c, kind, previousSnapshot, history);
  if (!prevMain || !previous) return;
  const recorded = [...previous.columns];
  const columnOf = (field: MinimalConfigField) =>
    fieldToLocalizedColumnSpec(field, dialect, columnOriginOf(c, kind))?.name;
  const current = new Set(c.fields.map(columnOf));
  const gone = recorded.filter(name => !current.has(name));
  const onMain = new Set(prevMain.columns.map(col => col.name));
  const added = c.fields.filter(field => {
    const name = columnOf(field);
    return (
      !isFieldLocalized(field, true) &&
      name !== undefined &&
      !onMain.has(name) &&
      !recorded.includes(name)
    );
  });
  if (gone.length === 0 || added.length === 0) return;
  warn(
    `In "${c.slug}", translated ${gone.map(n => `"${n}"`).join(", ")} ${gone.length === 1 ? "is" : "are"} ` +
      `gone and shared ${added.map(f => `"${f.name}"`).join(", ")} ${added.length === 1 ? "is" : "are"} new. ` +
      `If one is a rename, this migration does not carry its translations over: keep the ` +
      `field's name while it stops being translated, and rename it in a later migration.`
  );
}

/** Says which leaving fields no migration file describes, so their storage is not checked. */
function warnOfUnknownShapes(
  slug: string,
  leaving: readonly LeavingField[],
  previousColumns: ReadonlyMap<string, LocalizedColumnSpec> | undefined,
  warn: (message: string) => void
): void {
  const unknown = leaving.filter(l => !previousColumns?.has(l.column.name));
  if (unknown.length === 0) return;
  const one = unknown.length === 1;
  warn(
    `No migration file describes how ${unknown.map(l => `"${l.field.name}"`).join(", ")} ` +
      `${one ? "is" : "are"} stored in "${slug}"'s translations, so this migration cannot ` +
      `check that ${one ? "its" : "their"} type stays the same as ${one ? "it stops" : "they stop"} ` +
      `being translated. If one also changed type, copying its values into the shared column ` +
      `can fail when the migration runs, after the files before it have: change the type and ` +
      `make it shared in separate migrations.`
  );
}

/**
 * Refuses the run when a leaving field cannot leave translation in one migration
 * (`refusalsForFieldsLeavingTranslation`), naming the steps that work, before any file is written.
 */
function assertFieldsMayLeaveTranslation(
  { entity: c, kind }: TaggedConfigEntity,
  leaving: readonly LeavingField[],
  previousColumns: ReadonlyMap<string, LocalizedColumnSpec> | undefined,
  dialect: SupportedDialect,
  /** Whose steps the refusal names: the Schema Builder's, or the config's and its CLI's. */
  surface: TranslationSurface
): void {
  const refusals = refusalsForFieldsLeavingTranslation({
    leaving: new Set(leaving.map(l => l.field.name)),
    newFields: c.fields,
    ...(previousColumns ? { previousColumns } : {}),
    dialect,
    builtBy: columnOriginOf(c, kind),
    surface,
  });
  refuseMigration(c, refusals);
}

/**
 * Refuses the run, before any file is written, with each refused field and the steps that work.
 * Nothing when `refusals` is empty.
 */
function refuseMigration(
  c: MinimalConfigEntity,
  refusals: LeavingTranslationRefusal[]
): void {
  if (refusals.length === 0) return;
  throw new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage: refusals.map(r => r.message).join(" "),
    publicData: { errors: refusals },
    logContext: { entity: c.slug, fields: refusals.map(r => r.path) },
  });
}

/**
 * Refuses the run when a shared field becomes translated in the same migration that changes how
 * it is stored (`refusalsForFieldsJoiningTranslation`). The column its value sits in now is the
 * previous snapshot's main-table column. The one it would have, kept shared, is built by the
 * builder that wrote that snapshot, from `asShared` (the entity with its joining fields shared),
 * so the two types compare as each was written.
 */
function assertFieldsMayJoinTranslation(
  asShared: TaggedConfigEntity,
  joining: readonly LeavingField[],
  prevMain: TableSpec | undefined,
  dialect: SupportedDialect,
  judgement: GenerateArgs["joiningJudgement"]
): void {
  const { entity: c, kind } = asShared;
  const sharedMain = buildDesiredSnapshotFromConfig(
    kind === "collection" ? [c] : [],
    kind === "single" ? [c] : [],
    kind === "fieldGroup" ? [c] : [],
    dialect
  ).tables.find(t => t.name === c.tableName);
  const typeIn = (table: TableSpec | undefined, column: string) =>
    table?.columns.find(col => col.name === column)?.type;
  const surface = judgement?.surface ?? "code";
  const { moved, narrowed } = judgement?.retries ?? {
    moved: new Set<string>(),
    narrowed: new Set<string>(),
  };
  // Reshaped only where the column it would have cannot hold every value the column it has holds,
  // by the one rule every judge of a move asks, with the snapshots' types alone.
  const reshaped = joining
    .filter(({ field, column }) => {
      const before = typeIn(prevMain, column.name);
      const after = typeIn(sharedMain, column.name);
      return (
        !moved.has(field.name) &&
        before !== undefined &&
        before !== after &&
        (after === undefined ||
          !moveKeepsEveryValue({ type: before }, { type: after }, dialect))
      );
    })
    .map(({ field }) => field.name);
  refuseMigration(c, [
    ...refusalsForFieldsJoiningTranslation({ reshaped, surface }),
    // A field an earlier apply already moved is a retry, judged as the push's
    // preflight judges it, by the field as it was and as it is: one the
    // change narrows is refused with how to finish the earlier change; one
    // whose new storage holds every old value is copied whole wherever the
    // file runs.
    ...refusalsForMovedJoinsNarrowed({
      narrowed: joining
        .map(({ field }) => field.name)
        .filter(name => moved.has(name) && narrowed.has(name)),
      surface,
    }),
  ]);
}

/**
 * The column rule an entity's tables are described by: a Builder entity's
 * (`settings.source === "builder"`) is the rule of the Builder creator that
 * builds its tables (a collection's and a Single's one, a field group's
 * another), and every other entity's is the code-first rule. On MySQL they
 * read an unstated text width differently, so describing a Builder table by
 * the code-first rule wrote a column the table never had. Every place a table
 * or a translated column is described asks this one question, and it is
 * answered by `builtByFor`, as `nextly migrate` and the runtime answer it.
 */
function columnOriginOf(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind
): ColumnOrigin {
  // The rule the push applies (`builtByFor`), so a Builder Single's or field group's table is
  // described as its Builder creator made it, here too, and no file plans narrowing its columns.
  return builtByFor(kind, entity.settings?.source === "builder");
}

/**
 * Stamp the snapshot's localization marker on a desired table.
 *
 * Records both that the entity is localized AND which columns its companion holds. The column
 * list is what makes a later DISABLE exact: it states what is really in the `_locales` table at
 * this point in time, so the disable brings back precisely those columns instead of guessing
 * from a config that has since changed.
 *
 * Recorded ONLY when the entity is localized, so a non-localized table's snapshot JSON is
 * byte-identical to what it was before this marker existed (no churn in committed snapshots).
 * The absent/`undefined` case is deliberately indistinguishable from a pre-marker snapshot —
 * both mean "we cannot prove this was localized", and the DISABLE planner only fires on an
 * explicit `true`, so an unknown never triggers a destructive transition.
 */
function withLocalizedMarker(
  table: TableSpec,
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  dialect: SupportedDialect
): TableSpec {
  if (!storesPerLanguage(entity)) return table;
  const builtBy = columnOriginOf(entity, kind);
  // `defaultLocale` does not affect column names, so any value works here.
  const spec = deriveCompanionSpec({
    builtBy,
    slug: entity.slug,
    dbName: entity.tableName,
    fields: entity.fields,
    dialect,
    defaultLocale: "en",
    collectionLocalized: true,
    status: publishesPerLanguage(entity),
  });
  // Each column is recorded with what it stores, so the migration that later removes or renames
  // one can still key the index its DOWN recreates the way this one keyed it.
  const unique = uniqueTranslatedColumns({
    fields: entity.fields,
    entityLocalized: true,
    dialect,
    builtBy,
  }).map(c =>
    c.kind === undefined ? c.column : { column: c.column, kind: c.kind }
  );
  const overlays = overlayColumnsOf(entity, kind, dialect);
  return {
    ...table,
    localized: true,
    ...(spec ? { localizedColumns: spec.columns.map(c => c.name) } : {}),
    ...(unique.length > 0 ? { uniqueLocalizedColumns: unique } : {}),
    ...(overlays.length > 0 ? { overlayColumns: overlays } : {}),
  };
}

/**
 * The containers of `entity` with an overlay column on its translations table: each repeater or
 * group keeping one structure in every language with text inside (`keepsTranslationsInside`), by
 * the same rule the runtime builds that table by (`deriveCompanionTableSpec`), a field group's too.
 */
function overlayContainersOf(
  entity: MinimalConfigEntity
): MinimalConfigEntity["fields"] {
  return entity.fields.filter(field =>
    keepsTranslationsInside(field as StructuredField, true)
  );
}

/** The overlay columns `entity`'s translations table holds, by name. */
function overlayColumnsOf(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  dialect: SupportedDialect
): string[] {
  return overlayContainersOf(entity).flatMap(field => {
    const column = fieldToLocalizedColumnSpec(
      field,
      dialect,
      columnOriginOf(entity, kind)
    );
    return column ? [column.name] : [];
  });
}

/**
 * The file adding the overlay columns `entity`'s translations table gains in this run: each
 * container that keeps text inside now and had no overlay column in the previous snapshot
 * (`overlayColumns`). Planned as a field added to translation is
 * (`planFieldAddedToTranslationMigration`), then each column seeded for the default language
 * from the main table: a container already holding text there (its entity turning translation
 * on, or a container starting to keep its text apart) has it copied whole into the default
 * language's overlay, which every read takes as that language's text (`overlayOf`), so no
 * language's first save leaves it without its text. Undefined when there is none.
 *
 * A container renamed (`renamed`) has its overlay column renamed, first, rather than a new one
 * added: every language's text is under the new name once the file has run.
 */
function overlaysEntryFor(
  entity: MinimalConfigEntity,
  kind: I18nTransitionKind,
  prevTable: TableSpec | undefined,
  dialect: SupportedDialect,
  defaultLocale: string,
  renamed: readonly CompanionRename[] = [],
  /** The columns the caller's moves add, ahead of this file, with every language's text in them. */
  movedIn: ReadonlySet<string> = new Set()
): CompanionPlanEntry | undefined {
  // An overlay already there, or a column the container held when it was translated whole, which
  // stays as its overlay (`fieldsLeavingTranslationIn` leaves it in place), or one a rename or a
  // move brings.
  const there = new Set([
    ...(prevTable?.overlayColumns ?? []),
    ...(prevTable?.localizedColumns ?? []),
    ...renamed.map(r => r.to),
    ...movedIn,
  ]);
  const builtBy = columnOriginOf(entity, kind);
  const added = overlayContainersOf(entity).filter(field => {
    const column = fieldToLocalizedColumnSpec(field, dialect, builtBy);
    return column != null && !there.has(column.name);
  });
  if (added.length === 0 && renamed.length === 0) return undefined;
  const renames = companionRenameStatements(
    `${entity.tableName}_locales`,
    renamed,
    dialect
  );
  const planned = planFieldAddedToTranslationMigration({
    slug: entity.slug,
    kind,
    tableName: entity.tableName,
    dialect,
    defaultLocale,
    status: publishesPerLanguage(entity),
    recorded: entity.fields.filter(f => isFieldLocalized(f, true)),
    added,
    builtBy,
  });
  // Renames alone: the file holds them and nothing else.
  if (added.length === 0) {
    return {
      spec: planned.spec,
      plan: {
        kind: "adds",
        spec: planned.spec,
        upSql: renames.up,
        downSql: renames.down,
      },
      entity: kind,
    };
  }
  // Seeded only from a container whose column the main table already had: one new in this run
  // has nothing there to copy.
  const onMain = new Set(prevTable?.columns.map(column => column.name) ?? []);
  const columns = added.flatMap(field => {
    const column = fieldToLocalizedColumnSpec(field, dialect, builtBy);
    return column && onMain.has(column.name) ? [column.name] : [];
  });
  const seed = buildOverlaySeedStatements(planned.spec, columns, {
    status: planned.spec.status === true,
  });
  // The renames first, so a column added beside them is added to the table as it stands once they
  // ran; the down undoes them last.
  return {
    spec: planned.spec,
    plan: {
      kind: "adds",
      spec: planned.spec,
      upSql: joinSql(
        renames.up,
        [planned.upSql, ...seed.map(statement => `${statement};`)].join("\n\n")
      ),
      downSql: joinSql(planned.downSql, renames.down),
    },
    entity: kind,
    ...(renamed.length === 0 ? { overlays: true as const } : {}),
  };
}

/** The renames of overlay columns accepted for `tableName`'s translations table. */
function overlayRenamesOf(
  renames: ReadonlyMap<string, readonly CompanionRename[]>,
  tableName: string
): CompanionRename[] {
  return (renames.get(tableName) ?? []).filter(r => r.overlay === true);
}

/**
 * Refuse, before any file is written, a run that turns an entity's translation off and changes its
 * table otherwise too (a field added, an index changed). The disable runs before the main file and
 * puts the table's columns back, and the runner runs the main file only over the table its snapshot
 * starts from, recording it as applied only where the table already is its target. With another
 * change to that table the main file would stand at neither end and be refused as drift once files
 * were written and the disable applied. In two runs each file starts where the last left the table.
 */
function refuseTurnOffBesideOtherChanges(
  operations: readonly Operation[],
  companionPlans: readonly CompanionPlanEntry[]
): void {
  for (const { spec, plan } of companionPlans) {
    if (plan.kind !== "disable") continue;
    if (!operations.some(op => operationTableName(op) === spec.mainTable)) {
      continue;
    }
    throw NextlyError.invalidInput({
      message:
        `"${spec.collection}" turns translation off and changes its table in other ways in the same ` +
        `migration, which cannot be applied in one run. Turn translation off on its own and run ` +
        `\`nextly migrate:create\`, then make the other changes and run it again.`,
      logContext: {
        reason: "translation-off-beside-other-changes",
        entity: spec.collection,
        table: spec.mainTable,
      },
    });
  }
}

/**
 * Remove the main-table `drop_column` operations that a companion ENABLE migration already
 * performs (create + seed + drop). Without this, the localized columns would be dropped twice
 * — once by the main migration's diff, once by the companion — and the second drop fails.
 *
 * The DISABLE transition is the mirror image: its SQL re-adds the columns to the main table
 * itself, so the diff's `add_column` ops for those same columns are stripped too (otherwise
 * the column is added twice and the second ALTER fails), and so are the `add_index` ops of the
 * unique indexes on them, which it creates once the values are back (`restoredIndexes`). The main
 * file's snapshot still records them: the table the disable leaves is that file's target.
 */
function stripRelocatedDrops(
  operations: Operation[],
  companionPlans: CompanionPlanEntry[]
): Operation[] {
  const relocated = new Set<string>();
  const restored = new Set<string>();
  const restoredIndexes = new Set<string>();
  for (const { spec, plan, restoredIndexes: indexes } of companionPlans) {
    // create-only has no main-table drops
    if (plan.kind === "enable") {
      for (const col of spec.columns) {
        relocated.add(`${spec.mainTable}::${col.name}`);
      }
    } else if (plan.kind === "disable") {
      // The disable SQL re-adds these columns itself (step 1 of buildLocalizationDownSql).
      for (const col of spec.columns) {
        restored.add(`${spec.mainTable}::${col.name}`);
      }
      // So are the unique indexes on them, once the values are back (`settingsAfterRestore`).
      for (const name of indexes ?? []) {
        restoredIndexes.add(`${spec.mainTable}::${name}`);
      }
    }
  }
  if (relocated.size === 0 && restored.size === 0) return operations;
  return operations.filter(op => {
    if (
      op.type === "drop_column" &&
      relocated.has(`${op.tableName}::${op.columnName}`)
    ) {
      return false;
    }
    if (
      op.type === "add_column" &&
      restored.has(`${op.tableName}::${op.column.name}`)
    ) {
      return false;
    }
    if (
      op.type === "add_index" &&
      restoredIndexes.has(`${op.tableName}::${op.index.name}`)
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Build a NextlySchemaSnapshot from the config's collections + singles +
 * components. Each entity becomes a TableSpec via the shared
 * buildDesiredTableFromFields helper used by the apply pipeline — keeps
 * the desired-snapshot shape consistent across consumers.
 *
 * F11 PR 4: exported (was internal in PR 3) so `migrate:check` can build
 * the desired snapshot for the drift check without spinning up the full
 * generateMigration orchestrator.
 */
export function buildDesiredSnapshotFromConfig(
  collections: MinimalConfigEntity[],
  singles: MinimalConfigEntity[],
  components: MinimalConfigEntity[],
  dialect: SupportedDialect,
  /**
   * The tables as the last migration left them. A field a plugin's scope
   * holds back from a type switched off keeps its column while these have it
   * (`kept-scope-fields.ts`). Omitted, nothing held back is kept.
   */
  existing?: NextlySchemaSnapshot,
  /**
   * Whether a field a plugin's scope holds back keeps its column from `existing`. A caller that keeps
   * them itself, and releases them when asked (`withKeptScopeFieldsOf`), reads `existing` for the
   * field groups' discriminators alone.
   */
  options: { keepHeldBack?: boolean } = {}
): NextlySchemaSnapshot {
  const tables: TableSpec[] = [];
  const kept = columnsByTable(
    options.keepHeldBack === false
      ? { tables: [] }
      : (existing ?? { tables: [] }),
    dialect
  );
  // Each field group's discriminator, read off the table as the last migration recorded it: the
  // storage migration renames a group's column whatever its table is called, so the name alone
  // cannot say which one an existing table has (`chooseTypeColumns`).
  const recordedTypeColumns = typeColumnsAsRecorded(
    existing,
    components,
    dialect
  );
  for (const entity of collections) {
    const c = withKeptScopeFields("collection", entity, kept);
    // Why: forward the entity's Draft/Published flag so the snapshot
    // includes the system status column when enabled. Mirrors the same
    // forwarding pushschema-pipeline.ts already does for the diff path.
    // `localized` omits translatable columns (they live in the companion).
    tables.push(
      withLocalizedMarker(
        buildDesiredTableFromFields(c.tableName, c.fields, dialect, {
          builtBy: columnOriginOf(c, "collection"),
          hasStatus: c.status === true,
          localized: storesPerLanguage(c),
          ...(c.indexes !== undefined ? { indexes: c.indexes } : {}),
        }),
        c,
        "collection",
        dialect
      )
    );
  }
  for (const entity of singles) {
    const c = withKeptScopeFields("single", entity, kept);
    // i18n: singles localize identically to collections — the companion is
    // `single_<slug>_locales` (deriveCompanionSpec derives it from the table name).
    // Omit translatable columns from the main table; the companion (planned below)
    // holds them.
    tables.push(
      withLocalizedMarker(
        buildDesiredTableFromFields(c.tableName, c.fields, dialect, {
          builtBy: columnOriginOf(c, "single"),
          hasStatus: c.status === true,
          localized: storesPerLanguage(c),
          ...(c.indexes !== undefined ? { indexes: c.indexes } : {}),
        }),
        c,
        "single",
        dialect
      )
    );
  }
  for (const c of components) {
    // Components use the component builder (system columns _parent_id,
    // _parent_table, _parent_field, _order, _component_type — not the
    // collection slug/title), matching what the apply pipeline builds. Using
    // the collection builder here produced a snapshot that diverged from the
    // real component table and broke `migrate:resolve --applied`.
    // i18n: a localized component omits its translatable columns too — they live
    // in the companion `comp_<slug>_locales` (planned below).
    tables.push(
      withLocalizedMarker(
        buildDesiredTableFromComponentFields(c.tableName, c.fields, dialect, {
          builtBy: columnOriginOf(c, "fieldGroup"),
          localized: storesPerLanguage(c),
          // The discriminator the table carries as the last migration left it, and for a table
          // no migration has made yet, the one it is created with under its name.
          typeColumn: recordedTypeColumns.get(c.tableName),
        }),
        c,
        "fieldGroup",
        dialect
      )
    );
  }
  return { tables };
}

/**
 * The renames a file applies: a main-table column's, a translations-table column's and a
 * field-group field's. Answers giving a field two names are refused before the file is planned
 * (`refuseColumnRenamedTwice`), so every accepted one is applied.
 */
function renamesApplied(
  decisions: readonly RenameDecision[],
  companionRenames: ReadonlyMap<string, readonly CompanionRename[]>,
  fieldGroupRenames: number
): number {
  let applied = fieldGroupRenames;
  for (const d of decisions) if (d.accepted) applied += 1;
  for (const renames of companionRenames.values()) applied += renames.length;
  return applied;
}

/**
 * Replace accepted (drop_column, add_column) pairs with a rename_column
 * op. Declined decisions and unmatched ops pass through unchanged.
 *
 * Accepted decisions that give one column two names, or two columns one
 * name, are refused before anything is written (`refuseColumnRenamedTwice`).
 * The rename detector offers every drop with every add of a table, so
 * accepting every pair (`--accept-renames`) of a table that removes or adds
 * more than one field gives such answers. Keeping the first accepted of
 * them, as this once did, applied the alphabetical pairing and put each
 * field's values under another's name without a word.
 */
function applyRenameDecisions(
  ops: Operation[],
  decisions: RenameDecision[],
  dialect: SupportedDialect,
  previousSnapshot?: NextlySchemaSnapshot
): Operation[] {
  const accepted = decisions.filter(d => d.accepted);
  if (accepted.length === 0) return ops;
  refuseColumnRenamedTwice(accepted.map(d => d.candidate));

  const acceptedDrops = new Set(
    accepted.map(d => `${d.candidate.tableName}::${d.candidate.fromColumn}`)
  );
  const acceptedAdds = new Set(
    accepted.map(d => `${d.candidate.tableName}::${d.candidate.toColumn}`)
  );

  // Filter out the matching drop_column / add_column pairs. TS narrows
  // `op` from the discriminated union via `op.type === "drop_column"`,
  // so no explicit cast is needed.
  // The collapsed `add_column` is the ONLY statement of what the repaired column must end up being —
  // its nullability and its default. Dropping it without keeping that is what let a generated repair
  // leave the column nullable and defaultless while its own snapshot declared otherwise.
  const consumedTarget = new Map<string, ColumnSpec>();

  const remaining: Operation[] = [];
  for (const op of ops) {
    if (op.type === "drop_column") {
      if (acceptedDrops.has(`${op.tableName}::${op.columnName}`)) {
        continue;
      }
    }
    if (op.type === "add_column") {
      if (acceptedAdds.has(`${op.tableName}::${op.column.name}`)) {
        consumedTarget.set(`${op.tableName}::${op.column.name}`, op.column);
        continue;
      }
    }
    remaining.push(op);
  }

  // Append rename_column ops for each effective acceptance, each followed by the type change it
  // needs.
  //
  // 🔴 The conversion belongs here rather than only in the apply pipeline. A rename moves the column
  // without changing what it is, so a generated migration carrying the rename alone leaves the old
  // type under the new name — the UP writes `text` where the snapshot and the runtime expect JSON,
  // and the DOWN omits the reverse. Emitted as an OPERATION rather than as SQL because everything
  // downstream already understands one: `generateSQL` renders it for the dialect, and
  // `buildInverseOperations` inverts it for the DOWN.
  //
  // `conversionForRename` is the same function the apply pipeline asks, so a repair written to a
  // file and one applied against a live database cannot disagree about what the column becomes.
  const renames: Operation[] = [];
  for (const d of accepted) {
    const c = d.candidate;
    const renameOp: RenameColumnOp = {
      type: "rename_column",
      tableName: c.tableName,
      fromColumn: c.fromColumn,
      toColumn: c.toColumn,
      fromType: c.fromType,
      toType: c.toType,
    };
    renames.push(renameOp);

    const target = consumedTarget.get(`${c.tableName}::${c.toColumn}`);
    const sourceColumn = previousSnapshot?.tables
      .find(t => t.name === c.tableName)
      ?.columns.find(col => col.name === c.fromColumn);
    renames.push(
      ...conversionForRename(renameOp, dialect, {
        target: target
          ? { nullable: target.nullable, default: target.default }
          : undefined,
        // Read from the snapshot rather than from the drop, which records only a type. A generated
        // DOWN needs this to put the column back as it was, and nothing else in the operation list
        // carries it.
        source: sourceColumn
          ? { nullable: sourceColumn.nullable, default: sourceColumn.default }
          : undefined,
      })
    );
  }

  // Nothing was collapsed, so the diff's own ordering already holds and the
  // list is returned untouched. Partitioning here regardless would produce the
  // same array only for as long as diffSnapshots keeps emitting add_index
  // last, which makes this function silently depend on that contract.
  if (renames.length === 0) return remaining;

  // An index the renamed column already carries is carried BY the rename: every dialect renames the
  // column inside the index. The diff, seeing the collapsed add's index under the same name with a
  // new column, plans to create it again — which MySQL refuses as a duplicate key and PostgreSQL
  // skips with IF NOT EXISTS — and, for a name Nextly manages, to drop the old one first, which would
  // leave the table with no index at all once the create is gone. When the new index is exactly the
  // previous one with the column renamed, both are dropped from the plan and the rename keeps it.
  const carried = indexesCarriedByRenames(
    accepted.map(d => d.candidate),
    previousSnapshot
  );
  const keptByRename = new Set(
    remaining.flatMap(op =>
      op.type === "add_index" &&
      carried.get(`${op.tableName}::${op.index.name}`) === indexShape(op.index)
        ? [`${op.tableName}::${op.index.name}`]
        : []
    )
  );
  // Placed first and filtered after: the kept index's create is what the renames are placed ahead
  // of, so taking it out first would push them past a check that names the new column.
  const placed = placeRenames(remaining, renames);
  return keptByRename.size === 0
    ? placed
    : placed.filter(
        op =>
          !(
            (op.type === "add_index" || op.type === "drop_index") &&
            keptByRename.has(`${op.tableName}::${op.index.name}`)
          )
      );
}

/**
 * The indexes on renamed columns, keyed by table and name, each with its shape as it reads once
 * the renames have run (`indexShape`).
 */
function indexesCarriedByRenames(
  renamed: readonly RenameCandidate[],
  previousSnapshot: NextlySchemaSnapshot | undefined
): Map<string, string> {
  const carried = new Map<string, string>();
  for (const table of previousSnapshot?.tables ?? []) {
    const onTable = renamed.filter(c => c.tableName === table.name);
    if (onTable.length === 0) continue;
    const newName = (column: string): string =>
      onTable.find(c => c.fromColumn === column)?.toColumn ?? column;
    for (const index of table.indexes ?? []) {
      if (!index.columns.some(column => newName(column) !== column)) continue;
      carried.set(
        `${table.name}::${index.name}`,
        indexShape({ ...index, columns: index.columns.map(newName) })
      );
    }
  }
  return carried;
}

/** What an index is, beyond its name: the same text for two indexes that index alike. */
function indexShape(index: IndexSpec): string {
  return JSON.stringify([
    index.columns,
    index.unique,
    index.where ?? null,
    index.expression ?? null,
  ]);
}

/** The operations with the renames placed ahead of the index tail. */
function placeRenames(
  remaining: Operation[],
  renames: Operation[]
): Operation[] {
  // The renames land ahead of the index tail, not at the very end. Collapsing a
  // (drop_column, add_column) pair removes the statement that would have
  // created the new column, so an index declared on it can only be created
  // once the rename has produced that name — otherwise the generated UP reads
  // `CREATE INDEX ... (image); RENAME COLUMN hero_image TO image` and fails on
  // a column that does not exist yet.
  //
  // Inserted before the FIRST add_index rather than filtering add_index out,
  // so the tail keeps the order the diff chose. That tail can end with an index
  // drop the diff deliberately placed after its replacement's creation, and
  // hoisting the renames past it would reorder the two.
  const firstAddIndex = remaining.findIndex(op => op.type === "add_index");
  if (firstAddIndex === -1) return [...remaining, ...renames];

  return [
    ...remaining.slice(0, firstAddIndex),
    ...renames,
    ...remaining.slice(firstAddIndex),
  ];
}

/**
 * Test seam: expose `applyRenameDecisions` for unit tests so we can
 * verify the rename-collapsing logic without spawning the full pipeline.
 */
export function applyRenameDecisionsForTest(
  ops: Operation[],
  decisions: RenameDecision[],
  dialect: SupportedDialect = "postgresql",
  previousSnapshot?: NextlySchemaSnapshot
): Operation[] {
  return applyRenameDecisions(ops, decisions, dialect, previousSnapshot);
}

/*
 * The entity tables a migration would drop. Here, beside the snapshot they
 * are read from: most runs drop none, so `migrate:create` asks this first and
 * loads the check that judges them (`removed-collections`), with the readers
 * it needs, only when there is something to judge.
 */
/** Every collection's table starts with this, whatever its slug or `dbName`. */
export const COLLECTION_TABLE_PREFIX = "dc_";
/** Every Single's table starts with this, whatever its slug or `dbName`. */
export const SINGLE_TABLE_PREFIX = "single_";

/** The tables a migration would drop, by the kind of entity each belongs to. */
export interface RemovedEntityTables {
  collections: string[];
  singles: string[];
  fieldGroups: string[];
}

/**
 * The system columns every field-group table carries, all of them: its parent's id, table and
 * field, and its order among them.
 */
const FIELD_GROUP_SIGNATURE = [
  STORAGE_FORMAT.columns.parentId,
  STORAGE_FORMAT.columns.parentTable,
  STORAGE_FORMAT.columns.parentField,
  STORAGE_FORMAT.columns.order,
];

/**
 * Whether a table is a field group's: carrying the whole set of system columns every field-group
 * table has, or named with the field-group prefix. The columns are asked first: a field group
 * named through the `dbName` it once accepted keeps the table its author chose, which may carry any
 * prefix, a collection's or a Single's included, but no collection or Single has those columns (a
 * field name starts with a letter), and a column a plugin or the app contributes is one name, not
 * the whole set.
 */
function isFieldGroupTable(table: TableSpec): boolean {
  const columns = new Set(table.columns.map(column => column.name));
  if (FIELD_GROUP_SIGNATURE.every(column => columns.has(column))) return true;
  return table.name.startsWith(STORAGE_FORMAT.tablePrefix);
}

/** The tables the statements the caller adds drop: a Schema Builder save's own. */
function tablesDroppedByCaller(args: GenerateArgs): Set<string> {
  const up = args.appendedStatements?.up;
  return new Set(
    [...(up?.first ?? []), ...(up?.last ?? [])].flatMap(statement =>
      storedNamesDroppedIn(statement, args.dialect)
    )
  );
}

/**
 * The entity tables the latest snapshot holds that the configuration no
 * longer declares: the tables the next migration would drop, each by the
 * prefix its kind of entity names it with, and a field group's by its columns
 * where its name has no prefix (`isFieldGroupTable`). A removed entity's
 * translation and junction tables are among them, under the same prefix.
 */
export function removedEntityTables(input: {
  previous: NextlySchemaSnapshot;
  collections: MinimalConfigEntity[];
  singles: MinimalConfigEntity[];
  components: MinimalConfigEntity[];
  dialect: SupportedDialect;
}): RemovedEntityTables {
  const desired = new Set(
    buildDesiredSnapshotFromConfig(
      input.collections,
      input.singles,
      input.components,
      input.dialect
    ).tables.map(table => table.name)
  );
  const removed = input.previous.tables.filter(
    table => !desired.has(table.name)
  );
  const names = (tables: readonly TableSpec[]) => tables.map(t => t.name);
  const fieldGroups = removed.filter(isFieldGroupTable);
  const others = removed.filter(t => !fieldGroups.includes(t));
  return {
    collections: names(
      others.filter(t => t.name.startsWith(COLLECTION_TABLE_PREFIX))
    ),
    singles: names(others.filter(t => t.name.startsWith(SINGLE_TABLE_PREFIX))),
    fieldGroups: names(fieldGroups),
  };
}

/**
 * The entities the latest snapshot records and the config no longer declares, each by the table its
 * name gives it: what a dropped table is named as, where it is one. An entity named through a
 * `dbName` is not matched, and its drop is listed without a reason rather than with a guess.
 */
function removedEntitiesOf(
  args: GenerateArgs,
  recorded: EntitySettingsRecord | undefined,
  recordedTables: ReadonlySet<string>
): RemovedEntity[] {
  if (recorded === undefined) return [];
  const gone = (
    record: Record<string, unknown>,
    declared: readonly MinimalConfigEntity[]
  ) => Object.keys(record).filter(slug => !declared.some(e => e.slug === slug));
  return [
    ...gone(recorded.collections, args.collections).map(slug => ({
      kind: "collection" as const,
      slug,
      table: resolveCollectionTableName(slug),
    })),
    ...gone(recorded.singles, args.singles).map(slug => ({
      kind: "Single" as const,
      slug,
      table: resolveSingleTableName({ slug }),
    })),
    ...gone(recorded.fieldGroups, args.components).map(slug => ({
      kind: "field group" as const,
      slug,
      table: recordedFieldGroupTable(slug, table => recordedTables.has(table)),
    })),
  ];
}

/**
 * Where an entity comes from, as its registry row will say: the provenance its declaration
 * records (`plugin:<name>` for a plugin's), else the source its record was written under.
 */
function provenanceOf(entry: RecordedEntitySettings): string {
  const declared = entry.settings.source;
  return typeof declared === "string" ? declared : entry.source;
}

/**
 * The collections and Singles a migration is planned against, each with every table it owns
 * (`coveredEntity`): those the config declares, by the table it gives them, and those the latest
 * snapshot records, by the table their recorded declaration names (its `dbName`, else its slug).
 * A declared entity's fields are the config's and the snapshot's together, so a junction whose
 * field the config just removed is still known as the entity's; and one whose recorded table
 * differs from its declared one is also known by the recorded table, which the migration drops,
 * with the recorded fields, which then belong to that table alone. A plugin's entity, or Nextly's
 * own, is kept `excluded`, so its main table is still no other entity's, unless `everySource` asks
 * whose each table is rather than what a consent reaches.
 */
export function coveredEntitiesOf(
  args: GenerateArgs,
  recorded: EntitySettingsRecord | undefined,
  recordedTables?: ReadonlySet<string>,
  { everySource = false }: { everySource?: boolean } = {}
): CoveredEntity[] {
  const sourceOf = (entry: RecordedEntitySettings | undefined) =>
    entry === undefined || everySource ? {} : { source: provenanceOf(entry) };
  const of = (
    kind: CoveredEntity["kind"],
    declared: readonly MinimalConfigEntity[],
    record: Record<string, RecordedEntitySettings> | undefined,
    tableOf: (slug: string, dbName: string | undefined) => string
  ): CoveredEntity[] => {
    const fieldsOf = (entry: RecordedEntitySettings | undefined): unknown[] =>
      Array.isArray(entry?.settings.fields) ? entry.settings.fields : [];
    const recordedTable = (slug: string, entry: RecordedEntitySettings) => {
      const dbName = entry.settings.dbName;
      return tableOf(slug, typeof dbName === "string" ? dbName : undefined);
    };
    const entities = declared.map(entity => {
      // The recorded fields join the declared ones only under the same table: under a new one,
      // the recorded declaration is the old table's, kept below as the entity that owns what the
      // old table's fields name, as the registry row `nextly migrate` reads still does.
      const entry = record?.[entity.slug];
      const sameTable =
        entry !== undefined &&
        recordedTable(entity.slug, entry).toLowerCase() ===
          entity.tableName.toLowerCase();
      return coveredEntity({
        kind,
        slug: entity.slug,
        tableName: entity.tableName,
        fields: [...entity.fields, ...(sameTable ? fieldsOf(entry) : [])],
        ...sourceOf(entity.settings),
      });
    });
    for (const [slug, entry] of Object.entries(record ?? {})) {
      const table = recordedTable(slug, entry);
      const current = declared.find(entity => entity.slug === slug);
      if (current?.tableName.toLowerCase() === table.toLowerCase()) continue;
      entities.push(
        coveredEntity({
          kind,
          slug,
          tableName: table,
          fields: fieldsOf(entry),
          ...sourceOf(entry),
        })
      );
    }
    return entities;
  };
  return [
    ...of(
      "collection",
      args.collections,
      recorded?.collections,
      (slug, dbName) => resolveCollectionTableName(slug, dbName)
    ),
    ...of("single", args.singles, recorded?.singles, (slug, dbName) =>
      resolveSingleTableName({ slug, dbName })
    ),
    // A field group's table is the one its record names (an earlier release let it choose one),
    // else the one its slug gives, under the naming the last snapshot records it by: after the
    // field-group storage migration, `fg_` in place of `comp_`.
    ...of(
      "fieldGroup",
      args.components,
      recorded?.fieldGroups,
      (slug, dbName) => {
        // A table an earlier release let the field group name keeps that name through the
        // storage migration.
        if (dbName !== undefined) return dbName;
        return recordedFieldGroupTable(
          slug,
          table => recordedTables?.has(table) === true
        );
      }
    ),
  ];
}

/**
 * Test seam for the candidate-detection step.
 */
export function buildDesiredSnapshotFromConfigForTest(
  collections: MinimalConfigEntity[],
  singles: MinimalConfigEntity[],
  components: MinimalConfigEntity[],
  dialect: SupportedDialect
): NextlySchemaSnapshot {
  return buildDesiredSnapshotFromConfig(
    collections,
    singles,
    components,
    dialect
  );
}

export type { RenameCandidate };

/**
 * The discriminator each field group's table holds as the newest migration recorded it
 * (`chooseTypeColumns`): `_field_group_type` on a table the history moved to the current names,
 * and a table no migration made yet takes its name's. What the app stream compiles a contribution
 * to a field group against, for `migrate:create` and `migrate:check` alike.
 */
export function typeColumnsAsRecorded(
  snapshot: NextlySchemaSnapshot | undefined,
  components: readonly Pick<MinimalConfigEntity, "tableName">[],
  dialect: SupportedDialect
): Map<string, string> {
  return chooseTypeColumns(
    (snapshot?.tables ?? []).map(table => ({
      table: table.name,
      columns: table.columns.map(column => column.name),
    })),
    components.map(component => component.tableName),
    dialect === "mysql"
      ? identifierCaseRules({ dialect, lowerCaseTableNames: 1 })
      : identifierCaseRules({ dialect })
  );
}
