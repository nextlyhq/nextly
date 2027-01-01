/**
 * `nextly migrate:check`.
 *
 * CI-friendly integrity verification for migration files. Does NOT
 * connect to a database, with one exception: on a history whose newest
 * snapshot predates recording each entity's plugin, it asks the database
 * `DATABASE_URL` reaches, read-only, which plugin a collection, Single or
 * field group the configuration no longer declares belongs to, as
 * `migrate:create` does. Every check runs, and every finding is reported
 * with its own error code, so one CI run shows all that needs fixing:
 *
 *   1. CHECKSUM_MISMATCH  - A `.sql` file's content differs from the
 *      hash recorded in its paired `.snapshot.json` (someone edited
 *      the file after `migrate:create` generated it).
 *   2. MISSING_SNAPSHOT   - A `.sql` file has no paired `.snapshot.json`
 *      (operator deleted the snapshot or the file was added by hand). A
 *      blank migration has none by design and passes: one any of whose
 *      files, its dialect variants with it, carries the blank mark
 *      (`blankMigrationNames`).
 *      A dialect's variant (`<base>.mysql.sql`) pairs with its group's
 *      `<base>.snapshot.json` and is held to no hash (`groupFileOf`).
 *   3. INVALID_SNAPSHOT   - A `.snapshot.json` file is malformed
 *      (corrupted JSON, hand-edited, or written by a future nextly
 *      version with an incompatible envelope).
 *   4. MISSING_MIGRATION  - A `.snapshot.json` file has no paired `.sql`
 *      (someone deleted the SQL but kept the snapshot).
 *   5. SCHEMA_DRIFT       - `nextly.config.ts` has uncommitted changes
 *      relative to the latest snapshot (operator forgot to run
 *      `migrate:create` after editing config).
 *   6. SETTINGS_DRIFT     - An entity's settings (labels, description, admin
 *      options, a field's help text...) differ from the latest snapshot's
 *      record of them. Skipped when that snapshot predates the record.
 *
 * Before the drift check it also warns, without failing, about each file
 * holding a statement `nextly migrate` or `migrate:down` would refuse
 * (`REFUSED_STATEMENT`), and about each file whose UP or DOWN deletes data,
 * naming what it deletes (`DESTRUCTIVE`), and names each file marked
 * `-- nextly:no-transaction`. A warning, because the check does not connect:
 * a file already applied is never run again, and failing CI over one would
 * leave the operator nothing to fix.
 *
 * Exit codes, which a CI job reads alone:
 *   0 - Every check passed and nothing is pending.
 *   1 - The check could not run: no configuration, an invalid one, or a
 *       migrations folder it could not read.
 *   2 - The project is out of step: changes not yet in a migration, or any
 *       other check's finding.
 *
 * @module cli/commands/migrate-check
 * @since 1.0.0
 *
 * @example
 * ```bash
 * # CI integrity gate
 * nextly migrate:check
 * ```
 *
 * **Runtime restriction (F11):** This module is CLI-only. Do NOT import
 * it from runtime code (init/, route-handler/, dispatcher/, api/,
 * actions/, direct-api/, routeHandler.ts, next.ts). The deployed
 * Next.js app must not perform schema migrations at boot. Enforced by
 * ESLint (`no-restricted-imports`); see
 * docs/guides/production-migrations.mdx.
 */

import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { Command } from "commander";

import { storageNamesFor } from "../../domains/field-groups/services/field-group-storage-names";
import { LOCALIZATION_MIGRATION_MARKER } from "../../domains/i18n/migration/write-migration-file";
import { refuseWhileSaveLeftPartWay } from "../../domains/schema/builder-save/save-in-progress";
import { configuredPluginNames } from "../../domains/schema/extension/active-schema";
import {
  describeDeletion,
  type Deletion,
} from "../../domains/schema/migrate/data-loss-consent";
import { migrationNameOf } from "../../domains/schema/migrate/dialect-variant";
import {
  fileDeletions,
  functionsDefinedBy,
} from "../../domains/schema/migrate/file-deletions";
import {
  unverifiableHandWritten,
  type UnverifiableMigration,
} from "../../domains/schema/migrate/hand-written-history";
import {
  blankMigrationNames,
  forkedHistoryError,
  unrecordedMerges,
} from "../../domains/schema/migrate/history-line";
import { loadHistoryEnd } from "../../domains/schema/migrate/line-states";
import { offlineDeletionFacts } from "../../domains/schema/migrate/offline-deletion-facts";
import {
  declaredNamesOf,
  declaredFieldGroupNaming,
} from "../../domains/schema/migrate/resolved-schema";
import {
  marksNoTransaction,
  splitSqlStatements,
  statementRefusals,
} from "../../domains/schema/migrate/split-sql";
import { parseSqlSections } from "../../domains/schema/migrate/sql-sections";
import {
  changesBesideMoves,
  nothingUnwritten,
  settingsAlone,
  type UnwrittenChanges,
  unwrittenChangeLines,
  unwrittenChangesOf,
} from "../../domains/schema/migrate/unwritten-changes";
import { reportMigrationAddresses } from "../../domains/schema/migrate-create/addresses";
import { withFieldGroupTables } from "../../domains/schema/migrate-create/app-migration-inputs";
import {
  departedPluginEntities,
  type EntityProvenance,
} from "../../domains/schema/migrate-create/departed-plugin-entities";
import {
  describeSettingsChange,
  lostFieldSettingsAdvice,
} from "../../domains/schema/migrate-create/entity-settings";
import type { MinimalConfigEntity } from "../../domains/schema/migrate-create/generate";
import { reportMigrationSiblingFields } from "../../domains/schema/migrate-create/sibling-fields";
import {
  EMPTY_SNAPSHOT,
  isOlderFormatSnapshot,
  newestSnapshotName,
  parseSnapshotFile,
  SnapshotFileError,
  type TemplateStart,
  verifyMigrationHash,
} from "../../domains/schema/migrate-create/snapshot-io";
import { templateStartFor } from "../../domains/schema/migrate-create/template-start";
import {
  SETTINGS_NOT_RECORDED_NOTICE,
  collationsNotRecordedNotice,
  translationsNotRecordedNotice,
} from "../../domains/schema/pending/pending-changes";
import type { NextlySchemaSnapshot } from "../../domains/schema/pipeline/diff/types";
import { siblingClashesErrorFor } from "../../domains/schema/sibling-fields";
import {
  type BuilderDefinitions,
  judgeBuilderDefinitions,
  readBuilderDefinitions,
} from "../../domains/schema/ui-schema/builder-definitions";
import { describeError } from "../../errors/index";
import { addressRefusalsError } from "../../shared/address-rule";
import { createContext, type CommandContext } from "../context";
import {
  type CliError,
  configDeclarationError,
  exitWithError,
  printCliError,
  toCliError,
} from "../errors";
import {
  builderDefinitionIgnored,
  migrationFileEdited,
  migrationHistoryUnverifiable,
  migrationsFolderUnreadable,
  migrationSnapshotInvalid,
  migrationSnapshotMissing,
  permissionChangeWithoutMigration,
  schemaChangeWithoutMigration,
  settingsChangeWithoutMigration,
  snapshotWithoutMigration,
} from "../errors/areas/migrations";
import type { CliErrorCode } from "../errors/registry";
import type { SupportedDialect } from "../utils/adapter";
import { loadDeclaredConfigOrExit } from "../utils/command-prerequisites";
import type { LoadConfigResult } from "../utils/config-loader";
import {
  discoverMigrationGroups,
  type DeclaredNames,
  getSortedBaseNames,
  oldBuilderFileLine,
  partialBuilderFileLine,
  readMigrationFolder,
  selectVariant,
} from "../utils/migration-discovery";
import { readWithoutDatabase } from "../utils/project-dialect";

