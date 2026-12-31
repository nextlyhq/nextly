/**
 * @fileoverview Database adapter factory with environment-based selection
 *
 * This module provides factory functions for creating database adapters based on
 * environment configuration. It supports PostgreSQL, MySQL, and SQLite with
 * automatic adapter selection via DB_DIALECT environment variable or DATABASE_URL
 * protocol detection.
 *
 * Key features:
 * - Tree-shakeable: Only bundles the adapter you use (via dynamic imports)
 * - Environment-first: Auto-detects from DB_DIALECT or DATABASE_URL
 * - Type-safe: Full TypeScript support with adapter capabilities
 * - Zero-config: Works with just environment variables
 *
 * @example
 * ```typescript
 * // Auto-detect from environment
 * const adapter = await createAdapterFromEnv();
 *
 * // Explicit configuration
 * const adapter = await createAdapter({
 *   type: 'postgresql',
 *   url: 'postgres://localhost:5432/mydb',
 * });
 * ```
 *
 * @module database/factory
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { BaseAdapterConfig } from "@nextlyhq/adapter-drizzle/types";

import { validatePostgresSchema } from "../domains/schema/services/postgres-schema";
import { env, readPoolSettings } from "../lib/env";
import { useServerCollation } from "../lib/system-columns";
import {
  MISSING_DATABASE_URL_ADVICE,
  schemaDatabaseUrl,
} from "../shared/lib/database-url";

import { loadDialectTables } from "./dialect-tables";
import {
  projectFixManager,
  sqliteDriverError,
  sqliteDriverFault,
} from "./sqlite-driver-build";

/**
 * Supported database adapter types
 *
 * @public
 */
export type AdapterType = "postgresql" | "mysql" | "sqlite";

/**
 * Configuration for creating a database adapter
 *
 * Extends BaseAdapterConfig with an optional type field for explicit
 * adapter selection. If type is not specified, the factory will detect
 * it from environment variables.
 *
 * @public
 */
export interface AdapterConfig extends BaseAdapterConfig {
  /**
   * Database adapter type
   *
   * If not specified, will be detected from DB_DIALECT environment variable
   * or DATABASE_URL protocol.
   */
  type?: AdapterType;

  /**
   * Connect without creating anything, for a run that must change nothing:
   * SQLite opens its file read-only and makes no folder or file, PostgreSQL
   * checks for its schema instead of creating it. MySQL creates nothing on
   * connect either way.
   */
  readOnly?: boolean;

  /**
   * SQLite only: whether the connect switches the file to WAL. Unset, it does,
   * as an application's own adapter does. `false` leaves the file in the
   * journal mode it is in. PostgreSQL and MySQL have no journal mode to keep.
   */
  wal?: boolean;

  /**
   * MySQL only: the level each transaction the adapter opens runs at when the
   * call names none (the MySQL adapter's `transactionIsolation`, from
   * `db.mysql.transactionIsolation`). Unset, READ COMMITTED. PostgreSQL and
   * SQLite send no level of their own and do not read it.
   */
  transactionIsolation?: "read committed" | "repeatable read";
}

/**
 * The caller's adapter config with the environment's pool and timeout values
 * layered underneath it.
 */
function mergedAdapterConfig(
  config: AdapterConfig | undefined,
  url: string | undefined
) {
  // Merge configuration with defaults, layering env-driven pool/timeouts
  // underneath any explicit config the caller passed. The DB_POOL_* env
  // vars have always been declared in env.ts but were never plumbed
  // through to the adapter — this restores the documented contract.
  // Caller-supplied `config.pool` / `config.queryTimeout` win.
  //
  // env values fall through to `undefined` when the operator hasn't set
  // the corresponding env var (the schemas are `.optional()` — see
  // shared/lib/env.ts). That lets the adapter's `??` cascade keep its
  // own dialect-specific defaults intact (e.g. the Postgres adapter's
  // `min: 0` cold-start-friendly default for Neon).
  const explicit = config ?? {};
  // Read alone rather than through `env`, which validates the whole environment: a caller that
  // names its database (`type` and `url`) must not be refused for a database target the
  // environment states, or leaves out.
  const settings = readPoolSettings();
  return {
    ...explicit,
    url,
    pool: overEnvDefaults(explicit.pool ?? {}, {
      max: settings.DB_POOL_MAX,
      min: settings.DB_POOL_MIN,
      idleTimeoutMs: settings.DB_POOL_IDLE_TIMEOUT,
      connectionTimeoutMs: settings.DB_POOL_CONNECTION_TIMEOUT,
    }),
    queryTimeout: overEnvDefaults(
      { value: (explicit as { queryTimeout?: number }).queryTimeout },
      { value: settings.DB_QUERY_TIMEOUT }
    ).value,
  };
}

