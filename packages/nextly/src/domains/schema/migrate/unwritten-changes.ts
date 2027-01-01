/**
 * What the declared schema holds that no migration records yet: the one
 * comparison `nextly migrate`, the production boot step and `migrate:check`
 * make before anything runs, so none of them reports a database as up to date
 * while the configuration is ahead of its migrations.
 *
 * It compares two end states, never a history: the declared schema, compiled
 * as `migrate:create` compiles it (`appMigrationInputs`: the configuration,
 * the plugins, the Schema Builder's entities and the app's extension tables),
 * with the newest snapshot in the build's migration folder. Everything a
 * snapshot records is compared, in both directions:
 *
 * - the tables: each table, column, index, check and key added, removed or
 *   changed (its type, size, whether it is required or unique, its default, a
 *   relation);
 * - the settings of each collection, Single and field group;
 * - the permissions the app and each plugin declare.
 *
 * A snapshot written before snapshots recorded settings or permissions says
 * nothing about them, so its silence is never a difference. There the
 * settings and permissions are compared with what the database's first run on
 * this release recorded of them, once and for good (the registry record's
 * rows and owned permissions), and nothing is named before that run.
 *
 * **Runtime restriction (F11):** CLI and boot only; never import from runtime
 * code.
 *
 * @module domains/schema/migrate/unwritten-changes
 */
import { CliError } from "../../../cli/errors";
import {
  perLanguageDriftNext,
  perLanguageMoveWhy,
  type PerLanguageMove,
} from "../../i18n/per-language-move-guidance";
import {
  appMigrationInputs,
  type AppMigrationInputsArgs,
} from "../migrate-create/app-migration-inputs";
import {
  permissionChanges,
  type OwnerPermissions,
  type PermissionChange,
  type PermissionRecord,
} from "../migrate-create/declared-permissions";
import {
  lostFieldSettingsAdvice,
  settingsChangesFor,
  type EntitySettingsChange,
} from "../migrate-create/entity-settings";
import {
  type MinimalConfigEntity,
  operationTableName,
} from "../migrate-create/generate";
import type { SnapshotFile } from "../migrate-create/snapshot-io";
import {
  type BesideFile,
  madeByMigrate,
  pendingChangeLines,
  type PendingChanges,
  recordsForTheFirstTime,
} from "../pending/pending-changes";
import { pendingChanges } from "../pending/plan-pending";
import type {
  ChangeColumnCollationOp,
  Operation,
} from "../pipeline/diff/types";

import { unverifiableHandWritten } from "./hand-written-history";

/** The declared entities, as `migrate:create` generates from them. */
export interface DeclaredEntities {
  collections: readonly MinimalConfigEntity[];
  singles: readonly MinimalConfigEntity[];
  components: readonly MinimalConfigEntity[];
}

/**
 * What the database records of the settings and permissions, for a newest
 * snapshot that predates recording them. Absent before the database's first
 * run on this release has recorded them, which names nothing.
 */
export interface RecordedInDatabase {
  /**
   * The entities whose registry row the writer would rewrite from the
   * declared settings: each one's settings differ from what is recorded.
   */
  settingsDiffer?: readonly EntitySettingsChange[];
  /**
   * The app's and each plugin's permissions, by owner: as the registry record
   * kept them, or, where the database has no such record of them, the live
   * ones not orphaned.
   */
  permissions?: Pick<PermissionRecord, "app" | "plugins">;
  /**
   * Every permission slug a registry record kept, where it was written before
   * owners were kept. A declared permission not among them was added since;
   * one removed cannot be named, since a slug alone does not say whose it was.
   */
  permissionSlugs?: readonly string[];
}

