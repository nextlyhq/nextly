/**
 * What `nextly migrate:status` prints: the one document under `--json`, otherwise the listing of
 * migrations, the failed rollbacks, where the registry and the tables disagree, with `--schema`
 * each difference between the tables and the declared schema, and with `--check` the verdict. It
 * is handed what the run read and judged (`migrate-status.ts`), and reads nothing itself.
 *
 * CLI-only, as the command is: never imported from runtime code.
 *
 * @module cli/commands/migrate-status-report
 */
import {
  registryDisagreementLines,
  type RegistryDisagreements,
} from "../../domains/schema/migrate/registry-consistency";
import type { MigrationErrorJson } from "../../schemas/dynamic-collections/types";
import type { CommandContext } from "../context";
import { formatCount } from "../utils/logger";

import type { SchemaComparison } from "./migrate-status-schema";

/**
 * Combined status of a migration (file + database state).
 *
 * F11 adds two new states:
 * - `applied (modified)`: hash mismatch — file edited after apply.
 * - `applied (file missing)`: DB row exists but `.sql` file is gone.
 * - `applied (file removed)`: the same, but its removal was recorded on
 *   purpose (`migrate:resolve --removed`): information, not a problem.
 * - `applied (part off)`: a plugin's migration (`--plugin`) that belongs to an
 *   optional part of it the configuration does not turn on: kept, not missing.
 */
export interface MigrationStatus {
  filename: string;
  status:
    | "applied"
    | "applied (modified)"
    | "applied (file missing)"
    | "applied (file removed)"
    | "applied (part off)"
    | "pending"
    | "failed"
    | "unfinished";
  appliedAt: Date | null;
  durationMs: number | null;
  errorJson: MigrationErrorJson | null;
  checksumMismatch: boolean;
  /**
   * Present when the file is marked to run outside a transaction, so a
   * failure part-way leaves what ran before it applied.
   */
  outsideTransaction?: true;
}

/**
 * Collection with pending schema changes
 */
export interface CollectionPendingChange {
  slug: string;
  name: string;
  migrationStatus: string;
  lastMigrationId: string | null;
}

/** A migration out of step here, and why, in the words `--check` reports it with. */
export interface OutOfStep {
  filename: string;
  reason:
    | "not applied here"
    | "failed"
    | "failed: its last attempt recorded no outcome"
    | "applied here but missing from the folder"
    | "edited since it was applied (checksum differs)"
    | "a rollback of it failed or stopped part-way, so the schema may not match it"
    | "changed since it was recognised as a file an earlier Schema Builder wrote";
}

/** An applied migration whose latest rollback attempt failed or stopped. */
export interface FailedRollback {
  filename: string;
  failedAt: Date;
  note: string | null;
  /**
   * The DOWN may have committed part of its statements: on MySQL, or where
   * it ran outside a transaction (`outsideTransaction`).
   */
  possiblyPartial: boolean;
  /** The DOWN ran outside a transaction, as its migration is marked to. */
  outsideTransaction: boolean;
  /**
   * The attempt recorded no outcome: its process stopped, or is still
   * running. Its start is recorded only where part of a DOWN can commit
   * before it ends, so it is `possiblyPartial` too.
   */
  stopped: boolean;
}

/**
 * Result of the status command for JSON output
 */
export interface MigrateStatusResult {
  migrations: MigrationStatus[];
  /** Applied migrations whose latest rollback attempt failed. */
  failedRollbacks: FailedRollback[];
  collections: CollectionPendingChange[];
  /**
   * Where the registry and the tables disagree; null when the database has
   * no registry yet.
   */
  registry: RegistryDisagreements | null;
  /**
   * Why the registry could not be compared with the tables, when it could
   * not; `registry` is then null.
   */
  registryError?: string;
  /** The old Schema Builder files in the folder, which every reader ignores. */
  ignoredOldBuilderFiles: string[];
  /**
   * The database's schema version (`reportedSchemaVersion`): the newest app
   * migration its stored version names, or null where it names none.
   */
  schemaVersion: string | null;
  /** With `--check`: each migration out of step here, and why; none when in step. */
  outOfStep?: OutOfStep[];
  /** With `--schema`: each difference between the tables and the declared schema. */
  schema?: SchemaComparison;
  summary: {
    applied: number;
    pending: number;
    failed: number;
    unfinished: number;
    collectionsWithPendingChanges: number;
  };
}

