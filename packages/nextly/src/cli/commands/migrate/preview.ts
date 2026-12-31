/**
 * What a migrate would do, shown before it runs: core and plugin deletions, modules, files,
 * the app's history, changed files and event triggers.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { resolveRegistryNameFromCatalog } from "../../../domains/field-groups/storage/resolve-storage-names";
import { answerLanguageRefusals } from "../../../domains/i18n/migration/answer-language";
import { filesWithinStep } from "../../../domains/i18n/migration/step-windows";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { configuredPluginNames } from "../../../domains/schema/extension/active-schema";
import type {
  ExtensionSchema,
  ServerConstructCapabilities,
} from "../../../domains/schema/extension/build-extension-schema";
import { appliedChecksums } from "../../../domains/schema/migrate/applied-checksums";
import { judgeCompanionFiles } from "../../../domains/schema/migrate/companion-drift";
import {
  planCoreReconcile,
  type CoreReconcilePlan,
} from "../../../domains/schema/migrate/core-reconcile";
import {
  consentToCover,
  describeDeletion,
  type Deletion,
} from "../../../domains/schema/migrate/data-loss-consent";
import {
  markedFileChange,
  readOldBuilderLedger,
} from "../../../domains/schema/migrate/old-builder-ledger";
import {
  appliedPluginShas,
  pluginMigrationArgs,
  previewPluginMigrations,
  type PluginModulePreview,
} from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import { renamesOntoTakenTargets } from "../../../domains/schema/migrate/rename-preflight";
import { previewRequiredColumns } from "../../../domains/schema/migrate/required-column-guard";
import {
  splitSqlStatements,
  statementRefusals,
} from "../../../domains/schema/migrate/split-sql";
import { runFileHistories } from "../../../domains/schema/ownership/going-indexes";
import { judgeIndexDrops } from "../../../domains/schema/ownership/index-drop-targets";
import { forceUnlock } from "../../../domains/schema/pipeline/locks";
import {
  fileTypeChangeRefusals,
  fileTypeChangesOf,
} from "../../../domains/schema/value-conversion/type-change/file-type-changes";
import { NextlyError } from "../../../errors";
import type { CommandContext } from "../../context";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import { eventTriggerNotice } from "../../utils/data-loss-consent";
import { formatCount } from "../../utils/logger";
import type { DeclaredNames } from "../../utils/migration-discovery";
import { CORE_UPGRADE_LABEL } from "../upgrade-steps/core-upgrade-consent";

import {
  assertAppliedFilesPresent,
  historyRefusalOf,
  nameOldBuilderFiles,
  refuseUnrecognisedBuilderFiles,
} from "./app-history";
import type { AppHistoryArgs } from "./app-history";
import { refuseUnresolvedAppAttempts } from "./core-steps";
import {
  LEFTOVER_TRANSLATIONS_LABEL,
  defaultLanguageOf,
  eventTriggersOf,
  fileUnit,
  keptPluginElementsOf,
  leftoverDeletions,
  leftoverTranslationsOf,
  pendingRunDeletions,
  pluginModuleUnits,
} from "./deletions";
import { newestSnapshotBefore } from "./file-migrations";
import {
  discoverMigrations,
  loadTargetSnapshot,
  safeListTables,
} from "./files-and-history";
import type { ParsedMigration } from "./options";
import { reportPartsOff } from "./parts-off";
import {
  changeFilesFrom,
  listMigrationFiles,
  migrateExitCode,
  refusePendingFilesTheServerCannotHold,
} from "./pending-files";
import { assertPluginPrefixesHold } from "./plugin-phase";
import { appStepAfter } from "./streams";

/**
 * What `migrate --dry-run` lists: the plugin modules a real run would reach,
 * then the app's pending files, under the one `--step` budget the run spends
 * (`appStepAfter`), in the order the run takes them.
 *
 * The plugin modules come from `pluginMigrationArgs` and
 * `previewPluginMigrations`, which walks them as the plugin phase does, so a
 * pending plugin module is never left out of a preview that a real run then
 * executes. Read-only: an absent ledger reads as nothing applied, rather than
 * being created.
 */
