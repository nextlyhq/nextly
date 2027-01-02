/**
 * `nextly repair-columns`: report every column whose type or nullability differs from its field's
 * descriptor, on every table Nextly builds from field definitions, and with `--apply` convert the
 * ones that are safe.
 *
 * It compares the live database with each field as the database last had it applied, gives every
 * column one outcome, and exits with the code its outcomes give: 0 when no difference remains, 2
 * when differences remain, 3 when a conversion failed or was interrupted, and 1 when it could not
 * run. With `--json` it writes one document to standard output and nothing else there.
 *
 * A change the configuration holds and no migration has applied is reported as pending, never
 * converted: every column of an entity no migration has applied yet, or of one the configuration
 * or a checked-out Builder manifest removes, and every column a table rename moves. A record of
 * what was applied that cannot be read (a migration snapshot, or a registry row naming no table)
 * is a run that could not run. So is a checkout without a migration the database has applied: its
 * snapshot is the definition last applied, and an older one would convert columns back. So is an
 * attempt at a migration that is unresolved and may have stopped part-way. A dry run names the run
 * that holds the schema lock instead, while one does, as the attempt may be its own; `--apply` waits
 * for the lock and judges the attempt under it.
 *
 * Without `--apply` it changes nothing: no table, row, registry entry or ledger row, and it never
 * takes the schema lock, only reads who holds it. With `--apply` it takes the schema lock, converts
 * each safe column and records each repair; a lock still held after the wait is a run that could
 * not run.
 *
 * A table another database session is using is waited for in short tries, retried after growing
 * pauses up to a total, as every schema change waits (`--lock-timeout`, `--lock-timeout-total`, or
 * `NEXTLY_LOCK_TIMEOUT` and `NEXTLY_LOCK_TIMEOUT_TOTAL`), one total per table per run. A table
 * still in use when its tries end has its columns reported as unavailable, locked (exit 2), or
 * interrupted where a conversion holds a recorded step (exit 3), and the run goes on with the
 * other tables. Each try's notice goes to standard error.
 *
 * A lossy column converts only under the data-loss consent naming it (`--accept-data-loss=
 * table.column`, or `NEXTLY_ACCEPT_DATA_LOSS`), or, in a run that may ask, a yes at the terminal.
 * Whether a run may ask is decided once, before anything is asked, from whether standard input and
 * output are both terminals (`canPrompt`, which `--non-interactive` and CI turn off); a run that
 * may not never reads standard input, and skips and reports such a column. A `--json` run never
 * asks, as its standard output holds the document alone.
 *
 * The domain modules are imported when the command runs, not when the CLI loads, so listing the
 * CLI's commands does not pull in the schema services.
 */
import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import {
  busyTableBounds,
  type BusyTableBounds,
} from "../../domains/schema/busy-table/bounds";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import type {
  ClearingQuestion,
  EntitiesRead,
} from "../../domains/schema/repair-columns/apply";
import { describeKey } from "../../domains/schema/repair-columns/report";
import type { RepairColumnsDocument } from "../../domains/schema/repair-columns/report-json";
import type { TableWaits } from "../../domains/schema/repair-columns/table-wait";
import { storableErrorOf } from "../../errors/failure-text";
import { getCoreVersion } from "../../plugins/core-version";
import type { CommandContext, GlobalOptions } from "../context";
import { databaseEnvError, printCliError, toCliError } from "../errors";
import { cliErrorDocsUrl } from "../errors/registry";
import { recordRunErrorCode } from "../usage-data/run-error";
import { createCliAdapter, validateDatabaseEnv } from "../utils/adapter";
import { loadConfig } from "../utils/config-loader";
import {
  askToDeleteInTerminal,
  readDataLossConsent,
  type AcceptDataLossOption,
} from "../utils/data-loss-consent";
import type { DeclaredNames } from "../utils/migration-discovery";
import { installRegistryResolver } from "../utils/registry-resolver";

export interface RepairColumnsOptions {
  config?: string;
  cwd?: string;
  verbose?: boolean;
  json?: boolean;
  /** Convert each safe column, rather than only report. */
  apply?: boolean;
  /** The data-loss consent's flag, as the option parser hands it over. */
  acceptDataLoss?: AcceptDataLossOption;
  /**
   * Whether the run may ask the person at the terminal, decided before anything is asked. False
   * when left out, so a caller that did not decide never reaches a question.
   */
  interactive?: boolean;
  /** `--lock-timeout`, as the option parser hands it over: one try's bound, in seconds. */
  lockTimeout?: string;
  /** `--lock-timeout-total`: every try for one table together, in seconds. */
  lockTimeoutTotal?: string;
}

/** The question a run that may ask puts before clearing a lossy column's values. */
export function clearingQuestionText(question: ClearingQuestion): string {
  const values = question.count === 1 ? "1 value" : `${question.count} values`;
  const shown = question.first.map(describeKey).join(", ");
  const more =
    question.count > question.first.length
      ? `, and ${question.count - question.first.length} more`
      : "";
  return `${question.table}.${question.column}: ${values} the new type cannot hold would be cleared (set to null), in rows ${shown}${more}. Clear them and convert the column?`;
}