/** Everything the declared schema holds that the newest snapshot does not. */
export interface UnwrittenChanges {
  /** Each table change, in the diff's order. */
  tables: readonly Operation[];
  /** Each file `migrate:create` would write beside the main migration, a translations one. */
  beside: readonly BesideFile[];
  settings: readonly EntitySettingsChange[];
  /** Only an app's or a plugin's permissions added or removed. */
  permissions: readonly Extract<PermissionChange, { kind: "owner" }>[];
  /** Whether the folder holds no snapshot at all. */
  noSnapshot: boolean;
  /**
   * The text-like fields whose column drops in `tables` are moves to their per-language table,
   * not values removed (`perLanguageMovesIn`). Absent or empty, no drop is such a move.
   */
  perLanguageMoves?: readonly PerLanguageMove[];
  /**
   * Whether `migrate:create` would record settings or permissions the newest snapshot predates
   * recording (`recordsForTheFirstTime`): a notice, never a change.
   */
  settingsNotRecorded?: boolean;
  /**
   * The files `migrate:create` would write beside the main migration that nothing declared since the
   * newest snapshot asks for (`besideNotRecorded`): a notice, never a change.
   */
  besideNotRecorded?: readonly BesideFile[];
  /**
   * The collation moves `migrate:create` would write for columns the newest snapshot records with no
   * collation (`collationsNotRecorded`): a notice, never a change.
   */
  collationsNotRecorded?: readonly ChangeColumnCollationOp[];
  /**
   * The hand-written migrations no snapshot accounts for as they are now
   * (`unverifiableHandWritten`), each named by the file that runs on the dialect, in the order they
   * run. Present only where there is one, and then every list above is empty: the newest snapshot
   * is not the schema the migrations make, so no difference from it is a change no migration
   * records.
   */
  unverifiable?: readonly string[];
}

/** Whether `changes` names nothing. */
export function nothingUnwritten(changes: UnwrittenChanges): boolean {
  return (
    changes.tables.length === 0 &&
    changes.beside.length === 0 &&
    changes.settings.length === 0 &&
    changes.permissions.length === 0
  );
}

/** Whether `changes` names settings and nothing else, a refusal of its own. */
export function settingsAlone(changes: UnwrittenChanges): boolean {
  return (
    changes.settings.length > 0 &&
    changes.tables.length === 0 &&
    changes.beside.length === 0 &&
    changes.permissions.length === 0
  );
}

/**
 * Whether `changes` names anything besides its per-language moves: a move is the translations file
 * of its table, or the drop of a column it moves where no file takes that drop.
 */
export function changesBesideMoves(changes: UnwrittenChanges): boolean {
  const moves = changes.perLanguageMoves ?? [];
  const tables = new Set(moves.map(move => move.table));
  const columns = new Set(
    moves.flatMap(move => move.columns.map(column => `${move.table}.${column}`))
  );
  return (
    changes.settings.length > 0 ||
    changes.permissions.length > 0 ||
    changes.beside.some(
      file => file.kind !== "translations table" || !tables.has(file.table)
    ) ||
    changes.tables.some(
      op =>
        op.type !== "drop_column" ||
        !columns.has(`${op.tableName}.${op.columnName}`)
    )
  );
}

/**
 * The declared schema compared with the newest snapshot (`latest`, null where
 * the folder has none): the table changes as `migrate:create` plans them
 * (`pending`, from `pendingChanges`), and the settings and permissions, which
 * an older snapshot's silence never names. Pure: every input is read by the
 * caller.
 */
export function compareWithNewestSnapshot(args: {
  /** What `migrate:create` would write: the table changes, which drops are moves, permissions. */
  pending: Pick<
    PendingChanges,
    "tables" | "diffed" | "beside" | "perLanguageMoves" | "permissions"
  >;
  entities: DeclaredEntities;
  permissions: PermissionRecord;
  latest: { data: SnapshotFile; template?: true } | null;
  /** What the database records, read only where the newest snapshot predates a record. */
  recorded?: RecordedInDatabase;
  /**
   * Whether the caller reads the database (`nextly migrate`, a production start), whose first run
   * records the declared permissions itself. Not `migrate:check`, which reads none.
   */
  readsDatabase?: boolean;
}): UnwrittenChanges {
  const { entities, latest, pending } = args;
  const settings = settingsDifferences(entities, latest, args.recorded);
  const notRecorded = besideNotRecorded({
    pending,
    latest,
    entities,
    settings,
  });
  const tables = recordsTranslationsTables(latest)
    ? pending.tables
    : pending.diffed;
  const unrecorded = collationsNotRecorded(tables, latest);
  const unrecordedOps = new Set<Operation>(unrecorded);
  return {
    // With no file of the translations tables named, what one does to the main table is named
    // itself: the snapshot does record that table. A collation the snapshot never recorded is a
    // notice of its own, not one of them.
    tables: tables.filter(op => !unrecordedOps.has(op)),
    ...(unrecorded.length === 0 ? {} : { collationsNotRecorded: unrecorded }),
    beside: pending.beside.filter(file => !notRecorded.includes(file)),
    ...(notRecorded.length === 0 ? {} : { besideNotRecorded: notRecorded }),
    settings,
    // With no snapshot at all, a command that reads no database names the permissions the first
    // migration records, as `migrate:create` writes them; a database's first `nextly migrate`
    // records the declared ones itself, so for it they are no change.
    permissions:
      latest === null && args.readsDatabase !== true
        ? pending.permissions.filter(
            (change): change is Extract<PermissionChange, { kind: "owner" }> =>
              change.kind === "owner"
          )
        : permissionDifferences(args.permissions, latest, args.recorded),
    noSnapshot: latest === null,
    perLanguageMoves: pending.perLanguageMoves,
  };
}