export async function previewMigrate(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  /** What the run's declared schema names, read as a real run reads them. */
  declared?: DeclaredNames;
  plugins: Parameters<typeof pluginMigrationArgs>[0];
  step?: number;
  logger: CommandContext["logger"];
  /** As `MigrateCoreDeps.defaultLanguage`. */
  defaultLanguage?: () => Promise<string>;
  /** As `MigrateCoreDeps.readEventTriggersFn`. */
  readEventTriggers?: () => Promise<readonly string[]>;
  /** Connected server capabilities, judged identically to execution. */
  serverConstructs?: ServerConstructCapabilities;
  /**
   * The compiled schema, whose plugin prefixes a real run checks first, and
   * whose contributions to the core tables its core upgrade sets aside.
   */
  extensionSchema?:
    | (Pick<ExtensionSchema, "pluginPrefixes"> &
        Partial<Pick<ExtensionSchema, "entityColumns" | "entityIndexes">>)
    | undefined;
  /** The core upgrade's plan; injected for tests (`planCoreReconcile`). */
  planCoreReconcileFn?: typeof planCoreReconcile;
}): Promise<void> {
  const { adapter, db, dialect, logger } = args;
  // Refused as a real run refuses, before anything is listed: a plugin whose
  // prefix moved since its tables were created (`assertPluginPrefixesHold`).
  await assertPluginPrefixesHold(args);
  const hasLedger = await (
    adapter as unknown as { tableExists: (n: string) => Promise<boolean> }
  ).tableExists("nextly_schema_events");
  const rows = hasLedger
    ? await new SchemaEventsRepository(db, dialect).listFileApplies()
    : [];
  const { pluginMigrationSets, declaredPlugins, leftOutModules } =
    await pluginMigrationArgs(args.plugins);
  const modules = await previewPluginMigrations(pluginMigrationSets, {
    dialect,
    rows,
    declaredPlugins,
    leftOutModules,
    limit: args.step,
    serverConstructs: args.serverConstructs,
    existingTables: async () => new Set(await safeListTables(adapter)),
  });
  const pendingModules = modules.filter(module => !module.recorded);

  const appStep = appStepAfter(args.step, pendingModules.length);
  // The files a real run with this step applies, a move out of translation run whole included.
  const listed =
    appStep === 0
      ? []
      : (
          await listMigrationFiles(
            adapter,
            db,
            dialect,
            args.migrationsDir,
            logger,
            args.declared
          )
        ).map(({ file, applied }) => ({ file, done: applied }));
  const pendingFiles =
    appStep === 0 ? [] : filesWithinStep(listed, appStep, "up").run;

  if (args.serverConstructs !== undefined) {
    await refusePendingFilesTheServerCannotHold({
      files: listed,
      pending: new Set(pendingFiles),
      metaDir: resolve(args.migrationsDir, "meta"),
      dialect,
      server: args.serverConstructs,
    });
  }

  logger.newline();
  logger.keyValue(
    "Pending",
    formatCount(pendingModules.length + pendingFiles.length, "migration")
  );
  // What the core upgrade, which runs before them, would delete.
  await previewCoreDeletions(args, logger);
  // The modules a real run applies, then its files, judged as that run's
  // consent judges them: one run, modules first (`judgeFileDeletions`).
  const moduleRuns = pluginModuleUnits(
    pluginMigrationSets,
    appliedPluginShas(rows),
    args.step,
    dialect
  );
  const judged = await pendingRunDeletions(
    [...moduleRuns, ...pendingFiles.map(file => fileUnit(file, dialect))],
    db,
    dialect,
    { adapter, migrationsDir: args.migrationsDir },
    // The run this previews reconciles Nextly's own tables first.
    true
  );
  const moduleDeletions = new Map(
    judged
      .slice(0, moduleRuns.length)
      .map(({ unit, deletions }) => [unit.label, deletions])
  );
  previewModules(modules, moduleDeletions, logger);
  await reportPartsOff(args.plugins, () => Promise.resolve(rows), logger);
  await previewFiles(
    judged.slice(moduleRuns.length).map(({ deletions }) => deletions),
    pendingFiles,
    args,
    logger,
    pendingModules.length > 0
  );
  // The indexes the files drop by a name the history does not record, looked up as a run does.
  await previewIndexDrops(
    listed.map(({ file }) => file),
    pendingFiles,
    { db, dialect, metaDir: resolve(args.migrationsDir, "meta") },
    logger
  );
  // The field type changes of the first change a real run applies, judged as the run judges them:
  // only the first, since nothing before a later one is run here. Behind pending plugin modules,
  // which run first and may change the tables these files judge, none is: each change's file is
  // named as not checked, rather than listed as though nothing would be refused.
  if (pendingFiles.length > 0) {
    await previewFileTypeChanges(
      listed.map(({ file }) => file),
      pendingFiles,
      {
        db,
        dialect,
        metaDir: resolve(args.migrationsDir, "meta"),
        behindModules: pendingModules.length > 0,
      },
      logger
    );
  }
  // The translations tables deleted entities left, which a real run judges with its files'
  // deletions and drops under the consent: listed as it lists them, with the consent it needs.
  const leftovers = await leftoverTranslationsOf(
    { adapter, db, dialect, migrationsDir: args.migrationsDir },
    new Set(pendingFiles.map(file => fileUnit(file, dialect).label))
  );
  if (leftovers.length > 0) {
    logger.info(`  • ${LEFTOVER_TRANSLATIONS_LABEL}`);
    previewDeletions(
      await leftoverDeletions(leftovers, { db, dialect }),
      logger
    );
  }
  // The renames a real run would refuse before any statement, from the same check over the same
  // units: the modules, then the files.
  for (const { file, message } of await renamesOntoTakenTargets(
    [...moduleRuns, ...pendingFiles.map(file => fileUnit(file, dialect))],
    db,
    dialect
  )) {
    logger.info(`  ✖ a real run would refuse ${file}: ${message}`);
  }
  // The files a real run refuses for the language their answers are decided in.
  const { refusals: languageRefusals } = await answerLanguageRefusals(
    pendingFiles,
    {
      units: [
        ...moduleRuns,
        ...pendingFiles.map(file => fileUnit(file, dialect)),
      ],
      adapter: adapter as unknown as DrizzleAdapter,
      db,
      dialect,
    },
    () => defaultLanguageOf({ adapter, defaultLanguage: args.defaultLanguage })
  );
  for (const { file, message } of languageRefusals) {
    logger.info(`  ✖ a real run would refuse ${file}: ${message}`);
  }
  // The translations tables a real run checks before its first file, judged the same way.
  const { refusal: companionRefusal } = await judgeCompanionFiles({
    db,
    dialect,
    applied: listed.filter(each => each.done).map(each => each.file),
    pending: listed.filter(each => !each.done).map(each => each.file),
    runs: new Set(pendingFiles.map(file => file.name)),
    snapshotOf: name =>
      loadTargetSnapshot(resolve(args.migrationsDir, "meta"), name),
  });
  if (companionRefusal !== undefined) {
    logger.info(
      `  ✖ a real run would refuse ${companionRefusal.migration}.sql: the translations table ${companionRefusal.table} lacks what the migrations record of it`
    );
    for (const item of companionRefusal.items) {
      logger.info(`      ${item.kind} ${item.detail}`);
    }
  }
  await previewOldBuilderFiles({ ...args, logger });
  if (hasLedger) await previewChangedFiles(rows, args, logger);
  await previewAppHistory(args, logger);
  if (pendingModules.length + pendingFiles.length > 0) {
    await previewEventTriggers(args, logger);
  }
  await previewRetiredImageSizes(db, dialect, logger);
}