/**
 * Read the database and build the run's document. Anything that stops the run before it can report
 * (no database settings, a configuration that does not load, a database it cannot read) is
 * returned as the document of a run that could not run, with the error that stopped it, so both
 * outputs end with the same code.
 */
export async function runRepairColumns(
  options: RepairColumnsOptions,
  context: CommandContext
): Promise<{ document: RepairColumnsDocument; error: unknown }> {
  try {
    return { document: await report(options, context), error: null };
  } catch (error) {
    const { couldNotRunDocument } = await import(
      "../../domains/schema/repair-columns/report-json"
    );
    const cliError = toCliError(error);
    // The code its document names goes with the run's usage data, as the text shape's would.
    recordRunErrorCode(cliError.code);
    return {
      document: couldNotRunDocument({
        nextlyVersion: getCoreVersion(),
        error: {
          code: cliError.code,
          message: cliError.what,
          cause: cliError.why,
          next: cliError.next,
          docs: cliErrorDocsUrl(cliError.code),
        },
      }),
      error,
    };
  }
}

async function report(
  options: RepairColumnsOptions,
  context: CommandContext
): Promise<RepairColumnsDocument> {
  const { logger } = context;
  const env = validateDatabaseEnv();
  if (!env.valid || env.dialect === undefined) throw databaseEnvError(env);
  const dialect = env.dialect;
  // Read before anything else, so a list that does not parse stops the run having changed nothing.
  // Its notices go to standard error, which a `--json` run keeps clear of its document.
  const consent = readDataLossConsent({
    flag: options.acceptDataLoss,
    warn: message => process.stderr.write(`${message}\n`),
  });
  // So are the bounds of the wait for a busy table: a value outside its range changes nothing.
  const bounds: BusyTableBounds = busyTableBounds({
    flags: {
      ...(options.lockTimeout === undefined
        ? {}
        : { lockTimeout: options.lockTimeout }),
      ...(options.lockTimeoutTotal === undefined
        ? {}
        : { lockTimeoutTotal: options.lockTimeoutTotal }),
    },
    env: process.env,
  });
  // Each try's notice goes to standard error, which a `--json` run keeps clear of its document.
  const tableWait = {
    bounds,
    notify: (line: string) => {
      process.stderr.write(`${line}\n`);
    },
  };
  const cwd = options.cwd ?? context.cwd;
  const { config, projectRoot, deferredExtends } = await loadConfig({
    // Reads the app's entities: with no configuration file it refuses rather than act on none.
    missing: "refuse",
    configPath: options.config,
    cwd,
    // The loader writes its diagnostics to standard output, which under `--json` holds the
    // document alone.
    debug: options.verbose === true && options.json !== true,
  });

  const [
    { readRepairEntities },
    { dryRunReport },
    { applyRepairs },
    { compileExtensionSchema },
    { declaredFieldGroupStorage },
    { assertAppliedFilesPresent, refuseUnresolvedAppAttempts },
  ] = await Promise.all([
    import("../../domains/schema/repair-columns/read-entities"),
    import("../../domains/schema/repair-columns/run-report"),
    import("../../domains/schema/repair-columns/apply"),
    import("../../domains/schema/extension/publish"),
    import("../../domains/field-groups/services/field-group-stored-tables"),
    import("./migrate"),
  ]);

  const adapter = (await createCliAdapter({
    dialect,
    databaseUrl: env.databaseUrl,
    logger,
  })) as unknown as DrizzleAdapter & { disconnect(): Promise<void> };
  try {
    installRegistryResolver(adapter);
    // The services log with a metadata argument the CLI logger has no place for, and nothing they
    // log here is a finding, so it goes to debug output.
    const debug = (message: string) => logger.debug(message);
    // An apply reads them once it holds the schema lock; a dry run takes no lock and reads now.
    // The app's overrides of its entities' columns, from its schema hooks: a column it overrides is
    // judged against that storage, not the field's own.
    const fieldGroups = await declaredFieldGroupStorage(
      adapter,
      config.fieldGroups
    );
    const extensionSchema = await compileExtensionSchema({
      ...(fieldGroups === undefined
        ? {}
        : {
            fieldGroupTables: fieldGroups.tables,
            fieldGroupTypeColumns: fieldGroups.typeColumns,
          }),
      dialect,
      plugins: config.plugins ?? [],
      config,
      logger: { warn: debug },
    });
    const overrides =
      extensionSchema === undefined
        ? undefined
        : { byTable: extensionSchema.columnOverrides };
    const migrationsDir = resolve(cwd, config.db.migrationsDir);
    // A checkout older than the database holds no snapshot of what was last applied, so it is
    // refused as `nextly migrate` refuses it. The declared names tell an old Schema Builder file,
    // as they do there.
    // So is an attempt at a migration that may have stopped part-way: what of it ran is in the
    // database and in no snapshot, and a conversion would undo it. Asked in the order
    // `nextly migrate` asks them.
    const checkHistory = async (
      declared: DeclaredNames,
      read: EntitiesRead
    ) => {
      const history = {
        adapter,
        db: adapter.getDrizzle(),
        dialect,
        migrationsDir,
        logger,
        declared,
        command: "nextly repair-columns",
      };
      await assertAppliedFilesPresent(history);
      // A read made only to ask, before the lock, waits for a migration still running as the lock
      // does; its attempt is judged under the lock.
      if (read.beforeLock === true) return;
      await refuseUnresolvedAppAttempts(history);
    };
    // Said once a run, however many times the run reads the entities (a dry run reads them again
    // where a migration may have ended, an apply before the lock and under it), on standard error,
    // which a `--json` run keeps clear of its document. Not under `--quiet`, which shows errors
    // only: the run goes on, so this is no error. Not through the logger either, which writes to
    // standard output.
    let noticed = context.options.quiet === true;
    const notice = (line: string) => {
      if (noticed) return;
      noticed = true;
      process.stderr.write(`${line}\n`);
    };
    const readEntities = (
      waits: TableWaits | undefined,
      read: EntitiesRead = {}
    ) =>
      readRepairEntities({
        ...(overrides !== undefined ? { overrides } : {}),
        adapter,
        dialect,
        config,
        // The manifest and the plugins' extensions of it: a Builder entity is configured as the next
        // migration would apply it, not only as the registry last saved it.
        projectRoot,
        ...(deferredExtends !== undefined ? { deferredExtends } : {}),
        migrationsDir,
        checkHistory: declared => checkHistory(declared, read),
        notice,
        logger: { debug, info: debug, warn: debug, error: debug },
        ...(waits === undefined ? {} : { waits }),
      });
    const run = {
      adapter,
      dialect,
      nextlyVersion: getCoreVersion(),
      tableWait,
    };
    return options.apply === true
      ? await applyRepairs({
          ...run,
          entities: readEntities,
          consent,
          ...(options.interactive === true
            ? {
                confirmClearing: (question: ClearingQuestion) =>
                  askToDeleteInTerminal(clearingQuestionText(question)),
              }
            : {}),
        })
      : await dryRunReport({ ...run, entities: readEntities });
  } finally {
    await adapter.disconnect();
  }
}

