/**
 * Database capability type definitions.
 *
 * @packageDocumentation
 */

import type { SupportedDialect } from "./core";
import type { TransactionIsolationLevel } from "./transaction";

/**
 * Database feature capabilities.
 *
 * @remarks
 * Describes what features are supported by a specific database adapter.
 * Services can check these capabilities to conditionally enable features
 * or implement fallback behavior.
 *
 * @example
 * ```typescript
 * const capabilities = adapter.getCapabilities();
 * if (capabilities.supportsJsonb) {
 *   // Use JSONB-specific features
 * } else if (capabilities.supportsJson) {
 *   // Fallback to JSON
 * }
 * ```
 *
 * @public
 */
export interface DatabaseCapabilities {
  /** Database dialect */
  dialect: SupportedDialect;

  /**
   * Native JSONB support (PostgreSQL only).
   *
   * @remarks
   * JSONB provides better performance and indexing than JSON.
   * Other databases will use JSON or emulated JSON.
   */
  supportsJsonb: boolean;

  /**
   * JSON column type support.
   *
   * @remarks
   * All supported databases have some form of JSON support:
   * - PostgreSQL: Native JSON and JSONB
   * - MySQL: Native JSON column type
   * - SQLite: JSON functions (json_extract, json_array, etc.)
   */
  supportsJson: boolean;

  /**
   * Array column type support (PostgreSQL only).
   *
   * @remarks
   * PostgreSQL has native array types. Other databases must use
   * JSON arrays or separate tables.
   */
  supportsArrays: boolean;

  /**
   * Generated/computed columns support.
   *
   * @remarks
   * Support for columns whose values are automatically computed from
   * other columns:
   * - PostgreSQL: GENERATED ALWAYS AS ... STORED
   * - MySQL: Generated columns
   * - SQLite: Generated columns (3.31.0+)
   */
  supportsGeneratedColumns: boolean;

  /**
   * Full-text search support.
   *
   * @remarks
   * Native full-text search capabilities:
   * - PostgreSQL: tsvector/tsquery
   * - MySQL: FULLTEXT indexes (limited)
   * - SQLite: FTS5 extension (not enabled by default)
   */
  supportsFts: boolean;

  /**
   * Case-insensitive ILIKE operator support (PostgreSQL only).
   *
   * @remarks
   * Other databases emulate it by folding both sides, then LIKE: `lower()` on MySQL, and
   * Nextly's own `nextly_fold_case` on SQLite, whose `lower()` folds ASCII only (see
   * `caseFolded` in text-match).
   */
  supportsIlike: boolean;

  /**
   * RETURNING clause support.
   *
   * @remarks
   * Support for returning data from INSERT/UPDATE/DELETE:
   * - PostgreSQL: Yes
   * - MySQL: No (requires separate SELECT)
   * - SQLite: Yes
   */
  supportsReturning: boolean;

  /**
   * Savepoint support for nested transactions.
   *
   * @remarks
   * - PostgreSQL: Yes
   * - MySQL: No (a nested transaction joins flat; the transaction context
   *   still takes savepoints of its own)
   * - SQLite: Yes
   */
  supportsSavepoints: boolean;

  /**
   * ON CONFLICT clause support for upserts.
   *
   * @remarks
   * - PostgreSQL: ON CONFLICT DO NOTHING/UPDATE
   * - MySQL: ON DUPLICATE KEY UPDATE (different syntax)
   * - SQLite: ON CONFLICT (similar to PostgreSQL)
   */
  supportsOnConflict: boolean;

  /**
   * Maximum number of parameters per query.
   *
   * @remarks
   * Database-specific limits:
   * - PostgreSQL: 65,535
   * - MySQL: 65,535
   * - SQLite: 999 (can be increased with SQLITE_MAX_VARIABLE_NUMBER)
   */
  maxParamsPerQuery: number;

  /**
   * Maximum length for table/column identifiers.
   *
   * @remarks
   * - PostgreSQL: 63 bytes
   * - MySQL: 64 characters
   * - SQLite: No limit (practically unlimited)
   */
  maxIdentifierLength: number;

  /**
   * Whether the server accepts `SELECT ... FOR SHARE`.
   *
   * @remarks
   * Reported by the MySQL adapter once it has connected and read the server's
   * version: MySQL 8, Aurora MySQL and Vitess/PlanetScale accept it, MariaDB
   * and TiDB reject it as a syntax error. PostgreSQL always accepts it and
   * SQLite has no row locks, so their adapters leave it unset. Unset means
   * not known; a caller then takes a lock every server accepts.
   *
   * It tells which lock a read gets, not what to write: a statement ending in
   * `FOR SHARE` may be sent through the MySQL adapter on every server. The
   * adapter asks MariaDB for `LOCK IN SHARE MODE`, the same lock, and TiDB
   * for `FOR UPDATE`.
   *
   * @experimental
   */
  sharedRowLock?: boolean;

  /**
   * Whether the server keeps a whole JSON value in memory while it sorts the
   * rows that hold it, so that one very large value fails the statement.
   *
   * @remarks
   * Reported by the MySQL adapter once it has connected and read the server's
   * version: true on MySQL itself, which does so in the sort buffer. The
   * MySQL-compatible variants are reported as false: MariaDB keeps JSON as
   * text, and the others are not spoken for. PostgreSQL and SQLite never do,
   * so their adapters leave it unset. On MySQL, unset means not known yet.
   *
   * @experimental
   */
  sortsJsonInMemory?: boolean;

