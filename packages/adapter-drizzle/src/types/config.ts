/**
 * Database adapter configuration type definitions.
 *
 * @packageDocumentation
 */

import type { SqlParam } from "./core";

/**
 * Logger interface for adapter operations.
 *
 * @remarks
 * Adapters use this interface to log queries, errors, and performance metrics.
 *
 * @public
 */
export interface AdapterLogger {
  /**
   * Log a query execution.
   *
   * @param sql - SQL statement
   * @param params - Query parameters
   * @param durationMs - Query execution time in milliseconds
   */
  query?: (sql: string, params?: SqlParam[], durationMs?: number) => void;

  /**
   * Log an error.
   *
   * @param error - Error object
   * @param context - Additional context about the error
   */
  error?: (error: Error, context?: Record<string, unknown>) => void;

  /**
   * Log a debug message.
   *
   * @param message - Debug message
   * @param context - Additional context
   */
  debug?: (message: string, context?: Record<string, unknown>) => void;

  /**
   * Log a warning.
   *
   * @param message - Warning message
   * @param context - Additional context
   */
  warn?: (message: string, context?: Record<string, unknown>) => void;

  /**
   * Log an info message.
   *
   * @param message - Info message
   * @param context - Additional context
   */
  info?: (message: string, context?: Record<string, unknown>) => void;
}

/**
 * Connection pool configuration.
 *
 * @remarks
 * Controls connection pooling behavior. SQLite adapters ignore these
 * settings as SQLite uses a single connection, except
 * `connectionTimeoutMs`, which bounds the wait for that one connection.
 *
 * @public
 */
export interface PoolConfig {
  /** Minimum number of connections in the pool */
  min?: number;

  /** Maximum number of connections in the pool */
  max?: number;

  /** Time (ms) before an idle connection is closed */
  idleTimeoutMs?: number;

  /**
   * Time (ms) a request waits for a connection before it fails as
   * "database busy" (code `NEXTLY_POOL_WAIT_TIMEOUT` from the adapter,
   * `DATABASE_BUSY` from Nextly), the same on every dialect. On PostgreSQL
   * and MySQL it is the wait for a connection already in the pool; it is also
   * the time a new one gets to open, and one that cannot open in time is a
   * connection error rather than busy. On SQLite, the wait for the one
   * connection behind the transactions ahead. `0` waits without limit.
   *
   * @default 15000 (a PostgreSQL provider may set its own: Neon's is 20000)
   */
  connectionTimeoutMs?: number;

  /**
   * Time (ms) a connection may stay open: once it is older, it is closed when
   * it is next idle, and a new one opened when needed. Lets a pool follow a
   * database failover or a load balancer's rebalancing. PostgreSQL only
   * (pg-pool's `maxLifetimeSeconds`); MySQL and SQLite ignore it.
   *
   * @default unset: a connection is closed only for being idle
   */
  maxLifetimeMs?: number;
}

/**
 * SSL/TLS configuration for database connections.
 *
 * @remarks
 * Relevant for PostgreSQL and MySQL. SQLite doesn't use network connections.
 *
 * @public
 */
export interface SslConfig {
  /** Reject unauthorized certificates (default: true for production) */
  rejectUnauthorized?: boolean;

  /** Path to CA certificate file */
  ca?: string;

  /** Path to client certificate file */
  cert?: string;

  /** Path to client private key file */
  key?: string;
}

/**
 * Base adapter configuration.
 *
 * @remarks
 * Common configuration options for all database adapters. Dialect-specific
 * adapters may extend this interface with additional options.
 *
 * @public
 */
export interface BaseAdapterConfig {
  /**
   * Database connection URL.
   *
   * @remarks
   * Examples:
   * - PostgreSQL: `postgres://user:pass@localhost:5432/dbname`
   * - MySQL: `mysql://user:pass@localhost:3306/dbname`
   * - SQLite: `file:./data/app.db` or `file::memory:`
   */
  url?: string;

  /** Database host (alternative to URL) */
  host?: string;

  /** Database port (alternative to URL) */
  port?: number;

  /** Database name (alternative to URL) */
  database?: string;

  /** Database user (alternative to URL) */
  user?: string;

  /** Database password (alternative to URL) */
  password?: string;

  /** Connection pool configuration */
  pool?: PoolConfig;

  /** Logger instance for queries and errors */
  logger?: AdapterLogger;

  /**
   * Schema name (PostgreSQL only).
   *
   * Applied as `search_path` in the pool's startup options, which is the
   * pooled-safe way to set it: a `SET search_path` issued as a query belongs
   * to whichever pooled connection happened to run it, so the next checkout
   * would see the default again.
   *
   * The adapter creates the schema if it is missing, because `search_path`
   * naming a schema that does not exist does not fail — it falls through, and
   * the tables land somewhere else.
   *
   * A connection pooler may refuse the startup option (PgBouncer before 1.26)
   * or drop it unseen (one told to ignore `options`), and an `options`
   * parameter in the connection string replaces it, so connect checks that
   * the connection's `current_schema()` is this one and fails if it is not.
   * Behind such a pooler, set it on the database role
   * (`ALTER ROLE … SET search_path = …`), which every server connection
   * starts with.
   *
   * Declared here since the first release and read by nothing until now, which
   * is why setting it appeared to work and changed nothing.
   */
  schema?: string;