/** Print the run: the one document under `--json`, otherwise the text report or the error. */
async function printRun(
  run: { document: RepairColumnsDocument; error: unknown },
  json: boolean,
  logger: CommandContext["logger"]
): Promise<void> {
  if (json) {
    process.stdout.write(
      `${JSON.stringify(storableErrorOf(run.document), null, 2)}\n`
    );
    return;
  }
  if (run.document.result === null) {
    printCliError(logger, run.error);
    return;
  }
  const { formatReport } = await import(
    "../../domains/schema/repair-columns/run-report"
  );
  for (const line of formatReport(run.document)) {
    logger[line.level](line.text);
  }
}

/**
 * The action of `nextly repair-columns`, loaded when it runs, with the
 * context factory the program registered it with.
 */
export function repairColumnsAction(
  createContext: (options: GlobalOptions) => CommandContext
) {
  return async (
    options: {
      json?: boolean;
      apply?: boolean;
      acceptDataLoss?: AcceptDataLossOption;
      lockTimeout?: string;
      lockTimeoutTotal?: string;
    },
    cmd: Command
  ) => {
    const globals = cmd.optsWithGlobals<GlobalOptions>();
    const context = createContext(globals);
    const json = options.json === true;
    // Decided here, before anything is asked, and never by reading standard input: only an apply
    // asks, and never under `--json`.
    const interactive = options.apply === true && !json && canPrompt();
    // A dry run clears nothing, so a consent given to it covers nothing; said once, on standard
    // error, so a `--json` document stays whole.
    if (
      options.apply !== true &&
      options.acceptDataLoss !== undefined &&
      options.acceptDataLoss !== false
    ) {
      process.stderr.write(
        "--accept-data-loss takes effect only with --apply: this run changes nothing.\n"
      );
    }
    // Under `--json` standard output holds the document alone: the logger, which writes to it,
    // keeps to errors, which go to standard error.
    if (json)
      context.logger.setOptions({
        ...context.logger.getOptions(),
        quiet: true,
      });
    const run = await runRepairColumns(
      {
        config: globals.config,
        cwd: globals.cwd,
        verbose: globals.verbose,
        json,
        apply: options.apply === true,
        acceptDataLoss: options.acceptDataLoss,
        interactive,
        ...(options.lockTimeout === undefined
          ? {}
          : { lockTimeout: options.lockTimeout }),
        ...(options.lockTimeoutTotal === undefined
          ? {}
          : { lockTimeoutTotal: options.lockTimeoutTotal }),
      },
      context
    );
    await printRun(run, json, context.logger);
    // Set rather than exited with, so the output above finishes writing on a pipe.
    process.exitCode = run.document.exitCode;
  };
}
