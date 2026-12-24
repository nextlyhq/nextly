/**
 * The isolation level the adapter opens its transactions at.
 *
 * Nextly's code is written and tested against PostgreSQL's default, READ
 * COMMITTED, where each plain read sees what other connections have committed
 * by the time it runs. InnoDB's default, REPEATABLE READ, answers every plain
 * read of a transaction from one snapshot taken at its first read, so a read
 * made after a row lock can miss a commit the lock waited for. The adapter
 * therefore opens each transaction at READ COMMITTED unless configured to keep
 * REPEATABLE READ (`MySqlAdapterConfig.transactionIsolation`).
 *
 * READ COMMITTED needs row-based binary logging. With the binary log on and
 * `binlog_format=STATEMENT`, InnoDB refuses a write made at READ COMMITTED
 * (error 1665, "binlogging impossible"), so on such a server every write
 * would fail. The adapter reads both settings once, when it connects, and
 * there keeps REPEATABLE READ with a warning naming the fix. `MIXED` switches
 * to row logging by itself for these writes, and `ROW` is row logging.
 *
 * @module transaction-isolation
 */
import type {
  TransactionIsolationLevel,
  TransactionIsolationReport,
} from "@nextlyhq/adapter-drizzle/types";

/** The levels a site may choose for the adapter's transactions. */
export type ConfiguredIsolation = "read committed" | "repeatable read";

/**
 * The server's binary-log settings, as `SHOW VARIABLES` reports them; each
 * `undefined` where the server reports no such variable.
 */
export interface BinaryLogSettings {
  /** `log_bin`: `ON` or `OFF` (some servers answer `1` or `0`). */
  logBin: string | undefined;
  /** `binlog_format`: `ROW`, `STATEMENT` or `MIXED`. */
  format: string | undefined;
}

/** What reading the settings needs of a connection: mysql2's `query`, answering `[rows, fields]`. */
export interface VariablesQueryClient {
  query(sql: string): Promise<unknown>;
}

/** The fix the warning names, in one place so the warning and its tests agree. */
const BINLOG_FIX = "binlog_format=ROW (or MIXED)";

/**
 * The level the adapter's transactions open at when the call names none, and
 * the warning to show when the configured level could not be kept.
 *
 * - Configured `"repeatable read"`: REPEATABLE READ, as asked, with no warning.
 * - The binary log on and statement-based: REPEATABLE READ, with a warning,
 *   since a write at READ COMMITTED would be refused.
 * - Anything else, including a server that reports neither setting:
 *   READ COMMITTED. MySQL-compatible servers without these variables (Vitess
 *   and TiDB among them) log rows or nothing, never statements.
 *
 * @param configured - `MySqlAdapterConfig.transactionIsolation`, if set
 * @param binaryLog - The server's settings, or `undefined` when they could not be read
 * @returns The level, frozen, and a warning only for the statement-log case
 */
export function decideTransactionIsolation(
  configured: ConfiguredIsolation | undefined,
  binaryLog: BinaryLogSettings | undefined
): TransactionIsolationReport {
  if (configured === "repeatable read") {
    return Object.freeze({ level: "repeatable read" });
  }
  if (binaryLog !== undefined && logsStatements(binaryLog)) {
    return Object.freeze({
      level: "repeatable read",
      warning:
        "MySQL's binary log is statement-based (binlog_format=STATEMENT), and InnoDB refuses writes made at READ COMMITTED under it, " +
        "so Nextly opens its MySQL transactions at REPEATABLE READ: a plain read made after a row lock can then answer from an older snapshot " +
        `than the commit the lock waited for. Set ${BINLOG_FIX} on the server to have them read committed data, as on PostgreSQL.`,
    });
  }
  return Object.freeze({ level: "read committed" });
}

/** Whether the server writes a statement-based binary log. */
function logsStatements(binaryLog: BinaryLogSettings): boolean {
  const on = ["ON", "1"].includes((binaryLog.logBin ?? "").toUpperCase());
  return on && (binaryLog.format ?? "").toUpperCase() === "STATEMENT";
}

/**
 * The server's binary-log settings, read on `client`, a connection of the
 * pool: the session's values, which are the server's global ones for every
 * session the pool opens. `SHOW VARIABLES` answers no row, rather than an
 * error, for a variable the server does not have. `undefined` when the read
 * itself fails, which the decision treats as no statement log.
 *
 * @param client - A connection to read on
 * @returns The two settings, or `undefined` when they could not be read
 */
export async function readBinaryLogSettings(
  client: VariablesQueryClient
): Promise<BinaryLogSettings | undefined> {
  let answer: unknown;
  try {
    answer = await client.query(
      "SHOW SESSION VARIABLES WHERE Variable_name IN ('log_bin', 'binlog_format')"
    );
  } catch {
    return undefined;
  }
  const rows: unknown = Array.isArray(answer) ? answer[0] : undefined;
  if (!Array.isArray(rows)) return undefined;
  const settings: BinaryLogSettings = { logBin: undefined, format: undefined };
  for (const row of rows as unknown[]) {
    if (typeof row !== "object" || row === null) continue;
    const name: unknown = Reflect.get(row, "Variable_name");
    const value: unknown = Reflect.get(row, "Value");
    if (typeof value !== "string") continue;
    if (name === "log_bin") settings.logBin = value;
    if (name === "binlog_format") settings.format = value;
  }
  return settings;
}

/** Each level as MySQL spells it in `SET TRANSACTION ISOLATION LEVEL`. */
const ISOLATION_SQL: ReadonlyMap<string, string> = new Map<
  TransactionIsolationLevel,
  string
>([
  ["read uncommitted", "READ UNCOMMITTED"],
  ["read committed", "READ COMMITTED"],
  ["repeatable read", "REPEATABLE READ"],
  ["serializable", "SERIALIZABLE"],
]);

/**
 * The statement that sets the level of the session's NEXT transaction alone,
 * or `undefined` for a level MySQL has no spelling for (a JavaScript caller's
 * typo, which is ignored as it always was). Sent only on a connection that is
 * in no transaction: MySQL refuses it inside one (error 1568). Once that
 * transaction ends, the session's own level applies again.
 *
 * @param level - The level, as `TransactionOptions.isolationLevel` spells it
 * @returns The statement, or `undefined`
 */
export function setTransactionIsolationStatement(
  level: string
): string | undefined {
  const spelled = ISOLATION_SQL.get(level);
  return spelled === undefined
    ? undefined
    : `SET TRANSACTION ISOLATION LEVEL ${spelled}`;
}