/**
 * The collation moves in `tables` whose column the newest snapshot records with no collation at all.
 *
 * A snapshot written before collations were recorded says nothing about any column's collation, and
 * `migrate:create` reads that silence as the table's default (`withUnrecordedCollations`), so its next
 * file moves a column a release now declares with one (MySQL's `slug`). The configuration did not
 * change, so, as with settings and permissions such a snapshot predates, its silence is never a
 * difference here: `nextly migrate`, a production start and `migrate:check` give a notice and carry
 * on. A collation the snapshot does record, the table's default included, is compared as before.
 */
function collationsNotRecorded(
  tables: readonly Operation[],
  latest: { data: SnapshotFile } | null
): ChangeColumnCollationOp[] {
  if (latest === null) return [];
  const recorded = new Map(
    latest.data.snapshot.tables.map(table => [
      table.name,
      new Map(table.columns.map(column => [column.name, column])),
    ])
  );
  return tables.filter((op): op is ChangeColumnCollationOp => {
    if (op.type !== "change_column_collation") return false;
    // Only a column the snapshot holds and says nothing of: one it lacks is no silence of its.
    const column = recorded.get(op.tableName)?.get(op.columnName);
    return column !== undefined && column.collation === undefined;
  });
}

/** The list of `DeclaredEntities` each kind of entity's settings are recorded under. */
const DECLARED_LIST = {
  collection: "collections",
  single: "singles",
  fieldGroup: "components",
} as const;

/**
 * The files beside the main migration that are no change of what the newest snapshot recorded.
 *
 * - Over a snapshot that does not say what the translations tables hold: each `nextly migrate` makes
 *   (`madeByMigrate`).
 * - Over one that does: only what a repeater's or group's text is kept in, where nothing declared of
 *   its entity changed, neither a setting nor its main table. A release that keeps such text apart
 *   asks for it under an unchanged declaration, and `nextly migrate` makes it and records nothing.
 *   Every other file is a change.
 */
function besideNotRecorded(args: {
  pending: Pick<PendingChanges, "beside" | "diffed">;
  latest: { data: SnapshotFile; template?: true } | null;
  entities: DeclaredEntities;
  settings: readonly EntitySettingsChange[];
}): BesideFile[] {
  const { pending, latest, entities } = args;
  if (latest === null) return [];
  if (!recordsTranslationsTables(latest)) {
    return pending.beside.filter(madeByMigrate);
  }
  const changed = new Set([
    ...pending.diffed.map(operationTableName),
    ...args.settings.flatMap(change =>
      entities[DECLARED_LIST[change.kind]]
        .filter(entity => entity.slug === change.slug)
        .map(entity => entity.tableName)
    ),
  ]);
  return pending.beside.filter(
    file =>
      file.overlays === true && madeByMigrate(file) && !changed.has(file.table)
  );
}

/**
 * Whether the newest snapshot is read as saying what the translations tables hold. One that records
 * the entities' settings is, and so is a template's, read as what its entities were made with; with
 * no snapshot at all nothing was made. One that records no settings, a baseline or one written before
 * them, says neither what was declared nor what was made. It is no word on the database: `nextly
 * migrate` makes a translations table, its columns and its indexes, and records nothing.
 */
