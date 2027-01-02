/**
 * The plugins' part of a migrate: their histories and prefixes held, their tables checked,
 * retirements finished, removed plugins recorded.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { boundedStopRecord } from "../../../domains/schema/busy-table/stopped-record";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import type { ExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { assertPluginHistories } from "../../../domains/schema/migrate/plugin/plugin-history";
import {
  appliedPluginShas,
  runPluginMigrations,
  type PluginMigrationRunResult,
} from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import {
  finishOwedRetirements,
  leftoverPermissionsOf,
  reconcileMigrationMetadata,
} from "../../../domains/schema/migrate/reconcile-metadata";
import { refuseRequiredColumnsOverNulls } from "../../../domains/schema/migrate/required-column-guard";
import { refuseUniqueIndexesOverRepeats } from "../../../domains/schema/migrate/unique-column-guard";
import {
  readLiveColumns,
  readLiveElements,
  readLiveIndexTables,
  readLiveTables,
} from "../../../domains/schema/ownership/drop-guard";
import {
  carriedByPlugin,
  createOwnerRegistry,
  ownerRecordKey,
} from "../../../domains/schema/ownership/owner-registry";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import { withMigrateLock } from "../../../domains/schema/pipeline/locks";
import { assertSchemaLockHeld } from "../../../domains/schema/pipeline/schema-lock";
import { NextlyError } from "../../../errors";
import { failureText } from "../../../errors/failure-text";
import type { SupportedDialect } from "../../utils/adapter";

import type { MigrateCoreDeps } from "./core-contract";
import { buildSqlExecutor, syncElementOwners } from "./element-owners";
import {
  appliedPluginModules,
  lockOptionsOf,
  metadataArgsOf,
  safeListTables,
  withAppliedBefore,
} from "./files-and-history";

/**
 * Refuse, before the run changes anything, a plugin history the ledger shows
 * was changed (`assertPluginHistories`): an applied module edited, removed or
 * renamed, or a pending one placed before it.
 *
 * Reads the ledger only when a plugin is declared, so a run with no plugins
 * reads nothing more than it did.
 */
export async function assertPluginHistoriesHold(
  deps: MigrateCoreDeps
): Promise<void> {
  const lists = deps.pluginMigrationSets ?? [];
  const declared = deps.declaredPlugins ?? new Set<string>();
  if (lists.length === 0 && declared.size === 0) return;
  assertPluginHistories({
    lists,
    appliedShas: await (
      deps.appliedPluginModulesFn ?? (() => appliedPluginModules(deps))
    )(),
    declaredPlugins: declared,
    leftOutModules: deps.leftOutModules,
  });
}

/**
 * Refuse a plugin whose schema prefix differs from the one its recorded
 * tables were created under (`plugin-prefix-check.ts`), before anything in
 * the run is planned or applied: its modules would create its tables again
 * under the new names, beside the old ones and their rows.
 */
export async function assertPluginPrefixesHold(deps: {
  extensionSchema?: Pick<ExtensionSchema, "pluginPrefixes"> | undefined;
  db: unknown;
  dialect: SupportedDialect;
  adapter: unknown;
}): Promise<void> {
  // Dynamic, as the owner repository is everywhere in this file: it sits on
  // cycles that close through this command.
  const { assertPluginPrefixesKeptIn } = await import(
    "../../../domains/schema/ownership/plugin-prefix-check"
  );
  await assertPluginPrefixesKeptIn({
    prefixes: deps.extensionSchema?.pluginPrefixes,
    db: deps.db,
    dialect: deps.dialect,
    adapter: deps.adapter,
  });
}

/**
 * Phase 1.5 — plugin migration modules, between core and the app's files,
 * under the caller's lock. Plugins run first because an app migration may
 * index an entity table a plugin contributes. The first failure propagates
 * and stops Phase 2: later migrations assume a database state that was never
 * reached.
 *
 * Returns, besides the counts, the modules whose statements ran (`ran`), in order: the app's
 * files that run after them name them as applied before, where a busy table stops one.
 */