// ============================================================================
// Types
// ============================================================================

// The check's own options; the global ones (--config, --cwd, --verbose,
// --quiet) are inherited from the program.
export interface MigrateCheckCommandOptions {
  /** The dialect the migrations are for, where nothing else says (`projectDialect`). */
  dialect?: SupportedDialect;
}

interface ResolvedMigrateCheckOptions {
  dialect?: SupportedDialect;
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
}

/**
 * One thing a check found out of step. Each is reported and the check goes on, so a run reports
 * every finding, not only the first, and ends with exit 2 when there is any.
 */
interface CheckFinding {
  error: unknown;
  /**
   * Set where the finding leaves the changes not yet in a migration unknowable: they are then not
   * computed, and this line says why, rather than a list read from inputs the finding says cannot
   * be trusted. `true` where the finding's own message already says why, so no line is added.
   */
  withholdsPending?: string | true;
}

// ============================================================================
// Command Implementation
// ============================================================================

/**
 * `logger`, saying each warning once in the run. The comparison of the changes not yet in a
 * migration reads the inputs this command has read already (the Builder's definitions, the
 * entities' addresses and sibling fields), by the same rules, so what it would warn about them a
 * second time is said once.
 */
function warningsOnce(
  logger: CommandContext["logger"]
): CommandContext["logger"] {
  const said = new Set<string>();
  return {
    ...logger,
    warn: (message: string) => {
      if (said.has(message)) return;
      said.add(message);
      logger.warn(message);
    },
  };
}