function recordsTranslationsTables(
  latest: { data: SnapshotFile; template?: true } | null
): boolean {
  return (
    latest === null ||
    latest.template === true ||
    latest.data.entities !== undefined
  );
}

/**
 * The settings changes: against the newest snapshot's record, or, where it
 * predates the record, the registry's. With no snapshot at all every entity is
 * new, which its tables already name.
 */
function settingsDifferences(
  entities: DeclaredEntities,
  latest: { data: SnapshotFile } | null,
  recorded: RecordedInDatabase | undefined
): readonly EntitySettingsChange[] {
  if (latest === null) return [];
  if (latest.data.entities === undefined) return recorded?.settingsDiffer ?? [];
  return settingsChangesFor(entities, latest.data.entities);
}

/**
 * The app's and the plugins' permissions added or removed: against the newest
 * snapshot's record, or, where there is no snapshot or it predates the
 * record, the live permissions. No snapshot says nothing about permissions
 * either: a site's first run records the ones it finds, as it does over an
 * earlier version's snapshot, and the tables a real site declares are named
 * as added in any case.
 */
function permissionDifferences(
  declared: PermissionRecord,
  latest: { data: SnapshotFile } | null,
  recorded: RecordedInDatabase | undefined
): Extract<PermissionChange, { kind: "owner" }>[] {
  const previous =
    latest?.data.permissions ?? recordedPermissions(declared, recorded);
  // Over a snapshot that predates the record and a database that records none
  // yet, there is nothing to compare: `permissionChanges` names that "recorded".
  if (previous === undefined) return [];
  return permissionChanges(previous, declared).filter(
    (change): change is Extract<PermissionChange, { kind: "owner" }> =>
      change.kind === "owner"
  );
}

/**
 * The owners' permissions the database records, as a permission record:
 * undefined where it records none. Over slugs alone (`permissionSlugs`), each
 * declared permission whose slug was kept, so only an added one differs.
 */
function recordedPermissions(
  declared: PermissionRecord,
  recorded: RecordedInDatabase | undefined
): PermissionRecord | undefined {
  if (recorded?.permissions !== undefined) {
    return { ...recorded.permissions, collections: {}, singles: {} };
  }
  if (recorded?.permissionSlugs === undefined) return undefined;
  const keptSlugs = new Set(recorded.permissionSlugs);
  const keptOf = (owned: OwnerPermissions): OwnerPermissions =>
    Object.fromEntries(
      Object.entries(owned).filter(([slug]) => keptSlugs.has(slug))
    );
  return {
    app: keptOf(declared.app),
    plugins: Object.fromEntries(
      Object.entries(declared.plugins).map(([name, owned]) => [
        name,
        keptOf(owned),
      ])
    ),
    collections: {},
    singles: {},
  };
}

/** One permission row as the database stores it, for {@link livePermissionsByOwner}. */
export interface LivePermissionRow {
  slug: string;
  action: string;
  resource: string;
  name: string;
  description: string | null;
  permissionGroup: string | null;
  owner: string | null;
}

/**
 * The live permissions not orphaned as a record of the app's and each
 * plugin's: a row with no owner is Nextly's own or an entity's built-in one,
 * which no plugin release changes.
 */
export function livePermissionsByOwner(
  rows: readonly LivePermissionRow[],
  appOwner: string
): Pick<PermissionRecord, "app" | "plugins"> {
  const app: OwnerPermissions = {};
  const plugins: Record<string, OwnerPermissions> = {};
  for (const row of rows) {
    if (row.owner === null) continue;
    const owned = row.owner === appOwner ? app : (plugins[row.owner] ??= {});
    owned[row.slug] = {
      action: row.action,
      resource: row.resource,
      name: row.name,
      description: row.description,
      group: row.permissionGroup,
      danger: false,
    };
  }
  return { app, plugins };
}

/** Every difference as a line, in the words every report of them uses (`pendingChangeLines`). */
export function unwrittenChangeLines(changes: UnwrittenChanges): string[] {
  return pendingChangeLines(changes);
}