export async function runPluginPhase(
  deps: MigrateCoreDeps
): Promise<PluginMigrationRunResult & { readonly ran: readonly string[] }> {
  if (!deps.pluginMigrationSets || deps.pluginMigrationSets.length === 0) {
    return { applied: 0, adopted: 0, skipped: 0, ran: [] };
  }
  // Asked here as well as by `migrateCore`: `nextly plugins install` runs
  // this phase alone.
  await assertPluginPrefixesHold(deps);
  deps.logger.info("Phase 1.5: applying plugin migrations...");
  const dz = deps.adapter as unknown as DrizzleAdapter;
  const eventsRepo = new SchemaEventsRepository(deps.db, deps.dialect);
  // Applied plugin modules, read as `migrate --dry-run` reads them, so the
  // preview and the run cannot disagree about which modules are pending.
  const appliedShas = appliedPluginShas(await eventsRepo.listFileApplies());

  // Loaded here rather than imported at the top: both modules sit on cycles
  // that close through this command, and the file's existing convention for
  // that is a dynamic import at the point of use.
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../../domains/schema/ownership/schema-owners-repository"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  // Table-level rows only: an element row shares its table's name, and in a
  // name-keyed map it would shadow the table row the drop guard compares.
  const ownerRows = new Map(
    (await owners.read())
      .filter(record => (record.elementKind ?? "table") === "table")
      .map(record => [record.tableName, record])
  );
  // Per-element ownership for the reconcile exclusion: a live element whose
  // row names a different stream is not this stream's business, and reading
  // it as drift would refuse an adoption over an index the plugin never
  // declared.
  const allRows = await owners.read();
  const elementStream = new Map<string, string>();
  for (const record of allRows) {
    if ((record.elementKind ?? "table") === "table") continue;
    // Keyed by KIND as well as name (`ownerRecordKey`): a column and an index
    // on one table can share a name, and a kind-blind key would let one
    // decide the other's stream.
    elementStream.set(ownerRecordKey(record), record.migratedBy);
  }
  // The modules this run ran, named by a busy table's report as the changes before the one that
  // stopped. A module waits for a busy table in tries as an app file does (`runUnitInTries`), its
  // ledger and owner rows written in `after` with its statements.
  const appliedModules: string[] = [];
  // The record of a module a busy table stopped waits for the ledger table one try at most.
  const moduleTryMs = deps.busyTable?.bounds.tryMs;
  const executeModule = buildSqlExecutor(
    dz,
    deps.dialect,
    deps.logger,
    withAppliedBefore(deps.busyTable, appliedModules)
  );
  const pluginExecuteSql: typeof executeModule = async (
    sqlText,
    unit,
    after
  ) => {
    // The upgrade's first change: a module whose statements run, its checks
    // passed. An adoption runs none.
    if (sqlText.trim() !== "") await deps.beforeFirstFile?.();
    const ran = await executeModule(sqlText, unit, after);
    // An adoption runs no statements and records a run of modules under its first one's name,
    // so only a module whose statements ran is named.
    if (sqlText.trim() !== "") appliedModules.push(unit.source);
    return ran;
  };
  const pluginOutcome = await runPluginMigrations(deps.pluginMigrationSets, {
    dialect: deps.dialect,
    appliedShas,
    declaredPlugins: deps.declaredPlugins,
    leftOutModules: deps.leftOutModules,
    // The server about to run the modules judges their snapshots: a check it
    // ignores or an expression index it cannot build is refused before any
    // module applies one.
    serverConstructs: dz.getCapabilities(),
    // A key may reach a table the database already holds: an installed
    // dependency's, an adopted one.
    existingTables: async () => new Set(await safeListTables(deps.adapter)),
    // `--step` counts plugin modules first, as they run first; see
    // `appStepAfter` for the app files' share.
    limit: deps.step,
    owners: ownerRows,
    elementOwners: allRows,
    liveColumns: statements =>
      readLiveColumns(deps.db, deps.dialect, [statements]),
    liveElements: statements =>
      readLiveElements(deps.db, deps.dialect, [statements]),
    liveTables: statements =>
      readLiveTables(deps.db, deps.dialect, [statements]),
    liveIndexTables: statements =>
      readLiveIndexTables(deps.db, deps.dialect, [statements]),
    // The same before-run count an app file gets: a plugin's module reaches the shared runner
    // through this phase, not through `runFileMigrations`.
    // And the same unique-index check: a module making a column unique over repeated values is
    // refused before its first statement, as an app file is.
    refuseRequiredColumns: async (statements, source) => {
      await refuseRequiredColumnsOverNulls(
        deps.db,
        deps.dialect,
        statements,
        source
      );
      await refuseUniqueIndexesOverRepeats(
        deps.db,
        deps.dialect,
        statements,
        source
      );
    },
    introspect: async (names, stream) => {
      // Exactly the tables this module's snapshots name, as they stand now.
      // Not the app stream's comparable set: that is every collection, Single
      // and component table, which the plugin's snapshots never mention, so on
      // any database the app had already migrated each of them read as drift.
      const wanted = new Set(names);
      const managed = (await safeListTables(deps.adapter)).filter(name =>
        wanted.has(name)
      );
      const live = await introspectLiveSnapshot(deps.db, deps.dialect, managed);
      // Drop live elements another stream owns, so this plugin's comparison
      // sees only what its own stream claims.
      //
      // COLUMNS as well as indexes. When another plugin or the app contributes
      // a column to this plugin's table, the plugin's own module has
      // before/target snapshots that do not mention it while introspection
      // still returns it — so the live table matched neither side and a valid
      // upgrade was refused as drift. The registry has recorded
      // `elementKind: "column"` all along; this simply asks it.
      //
      // Foreign keys and checks too: a plugin depending on this one may add
      // either to its table, recorded as `fk` and `check` elements, and the
      // owner's next module must not read them as drift.
      const ownedByAnother = (
        kind: "column" | "index" | "fk" | "check",
        tableName: string,
        elementName: string
      ): boolean => {
        const owner = elementStream.get(
          ownerRecordKey({ tableName, elementKind: kind, elementName })
        );
        return owner !== undefined && owner !== stream;
      };

      for (const table of live.tables) {
        table.columns = table.columns.filter(
          column => !ownedByAnother("column", table.name, column.name)
        );
        if (table.indexes !== undefined) {
          table.indexes = table.indexes.filter(
            index => !ownedByAnother("index", table.name, index.name)
          );
        }
        if (table.foreignKeys !== undefined) {
          table.foreignKeys = table.foreignKeys.filter(
            fk => !ownedByAnother("fk", table.name, fk.name)
          );
        }
        if (table.checks !== undefined) {
          table.checks = table.checks.filter(
            check => !ownedByAnother("check", table.name, check.name)
          );
        }
      }
      return live;
    },
    executeSql: pluginExecuteSql,
    ...(moduleTryMs === undefined
      ? {}
      : {
          recordStopped: boundedStopRecord(dz, moduleTryMs),
        }),
    repo: eventsRepo,
    recordOwner: async ({
      pluginName,
      pluginVersion,
      schemaVersion,
      tables,
      db,
    }) => {
      // Through the handle the module's statements ran on, when it ran in a
      // transaction, so these rows commit or roll back with them.
      const store =
        db === undefined ? owners : new OwnersRepo(db, deps.dialect);
      // A module that leaves this plugin owning NOTHING still moved its
      // schema version, so the rows it already has carry the new one rather
      // than keep the old. They are carried forward rather than deleted:
      // they are what records that the tables were this plugin's, which the
      // drop guard and a later uninstall both still need. A plugin with no
      // rows at all (one that only ships data migrations) records nothing
      // here, and needs nothing: the boot gate reads the applied version
      // from the ledger.
      if (tables.length === 0) {
        // The rows its own modules carry: what it added to an entity's table rides the app's.
        const existing = (await store.read()).filter(
          row => row.ownerId === pluginName && carriedByPlugin(row, pluginName)
        );
        if (existing.length > 0) {
          await store.upsert(
            existing.map(row => ({
              ...row,
              ownerVersion: pluginVersion,
              schemaVersion,
            }))
          );
        }
        return;
      }

      const recorded = tables.map(tableName => ({
        tableName,
        ownerKind: "plugin" as const,
        ownerId: pluginName,
        migratedBy: `plugin:${pluginName}`,
        ownerVersion: pluginVersion,
        schemaVersion,
        state: "active" as const,
      }));
      // Through the registry's policy, which refuses a row naming a table
      // another owner holds. The runner refused such a module before it ran;
      // this decides again on the rows as they stand when the write happens.
      await createOwnerRegistry(store).record(recorded);
      // The drop guard reads `ownerRows` before every module, so it has to
      // learn what each module created as the run goes. Read once before the
      // phase, it did not know a table a dependency's module had just made,
      // and a later module in the same run could drop that table unchallenged.
      for (const row of recorded) ownerRows.set(row.tableName, row);
    },
  });
  // What each plugin's modules added to other owners' tables, claimed as
  // `syncElementOwners` claims it after every stream, and what a later module
  // stopped adding, retired. Here as well because `nextly plugins install`
  // runs this phase alone: without it, an install left the column or index
  // it added unclaimed, and so did a run of it again after one that stopped
  // between a module's ledger row and its owner rows, which skips the module
  // and repairs only its tables' rows. And a claim a later module's drop left
  // behind gave a same-named element another owner adds afterwards to this
  // plugin's stream, whose reconcile then refused the owner's next module as
  // drift. Only with the compiled schema, which alone says what is declared:
  // without it nothing can tell an element gone from the config.
  if (deps.extensionSchema !== undefined) {
    await syncElementOwners(
      deps,
      new Set(deps.pluginMigrationSets.map(set => set.pluginName))
    );
  }
  if (pluginOutcome.applied > 0 || pluginOutcome.adopted > 0) {
    deps.logger.success(
      `Plugin migrations: ${pluginOutcome.applied} applied, ${pluginOutcome.adopted} adopted, ${pluginOutcome.skipped} already recorded.`
    );
  }
  return { ...pluginOutcome, ran: [...appliedModules] };
}