export async function runMigrateCheck(
  options: ResolvedMigrateCheckOptions,
  context: CommandContext
): Promise<void> {
  const logger = warningsOnce(context.logger);

  logger.header("Migrate Check");

  // Load config.
  // The configuration with its plugin field declarations checked; an invalid
  // one is reported and the check exits, like every other check failure.
  const configResult = await loadDeclaredConfigOrExit(
    {
      configPath: options.config,
      cwd: options.cwd,
      debug: options.verbose,
    },
    logger
  );
  if (configResult === undefined) return;

  const cwd = options.cwd ?? process.cwd();
  const migrationsDir = resolve(cwd, configResult.config.db.migrationsDir);
  // A folder that cannot be read ends the check before anything reads it: could not run (exit 1),
  // never an empty history whose every table would read as pending.
  await folderEntries(migrationsDir, logger);
  await folderEntries(resolve(migrationsDir, "meta"), logger);

  // The check reads no database: the dialect comes from `--dialect`, the migration history or the
  // environment, without connecting. The changes are computed from what the project commits, so a
  // Builder definition file git ignores, which would make this check pass on one machine and fail
  // on another, is refused, whether or not this checkout holds it.
  const definitionFile = configResult.config.db.uiSchemaFile;
  const { dialect, definitionIgnored } = await readWithoutDatabase({
    flag: options.dialect,
    projectRoot: cwd,
    migrationsDir,
    definitionFile,
    logger,
  });
  // An ignored definition file is a finding; the checks of the files still run, and the changes
  // not yet in a migration are withheld, since this checkout's file is not what the project commits.
  const earlier: CheckFinding[] = definitionIgnored
    ? [
        {
          error: builderDefinitionIgnored(definitionFile),
          withholdsPending:
            "The changes not yet in a migration are not listed: the Schema Builder's definition file is ignored by git, so what this checkout holds is not what the project commits.",
        },
      ]
    : [];

  // A Builder save this machine left part-way against this database refuses the check: the
  // migrations it reads do not describe the database until the save is settled. Asked before the
  // check reads anything, and again before it reports, so a save that started while it read the
  // folder refuses it too. Another machine's or another database's is named only.
  const refuseLeftSave = async (notice: (line: string) => void) =>
    refuseWhileSaveLeftPartWay({
      projectRoot: cwd,
      postgresSchema: configResult.config.db.postgres?.schema,
      notice,
    });
  try {
    await refuseLeftSave(line => logger.warn(line));
  } catch (error) {
    exitWithError(logger, error);
  }

  // The Builder's definitions, read by the rules `migrate:create` reads them
  // by (`readBuilderDefinitions`), and judged against the newest snapshot once
  // `runChecks` reads it, as `migrate:create` judges them: the same definition
  // is refused by both with the same message, and a shadowed entity is warned
  // about, naming its kind. Plugin extends that target a Builder entity are
  // materialised, so the drift comparison below sees the schema
  // `migrate:create` would produce.
  let definitions: BuilderDefinitions;
  try {
    definitions = await readBuilderDefinitions({
      config: configResult.config,
      deferredExtends: configResult.deferredExtends ?? [],
      projectRoot: cwd,
      logger,
    });
  } catch (error) {
    exitWithError(logger, configDeclarationError(error) ?? error);
  }
  // A Schema Builder collection or Single whose workflow this configuration cannot give it: a
  // deploy would start it with no workflow, so it is said here, as a warning that fails nothing.
  await warnOfWorkflowFallbacks(configResult, cwd, definitionFile, logger);

  // Each field group under the names the history keeps them under, as `migrate:create` names them
  // (`appMigrationInputs`): a history moved to the current names compares `fg_<slug>` tables.
  // A snapshot this CLI cannot read is reported by the checks below, as `INVALID_SNAPSHOT` naming
  // the file; read here first, it would end the run as an unexpected error. Until then the names
  // are taken as legacy, which every history before the record is on.
  const fieldGroupNaming = await declaredFieldGroupNaming({
    projectRoot: cwd,
    config: configResult.config,
  });
  const merged = withFieldGroupTables(
    definitions.merged,
    storageNamesFor(fieldGroupNaming),
    undefined
  );

  // Read as `nextly migrate` reads the folder.
  const declared = await declaredNamesOf({
    ...configResult,
    projectRoot: cwd,
  });

  await runChecks({
    migrationsDir,
    // The changes not yet in a migration, as `migrate:create` plans them from the inputs it reads:
    // the configuration, the plugins, the Builder's definitions and the app's extension tables.
    // This check reads no database, so settings an earlier snapshot never recorded are a notice.
    // One exception: where the newest snapshot predates recording each entity's plugin, which
    // plugin an entity belongs to is read from the database `DATABASE_URL` reaches, read-only, as
    // `migrate:create` reads it (`databaseEntityProvenance`). Asked only then; with no database
    // reachable, the history's own record is all the check has.
    unwritten: () =>
      unwrittenChangesOf({
        config: configResult.config,
        ...(configResult.deferredExtends === undefined
          ? {}
          : { deferredExtends: configResult.deferredExtends }),
        projectRoot: cwd,
        migrationsDir,
        dialect,
        logger,
        entityProvenance: () => checkEntityProvenance(dialect),
      }),
    dialect,
    declared,
    // Each entity with its settings, as `migrate:create` records them; the
    // merge sets a Builder entity's (`uiToMinimal`).
    entities: merged,
    // A project made from a template starts from the template's snapshot,
    // read as `migrate:create` reads it.
    templateStart: templateStartFor({
      collections: merged.collections,
      singles: merged.singles,
      plugins: configResult.config.plugins,
      dialect,
    }),
    definitions,
    configuredPlugins: configuredPluginNames(configResult.config.plugins ?? []),
    earlier,
    // Asked again, its notices already given once.
    beforeVerdict: () => refuseLeftSave(() => undefined),
    logger,
  });
}

/**
 * The names in `folder`, or none where nothing is there yet: a project that has written no
 * migration has no folder. Any other failure to list it (no permission to, a file where the folder
 * should be) ends the check as could-not-run, exit 1.
 */
async function folderEntries(
  folder: string,
  logger: CommandContext["logger"]
): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    return exitWithError(
      logger,
      migrationsFolderUnreadable(folder, describeError(error))
    );
  }
}

/**
 * The codes of an error thrown while the check reads the project that are findings: each names a
 * mistake in the configuration, the Builder's definitions or the migration history, which a change
 * to the project's files puts right. A code not listed here ends the check as could-not-run, so an
 * error of another kind, or a code added later, is never read as the project being out of step.
 */
const FINDING_CODES: ReadonlySet<CliErrorCode> = new Set<CliErrorCode>([
  // The configuration and the plugins it names.
  "CONFIG_INVALID",
  "INPUT_REFUSED",
  "WORKFLOW_CANNOT_ATTACH",
  "PLUGIN_RESOLUTION_ERROR",
  "NEXTLY_SCHEMA_SLUG_COLLISION",
  "NEXTLY_SCHEMA_EXTEND_TARGET_UNKNOWN",
  "NEXTLY_SCHEMA_EXTEND_FIELD_DUPLICATE",
  "NEXTLY_SCHEMA_RELATION_TARGET_MISSING",
  "NEXTLY_SCHEMA_RENAME_UNKNOWN_TARGET",
  "NEXTLY_SCHEMA_CROSS_PLUGIN_RELATION",
  // The Schema Builder's definitions.
  "UI_SCHEMA_NOT_JSON",
  "UI_SCHEMA_INVALID",
  "BUILDER_SLUG_COLLISION",
  "BUILDER_RELATION_TARGET_UNKNOWN",
  "BUILDER_DEFINITION_MISSING",
  // The migrations and their snapshots.
  "INVALID_SNAPSHOT",
  "MIGRATION_HISTORY_FORKED",
  "MIGRATION_PLACE_STATED_TWICE",
  "TRANSLATIONS_UNRECORDED",
  "FIELD_GROUP_NAMES_DIFFER_FROM_HISTORY",
  "FIELD_GROUP_HISTORY_NAMES_UNRECORDED",
]);