/**
 * `defaults` with every key the caller set (neither `undefined` nor `null`)
 * taken from `explicit` instead — the `explicit ?? default` rule applied key by
 * key, with the caller's other keys kept.
 */
function overEnvDefaults<T extends Record<string, unknown>>(
  explicit: Partial<T>,
  defaults: T
): T {
  const out: Record<string, unknown> = { ...defaults };
  for (const [key, value] of Object.entries(explicit)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out as T;
}

/**
 * Import the dialect's adapter package and construct its adapter, not yet
 * connected. A literal specifier per dialect, so bundlers can resolve each
 * branch (see the note in `createAdapter`).
 */
async function loadAdapter(
  type: "postgresql" | "mysql" | "sqlite",
  adapterConfig: ReturnType<typeof mergedAdapterConfig>,
  url: string | undefined
): Promise<DrizzleAdapter> {
  const pkgName =
    type === "postgresql"
      ? "@nextlyhq/adapter-postgres"
      : type === "mysql"
        ? "@nextlyhq/adapter-mysql"
        : "@nextlyhq/adapter-sqlite";

  try {
    if (type === "postgresql") {
      const mod = await import("@nextlyhq/adapter-postgres");
      return mod.createPostgresAdapter({
        ...adapterConfig,
        readOnly: adapterConfig.readOnly === true,
      });
    } else if (type === "mysql") {
      const mod = await import("@nextlyhq/adapter-mysql");
      return mod.createMySqlAdapter(adapterConfig);
    } else {
      const mod = await import("@nextlyhq/adapter-sqlite");
      const sqliteConfig = {
        ...adapterConfig,
        url: url ?? "file:./data/nextly.db",
        // The SQLite adapter's own spelling: no folder made, file opened read-only.
        readonly: adapterConfig.readOnly === true,
      };
      return mod.createSqliteAdapter(sqliteConfig);
    }
  } catch (error) {
    throw new Error(
      `Failed to load database adapter for "${type}". ` +
        `Make sure ${pkgName} is installed:\n\n` +
        `  npm install ${pkgName}\n\n` +
        `Original error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Create a database adapter based on configuration
 *
 * This is the main factory function that creates and connects the appropriate
 * database adapter. If type is not specified in config, it will be detected
 * from environment variables.
 *
 * Dynamic imports are used to enable tree-shaking - only the adapter you use
 * will be bundled in production.
 *
 * @param config - Optional adapter configuration. If omitted, uses environment variables.
 * @returns Connected DrizzleAdapter instance
 * @throws {Error} If DATABASE_URL is missing for PostgreSQL/MySQL
 * @throws {Error} If unsupported database type is specified
 *
 * @example
 * ```typescript
 * // Auto-detect from environment
 * const adapter = await createAdapter();
 *
 * // Explicit PostgreSQL
 * const adapter = await createAdapter({
 *   type: 'postgresql',
 *   url: 'postgres://localhost:5432/mydb',
 * });
 *
 * // SQLite with custom path
 * const adapter = await createAdapter({
 *   type: 'sqlite',
 *   url: 'file:./data/production.db',
 * });
 * ```
 *
 * @public
 */
export async function createAdapter(
  config?: AdapterConfig
): Promise<DrizzleAdapter> {
  // Determine adapter type from config or environment
  const type = config?.type ?? detectAdapterType();
  const url = config?.url ?? environmentConnectionUrl();

  // Validate DATABASE_URL requirement (SQLite can use default path)
  if (!url && type !== "sqlite") {
    throw new Error(
      `A database URL is required for PostgreSQL and MySQL. ${MISSING_DATABASE_URL_ADVICE}`
    );
  }

  const adapterConfig = mergedAdapterConfig(config, url);

  // Load the matching adapter via a literal-string dynamic import per
  // dialect. The previous shape used a runtime variable specifier
  // ("await import(moduleId)") to prevent bundlers from pulling in every
  // adapter at compile time, but Turbopack and modern webpack can't
  // resolve a runtime-variable specifier and fail at "Cannot find module"
  // even when the package is installed. With literal strings each branch
  // is statically analysable; bundlers only emit code for branches that
  // are actually reachable, so the size cost is marginal (~30 KB per
  // dialect, server-only — clients never download adapter code).
  //
  // Each branch creates and connects its adapter inline. Drives type
  // inference end-to-end without forcing `unknown` casts: tsc sees the
  // real PostgresAdapter / MySqlAdapter / SqliteAdapter return types from
  // each adapter package.
  // Validate dialect before any import. Once we get past this guard the
  // remaining branches are exhaustive over `"postgresql" | "mysql" | "sqlite"`,
  // which is what lets us drop the `as unknown as ...` casts below.
  if (type !== "postgresql" && type !== "mysql" && type !== "sqlite") {
    const unknownType: string = String(type);
    throw new Error(`Unsupported database type: ${unknownType}`);
  }
  // Before the adapter exists: connecting one with a schema runs
  // `CREATE SCHEMA`, so an unusable name refused afterwards would already have
  // changed the database. Every adapter built from config comes through here
  // — the server's and each CLI command's — so this is where they all refuse,
  // naming the config setting rather than the adapter option.
  if (type === "postgresql" && config?.schema) {
    validatePostgresSchema(config.schema);
  }
  // The dialect's own tables load beside its adapter, so every adapter this
  // returns can have its tables read synchronously, and no other dialect's
  // tables are imported at all.
  const [adapter] = await Promise.all([
    loadAdapter(type, adapterConfig, url),
    loadDialectTables(type),
  ]);
  try {
    await adapter.connect();
  } catch (error) {
    // A SQLite driver whose compiled file is missing or built for another
    // Node.js fails here with a list of paths or a loader error. It is said
    // instead with the command that builds it, for the package manager this
    // project uses (`sqlite-driver-build`). Any other failure is thrown as it
    // was.
    // The project's files are read only once the failure is known to be one.
    if (type !== "sqlite" || sqliteDriverFault(error) === undefined) {
      throw error;
    }
    throw sqliteDriverError(error, projectFixManager(process.cwd())) ?? error;
  }
  // A MySQL server names the collation its slug columns compare exactly by
  // (`slugCollationMysql`). Recorded once connected, so an adapter that
  // failed to connect never replaces one whose server has answered.
  if (type === "mysql") useServerCollation(adapter);
  return adapter;
}

/**
 * The URL the app's adapter connects with where none is handed in.
 *
 * The app's URL (`env.DATABASE_URL`, which holds `POSTGRES_URL` where only
 * that is set), so app traffic goes through the provider's pooler where its
 * URL is a pooled one. In development the app applies schema changes itself:
 * the Schema Builder runs its migration files, and a changed configuration is
 * pushed. That work holds a session across statements, which a
 * transaction-mode pooler does not keep, so there the app connects with the
 * direct URL paired with its own (`schemaDatabaseUrl`), as `nextly migrate`
 * does. Everywhere else, `next build` and `next start` included, the app
 * changes no schema.
 */
function environmentConnectionUrl(): string | undefined {
  // Read first: it validates the environment, so a missing or malformed URL is
  // refused with the environment's own message.
  const appUrl = env.DATABASE_URL;
  if (env.NODE_ENV !== "development") return appUrl;
  return schemaDatabaseUrl(process.env)?.url ?? appUrl;
}

/**
 * Create adapter from environment variables only
 *
 * Convenience wrapper that creates an adapter using only environment
 * configuration. Equivalent to calling createAdapter() with no arguments.
 *
 * @returns Connected DrizzleAdapter instance
 * @throws {Error} If environment configuration is invalid
 *
 * @example
 * ```typescript
 * // In your .env file:
 * // DB_DIALECT=postgres
 * // DATABASE_URL=postgres://localhost:5432/mydb
 *
 * const adapter = await createAdapterFromEnv();
 * ```
 *
 * @public
 */
export async function createAdapterFromEnv(
  /**
   * Config-declared options the environment cannot carry.
   *
   * `db.postgres.schema` is the first: it comes from `nextly.config.ts`, not
   * from an env var, and the adapter is the thing that has to apply it.
   */
  options?: {
    schema?: string;
    readOnly?: boolean;
    /**
     * Pool settings a start asks for, each winning over its `DB_POOL_*`
     * variable, as the Proxy's start in a serverless function does.
     */
    pool?: BaseAdapterConfig["pool"];
    /**
     * `db.mysql.transactionIsolation`, which comes from `nextly.config.ts`
     * like `db.postgres.schema`, for the MySQL adapter to apply.
     */
    transactionIsolation?: AdapterConfig["transactionIsolation"];
  }
): Promise<DrizzleAdapter> {
  return createAdapter({
    ...(options?.schema !== undefined ? { schema: options.schema } : {}),
    ...(options?.readOnly === true ? { readOnly: true } : {}),
    ...(options?.pool !== undefined ? { pool: options.pool } : {}),
    ...(options?.transactionIsolation !== undefined
      ? { transactionIsolation: options.transactionIsolation }
      : {}),
  });
}

/**
 * Detect adapter type from environment variables
 *
 * Detection priority:
 * 1. DB_DIALECT environment variable (explicit setting)
 * 2. DATABASE_URL protocol (postgres://, mysql://, file:)
 * 3. Default to PostgreSQL with warning
 *
 * @returns Detected adapter type
 * @throws {Error} If DB_DIALECT is set to an unknown value
 *
 * @internal
 */
function detectAdapterType(): AdapterType {
  // One answer, reached in `shared/lib/env`: an explicit DB_DIALECT if the
  // operator stated one, otherwise the dialect the DATABASE_URL implies.
  //
  // This used to hold a second copy of the URL rules, behind a truthiness check
  // on a value that carried a Zod default and so was never falsy. The copy
  // could not run, which is why `DATABASE_URL=mysql://...` alone produced a
  // PostgreSQL adapter. The warning that followed it, for an environment with
  // neither variable set, could not run either: such an environment fails
  // validation with "DATABASE_URL is required for postgresql dialect" before
  // anything here reads it.
  return env.DB_DIALECT;
}

/**
 * Validate database environment configuration
 *
 * Checks that environment variables are properly configured before
 * attempting to create an adapter. This allows catching configuration
 * errors early in the application startup.
 *
 * @returns Validation result with errors if any
 *
 * @example
 * ```typescript
 * const validation = validateDatabaseEnv();
 * if (!validation.valid) {
 *   console.error('Database configuration errors:');
 *   validation.errors.forEach(err => console.error(`  - ${err}`));
 *   process.exit(1);
 * }
 * ```
 *
 * @public
 */
export function validateDatabaseEnv(): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const dialect = env.DB_DIALECT;
  const url = env.DATABASE_URL;

  // Check that at least one configuration method is provided
  if (!dialect && !url) {
    errors.push(
      "Either DB_DIALECT or DATABASE_URL must be set. " +
        "Set DB_DIALECT to 'postgresql', 'mysql', or 'sqlite'."
    );
  }

  // Validate DB_DIALECT value if provided
  if (dialect && !["postgresql", "mysql", "sqlite"].includes(dialect)) {
    errors.push(
      `Invalid DB_DIALECT: "${dialect}". Must be "postgresql", "mysql", or "sqlite".`
    );
  }

  // DATABASE_URL is required for PostgreSQL and MySQL (SQLite can use default).
  // `env.DATABASE_URL` holds POSTGRES_URL's value where only that is set.
  if (dialect && dialect !== "sqlite" && !url) {
    errors.push(
      `A database URL is required for ${dialect}. ${MISSING_DATABASE_URL_ADVICE}`
    );
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Health check for database adapter
 *
 * Tests database connectivity and returns health status with connection
 * statistics. This function connects to the database if not already connected,
 * executes a simple test query, and reports the results.
 *
 * @param adapter - Database adapter to check
 * @returns Health check result with connection status and statistics
 *
 * @example
 * ```typescript
 * const adapter = await createAdapterFromEnv();
 * const health = await checkAdapterHealth(adapter);
 *
 * if (health.healthy) {
 *   console.log(`Database ${health.dialect} is healthy`);
 *   console.log('Pool stats:', health.poolStats);
 * } else {
 *   console.error(`Database error: ${health.error}`);
 * }
 * ```
 *
 * @public
 */
export async function checkAdapterHealth(adapter: DrizzleAdapter): Promise<{
  healthy: boolean;
  dialect: string;
  connected: boolean;
  error?: string;
  poolStats?: {
    total: number;
    idle: number;
    waiting: number;
    active: number;
  } | null;
}> {
  try {
    const connected = adapter.isConnected();

    // Connect if not already connected
    if (!connected) {
      await adapter.connect();
    }

    // Execute simple connectivity test query
    // All SQL databases support SELECT 1
    const capabilities = adapter.getCapabilities();
    await adapter.executeQuery("SELECT 1 as test");

    // Get pool statistics (null for SQLite which doesn't have pooling)
    const poolStats = adapter.getPoolStats();

    return {
      healthy: true,
      dialect: capabilities.dialect,
      connected: adapter.isConnected(),
      poolStats,
    };
  } catch (error) {
    return {
      healthy: false,
      dialect: adapter.getCapabilities().dialect,
      connected: adapter.isConnected(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// Deprecated functions (createDatabaseAdapter, createDatabaseAdapterFromEnv,
// DatabaseConfig) have been removed. Use createAdapter() and createAdapterFromEnv()
// from this module instead.