/**
 * What the run's core upgrade would do that a dry run must name, from the
 * reconcile's own plan (`planCoreReconcile`): the refusal a real run makes
 * before its first statement when drizzle-kit cannot plan the push, and what
 * it would delete or put back, under the heading a real run lists it under, with the
 * consent it needs. Nothing when it does neither.
 */
async function previewCoreDeletions(
  args: Parameters<typeof previewMigrate>[0],
  logger: CommandContext["logger"]
): Promise<void> {
  const { db, dialect, extensionSchema } = args;
  const contributions =
    extensionSchema?.entityColumns !== undefined &&
    extensionSchema.entityIndexes !== undefined
      ? {
          entityColumns: extensionSchema.entityColumns,
          entityIndexes: extensionSchema.entityIndexes,
        }
      : undefined;
  const plan = await (args.planCoreReconcileFn ?? planCoreReconcile)({
    db,
    dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog({
      dialect,
      getDrizzle: <T>() => db as T,
    }),
    ...(contributions !== undefined ? { contributions } : {}),
    // What a plugin taken out of the config added to core tables, which a real run keeps.
    keptElements: await keptPluginElementsOf(
      db,
      dialect,
      configuredPluginNames(args.plugins)
    ),
  });
  if (plan.unsupported !== undefined) {
    logger.info(`  • ${CORE_UPGRADE_LABEL}`);
    logger.info(
      `    ✖ a real run would refuse before applying anything: ${plan.unsupported}`
    );
    return;
  }
  if (
    plan.deletions.length === 0 &&
    plan.keyRepairs.length === 0 &&
    plan.idsOfNobody.length === 0
  ) {
    return;
  }
  logger.info(`  • ${CORE_UPGRADE_LABEL}`);
  for (const line of userKeyLines(plan)) logger.info(`    ${line}`);
  previewDeletions(plan.deletions, logger);
}