/**
 * An error a check met, as a finding where its code is one (`FINDING_CODES`), or the check ended
 * as could-not-run.
 */
function findingOrExit(
  error: unknown,
  logger: CommandContext["logger"]
): CheckFinding {
  if (!FINDING_CODES.has(toCliError(error).code)) {
    return exitWithError(logger, error);
  }
  return { error };
}

/**
 * Ends the check on its findings: each printed in the error shape, once, then exit 2. Two checks
 * may meet the same broken file (a snapshot read for its hash and again as the newest), and it is
 * named once.
 */
function endWithFindings(
  findings: readonly CheckFinding[],
  logger: CommandContext["logger"]
): never {
  const said = new Set<string>();
  for (const { error } of findings) {
    const cliError = toCliError(error);
    const key = `${cliError.code}\n${cliError.what}\n${cliError.why}`;
    if (said.has(key)) continue;
    said.add(key);
    printCliError(logger, cliError);
  }
  return process.exit(2);
}

/**
 * The finding, where the folder's history holds migrations written without each other that no
 * migration records together (`history-line.ts`).
 */
async function unrecordedMergeFinding(
  migrationsDir: string,
  logger: CommandContext["logger"]
): Promise<CheckFinding | undefined> {
  // A history whose line cannot be read (a migration whose files state different places) is
  // refused by a throw: a finding too, reported with the others, as `nextly migrate` refuses it.
  let merges: Awaited<ReturnType<typeof unrecordedMerges>>;
  try {
    merges = await unrecordedMerges(migrationsDir);
  } catch (error) {
    return findingOrExit(error, logger);
  }
  const forked = forkedHistoryError(merges);
  return forked === undefined ? undefined : { error: forked };
}

/**
 * The finding, where no snapshot accounts for hand-written migrations as they are now
 * (`unverifiableHandWritten`). The newest snapshot is then not the schema the migrations make,
 * so the changes not yet in a migration are not computed: listed, what such a migration already
 * makes would read as a change no migration records. The finding's own message says none are
 * listed and why, so no line is added for it.
 */
async function unverifiableHistoryFinding(
  migrationsDir: string,
  dialect: SupportedDialect,
  logger: CommandContext["logger"]
): Promise<CheckFinding | undefined> {
  let migrations: UnverifiableMigration[];
  try {
    migrations = await unverifiableHandWritten(migrationsDir, dialect);
  } catch (error) {
    return findingOrExit(error, logger);
  }
  if (migrations.length === 0) return undefined;
  return {
    error: migrationHistoryUnverifiable(migrations),
    withholdsPending: true,
  };
}

/**
 * How one migration file fails its pairing with its snapshot, or undefined where it passes:
 * the snapshot is malformed (INVALID_SNAPSHOT), missing (MISSING_SNAPSHOT), or records a hash
 * the file no longer has (CHECKSUM_MISMATCH). Its own function so `runChecks` stays one list of
 * checks rather than every branch of each.
 */
async function snapshotPairingError(
  migrationsDir: string,
  metaDir: string,
  sqlName: string,
  blank: boolean
): Promise<CliError | undefined> {
  const sqlContent = await readFile(resolve(migrationsDir, sqlName), "utf-8");
  // Localization/companion migrations are snapshot-less by design (they carry
  // cross-table seed SQL run verbatim), so skip the snapshot-pairing checks
  // rather than flagging them MISSING_SNAPSHOT.
  if (sqlContent.includes(LOCALIZATION_MIGRATION_MARKER)) return undefined;
  let result;
  try {
    result = await verifyMigrationHash(
      metaDir,
      groupFileOf(sqlName),
      sqlContent
    );
  } catch (err) {
    // A distinct INVALID_SNAPSHOT code so the operator can tell "snapshot file
    // is corrupt / version-mismatched" (fix = regenerate or upgrade nextly)
    // apart from "snapshot is missing entirely" (fix = git checkout).
    if (err instanceof SnapshotFileError) {
      return migrationSnapshotInvalid(err.message);
    }
    throw err;
  }
  return pairingOutcome(sqlName, blank, metaDir, result);
}

/**
 * What the hash read of `sqlName` against its group's snapshot comes to (`snapshotPairingError`):
 * nothing where it matches, MISSING_SNAPSHOT where no snapshot is there and the file's migration
 * is not `blank`, CHECKSUM_MISMATCH where the file is not the one recorded.
 */
function pairingOutcome(
  sqlName: string,
  blank: boolean,
  metaDir: string,
  result: { ok: boolean; expected?: string; actual: string }
): CliError | undefined {
  if (result.ok) return undefined;
  if (result.expected === undefined) {
    // A blank migration is its author's SQL, which `migrate:create --blank` pairs with no
    // snapshot, so none is missing. One that does have a snapshot is held to it above, as
    // any file is. `blank` is the migration's, read with its dialect variants: a mark in any
    // of its files marks each of them.
    if (blank) return undefined;
    return migrationSnapshotMissing(sqlName, metaDir);
  }
  // A dialect's variant is held to no hash: its group's snapshot records the base file's, which
  // the base file is held to, and none is recorded for a variant.
  if (groupFileOf(sqlName) !== sqlName) return undefined;
  return migrationFileEdited(sqlName, result.expected, result.actual);
}

/**
 * The finding for `sqlName`'s failed pairing. A migration with no snapshot that is newer than the
 * newest recorded one (`newestRecorded`, its migration's name) also withholds the pending
 * changes: they are planned against that older snapshot, so the changes this migration already
 * holds would be listed as not yet in one. Names order as the snapshots do, by their timestamp.
 */
function pairingFinding(
  error: CliError,
  sqlName: string,
  newestRecorded: string | undefined
): CheckFinding {
  const name = migrationNameOf(sqlName);
  const newer = newestRecorded === undefined || name > newestRecorded;
  if (error.code !== "MISSING_SNAPSHOT" || !newer) return { error };
  return {
    error,
    withholdsPending: `The changes not yet in a migration are not listed: the newest migration, \`${name}\`, has no snapshot, so the configuration would be compared with an older one and the changes that migration holds listed as not yet in one.`,
  };
}

