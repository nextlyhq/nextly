/**
 * CLI Database Adapter Utilities
 *
 * Helper functions for creating and managing database adapters
 * in CLI commands.
 *
 * @module cli/utils/adapter
 * @since 1.0.0
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  publishedMysqlTransactionIsolation,
  showTransactionIsolationWarnings,
} from "../../database/mysql-transaction-isolation";
import {
  activePostgresSchema,
  assertInstallationInConfiguredSchema,
  DEFAULT_POSTGRES_SCHEMA,
} from "../../domains/schema/services/postgres-schema";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import { dialectFromUrl } from "../../shared/lib/env";
import { DIALECTS } from "../../shared/lib/stated-dialect";
import { reportDryRun } from "../dry-run";
import {
  announceMode,
  announceStart,
  runSettingsRefusal,
} from "../environment";
import { connectionFailure, databaseEnvError } from "../errors/areas/database";
import type { CliError } from "../errors/cli-error";
import { runToHold } from "../local-owner/setup-only";
import { endAtProbe } from "../startup-probe";

import type { Logger } from "./logger";

/**
 * Supported database dialects
 */
export type SupportedDialect = "postgresql" | "mysql" | "sqlite";

/**
 * Options for creating a database adapter
 */
export interface CreateCliAdapterOptions {
  /**
   * Database dialect (postgresql, mysql, sqlite)
   * If not provided, will be detected from DATABASE_URL or DB_DIALECT env var
   */
  dialect?: SupportedDialect;

  /**
   * Database connection URL
   * If not provided, will use DATABASE_URL env var
   */
  databaseUrl?: string;

  /**
   * Logger instance for output
   */
  logger?: Logger;

  /**
   * The PostgreSQL schema this command should resolve in.
   *
   * Defaults to whatever `loadConfig` published, which is what every command
   * that reads `nextly.config.ts` already has. Passed explicitly only by a
   * caller that has no config — a test, or a command operating on a database
   * named entirely on the command line.
   */
  schema?: string;
}

/**
 * Result of database environment validation
 */
export interface DatabaseEnvValidation {
  /** Whether the environment is valid */
  valid: boolean;
  /** Error messages if invalid */
  errors: string[];
  /**
   * The first thing to fix, when invalid: what the CLI's error code is chosen by, so the code
   * never depends on the wording of `errors`.
   */
  problem?:
    | "url-missing"
    | "dialect-undetected"
    | "dialect-invalid"
    | "settings-disagree";
  /**
   * Where `problem` is `settings-disagree`: the run's refusal of them (`runSettingsRefusal`),
   * which names both settings.
   */
  refusal?: CliError;
  /** Detected dialect */
  dialect?: SupportedDialect;
  /** Database URL */
  databaseUrl?: string;
}

/**
 * Detect database dialect from connection URL
 *
 * @param url - Database connection URL
 * @returns Detected dialect or undefined
 */
export function detectDialectFromUrl(
  url: string
): SupportedDialect | undefined {
  // Delegates rather than restating. The environment schema resolves the
  // dialect for everything that reads `env.DB_DIALECT`, and a second copy of
  // these rules here meant the CLI and the runtime could disagree about the
  // same URL: this one accepted `.sqlite3` and that one did not.
  return dialectFromUrl(url);
}

/**
 * The dialect the environment names, by the rules every command reads it by: `DB_DIALECT`, else
 * the scheme of the URL a command connects with (`schemaDatabaseUrl`); or the first thing wrong
 * with it. Read without connecting, so a command that reads no database judges the environment as
 * one that connects does.
 */
export function environmentDialect(
  env: Readonly<Record<string, string | undefined>>
):
  | { dialect: SupportedDialect }
  | { problem: "dialect-undetected" | "dialect-invalid"; named?: string } {
  const url = schemaDatabaseUrl(env)?.url;
  const named = env.DB_DIALECT || (url ? detectDialectFromUrl(url) : undefined);
  if (!named) return { problem: "dialect-undetected" };
  if (!(DIALECTS as readonly string[]).includes(named)) {
    return { problem: "dialect-invalid", named };
  }
  return { dialect: named as SupportedDialect };
}

/**
 * Validate database environment variables
 *
 * @returns Validation result with errors if any
 */