/** What the plan does to the core keys that name a user: each it changes over ids of nobody, then each it puts back. */
function userKeyLines({
  idsOfNobody,
  keyRepairs,
}: Pick<CoreReconcilePlan, "idsOfNobody" | "keyRepairs">): string[] {
  const changed = idsOfNobody.map(
    ({ table, column, rows }) =>
      `changes the foreign key on ${table}.${column}, where ${rows} ${rows === 1 ? "row names" : "rows name"} a user who no longer exists: the database may refuse it until ${column} there is emptied or names a user`
  );
  const putBack = keyRepairs.map(({ table, column, emptied, refused }) => {
    const key = `the foreign key on ${table}.${column}`;
    if (refused !== undefined) {
      return `cannot put back ${key}, which the database refused (${refused}); the rest goes on without it`;
    }
    if (emptied === 0) return `puts back ${key}`;
    return `puts back ${key}, and empties ${column} on ${emptied} ${emptied === 1 ? "row" : "rows"} naming a user who no longer exists`;
  });
  return [...changed, ...putBack];
}

/** Each plugin module a real run reaches, with what it would refuse and what it deletes. */
function previewModules(
  modules: readonly PluginModulePreview[],
  deletions: ReadonlyMap<string, readonly Deletion[]>,
  logger: CommandContext["logger"]
): void {
  for (const module of modules) {
    logger.info(
      `  • ${module.filename}${module.recorded ? " (applied)" : ""}${module.transaction ? "" : " (runs outside a transaction)"}`
    );
    for (const refusal of module.refusals) {
      logger.info(`    ✖ a real run would refuse it: ${refusal}`);
    }
    previewDeletions(deletions.get(module.filename) ?? [], logger);
  }
}

/**
 * Each pending app file within the step, with what it deletes (`deletions`,
 * in the same order), and the required columns a real run would refuse it
 * over. `modulesFirst`: plugin modules run before
 * the files, so even the first file is not the first migration applied.
 */
async function previewFiles(
  deletions: readonly (readonly Deletion[])[],
  pendingFiles: readonly ParsedMigration[],
  args: { db: unknown; dialect: SupportedDialect; migrationsDir: string },
  logger: CommandContext["logger"],
  modulesFirst: boolean
): Promise<void> {
  for (const [at, m] of pendingFiles.entries()) {
    previewPendingFile(m, deletions[at] ?? [], args.dialect, logger);
    // The required columns a real run would refuse it over, from the same count: only for the
    // first migration the run applies, since nothing before a later one is run here.
    await previewRequiredColumns(
      args.db,
      args.dialect,
      m,
      logger,
      at > 0 || modulesFirst
    );
  }
}

/**
 * The old Schema Builder files the run ignores, named, and the refusal a real
 * run makes of a pending Builder-named file it does not recognise, before it
 * applies anything, whatever `--step` allows (`refuseUnrecognisedBuilderFiles`).
 */
async function previewOldBuilderFiles(
  args: Parameters<typeof refuseUnrecognisedBuilderFiles>[0]
): Promise<void> {
  await nameOldBuilderFiles(args);
  try {
    await refuseUnrecognisedBuilderFiles(args);
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    args.logger.info(
      `  ✖ a real run would refuse before applying anything: ${error.publicMessage}`
    );
  }
}

/**
 * An applied file edited since it ran stops a real run before it applies
 * anything (`assertAppliedFilesUnchanged`), so the preview names it.
 */
/**
 * The app history checks a real run makes before it applies anything, in its
 * order (`assertAppHistoryHolds`), read-only: an applied migration the folder
 * lacks (exit 3), then an unresolved attempt; the first that refuses is named
 * as the real run's refusal. An applied file edited since it ran is named by
 * `previewChangedFiles`, in its own words.
 */
async function previewAppHistory(
  args: AppHistoryArgs,
  logger: CommandContext["logger"]
): Promise<void> {
  const history = { ...args, command: "nextly migrate" };
  try {
    await assertAppliedFilesPresent(history);
    await refuseUnresolvedAppAttempts(history);
  } catch (error) {
    const refusal = historyRefusalOf(error);
    if (refusal === undefined) throw error;
    logger.info(
      `  ✖ a real run would refuse before applying anything (exit code ${String(migrateExitCode(error))}): ${refusal}`
    );
  }
}