/**
 * The `.sql` name of the migration `sqlName` is a file of: a dialect's variant (`<base>.mysql.sql`)
 * is its group's (`<base>.sql`), as the runner groups the folder, so its snapshot is the group's
 * `meta/<base>.snapshot.json`; any other file is its own. `migrate:create` writes no snapshot per
 * variant.
 */
function groupFileOf(sqlName: string): string {
  return `${migrationNameOf(sqlName)}.sql`;
}

/**
 * The check pipeline over its inputs alone, so a test can call it with a
 * temporary `migrationsDir` and a hand-built desired snapshot, without
 * loading a configuration or a database environment.
 *
 * The CLI entry point (`runMigrateCheck`) loads config + dialect, builds
 * the desired snapshot, then delegates here. Every exit happens inside this
 * function: 2 for findings, 1 where the check could not run, so callers
 * don't need to handle exit codes.
 */
export async function runChecks(args: {
  migrationsDir: string;
  /**
   * The changes not yet in a migration, as `migrate:create` plans them from the same inputs
   * (`unwrittenChangesOf`). Required: a caller that left it out would pass a project whose
   * changes nothing looked at.
   */
  unwritten: () => Promise<UnwrittenChanges>;
  /**
   * The dialect the files will run on, for the statement check and for what the hand-written
   * migrations run (`unverifiableHandWritten`). Omitted, both checks are skipped.
   */
  dialect?: SupportedDialect;
  /** What the declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /**
   * The declared entities with their settings, compared with the newest
   * snapshot's settings record. Omitted, settings are not checked.
   */
  entities?: {
    collections: readonly MinimalConfigEntity[];
    singles: readonly MinimalConfigEntity[];
    components: readonly MinimalConfigEntity[];
  };
  /**
   * How a template's older-format snapshot, where it is the newest, is read
   * as starting tables (`templateStartFor`). Omitted, such a snapshot is
   * refused as invalid.
   */
  templateStart?: TemplateStart;
  /**
   * The Builder's definitions as `readBuilderDefinitions` read them, judged
   * against the newest snapshot as `migrate:create` judges them: a Builder
   * entity the file lost, then each relationship's target. Omitted, neither is
   * checked.
   */
  definitions?: BuilderDefinitions;
  /**
   * Every plugin the configuration lists, by name: a collection the newest snapshot records for a
   * plugin no longer among them is kept (`departedPluginEntities`), so a Builder relationship to it
   * is judged as `migrate:create` judges it. Omitted, none is taken for kept.
   */
  configuredPlugins?: ReadonlySet<string>;
  /** What the command found before these checks ran, reported with theirs. */
  earlier?: readonly CheckFinding[];
  /**
   * Asked once every check has read what it reads, before the check reports: a Builder save that
   * started while the check read the folder refuses it then. Omitted, nothing is asked.
   */
  beforeVerdict?: () => Promise<void>;
  logger: CommandContext["logger"];
}): Promise<void> {
  const { migrationsDir, logger } = args;
  const metaDir = resolve(migrationsDir, "meta");
  const findings: CheckFinding[] = [...(args.earlier ?? [])];

  const sqlFiles = await withoutOldBuilderFiles(
    (await folderEntries(migrationsDir, logger)).filter(f =>
      f.endsWith(".sql")
    ),
    migrationsDir,
    args.dialect,
    args.declared,
    logger
  );
  const snapshotFiles = (await folderEntries(metaDir, logger)).filter(f =>
    f.endsWith(".snapshot.json")
  );

  logger.debug(
    `Inspecting ${sqlFiles.length} .sql file(s) and ${snapshotFiles.length} snapshot file(s).`
  );

  // Check 1+2: hash + missing snapshot per .sql file. A template's own
  // migration is passed over: its snapshot carries no hash to hold it to.
  const templateFiles = await templateMigrationFiles(migrationsDir, metaDir);
  // Read once for the folder: a migration with no snapshot is blank where any of its files says
  // so. One with a snapshot is held to it, whatever its files say.
  const blankNames = await blankMigrationNames(
    migrationsDir,
    new Set(snapshotFiles.map(name => name.replace(/\.snapshot\.json$/, "")))
  );
  // The migration the newest recorded snapshot belongs to, which the pending changes are planned
  // against (`loadHistoryEnd` names the same one).
  const newestRecorded = (await newestSnapshotName(metaDir))?.replace(
    /\.snapshot\.json$/,
    ""
  );
  for (const sqlName of sqlFiles) {
    if (templateFiles.has(sqlName)) continue;
    // A file or snapshot that is there and cannot be read is no finding: the check could not run.
    let unpaired: CliError | undefined;
    try {
      unpaired = await snapshotPairingError(
        migrationsDir,
        metaDir,
        sqlName,
        blankNames.has(migrationNameOf(sqlName))
      );
    } catch (error) {
      findings.push(findingOrExit(error, logger));
      continue;
    }
    if (unpaired !== undefined) {
      findings.push(pairingFinding(unpaired, sqlName, newestRecorded));
    }
  }

  // Check 3: missing migration per snapshot. A dialect's variant is a file of
  // its group's migration (`migrationNameOf`), so a group written only as
  // variants has its migration.
  const sqlBaseNames = new Set(sqlFiles.map(migrationNameOf));
  for (const snapName of snapshotFiles) {
    const baseName = snapName.replace(/\.snapshot\.json$/, "");
    if (!sqlBaseNames.has(baseName)) {
      findings.push({ error: snapshotWithoutMigration(snapName, baseName) });
    }
  }

  // One line of history: migrations written without each other, by two
  // writers at once or on two branches merged since, fail the check with
  // each named until a migration records the merge, as `nextly migrate`
  // refuses them.
  const forked = await unrecordedMergeFinding(migrationsDir, logger);
  if (forked !== undefined) findings.push(forked);

  // Hand-written migrations that change the schema with no snapshot accounting for them, read
  // from the files that run on the dialect: while there is one, the history is unverifiable.
  if (args.dialect !== undefined) {
    const unverifiable = await unverifiableHistoryFinding(
      migrationsDir,
      args.dialect,
      logger
    );
    if (unverifiable !== undefined) findings.push(unverifiable);
  }

  // Statements a run would refuse, judged by the check the run makes, so CI
  // shows them before a deploy meets them. Warned rather than failed: this
  // check cannot tell a pending file from an applied one, which never runs
  // again.
  if (args.dialect !== undefined) {
    reportStatements(
      await judgeStatements(migrationsDir, args.dialect, args.declared),
      logger
    );
  }

  // Check 4: the changes not yet in a migration. The newest snapshot is read here for the checks
  // of the definitions and the addresses; the changes themselves are `migrate:create`'s own plan
  // (`unwritten`), so a change it has written is never reported here as pending.
  // Null where there is no snapshot yet; left undefined where the newest could not be read.
  let latest: Awaited<ReturnType<typeof loadHistoryEnd>> | undefined;
  try {
    latest = await loadHistoryEnd(metaDir, args.templateStart);
  } catch (err) {
    // An unreadable newest snapshot is a finding (INVALID_SNAPSHOT, above). The checks below
    // compare against the newest snapshot, so with none readable they have nothing to compare with.
    if (!(err instanceof SnapshotFileError)) throw err;
    findings.push({
      error: migrationSnapshotInvalid(err.message),
      withholdsPending:
        "The changes not yet in a migration are not listed: the newest snapshot could not be read, so there is nothing to compare the configuration with.",
    });
  }
  if (latest !== undefined) {
    findings.push(...(await againstLatest(args, latest, logger)));
  }

  const withheld = findings.find(
    f => f.withholdsPending !== undefined
  )?.withholdsPending;
  if (withheld === undefined) {
    findings.push(...(await pendingFindings(args.unwritten, logger)));
  } else if (withheld !== true) {
    logger.warn(withheld);
  }

  try {
    await args.beforeVerdict?.();
  } catch (error) {
    return exitWithError(logger, error);
  }

  if (findings.length > 0) return endWithFindings(findings, logger);

  logger.success(
    `migrate:check OK — ${sqlFiles.length} migration file(s), no drift.`
  );
}