  /** SSL/TLS configuration */
  ssl?: SslConfig | boolean;

  /**
   * Read by no adapter: setting it changes nothing.
   *
   * @deprecated Kept so existing configs still type-check; it will be removed
   * in a later release. On PostgreSQL, use `statementTimeout` for a limit the
   * server enforces, or `queryTimeout` for one the driver enforces; a
   * transaction's own limit is `TransactionOptions.timeoutMs`.
   */
  queryTimeoutMs?: number;

  /** Additional connection options (driver-specific) */
  options?: Record<string, unknown>;
}

/**
 * PostgreSQL-specific adapter configuration.
 *
 * @public
 */
export interface PostgresAdapterConfig extends BaseAdapterConfig {
  /** Application name for connection tracking */
  applicationName?: string;

  /**
   * Statement timeout in milliseconds, which the server enforces: a statement
   * running longer is cancelled (SQLSTATE 57014).
   *
   * Sent as the `statement_timeout` startup parameter of every connection. A
   * transaction-mode connection pooler (PgBouncer, Supavisor, Neon's pooled
   * host) refuses a startup parameter it does not track, so behind one the
   * pooler must pass it on (PgBouncer: `track_extra_parameters =
   * statement_timeout`), or the timeout belongs on the database role instead
   * (`ALTER ROLE … SET statement_timeout = '15s'`), which reaches the server
   * whatever the pooler does.
   *
   * @default unset: no limit from the adapter, the role's or server's applies
   */
  statementTimeout?: number;

  /**
   * Query timeout in milliseconds, which the driver enforces: node-postgres
   * stops waiting for the answer and fails the query, while the server may
   * still be running it. `DB_QUERY_TIMEOUT` sets it too.
   *
   * @default unset: no limit
   */
  queryTimeout?: number;

  /**
   * Read by nothing: the adapter never names a prepared statement, so it is
   * already safe behind a transaction-mode pooler that refuses them.
   *
   * @deprecated Kept so existing configs still type-check; it will be removed
   * in a later release. Remove it from your config.
   */
  preparedStatements?: boolean;

  /**
   * Connect without creating anything: a configured `schema` that does not
   * exist fails the connect with code `3F000` (invalid schema name) instead of
   * being created. For a run that must change nothing, such as a dry run.
   */
  readOnly?: boolean;
}

/**
 * MySQL-specific adapter configuration.
 *
 * @public
 */
export interface MySqlAdapterConfig extends BaseAdapterConfig {
  /** Character set (default: utf8mb4) */
  charset?: string;

  /** Timezone (default: 'local') */
  timezone?: string;

  /** Enable multiple statements per query (default: false, security risk) */
  multipleStatements?: boolean;

  /** Date strings instead of Date objects (default: false) */
  dateStrings?: boolean;

  /**
   * The isolation level each transaction the adapter opens runs at when the
   * call names none: `"read committed"` (the default) or `"repeatable read"`.
   *
   * At READ COMMITTED each plain read sees what other connections have
   * committed by the time it runs, as on PostgreSQL, which is how Nextly's
   * code is written and tested. InnoDB's own default, REPEATABLE READ,
   * answers every plain read of a transaction from one snapshot taken at its
   * first read, so a read made after a row lock can miss a commit the lock
   * waited for. `"repeatable read"` keeps that behaviour.
   *
   * Sent for each transaction the adapter opens, before it begins
   * (`SET TRANSACTION ISOLATION LEVEL`), so the session's own level is left as
   * it was; a call joined to an open transaction sends nothing. A level the
   * call names (`TransactionOptions.isolationLevel`) wins over this one.
   *
   * READ COMMITTED needs row-based binary logging: with the binary log on and
   * `binlog_format` set to `STATEMENT`, InnoDB refuses its writes (MySQL error
   * 1665). The adapter reads both settings when it connects, and on such a
   * server opens its transactions at REPEATABLE READ instead and warns, naming
   * `binlog_format`. Where the server's sessions start with autocommit off, a
   * pooled statement leaves a transaction open, inside which MySQL refuses the
   * level (error 1568): there the adapter sends none, whichever level this
   * names, so its transactions run at the session's own level (InnoDB's
   * default is REPEATABLE READ), and warns, naming `autocommit`. Both are
   * server-wide settings, so changing one changes every other app on that
   * server. Both warnings are reported on
   * `getCapabilities().transactionIsolation`, not logged by the adapter.
   *
   * A value that is neither level is refused where the adapter is made.
   *
   * @default "read committed"
   */
  transactionIsolation?: "read committed" | "repeatable read";
}

/**
 * SQLite-specific adapter configuration.
 *
 * @public
 */
export interface SqliteAdapterConfig extends BaseAdapterConfig {
  /** Enable WAL mode (default: true) */
  wal?: boolean;

  /** Busy timeout in milliseconds (default: 5000) */
  busyTimeout?: number;

  /** Enable foreign keys (default: true) */
  foreignKeys?: boolean;

  /** Memory-only database (overrides url) */
  memory?: boolean;

  /** Read-only mode (default: false) */
  readonly?: boolean;
}