const CREATE_MIGRATION =
  'Run `nextly migrate:create --name="<migration-name>"`, commit the result, then run `nextly migrate` again.';

const BASELINE_FIRST =
  "If this database already holds these tables (made by `nextly db:sync` or a development start), " +
  "run `nextly migrate:baseline` first, so the history starts from them.";

/**
 * The refusal for `changes`, or undefined where there are none. Every
 * difference is listed. A schema or permission change is `SCHEMA_DRIFT`; a
 * change to settings alone is `SETTINGS_CHANGE_WITHOUT_MIGRATION`, as
 * `migrate:check` has always reported it.
 */
export function unwrittenChangesError(
  changes: UnwrittenChanges,
  options: { baselineFirst?: boolean } = {}
): CliError | undefined {
  if (nothingUnwritten(changes)) return undefined;
  const lines = unwrittenChangeLines(changes);
  const count = lines.length;
  const next = [
    CREATE_MIGRATION,
    ...(options.baselineFirst === true ? [BASELINE_FIRST] : []),
    lostFieldSettingsAdvice(changes.settings),
  ]
    .filter(line => line !== undefined)
    .join("\n");
  const why = [
    "The database is not reported as up to date while the configuration holds changes no migration records. Nothing was changed.",
    ...lines,
  ].join("\n");
  const moves = changes.perLanguageMoves ?? [];
  if (moves.length > 0) {
    return new CliError("SCHEMA_DRIFT", {
      what: `${count} change${count === 1 ? "" : "s"} in the configuration with no migration.`,
      why: [why, perLanguageMoveWhy(moves)].join("\n"),
      // The two safe ways forward replace a bare "create a migration", which would read as
      // consent to drop the columns; any other change listed still needs one.
      next: perLanguageDriftNext(
        moves,
        changesBesideMoves(changes),
        CREATE_MIGRATION
      ),
      context: { lines },
    });
  }
  return settingsAlone(changes)
    ? new CliError("SETTINGS_CHANGE_WITHOUT_MIGRATION", {
        what: `${count} entit${count === 1 ? "y's" : "ies'"} settings changed with no migration.`,
        why,
        next,
        context: { lines },
      })
    : new CliError("SCHEMA_DRIFT", {
        what: `${count} change${count === 1 ? "" : "s"} in the configuration with no migration.`,
        why,
        next,
        context: { lines },
      });
}

/** What {@link unwrittenChangesOf} reads the declared schema from. */
export type UnwrittenChangesArgs = Pick<
  AppMigrationInputsArgs,
  | "config"
  | "deferredExtends"
  | "projectRoot"
  | "migrationsDir"
  | "dialect"
  | "logger"
  | "firstFieldGroupNaming"
  | "entityProvenance"
> & {
  /**
   * What the database records, asked only where the newest snapshot predates
   * recording settings or permissions. Absent (`migrate:check`, which reads no
   * database), such a snapshot's silence names nothing.
   */
  recorded?: (
    entities: DeclaredEntities,
    /** The newest snapshot's migration, by base name; null where there is none. */
    newest: string | null
  ) => Promise<RecordedInDatabase | undefined>;
  /**
   * Whether `config` carries everything a permission is declared from (the
   * app's own permissions and its workflows, besides the plugins). A caller
   * handed only the schema's part of the configuration passes false, and no
   * permission is compared: compared, the app's would all read as removed.
   */
  comparePermissions?: boolean;
};

/**
 * What the declared schema is compiled from, as `migrate:create` compiles it: the one reading of
 * the configuration, the plugins, the Schema Builder's entities and the newest snapshot that the
 * comparison and the record of hand-written migrations (`accounting-snapshot.ts`) both start from.
 */