/**
 * Which plugin each entity the reachable database records belongs to, read-only, through the one
 * reader `migrate:create` asks (`databaseEntityProvenance`). Asked only on a history whose newest
 * snapshot does not name an entity's plugin; undefined where no database can be read.
 */
async function checkEntityProvenance(
  dialect: SupportedDialect
): Promise<EntityProvenance | undefined> {
  const { databaseEntityProvenance } = await import("./migrate-create");
  return databaseEntityProvenance(dialect);
}

/**
 * What the checks against the newest snapshot find: the Builder's definitions, the addresses and
 * the sibling fields, each judged as `migrate:create` judges them.
 */
async function againstLatest(
  args: Pick<
    Parameters<typeof runChecks>[0],
    "definitions" | "entities" | "configuredPlugins" | "dialect"
  >,
  latest: Awaited<ReturnType<typeof loadHistoryEnd>>,
  logger: CommandContext["logger"]
): Promise<CheckFinding[]> {
  const findings: CheckFinding[] = [];
  // The Builder's definitions, judged before the drift that would show a lost
  // entity as a drop: `migrate:create` refuses each of these with this message.
  if (args.definitions !== undefined) {
    try {
      // The collections a departed plugin keeps, as `migrate:create` carries them: a relationship
      // to one still has its table. On a history older than the plugin record, the plugin is read
      // from the reachable database, as the unwritten-changes check reads it.
      const { dialect } = args;
      const kept =
        args.configuredPlugins === undefined
          ? []
          : (
              await departedPluginEntities({
                recorded: latest?.data.entities,
                permissions: undefined,
                declared: args.definitions.merged,
                configured: args.configuredPlugins,
                ...(dialect === undefined
                  ? {}
                  : { fromDatabase: () => checkEntityProvenance(dialect) }),
              })
            ).collections.map(collection => collection.slug);
      judgeBuilderDefinitions({
        definitions: args.definitions,
        recorded: latest?.data.entities,
        keptCollections: kept,
      });
    } catch (error) {
      findings.push(findingOrExit(error, logger));
    }
  }

  // Addresses, by the one address rule, before the drift a new entity also
  // shows. A new one the rule refuses is a finding; one an entity already
  // has (its table is in the latest snapshot) keeps working, and is reported
  // once as a warning naming the address and the reason.
  const refused = reportMigrationAddresses(args.entities, latest, logger);
  if (refused.length > 0) {
    findings.push({ error: addressRefusalsError(refused) });
  }
  // Sibling fields, by the one sibling rule: a new pair is a finding; one an entity already
  // holds (the latest snapshot records it) keeps working and is warned about once.
  const refusedSiblings = reportMigrationSiblingFields(
    args.entities,
    latest,
    logger
  );
  if (refusedSiblings.length > 0) {
    findings.push({ error: siblingClashesErrorFor(refusedSiblings) });
  }
  return findings;
}

/**
 * The changes not yet in a migration, as a finding listing every one of them, or none where
 * nothing is pending. A declaration `migrate:create` would refuse is a finding with its message.
 */