/**
 * Refuse to migrate a plugin's tables when that plugin ships no migrations.
 *
 * A plugin that DOES ship migration modules is applied by the plugin phase.
 * One that declares tables and ships nothing to create them has no path to
 * production, and a run that proceeded would report success having created
 * none of them — the first sign being a query against a table nothing made.
 *
 * Narrowed from refusing every plugin table: that was correct while no plugin
 * could ship migrations at all, and became wrong the moment one could.
 */
export function assertPluginTablesAreMigratable(
  extensionSchema: ExtensionSchema | undefined,
  pluginsWithMigrations: ReadonlySet<string>
): void {
  if (!extensionSchema) return;

  // Tables a plugin owns, and elements a plugin added to somebody else's
  // table. The second counts as much as the first: a plugin that only extends
  // a dependency's table owns no table of its own, so a table-only check let
  // it through and its column or index reached development through push and
  // production never.
  const unmigratable = [
    ...[...extensionSchema.owners.entries()]
      .filter(
        ([, owner]) =>
          owner.kind === "plugin" && !pluginsWithMigrations.has(owner.id)
      )
      .map(([name]) => name),
    ...[...extensionSchema.elementOwners.entries()].flatMap(
      ([table, elements]) =>
        elements
          .filter(
            element =>
              element.owner.kind === "plugin" &&
              !pluginsWithMigrations.has(element.owner.id)
          )
          .map(element => `${table}.${element.elementName}`)
    ),
  ];
  if (unmigratable.length === 0) return;

  throw new NextlyError({
    code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
    publicMessage:
      "A plugin declares tables or table elements but ships no migrations to create them. They exist in development through push; generate the plugin's migrations before deploying.",
    logContext: { tables: unmigratable },
  });
}