export function declaredSchemaInputs(args: UnwrittenChangesArgs) {
  return appMigrationInputs({
    config: args.config,
    ...(args.deferredExtends === undefined
      ? {}
      : { deferredExtends: args.deferredExtends }),
    projectRoot: args.projectRoot,
    migrationsDir: args.migrationsDir,
    dialect: args.dialect,
    logger: args.logger,
    // Where the folder has no migration yet, the names the caller's database is on, as
    // `migrate:create` writes them; absent (`migrate:check`, which reads no database), the current.
    ...(args.firstFieldGroupNaming === undefined
      ? {}
      : { firstFieldGroupNaming: args.firstFieldGroupNaming }),
    // Which plugin each recorded entity belongs to, where the caller reads the database: a
    // departed plugin's entities are carried as recorded, never read as removed.
    ...(args.entityProvenance === undefined
      ? {}
      : { entityProvenance: args.entityProvenance }),
  });
}

/**
 * The declared schema, compiled as `migrate:create` compiles it, compared with
 * the newest snapshot in the folder. A declaration `migrate:create` would
 * refuse is thrown, as it throws it.
 */
export async function unwrittenChangesOf(
  args: UnwrittenChangesArgs
): Promise<UnwrittenChanges> {
  const inputs = await declaredSchemaInputs(args);
  // While a hand-written migration changes the schema with no snapshot accounting for it, what
  // the configuration holds beyond the newest snapshot may be what that migration makes, so
  // nothing is listed as pending: `migrate:check` and `migrate:create` stop, naming the migration,
  // and `nextly migrate`, the production start and `migrate:fresh` go on and say that none was
  // looked for (`unverifiableHistoryNotice`).
  const unverifiable = (
    await unverifiableHandWritten(args.migrationsDir, args.dialect)
  ).map(each => each.file);
  if (unverifiable.length > 0) {
    return {
      tables: [],
      beside: [],
      settings: [],
      permissions: [],
      noSnapshot: inputs.latest === null,
      unverifiable,
    };
  }
  return compareInputs(args, inputs);
}

/**
 * The declared schema compared with the newest snapshot, as {@link unwrittenChangesOf} compares
 * them, without judging whether a hand-written migration makes the history unverifiable:
 * `nextly migrations snapshot` lists these differences to ask whether those migrations make them.
 */
export async function differencesFromNewestSnapshot(
  args: UnwrittenChangesArgs
): Promise<UnwrittenChanges> {
  return compareInputs(args, await declaredSchemaInputs(args));
}

/** The one comparison both read: the declared schema, from `inputs`, with the newest snapshot. */
async function compareInputs(
  args: UnwrittenChangesArgs,
  inputs: Awaited<ReturnType<typeof declaredSchemaInputs>>
): Promise<UnwrittenChanges> {
  const entities: DeclaredEntities = {
    collections: inputs.collections,
    singles: inputs.singles,
    components: inputs.components,
  };
  const latest = inputs.latest;
  // A template's older-format snapshot is read as the tables its listed
  // entities were made with (`template-start.ts`), so a collection, a Single
  // or a top-level field added or removed since is a table difference like
  // any other. It records no settings and no permissions, and what the
  // database holds of them was never written from it, so neither is compared.
  const predatesRecord =
    latest === null ||
    (latest.template !== true &&
      (latest.data.entities === undefined ||
        latest.data.permissions === undefined));
  // With a departed plugin's own permissions kept as recorded (`appMigrationInputs`).
  const { permissions } = inputs;
  // The table changes as `migrate:create` plans them from these inputs, so this refusal names
  // what that run would write, and nothing it would not.
  const pending = await pendingChanges({
    inputs,
    dialect: args.dialect,
    migrationsDir: args.migrationsDir,
    permissions,
    defaultLocale: args.config.localization?.defaultLocale,
    languageOrder: args.config.localization?.locales.map(locale => locale.code),
  });
  const changes = compareWithNewestSnapshot({
    pending,
    entities,
    permissions,
    latest,
    readsDatabase: args.recorded !== undefined,
    ...(predatesRecord && args.recorded !== undefined
      ? {
          recorded: await args.recorded(
            entities,
            latest === null
              ? null
              : latest.filename.replace(/\.snapshot\.json$/, "")
          ),
        }
      : {}),
  });
  // Settings the newest snapshot never recorded are a notice of their own, never a change.
  const noticed = recordsForTheFirstTime(pending)
    ? { ...changes, settingsNotRecorded: true }
    : changes;
  return args.comparePermissions === false
    ? { ...noticed, permissions: [] }
    : noticed;
}