async function pendingFindings(
  unwritten: () => Promise<UnwrittenChanges>,
  logger: CommandContext["logger"]
): Promise<CheckFinding[]> {
  let changes: UnwrittenChanges;
  try {
    changes = await unwritten();
  } catch (error) {
    return [findingOrExit(error, logger)];
  }
  const drift = checkDriftError(changes);
  if (drift !== undefined) return [{ error: drift }];
  // What an earlier snapshot never recorded: a notice, as `migrate:create` gives it, where nothing
  // else is pending. Beside a drift list it would read as one more pending change.
  if (changes.settingsNotRecorded === true) {
    logger.warn(SETTINGS_NOT_RECORDED_NOTICE);
  }
  if (changes.besideNotRecorded !== undefined) {
    logger.warn(translationsNotRecordedNotice(changes.besideNotRecorded));
  }
  if (changes.collationsNotRecorded !== undefined) {
    logger.warn(collationsNotRecordedNotice(changes.collationsNotRecorded));
  }
  return [];
}

/**
 * The changes not yet in a migration as this check ends on them, or undefined where there are none:
 * the one list every surface reports (`unwrittenChangeLines`), in the check's own words, since it
 * reads no database and changes nothing. Settings alone are named as their own change, and
 * permissions alone as theirs.
 */
function checkDriftError(changes: UnwrittenChanges): CliError | undefined {
  if (nothingUnwritten(changes)) return undefined;
  if (settingsAlone(changes)) {
    return settingsChangeWithoutMigration(
      changes.settings.length,
      changes.settings.map(change => `~ ${describeSettingsChange(change)}`),
      lostFieldSettingsAdvice(changes.settings)
    );
  }
  const lines = unwrittenChangeLines(changes);
  if (changes.permissions.length === lines.length) {
    return permissionChangeWithoutMigration(lines.length, lines);
  }
  return schemaChangeWithoutMigration(
    lines.length,
    lines,
    changes.perLanguageMoves ?? [],
    changesBesideMoves(changes)
  );
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * The `.sql` files of each migration a template ships: the one whose snapshot
 * is in the older format (`isOlderFormatSnapshot`), every dialect's file of
 * it. Such a migration is written by hand and runs as written; its snapshot
 * lists entities and records no hash, and the per-dialect files share the one
 * snapshot, so neither the hash nor a snapshot per file can be asked of them.
 */
async function templateMigrationFiles(
  migrationsDir: string,
  metaDir: string
): Promise<Set<string>> {
  const files = new Set<string>();
  for (const group of (await discoverMigrationGroups(migrationsDir)).values()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        await readFile(
          resolve(metaDir, `${group.baseName}.snapshot.json`),
          "utf-8"
        )
      );
    } catch {
      // No snapshot, or not JSON: the checks below say so.
      continue;
    }
    if (!isOlderFormatSnapshot(parsed)) continue;
    for (const variant of group.variants) files.add(variant.file);
  }
  return files;
}

/**
 * `sqlFiles` as every reader of the folder reads them: an old Builder file is
 * named and checked no further, and a file with only part of its signature is
 * named with what it lacks and checked as any migration. Classifying reads
 * statements, so without a dialect no file is set aside.
 */
async function withoutOldBuilderFiles(
  sqlFiles: string[],
  migrationsDir: string,
  dialect: SupportedDialect | undefined,
  declared: DeclaredNames | undefined,
  logger: CommandContext["logger"]
): Promise<string[]> {
  if (dialect === undefined) return sqlFiles;
  const folder = await readMigrationFolder(migrationsDir, dialect, declared);
  const ignored = new Set(folder.oldBuilderFiles.map(f => f.file));
  for (const file of folder.oldBuilderFiles) {
    logger.info(oldBuilderFileLine(file));
  }
  for (const file of folder.partialBuilderFiles) {
    logger.warn(partialBuilderFileLine(file));
  }
  return sqlFiles.filter(f => !ignored.has(f));
}

/**
 * Prints what `judgeStatements` found: each file marked to run outside a
 * transaction, each statement a run would refuse (`REFUSED_STATEMENT`), and
 * each UP or DOWN that deletes data (`DESTRUCTIVE`). Warnings only.
 */
function reportStatements(
  judged: Awaited<ReturnType<typeof judgeStatements>>,
  logger: CommandContext["logger"]
): void {
  for (const file of judged.outsideTransaction) {
    logger.info(
      `${file} is marked -- nextly:no-transaction: it runs outside a transaction, and a failure part-way leaves the statements before it applied.`
    );
  }
  for (const { file, message } of judged.refused) {
    logger.warn(
      `REFUSED_STATEMENT: ${file}: nextly migrate and migrate:down refuse it while it is pending. ${message}`
    );
  }
  for (const { file, section, deletions } of judged.destructive) {
    const command = section === "UP" ? "nextly migrate" : "migrate:down";
    logger.warn(
      `DESTRUCTIVE: ${file} (${section}) deletes data: ${deletions.map(describeDeletion).join("; ")}. ${command} runs it only with --accept-data-loss covering each.`
    );
  }
}

/**
 * What `nextly migrate` and `migrate:down` would make of each migration
 * file's statements on `dialect`: the files marked to run outside a
 * transaction, and every statement either would refuse. The file judged is
 * the variant the run selects for the dialect, and both its UP and DOWN are
 * read, through `statementRefusals`, the check both commands make.
 */