async function previewChangedFiles(
  rows: Parameters<typeof appliedChecksums>[1],
  args: {
    db: unknown;
    dialect: SupportedDialect;
    migrationsDir: string;
    declared?: DeclaredNames;
  },
  logger: CommandContext["logger"]
): Promise<void> {
  const files = await discoverMigrations(
    args.migrationsDir,
    logger,
    args.dialect,
    "app",
    args.declared
  );
  const { changed } = appliedChecksums(
    files.map(m => ({ filename: `${m.name}.sql`, checksum: m.checksum })),
    rows
  );
  for (const filename of changed) {
    logger.info(
      `  ✖ a real run would refuse before applying anything: \`${filename}\` has changed since it was applied (exit code 2). Restore it, or accept the edit with \`nextly migrate:resolve --applied ${filename}\`.`
    );
  }
  // A marked old Builder file that no longer carries the signature is refused
  // with the edited ones.
  const oldBuilder = await readOldBuilderLedger(
    args,
    new SchemaEventsRepository(args.db, args.dialect),
    rows
  );
  for (const c of oldBuilder.changed) {
    logger.info(
      `  ✖ a real run would refuse before applying anything: \`${c.file}\` ${markedFileChange(c)}${c.change === "content" ? " (exit code 2)" : ""} since it was recognised as a file an earlier Schema Builder wrote.`
    );
  }
}

/** The database's DDL event triggers, named as a real run names them beside its deletions (`eventTriggerNotice`). */
async function previewEventTriggers(
  args: {
    db: unknown;
    dialect: SupportedDialect;
    readEventTriggers?: () => Promise<readonly string[]>;
  },
  logger: CommandContext["logger"]
): Promise<void> {
  const notice = await eventTriggerNotice(
    eventTriggersOf({
      readEventTriggersFn: args.readEventTriggers,
      db: args.db,
      dialect: args.dialect,
    })
  );
  if (notice !== undefined) logger.info(`  ⚠ ${notice}`);
}

/**
 * What a real run does with the retired image-sizes column and table: keeps
 * both, always. `nextly migrate` runs before a new release takes traffic,
 * while the release before it still reads and writes them, so their drop is
 * a step of its own once the new release is serving. Said only while the
 * database has either, read with the helpers that drop decides with.
 */
export async function previewRetiredImageSizes(
  db: unknown,
  dialect: SupportedDialect,
  logger: Pick<CommandContext["logger"], "info">
): Promise<void> {
  const [{ readRetiredObjects }, { DROP_SIZES_COMMAND, REMOVE_SIZES_COMMAND }] =
    await Promise.all([
      import("../../../domains/media/retired-image-sizes-store"),
      import("../../../domains/media/retired-image-sizes-constants"),
    ]);
  const objects = await readRetiredObjects(db, dialect);
  // Each named only where the database has it: after a drop that stopped
  // between the two, the column can be there without the table.
  const retired = [
    ...(objects.column ? ["column media.sizes"] : []),
    ...(objects.tableRows !== null ? ["table image_sizes"] : []),
  ];
  if (retired.length > 0) {
    logger.info(
      `  • would keep the retired ${retired.join(" and ")}: \`nextly migrate\` never drops ${retired.length === 1 ? "it" : "them"}. Once this release is serving, run \`${REMOVE_SIZES_COMMAND}\`, then \`${DROP_SIZES_COMMAND}\`.`
    );
  }
  // A table of that name not shown to be the retired one is never called
  // so, and nothing drops it.
  if (objects.keptTable !== null) {
    logger.info(
      `  • would keep the table image_sizes, which is not shown to be the one image sizes left (${objects.keptTable}): nothing drops it.`
    );
  }
}

/**
 * One pending file as `migrate --dry-run` lists it: its name, whether it runs
 * outside a transaction, each refusal a real run would make, from the same
 * check, so the preview and the run cannot disagree, and the SQL it would run,
 * as `migrate:down --dry-run` prints the SQL a rollback would run. A file
 * that deletes data is listed with each deletion, read as a real run reads
 * it (`pendingRunDeletions`), and the consent that run needs.
 */