export function validateDatabaseEnv(): DatabaseEnvValidation {
  // Every command that reaches a database checks its settings here first, so
  // this is where the run names its database, its mode and where its URL came from.
  announceMode();
  // Settings naming two different databases are refused here, before anything
  // opens either, and reported as any missing setting is.
  const refusal = runSettingsRefusal();
  if (refusal !== undefined) {
    return {
      valid: false,
      errors: [refusal.what],
      problem: "settings-disagree",
      refusal,
    };
  }
  const errors: string[] = [];
  let problem: DatabaseEnvValidation["problem"];
  // Every command connects as work that changes the schema does: over the direct URL paired with
  // the app's where one is set, past any pooler, else over the app's own.
  const databaseUrl = schemaDatabaseUrl(process.env)?.url;

  if (!databaseUrl) {
    errors.push(
      "DATABASE_URL environment variable is required (POSTGRES_URL is read where it is unset)"
    );
    problem = "url-missing";
  }

  // The dialect by the one reading of the environment (`environmentDialect`).
  const named = environmentDialect(process.env);
  if ("problem" in named) {
    errors.push(
      named.problem === "dialect-undetected"
        ? "Could not detect database dialect. Set DB_DIALECT to one of: postgresql, mysql, sqlite"
        : `Invalid DB_DIALECT: ${named.named ?? ""}. Must be one of: postgresql, mysql, sqlite`
    );
    problem ??= named.problem;
  }

  return {
    valid: errors.length === 0,
    errors,
    problem,
    dialect:
      errors.length === 0 && "dialect" in named ? named.dialect : undefined,
    databaseUrl: errors.length === 0 ? databaseUrl : undefined,
  };
}

/**
 * Database adapter interface (minimal for CLI use)
 */
export interface CLIDatabaseAdapter {
  dialect: SupportedDialect;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  getCapabilities(): { dialect: SupportedDialect };
}

/**
 * Create the CLI's own minimal database adapter, from environment or options.
 *
 * Named apart from `createAdapter` in `nextly/database`, which is a different
 * function returning a different type: that one builds the full
 * `DrizzleAdapter` an application runs on, this one builds the small
 * `CLIDatabaseAdapter` above, which is connect, disconnect and a dialect. Both
 * were published under one name from two entries, so an import site said
 * nothing about which had arrived or what it could do.
 *
 * @param options - Adapter creation options
 * @returns The CLI adapter instance
 * @throws Error if environment is invalid or adapter creation fails
 *
 * @example
 * ```typescript
 * const adapter = await createCliAdapter({ logger });
 * try {
 *   // Use adapter...
 * } finally {
 *   await adapter.disconnect();
 * }
 * ```
 */
export async function createCliAdapter(
  options: CreateCliAdapterOptions = {}
): Promise<CLIDatabaseAdapter> {
  const opened = await connectCliAdapter(options, false);
  // Only a read-only open reports a missing database; this one creates it.
  if ("missing" in opened) {
    throw connectionFailure(options.dialect ?? "sqlite", opened.missing);
  }
  return opened;
}

/** What a read-only open finds where the database it names is not there. */
export interface MissingDatabase {
  /** The sentence a dry run reports as the real run's refusal. */
  missing: string;
}

/**
 * Opens the database a dry run reads, changing nothing: SQLite's file is
 * opened read-only and neither it nor its folder is made, PostgreSQL's schema
 * is looked for and not created, and MySQL creates nothing on connect anyway.
 * A database that is not there comes back as `missing` instead of being made.
 */
export function openDryRunAdapter(
  options: CreateCliAdapterOptions = {}
): Promise<CLIDatabaseAdapter | MissingDatabase> {
  return connectCliAdapter(options, true);
}

/**
 * The database a command opens: as `createCliAdapter` opens it for a real run,
 * read-only for a dry run. A dry run whose database is not there reports that
 * as the real run's refusal and answers undefined, and the command then ends
 * with exit 0 having made nothing.
 */
export async function openCommandAdapter(
  options: CreateCliAdapterOptions & { dryRun?: boolean },
  logger: Logger
): Promise<CLIDatabaseAdapter | undefined> {
  if (options.dryRun !== true) return createCliAdapter(options);
  const opened = await openDryRunAdapter(options);
  if (!("missing" in opened)) return opened;
  reportDryRun(logger, { changes: [], refusals: [opened.missing] });
  return undefined;
}

/** PostgreSQL's code for a schema that does not exist. */
const INVALID_SCHEMA_NAME = "3F000";

/** The one connect behind `createCliAdapter` and `openDryRunAdapter`. */
async function connectCliAdapter(
  options: CreateCliAdapterOptions,
  readOnly: boolean
): Promise<CLIDatabaseAdapter | MissingDatabase> {
  // A command may connect without the settings check first, as
  // `plugins install` does; it names its database here instead (once a run).
  announceMode();
  // And settings naming two different databases are refused here, before the
  // driver is loaded: SQLite would create a file named after a server's address.
  const refusal = runSettingsRefusal();
  if (refusal !== undefined) throw refusal;
  const { dialect, databaseUrl } = cliTarget(options);
  options.logger?.debug(`Creating ${dialect} adapter...`);
  const missing = readOnly
    ? missingSqliteFile(dialect, databaseUrl)
    : undefined;
  if (missing) return missing;
  return createForTarget(options, readOnly, dialect, databaseUrl);
}