/** The report: the one document under `--json`, otherwise the listing and, with `--check`, its verdict. */
export function printReport(
  options: { json?: boolean },
  context: CommandContext,
  result: MigrateStatusResult
): void {
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  displaySchemaVersion(result.schemaVersion, context);
  displayStatus(result.migrations, result.collections, result.summary, context);
  displayFailedRollbacks(result.failedRollbacks, context);
  displayRegistryDisagreements(result.registry, result.registryError, context);
  if (result.schema !== undefined) displaySchema(result.schema, context);
  if (result.outOfStep !== undefined) {
    displayVerdict(result.outOfStep, context.logger);
  }
}

/**
 * `--schema`'s section: each difference between a declared table and the database's, marked as
 * `nextly migrate` marks drift (`+` only in the database, `-` only declared, `?` both, unlike), or
 * the line saying there is none.
 */
function displaySchema(
  schema: SchemaComparison,
  context: CommandContext
): void {
  const { logger } = context;
  logger.newline();
  logger.divider();
  logger.newline();
  logger.info("Tables and Declared Schema");
  logger.newline();
  if (schema.differences.length === 0) {
    logger.success(
      `Every declared table matches the database (${formatCount(schema.tables, "table")} compared).`
    );
    return;
  }
  for (const { kind, detail } of schema.differences) {
    logger.error(`${kind} ${detail}`);
  }
  logger.newline();
  logger.info(
    `${formatCount(schema.differences.length, "difference")} across ${formatCount(schema.tables, "declared table")}. \`+\` is only in the database, \`-\` only declared, \`?\` in both and unlike.`
  );
}

/** The schema version's line of the status, as text. */
function displaySchemaVersion(
  version: string | null,
  context: CommandContext
): void {
  context.logger.keyValue("Schema version", version ?? "none stored");
}

function displayStatus(
  migrations: MigrationStatus[],
  collections: CollectionPendingChange[],
  summary: MigrateStatusResult["summary"],
  context: CommandContext
): void {
  const { logger } = context;

  if (migrations.length === 0) {
    logger.newline();
    logger.info("No migrations found.");
    logger.info(
      'Run `nextly migrate:create --name="<migration-name>"` to create a migration.'
    );
  } else {
    logger.newline();

    // F11: dropped Batch column (forward-only model has no batches);
    // added Duration so operators can spot slow migrations at a glance.
    const headers = ["Migration", "Status", "Applied At (UTC)", "Duration"];
    const rows: (string | number | boolean)[][] = migrations.map(m => {
      const statusDisplay = `${formatStatusForDisplay(m.status)}${
        m.outsideTransaction ? " (no transaction)" : ""
      }`;
      return [
        m.filename,
        statusDisplay,
        m.appliedAt ? utcTime(m.appliedAt) : "-",
        m.durationMs !== null ? `${m.durationMs}ms` : "-",
      ];
    });

    logger.table(headers, rows);
    for (const hint of statusHints(migrations)) logger.info(hint);
    if (context.options.verbose) logVerboseDetails(migrations, logger);

    logger.newline();
    const line = summaryLine(summary);
    if (line !== undefined) logger.info(line);
  }

  if (collections.length > 0) logPendingCollections(collections, logger);
}

/** The notes under the table that explain a status some row shows. */
function statusHints(migrations: readonly MigrationStatus[]): string[] {
  const hints: string[] = [];
  if (migrations.some(m => m.status === "unfinished")) {
    hints.push(
      "(unfinished): its last attempt recorded no outcome: the process running it stopped, or is still running. `nextly migrate` refuses one that runs outside a transaction, or any on MySQL, until it is finished by hand and recorded, or reversed and cleared with `nextly migrate:resolve --failed-cleanup <file>`."
    );
  }
  if (migrations.some(m => m.outsideTransaction && m.status === "pending")) {
    hints.push(
      "(no transaction): marked -- nextly:no-transaction (a plugin module: transaction: false), so it runs outside a transaction; if a statement fails, the statements before it stay applied."
    );
  }
  return hints;
}

/** `--verbose`: each failure's recorded error, and each edited migration. */
function logVerboseDetails(
  migrations: readonly MigrationStatus[],
  logger: CommandContext["logger"]
): void {
  const failedMigrations = migrations.filter(
    m => m.status === "failed" && m.errorJson
  );
  if (failedMigrations.length > 0) {
    logger.newline();
    logger.error("Error Details:");
    for (const m of failedMigrations) {
      // F11: render the structured error_json so operators see SQLSTATE
      // and the failing statement, not just an opaque message.
      const e = m.errorJson;
      logger.error(`  ${m.filename}: ${e?.message ?? "unknown error"}`);
      if (e?.sqlState) logger.error(`    sqlState: ${e.sqlState}`);
      if (e?.statement) logger.error(`    statement: ${e.statement}`);
    }
  }

  const modifiedMigrations = migrations.filter(m => m.checksumMismatch);
  if (modifiedMigrations.length > 0) {
    logger.newline();
    logger.warn("Modified Migrations (checksum mismatch):");
    for (const m of modifiedMigrations) {
      logger.warn(`  ${m.filename}`);
    }
  }
}

