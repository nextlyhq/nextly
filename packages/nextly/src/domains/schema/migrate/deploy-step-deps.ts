/**
 * What `nextly migrate` hands `migrateCore` besides the files: the first run's
 * record, the orphan marks an applied migration sets, the refusal of a
 * translations column that cannot hold a newly translated field, the default
 * language a file's answers are judged against, and the field groups' tables
 * made addressable before a retired entity's values go. Built in one
 * place for the command and for the migrations at start, which are the same
 * step run by a production start, so the two write the same bookkeeping.
 *
 * @module domains/schema/migrate/deploy-step-deps
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { MigrateCoreDeps } from "../../../cli/commands/migrate";
import type { CommandContext } from "../../../cli/program";
import type { SupportedDialect } from "../../../cli/utils/adapter";
import type { DeclaredNames } from "../../../cli/utils/migration-discovery";
import type { SchemaRegistry } from "../../../database/schema-registry";
import { describeError } from "../../../errors/describe-error";
import { PermissionSeedService } from "../../auth/services/permission-seed-service";
import type { RecordedEntities } from "../../i18n/migration/recorded-before";
import { siteDefaultLanguage } from "../../i18n/migration/transition-recorder";
import type { localizableConfigEntities } from "../../i18n/runtime/localizable-config-entities";

import { pluginsRecordedNotInstalled } from "./command-access";
import { configurationRegistryRows } from "./first-run";
import {
  keepingUnrecordedPlugins,
  leavingPluginsNotInstalled,
  type MigrationOrphanScope,
} from "./permission-orphans";

/** The configuration the step runs for, as each of them reads it. */
type DeployStepConfig = {
  localization?: { defaultLocale?: string };
} & Parameters<typeof configurationRegistryRows>[0] &
  Parameters<typeof keepingUnrecordedPlugins>[1] &
  Parameters<typeof localizableConfigEntities>[0];

/** What the step runs against. */
export interface DeployStepRun {
  adapter: DrizzleAdapter;
  db: unknown;
  dialect: SupportedDialect;
  /** The app's migrations folder. */
  migrationsDir: string;
  logger: CommandContext["logger"];
  /** What the declared schema names, as the run judges old Builder files. */
  declared?: DeclaredNames;
  config: DeployStepConfig;
  /** Every entity as the registry recorded it before the run's first file. */
  recordedBefore: RecordedEntities | undefined;
  /**
   * The registry `adapter` resolves its tables through, asked for only where a
   * retired entity's values are to go: the one the command installs, or the one
   * the start set up and goes on registering its tables in. Undefined where the
   * start could set none up.
   */
  tableRegistry: () => SchemaRegistry | undefined;
}

/**
 * The run's logger as the services take one: its four levels, each bound to it, so a service
 * calling one detached still reaches the run's output.
 */
export function serviceLoggerOf(logger: CommandContext["logger"]): {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
} {
  return {
    debug: (message: string) => logger.debug(message),
    info: (message: string) => logger.info(message),
    warn: (message: string) => logger.warn(message),
    error: (message: string) => logger.error(message),
  };
}

/**
 * What an applied migration orphans (`MigrateCoreDeps.markOrphanedPermissions`), on the run's
 * own connection, lent to the services a permission write retires the cached answers through
 * (`withCommandServicesLent`), as Phase 4 writes. Each mark set or cleared is logged with the
 * grants the permission keeps (`logOrphanMarkChange`), at the operator's level, since a permission
 * leaving the role editor is what the operator needs to hear of. A mark that could not be written
 * is warned of by the service and named here with its migration.
 */
async function markOrphansOnRunConnection(
  adapter: DrizzleAdapter,
  scope: MigrationOrphanScope,
  migration: string,
  logger: CommandContext["logger"]
): Promise<void> {
  const serviceLogger = serviceLoggerOf(logger);
  // Loaded where the marks are written: the lent services reach the
  // registry services and the jobs, which a migration that marks nothing
  // never loads.
  const { withCommandServicesLent } = await import(
    "../../../cli/utils/lend-command-services"
  );
  const result = await withCommandServicesLent(adapter, serviceLogger, () =>
    new PermissionSeedService(adapter, serviceLogger).markOrphanedPermissions(
      scope.declared,
      scope
    )
  );
  if (result.errors > 0) {
    logger.warn(
      `The orphan marks of the permissions ${migration}.sql no longer declares were not all written; those not written stay as they were.`
    );
  }
}

/**
 * Every entity as the registry records it before the run's first file, so the translation tables
 * after the migrations can tell a field newly translated from one translated before. A new
 * database records nothing yet: nothing is judged, and its registry being absent is no fault to
 * report. Read before the run, by the command and by the migrations at start alike.
 */