/**
 * The dialect and URL a command connects with: given, or read from the
 * environment as `validateDatabaseEnv` reads it (the direct URL where one is
 * set), the dialect detected from the URL when not given. Refused with
 * the errors the environment check gives, so a command that connects without
 * checking first still ends with the code for what is missing.
 */
function cliTarget(options: CreateCliAdapterOptions): {
  dialect: SupportedDialect;
  databaseUrl: string;
} {
  const databaseUrl =
    options.databaseUrl ?? schemaDatabaseUrl(process.env)?.url;
  const dialect =
    options.dialect ??
    (databaseUrl ? detectDialectFromUrl(databaseUrl) : undefined) ??
    (process.env.DB_DIALECT as SupportedDialect | undefined);
  if (!databaseUrl) {
    throw databaseEnvError({
      valid: false,
      errors: [],
      problem: "url-missing",
    });
  }
  if (!dialect) {
    throw databaseEnvError({
      valid: false,
      errors: [],
      problem: "dialect-undetected",
    });
  }
  return { dialect, databaseUrl };
}

/**
 * The file the SQLite adapter would open, by its own rule, when it is not
 * there: a read-only open must not make it. Undefined for any other dialect,
 * an in-memory database, or a file that exists.
 */
function missingSqliteFile(
  dialect: SupportedDialect,
  databaseUrl: string
): MissingDatabase | undefined {
  if (dialect !== "sqlite") return undefined;
  const file = databaseUrl.replace(/^file:/, "");
  if (file === ":memory:" || existsSync(resolve(file))) return undefined;
  return { missing: `The database does not exist: ${file}.` };
}

/**
 * Creates the adapter for the dialect and URL given, leaving the environment
 * untouched, with the static system tables resolvable on it. A read-only open
 * whose PostgreSQL schema is not there answers `missing`; any other failure to
 * connect ends with the one code every command that opens a database ends
 * with, and a failure of the tables' own code is thrown as it is.
 */
async function createForTarget(
  options: CreateCliAdapterOptions,
  readOnly: boolean,
  dialect: SupportedDialect,
  databaseUrl: string
): Promise<CLIDatabaseAdapter | MissingDatabase> {
  const { createAdapter } = await import("../../database/factory");
  // The CONFIGURED schema, not the default. `migrate` applying DDL through
  // `public` while the application it is migrating runs in `cms` splits the
  // lock and the ledger and leaves the tables where nothing reads them.
  const schema = options.schema ?? activePostgresSchema();
  // The configured `db.mysql.transactionIsolation`, as the config load
  // published it, so a command's transactions open at the level the site's
  // own do. Only the MySQL adapter reads it.
  const transactionIsolation = publishedMysqlTransactionIsolation();
  const failed = (error: unknown) =>
    openFailure(error, { dialect, schema, readOnly });
  let adapter: Awaited<ReturnType<typeof createAdapter>>;
  try {
    // The target is handed to the factory rather than set in `process.env` for the open: an open
    // can outlive the command that started it (`migrate:create` stops waiting for the database it
    // counts in while a PostgreSQL connect is still retrying), and one that put the earlier
    // variables back when it settled put them back over whatever the process had set since.
    adapter = await createAdapter({
      type: dialect,
      url: databaseUrl,
      ...(schema === DEFAULT_POSTGRES_SCHEMA ? {} : { schema }),
      ...(readOnly ? { readOnly: true } : {}),
      ...(transactionIsolation === undefined ? {} : { transactionIsolation }),
      // A SQLite file keeps the journal mode the app chose: the app's own open sets it, and a
      // switch here would need the file to itself, so a reader or an uncommitted write the app
      // holds would refuse the command.
      wal: false,
    });
  } catch (error) {
    return failed(error);
  }
  await finishOpening(adapter, () =>
    warnOfTransactionIsolation(adapter, transactionIsolation, options.logger)
  );
  // Past the tables' code, which every command that connects loads, and before the command's own
  // queries. Outside the handling above and below, which reports what it catches as a failed
  // connection.
  await endAtProbe("connected", () => adapter.disconnect());
  // Before the command creates or migrates anything: with the setting moved
  // on an existing site, `migrate` and `db:sync` would build a second, empty
  // installation in the newly named schema.
  if (dialect === "postgresql") {
    try {
      await assertInstallationInConfiguredSchema(adapter.getDrizzle(), schema);
    } catch (error) {
      await adapter.disconnect().catch(() => {});
      return failed(error);
    }
  }
  // Every command meets the local owner rule here, at its first connection: after its
  // configuration named the schema, through this connection, before any query of its own.
  if (runToHold() !== undefined) {
    const { holdToLocalPerson } = await import("../local-owner/gate");
    await holdToLocalPerson(adapter);
  }
  return adapter;
}