/** The summary line, naming each non-zero count, or undefined for none. */
export function summaryLine(
  summary: MigrateStatusResult["summary"]
): string | undefined {
  const parts = (
    [
      [summary.applied, "applied"],
      [summary.pending, "pending"],
      [summary.failed, "failed"],
      [summary.unfinished, "unfinished"],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  return parts.length > 0 ? `Summary: ${parts.join(", ")}` : undefined;
}

/** The collections whose schema changed with no migration for it yet. */
function logPendingCollections(
  collections: readonly CollectionPendingChange[],
  logger: CommandContext["logger"]
): void {
  logger.newline();
  logger.divider();
  logger.newline();
  logger.info("Collections with Pending Changes");
  logger.newline();

  const collHeaders = ["Collection", "Slug", "Status"];
  const collRows: (string | number | boolean)[][] = collections.map(c => [
    c.name,
    c.slug,
    c.migrationStatus,
  ]);

  logger.table(collHeaders, collRows);

  logger.newline();
  logger.info(
    `${formatCount(collections.length, "collection")} with pending schema changes.`
  );
  logger.info(
    'Run `nextly migrate:create --name="<migration-name>"` to generate migrations.'
  );
}

// F11: render the status union as a human-friendly string. Title-cased
// for table display; matches the colour intent (green = applied, yellow
// = applied (modified), red = applied (file missing) / failed). The
// underlying logger doesn't take colours here; we just title-case the text.
function formatStatusForDisplay(status: MigrationStatus["status"]): string {
  switch (status) {
    case "applied":
      return "Applied";
    case "applied (modified)":
      return "Applied (modified)";
    case "applied (file missing)":
      return "Applied (file missing)";
    case "applied (file removed)":
      return "Applied (file removed)";
    case "applied (part off)":
      return "Applied (part off)";
    case "pending":
      return "Pending";
    case "failed":
      return "Failed";
    case "unfinished":
      return "Unfinished";
  }
}

/**
 * `date` in UTC, to the second, as `2026-07-09 21:04:05`: a listing reads the same on every machine,
 * and beside a migration's name, which is stamped in UTC. What prints it says it is UTC.
 */
function utcTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/** Warns about each applied migration whose rollback failed. */
function displayFailedRollbacks(
  failures: readonly FailedRollback[],
  context: CommandContext
): void {
  for (const failure of failures) {
    const failed = `${failure.filename}: a rollback failed at ${utcTime(failure.failedAt)} UTC`;
    const compare =
      "It is still recorded as applied; compare the schema with the migration before running migrate or migrate:down again.";
    context.logger.warn(
      failure.stopped
        ? `${failure.filename}: a rollback started at ${utcTime(failure.failedAt)} UTC recorded no outcome: the process running it stopped, or is still running, and part of its DOWN may have committed. ${compare}`
        : failure.outsideTransaction
          ? `${failed}. Its DOWN ran outside a transaction, so the statements before the failing one stayed applied. ${compare}`
          : failure.possiblyPartial
            ? `${failed}, and MySQL may have committed part of its DOWN. ${compare}`
            : `${failed} and was undone; it is still applied.`
    );
  }
}

/** Warns about each place the registry and the tables disagree. */
function displayRegistryDisagreements(
  registry: RegistryDisagreements | null,
  registryError: string | undefined,
  context: CommandContext
): void {
  if (registryError !== undefined) {
    context.logger.warn(
      `Could not compare the registry with the tables: ${registryError}`
    );
    return;
  }
  const lines = registryDisagreementLines(registry);
  if (lines.length === 0) return;
  const { logger } = context;
  logger.newline();
  logger.divider();
  logger.newline();
  logger.info("Registry and Tables");
  logger.newline();
  for (const line of lines) logger.warn(line);
}

/** `--check`'s verdict under the listing: in step, or each migration out of step with its reason. */
function displayVerdict(
  outOfStep: readonly OutOfStep[],
  logger: CommandContext["logger"]
): void {
  logger.newline();
  if (outOfStep.length === 0) {
    logger.success(
      "Every migration in the folder is applied here, and none changed since."
    );
    return;
  }
  for (const { filename, reason } of outOfStep) {
    logger.error(`${filename}: ${reason}`);
  }
}