export async function recordedBeforeTheRun(
  adapter: DrizzleAdapter,
  config: DeployStepConfig,
  logger: Pick<CommandContext["logger"], "warn">
): Promise<RecordedEntities | undefined> {
  if (!(await adapter.tableExists("dynamic_collections"))) return undefined;
  const { readRecordedEntities } = await import(
    "../../i18n/migration/recorded-before"
  );
  return readRecordedEntities(adapter, config, error =>
    logger.warn(
      `The registry could not be read, so no translations column is judged this run: ${describeError(error)}`
    )
  );
}

/** What `deployStepDeps` hands `migrateCore`. */
export type DeployStepDeps = Required<
  Pick<
    MigrateCoreDeps,
    | "defaultLanguage"
    | "firstRun"
    | "markOrphanedPermissions"
    | "beforeMetadata"
    | "prepareLeftoverTables"
  >
>;

/** Each of them for `run`; see the module comment. */
export function deployStepDeps(run: DeployStepRun): DeployStepDeps {
  const { adapter, config, logger } = run;
  return {
    // The language a file's answers are judged against (`refuseAnswersInAnotherLanguage`).
    defaultLanguage: () => siteDefaultLanguage(adapter, config),
    // A database with no registry record has its first run on this release: the record is
    // written once, and where no migration carries the registry, the rows come from this
    // configuration, as the starts before this release wrote them.
    firstRun: {
      configurationRows: () => configurationRegistryRows(config),
    },
    // A permission leaves when the recorded migration whose snapshot drops it applies, on
    // this run's connection, keeping its grants.
    markOrphanedPermissions: async (scope, migration) => {
      await markOrphansOnRunConnection(
        adapter,
        // A configured plugin the migration does not record keeps its permissions, even one
        // stored under the app's own owner key; one recorded uninstalled is not declared by
        // it, so the marks its uninstall wrote stay.
        leavingPluginsNotInstalled(
          keepingUnrecordedPlugins(scope, config),
          await pluginsRecordedNotInstalled(adapter)
        ),
        migration,
        logger
      );
    },
    // A retired entity's field-group values are read through the ORM, which can address no field
    // group's table while the adapter resolves Nextly's own alone: every one is registered first,
    // as `prune` registers them.
    prepareLeftoverTables: async () => {
      const registry = run.tableRegistry();
      if (registry === undefined) return;
      const { registerComponentSchemas } = await import(
        "../../field-groups/services/register-field-group-schemas"
      );
      await registerComponentSchemas({
        adapter,
        registry,
        dialect: run.dialect,
        logger: serviceLoggerOf(logger),
      });
    },
    // A translations column already in place that cannot hold a field the config newly
    // translates, judged as the files left it and before the registry records them: refused
    // here, the registry keeps its definitions and the next run is refused the same way.
    // Judged only once no file is pending, since a later one may still change the column.
    beforeMetadata: async () => {
      const [
        { findPendingFiles },
        { refuseCompanionColumnsThatCannotHold },
        { configTheCodeOwnsIn },
      ] = await Promise.all([
        import("../../../cli/commands/migrate"),
        import("../../i18n/runtime/companion-io"),
        import("../../../di/load-dynamic-tables"),
      ]);
      const pending = await findPendingFiles(
        adapter,
        run.db,
        run.dialect,
        run.migrationsDir,
        logger,
        run.declared
      );
      if (pending.length > 0) return;
      // Each field group's translations table beside the table its registry row names.
      const {
        fieldGroupRegistryUnreadable,
        readStoredFieldGroupTables,
        storedOrNewTableName,
      } = await import("../../field-groups/services/field-group-stored-tables");
      const stored = await readStoredFieldGroupTables(adapter);
      // Never names derived from a registry that could not be read: on a moved database they
      // would be the legacy ones, and the check would judge a translations table that is not
      // there and let the registry record definitions the real one cannot hold.
      if (!stored.usable) throw fieldGroupRegistryUnreadable(stored.reason);
      // Judged for the configuration code still owns, as the run's translations-table pass
      // provisions it (`ensureLocalizedCompanions`): a collection a demote handed to the Schema
      // Builder keeps its translations table as the Builder has it, so its code entry refuses
      // nothing here.
      await refuseCompanionColumnsThatCannotHold(
        adapter,
        await configTheCodeOwnsIn(adapter, config),
        run.recordedBefore,
        slug => storedOrNewTableName(stored, slug)
      );
    },
  };
}