/**
 * Prints what `adapter` reports it could not keep about its transactions' level, and where the
 * configured level could not apply (`showTransactionIsolationWarnings`), once for a command's
 * adapter, as a start prints them for its own (`resolveAdapter`), one the command goes on to make
 * included: the adapter logs none of it itself.
 * Through the command's logger, else on the run's line (standard error, kept back by `--quiet`),
 * so a command's `--json` output stays one document.
 */
function warnOfTransactionIsolation(
  adapter: DrizzleAdapter,
  configured: ReturnType<typeof publishedMysqlTransactionIsolation>,
  logger: Logger | undefined
): void {
  showTransactionIsolationWarnings(adapter, configured, false, warning => {
    if (logger) logger.warn(warning);
    else announceStart(warning);
  });
}

/** The failures that came after a database had opened, while its open was finished. */
const AFTER_CONNECTING = new WeakSet<object>();

/**
 * Whether `error` came after its database had opened, while its tables were loaded or its
 * warnings printed, so it is no failed connection whatever its kind.
 */
export function cameAfterConnecting(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && AFTER_CONNECTING.has(error)
  );
}

/**
 * Gives an adapter that has connected the static system tables, then prints what it has to warn
 * of (`warn`), which it knows once connected. Where either fails, the connection is given up, and
 * the error is thrown as it is: the database answered, so this is not a failed connection, and
 * nothing about `DATABASE_URL` would mend it.
 */
async function finishOpening(
  adapter: DrizzleAdapter,
  warn: () => void
): Promise<void> {
  try {
    // The static system tables, resolvable by name from the moment the adapter exists. The
    // adapter writes only to a table its resolver holds, and several commands install no resolver
    // of their own before they write one: the schema lock seeds its field-group row through a
    // transaction insert, inside `migrate:resolve`, `migrate:baseline`, `migrate:down`, `upgrade`
    // and plugin install and uninstall. A command that installs its own resolver replaces this one.
    // Loaded here, as the factory is, so the CLI's light entry points do not import the tables.
    const { installRegistryResolver } = await import("./registry-resolver");
    installRegistryResolver(adapter);
    warn();
  } catch (error) {
    // A disconnect that fails says less than what was already wrong.
    await adapter.disconnect().catch(() => {});
    if (typeof error === "object" && error !== null) {
      AFTER_CONNECTING.add(error);
    }
    throw error;
  }
}

/**
 * What an open that failed ends with: a read-only one whose PostgreSQL schema is not there answers
 * `missing`, and any other is thrown as the one error every command that opens a database ends
 * with.
 */
function openFailure(
  error: unknown,
  target: { dialect: SupportedDialect; schema: string; readOnly: boolean }
): MissingDatabase {
  if (
    target.readOnly &&
    (error as { code?: unknown }).code === INVALID_SCHEMA_NAME
  ) {
    return {
      missing: `The database does not exist: PostgreSQL has no schema "${target.schema}".`,
    };
  }
  throw connectionFailure(target.dialect, error);
}

/**
 * Execute a function with a database adapter, ensuring cleanup
 *
 * @param fn - Function to execute with the adapter
 * @param options - Adapter creation options
 * @returns Result of the function
 *
 * @example
 * ```typescript
 * const result = await withAdapter(async (adapter) => {
 *   return await someOperation(adapter);
 * }, { logger });
 * ```
 */
export async function withAdapter<T>(
  fn: (adapter: CLIDatabaseAdapter) => Promise<T>,
  options: CreateCliAdapterOptions = {}
): Promise<T> {
  const adapter = await createCliAdapter(options);
  try {
    return await fn(adapter);
  } finally {
    await adapter.disconnect();
  }
}

/**
 * A dialect's human-readable name; it lives with the migration file writer,
 * which the server also runs, and is re-exported for the commands.
 */
export { getDialectDisplayName } from "../../domains/schema/migrate-create/dialect-name";

/**
 * Check if a dialect supports a specific feature
 *
 * @param dialect - Database dialect
 * @param feature - Feature to check
 * @returns Whether the feature is supported
 */
export function dialectSupports(
  dialect: SupportedDialect,
  feature: "transactions" | "jsonb" | "arrays" | "uuids"
): boolean {
  switch (feature) {
    case "transactions":
      return true;
    case "jsonb":
      return dialect === "postgresql";
    case "arrays":
      return dialect === "postgresql";
    case "uuids":
      return dialect === "postgresql";
    default:
      return false;
  }
}