export async function judgeStatements(
  migrationsDir: string,
  dialect: SupportedDialect,
  declared?: DeclaredNames
): Promise<{
  outsideTransaction: string[];
  refused: { file: string; message: string }[];
  destructive: {
    file: string;
    section: "UP" | "DOWN";
    deletions: Deletion[];
  }[];
}> {
  const outsideTransaction: string[] = [];
  const refused: { file: string; message: string }[] = [];
  const destructive: {
    file: string;
    section: "UP" | "DOWN";
    deletions: Deletion[];
  }[] = [];
  const groups = await discoverMigrationGroups(
    migrationsDir,
    dialect,
    declared
  );
  const metaDir = resolve(migrationsDir, "meta");
  // The schema before the file being read: nothing before the first file,
  // then the snapshot paired with the file before it (undefined when that
  // file has none, as a localisation file does).
  let before: NextlySchemaSnapshot | undefined = EMPTY_SNAPSHOT;
  const files = await readSections(migrationsDir, groups, dialect);
  // Without a catalog, a function counts as user-defined when a migration
  // file defines it (a qualified one outside pg_catalog always does).
  const functions = new Set(
    files.flatMap(({ sections }) =>
      sections.flatMap(([, statements]) =>
        functionsDefinedBy(statements, dialect)
      )
    )
  );
  for (const { file, migration, transaction, sections } of files) {
    // UP runs against the schema before the file, DOWN against the one the
    // file leaves, which its migration's snapshot records: a dialect's
    // variant's is its group's.
    const after = await pairedSnapshot(metaDir, migration);
    const schemaFor = { UP: before, DOWN: after };
    before = after;
    if (!transaction) outsideTransaction.push(file);
    for (const [section, statements] of sections) {
      for (const refusal of statementRefusals(statements, dialect, {
        transaction,
        unit: "file",
      })) {
        refused.push({ file, message: refusal.message });
      }
      const deletions = fileDeletions(
        statements,
        dialect,
        offlineDeletionFacts(schemaFor[section], functions)
      );
      if (deletions.length > 0) destructive.push({ file, section, deletions });
    }
  }
  return { outsideTransaction, refused, destructive };
}

/** Each migration file in run order, the dialect's variant, with its UP and DOWN split into statements. */
async function readSections(
  migrationsDir: string,
  groups: Awaited<ReturnType<typeof discoverMigrationGroups>>,
  dialect: SupportedDialect
): Promise<
  {
    file: string;
    /** The migration the file is of, by name: a dialect's variant's is its group's. */
    migration: string;
    transaction: boolean;
    sections: (readonly ["UP" | "DOWN", string[]])[];
  }[]
> {
  const files = [];
  for (const baseName of getSortedBaseNames(groups)) {
    const file = selectVariant(groups.get(baseName)?.variants ?? [], dialect);
    if (file === undefined) continue;
    const content = await readFile(resolve(migrationsDir, file), "utf-8");
    const transaction = !marksNoTransaction(content);
    const { upSql, downSql } = parseSqlSections(content);
    const split = (sql: string) =>
      splitSqlStatements(sql, dialect, { transaction });
    files.push({
      file,
      migration: baseName,
      transaction,
      sections: [
        ["UP", split(upSql)],
        ["DOWN", split(downSql)],
      ] as const satisfies (readonly ["UP" | "DOWN", string[]])[],
    });
  }
  return files;
}

/**
 * The schema recorded by the snapshot of `migration` (`meta/<migration>.snapshot.json`, the one
 * snapshot of a migration and its dialect variants), or undefined when it has none or it cannot
 * be read. `runChecks` has already
 * failed on an unreadable snapshot by then; this reader only judges what a
 * file deletes, which then falls back to leaving a rebuild to the run.
 */
async function pairedSnapshot(
  metaDir: string,
  migration: string
): Promise<NextlySchemaSnapshot | undefined> {
  const name = `${migration}.snapshot.json`;
  try {
    const content = await readFile(resolve(metaDir, name), "utf-8");
    return parseSnapshotFile(content, name).snapshot;
  } catch {
    return undefined;
  }
}

// SupportedDialect is the runtime dialect used to build the desired
// snapshot. Re-exported so tests can construct one without pulling in
// the adapter package.
export type { SupportedDialect };

// ============================================================================
// Command Action
// ============================================================================

/**
 * The action of `nextly migrate:check`, loaded when it runs.
 */
export async function migrateCheckAction(
  cmdOptions: MigrateCheckCommandOptions,
  cmd: Command
): Promise<void> {
  const globalOpts = cmd.optsWithGlobals();
  const context = createContext(globalOpts);

  const resolvedOptions: ResolvedMigrateCheckOptions = {
    ...(cmdOptions.dialect !== undefined
      ? { dialect: cmdOptions.dialect }
      : {}),
    config: globalOpts.config,
    verbose: globalOpts.verbose,
    quiet: globalOpts.quiet,
    cwd: globalOpts.cwd,
  };

  try {
    await runMigrateCheck(resolvedOptions, context);
  } catch (error) {
    exitWithError(context.logger, error);
  }
}

/**
 * Warn of each Schema Builder collection or Single whose named workflow a start would fall back
 * from (`judgeWorkflowAttachments`), judged from the definition file and the configuration as
 * `nextly build` judges them. Reads no database. A configuration whose own workflows are refused
 * is not this check's to report: loading it already said so.
 */
async function warnOfWorkflowFallbacks(
  configResult: { config: LoadConfigResult["config"]; configPath?: string },
  projectRoot: string,
  definitionFile: string,
  logger: { warn: (message: string) => void }
): Promise<void> {
  const [
    { readUiSchema },
    {
      builderWorkflowTargetsOfDefinition,
      judgeWorkflowAttachments,
      workflowFallbackWarning,
    },
  ] = await Promise.all([
    import("../../domains/schema/ui-schema/loader"),
    import("../../domains/workflows/registry"),
  ]);
  try {
    const { manifest } = await readUiSchema({
      projectRoot,
      uiSchemaFile: definitionFile,
    });
    const { fallbacks } = await judgeWorkflowAttachments(
      configResult.config,
      configResult.configPath ?? null,
      {
        components: configResult.config.fieldGroups ?? [],
        readRegistry: false,
      },
      builderWorkflowTargetsOfDefinition(manifest, configResult.config)
    );
    for (const fallback of fallbacks) {
      logger.warn(workflowFallbackWarning(fallback, definitionFile));
    }
  } catch {
    // The definition file is read and judged by the checks below, which report a problem in it.
  }
}