  /**
   * Whether the server can key a unique index on an expression, such as `NULLIF(col, '')`.
   *
   * @remarks
   * Reported by the MySQL adapter once it has connected and read the server's version: MySQL
   * 8.0.13 and later can (functional key parts), and the MySQL-compatible variants are reported
   * as unable. PostgreSQL and SQLite always can, so their adapters leave it unset. On MySQL, unset
   * means not known yet.
   *
   * @experimental
   */
  functionalIndexes?: boolean;

  /**
   * Whether the server enforces CHECK constraints, not merely accepts the
   * syntax: MySQL from 8.0.16, always on PostgreSQL and SQLite, and reported
   * as not enforcing on the MySQL-compatible variants. Absent means unknown.
   *
   * @experimental
   */
  enforcesCheckConstraints?: boolean;

  /**
   * The server's own version string, as it answered `version()`, so a refusal
   * that depends on the version can name the server that answered.
   *
   * @experimental
   */
  serverVersion?: string;

  /**
   * The `utf8mb4` collation this server compares text exactly by, so two
   * values are equal only when they are the same characters.
   *
   * @remarks
   * Reported by the MySQL adapter once it has connected, from how the server
   * itself compares under each candidate: `utf8mb4_0900_bin` on MySQL 8.0.17
   * and later (and TiDB 7.4 and later), `utf8mb4_nopad_bin` on MariaDB, and
   * `utf8mb4_bin` where the server has nothing better, which ignores trailing
   * spaces and says so in `padsTrailingSpaces`. PostgreSQL and SQLite compare
   * text exactly already, so their adapters leave it unset. On MySQL, unset
   * means not known.
   *
   * @experimental
   */
  exactCollation?: ExactCollation;

  /**
   * The isolation level each transaction the adapter opens runs at when the
   * call names none, and a warning where the adapter could not keep the level
   * it was configured for.
   *
   * @remarks
   * Reported by the MySQL adapter once it has connected (see
   * `MySqlAdapterConfig.transactionIsolation`): READ COMMITTED by default, or
   * REPEATABLE READ when configured so, or when the server's binary log is
   * statement-based, which READ COMMITTED cannot write to. Where the server's
   * sessions start with autocommit off, no level is set and none is reported.
   * Those two cases carry the warning, naming the server setting. PostgreSQL and SQLite
   * leave it unset: they send no level of their own, so a transaction runs at
   * the server's default (READ COMMITTED on PostgreSQL) or serially (SQLite).
   * Optional, so an adapter written before it still satisfies this type. Core
   * prints the warning once for each adapter it uses, at start-up and in each
   * CLI command, as the adapter wrote it; the adapter does not log it itself.
   *
   * @experimental
   */
  transactionIsolation?: TransactionIsolationReport;
}

/**
 * The isolation an adapter reports for the transactions it opens
 * (`DatabaseCapabilities.transactionIsolation`).
 *
 * @experimental
 */
export interface TransactionIsolationReport {
  /**
   * The level the adapter sets for a transaction whose call names none.
   * Absent where it sets none, so such a transaction runs at the session's own.
   */
  level?: TransactionIsolationLevel;
  /**
   * Set only when the adapter could not keep the level it was configured
   * for: why, and what to change. Meant to be shown as it is.
   */
  warning?: string;
}

/**
 * A MySQL collation that compares text exactly, as the server answered for it.
 *
 * @experimental
 */
export interface ExactCollation {
  /** Its name, as the server spells it (`COLLATION()`). */
  name: string;
  /**
   * Whether it ignores trailing spaces when it compares (PAD SPACE), so that
   * `tail` and `tail ` are one value under it, and under a unique index on it.
   */
  padsTrailingSpaces: boolean;
}

/**
 * Connection pool statistics.
 *
 * @remarks
 * Provides visibility into connection pool health. Not all adapters
 * provide pool statistics (e.g., SQLite is single-connection).
 *
 * @public
 */
export interface PoolStats {
  /** Total number of connections in the pool */
  total: number;

  /** Number of idle (available) connections */
  idle: number;

  /** Number of clients waiting for a connection */
  waiting: number;

  /** Number of connections currently in use */
  active: number;
}

/**
 * Whether a connection's traffic is encrypted.
 *
 * - `"encrypted"` / `"unencrypted"`: whether this process's own connection
 *   negotiated TLS, read from its socket, once the database session has
 *   answered; the session's own answer where the socket cannot be read.
 * - `"unknown"`: the read failed, or the server would not say. Never a pass.
 * - `"not-applicable"`: there is no network connection to encrypt (a local file).
 *
 * @public
 */
export type ConnectionEncryption =
  | "encrypted"
  | "unencrypted"
  | "unknown"
  | "not-applicable";

/**
 * What an adapter can say about the connection it holds, for a health check.
 *
 * Holds no address: whether the database is on this machine is judged inside
 * the adapter, from its own configuration, and only the answer leaves it.
 *
 * @public
 */
export interface ConnectionInspection {
  /** Whether a session's connection is encrypted, read from the session itself. */
  encryption: ConnectionEncryption;
  /**
   * Whether the database runs on this machine: a loopback address, a local
   * socket or a file. `false` when the address could not be judged.
   */
  local: boolean;
  /** The database server's version, such as "17.2"; absent when it could not be read. */
  serverVersion?: string;
  /** How long one small query took, in whole milliseconds; absent when it failed. */
  roundTripMs?: number;
}