function previewPendingFile(
  m: ParsedMigration,
  deletions: readonly Deletion[],
  dialect: SupportedDialect,
  logger: CommandContext["logger"]
): void {
  logger.info(
    `  • ${m.name}.sql${m.transaction ? "" : " (runs outside a transaction)"}`
  );
  const statements = splitSqlStatements(m.upSql, dialect, m);
  for (const refusal of statementRefusals(statements, dialect, {
    transaction: m.transaction,
    unit: "file",
  })) {
    logger.info(`    ✖ a real run would refuse it: ${refusal.message}`);
  }
  previewDeletions(deletions, logger);
  // The file's own UP section. A run that finds the schema already at the file's target records it
  // without running these only when its snapshot proves all of them, and otherwise refuses it
  // (`MIGRATION_NOT_PROVEN`); one that finds it at neither end refuses it for drift. Neither is
  // previewed: both depend on where the live schema stands.
  logger.info(`    UP, as written in the file:\n${m.upSql.trim()}`);
}

/**
 * Each older unique index a real run would drop on this database, and each file it would refuse
 * because a name the file drops is anything else here: the run's own look (`judgeIndexDrops`).
 */
async function previewIndexDrops(
  files: readonly ParsedMigration[],
  pending: readonly ParsedMigration[],
  args: { db: unknown; dialect: SupportedDialect; metaDir: string },
  logger: Pick<CommandContext["logger"], "info">
): Promise<void> {
  const { db, dialect } = args;
  const histories = await runFileHistories(
    files,
    new Set(pending),
    name => loadTargetSnapshot(args.metaDir, name),
    dialect,
    m => splitSqlStatements(m.upSql, dialect, m)
  );
  for (const m of pending) {
    const { refusal, notices } = await judgeIndexDrops({
      db,
      dialect,
      entity: `Migration ${m.name}.sql`,
      drops: histories.get(m)?.drops ?? [],
    });
    for (const notice of notices) {
      logger.info(`  ⚠ ${m.name}.sql ${notice}.`);
    }
    if (refusal !== undefined) {
      logger.info(`  ✖ a real run would refuse ${refusal.publicMessage}`);
    }
  }
}

/**
 * What a real run would refuse of the changes it applies, by their field type changes
 * (`fileTypeChangeRefusals`). Only a change nothing runs before is judged here, after the newest
 * snapshot before it, as the run judges it: a later one meets the database as the files before it
 * leave it, which a dry run does not run, so each later change that changes a field's type is
 * named as judged when the run reaches it, never listed as clean.
 */
async function previewFileTypeChanges(
  files: readonly ParsedMigration[],
  pending: readonly ParsedMigration[],
  args: {
    db: unknown;
    dialect: SupportedDialect;
    metaDir: string;
    /** Plugin modules run first: no change is judged, each is named as not checked. */
    behindModules: boolean;
  },
  logger: Pick<CommandContext["logger"], "info">
): Promise<void> {
  const runs = new Set(pending);
  let at = files.indexOf(pending[0]);
  if (at < 0) return;
  let before = await newestSnapshotBefore(files, at, args.metaDir);
  let first = !args.behindModules;
  while (at < files.length && runs.has(files[at])) {
    const change = await changeFilesFrom(files, at, args.metaDir, file =>
      runs.has(file)
    );
    if (change === null) {
      // A file that heads no change runs as written, so what follows is no longer this database.
      first = false;
      at += 1;
      continue;
    }
    const source = change.source(before, args.dialect);
    if (first) {
      for (const refusal of await fileTypeChangeRefusals(args.db, source)) {
        logger.info(`    ✖ a real run would refuse it: ${refusal.message}`);
      }
    } else if (fileTypeChangesOf(source).length > 0) {
      logger.info(
        args.behindModules
          ? `  ⚠ field type changes in ${source.filename} were not checked: plugin modules run first, so a real run judges them only after those`
          : `  ⚠ field type changes in ${source.filename} are judged when the run reaches it: a dry run does not run the files before it`
      );
    }
    before = change.target;
    first = false;
    at += change.files.length;
  }
}

/** A unit's deletions as the dry run lists them, with the consent a real run needs; nothing when none. */
function previewDeletions(
  deletions: readonly Deletion[],
  logger: Pick<CommandContext["logger"], "info">
): void {
  if (deletions.length === 0) return;
  logger.info(
    `    ⚠ deletes data: ${deletions.map(describeDeletion).join("; ")}. A real run needs ${consentToCover(deletions)}.`
  );
}

/** Clear a stale migrate lock when `--force-unlock` was passed (else no-op). */
export async function maybeForceUnlock(
  options: { forceUnlock?: boolean },
  db: unknown,
  dialect: SupportedDialect
): Promise<void> {
  if (!options.forceUnlock) return;
  await forceUnlock(db, dialect);
}