/**
 * `deps.refuseUnwrittenChanges`, which refuses a configuration holding a change no migration
 * records. Where it refuses, a retirement a stopped run left is finished first, under the lock, and
 * then the refusal ends the run: a configuration declaring a retired entity again must not keep the
 * run from removing what the retired one left, or the entity declared again would find it as its
 * own. Finishing is Phase 3 as every run takes it, from the migrations recorded applied, and only
 * where something is owed; a failure there is warned of, and the refusal still ends the run.
 */
export async function refuseUnwrittenChangesOnceRetired(
  deps: MigrateCoreDeps
): Promise<void> {
  if (deps.refuseUnwrittenChanges === undefined) return;
  try {
    await deps.refuseUnwrittenChanges();
  } catch (refusal) {
    await finishRetirements(deps).catch((error: unknown) => {
      deps.logger.warn(
        `What a deleted entity left was not finished before the refusal below: ${failureText(
          error
        )}.`
      );
    });
    throw refusal;
  }
}

/**
 * Finishes, under the lock, the retirements the applied migrations owe; nothing, and no lock, where
 * none is owed (`finishOwedRetirements`).
 */
async function finishRetirements(deps: MigrateCoreDeps): Promise<void> {
  await finishOwedRetirements(
    metadataArgsOf(deps, []),
    deps.reconcileMetadataFn ?? reconcileMigrationMetadata,
    work =>
      (deps.withLock ?? withMigrateLock)(
        deps.adapter as unknown as DrizzleAdapter,
        deps.dialect,
        work,
        lockOptionsOf(deps)
      )
  );
}

/**
 * Records "removed from code, data kept" for each plugin the database records that the
 * configuration no longer lists (`recordPluginsRemovedFromCode`), and names each. Only where the
 * run was asked to (`recordRemovedPlugins`) and knows every plugin the configuration lists.
 */
export async function recordRemovedPlugins(
  deps: MigrateCoreDeps
): Promise<void> {
  if (deps.recordRemovedPlugins !== true || deps.declaredPlugins === undefined)
    return;
  const { recordPluginsRemovedFromCode } = await import(
    "../../../domains/schema/ownership/recorded-plugins"
  );
  const removed = await recordPluginsRemovedFromCode({
    adapter: deps.adapter as unknown as DrizzleAdapter,
    dialect: deps.dialect,
    configured: deps.declaredPlugins,
  });
  for (const name of removed) {
    deps.logger.info(
      `The plugin "${name}" is no longer in your config. Its tables and data are kept, and it is recorded as removed from code. To use them again, add it back and run \`nextly plugins install ${name}\`.`
    );
  }
}

/**
 * Marks orphaned the permissions a removal applied in an earlier run left unmarked
 * (`leftoverPermissionsOf`): its file was recorded applied by hand, or its run stopped first.
 */
export async function markLeftoverPermissions(
  deps: MigrateCoreDeps
): Promise<void> {
  if (deps.markOrphanedPermissions === undefined) return;
  const left = await leftoverPermissionsOf(metadataArgsOf(deps, []));
  if (left === undefined) return;
  await assertSchemaLockHeld();
  await deps.markOrphanedPermissions(left.scope, left.migration);
}
