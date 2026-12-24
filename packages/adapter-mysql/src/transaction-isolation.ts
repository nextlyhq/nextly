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
 * Two server settings keep REPEATABLE READ instead, each with a warning
 * naming the setting; the adapter reads them once, when it connects:
 *
 * - READ COMMITTED needs row-based binary logging. With the binary log on and
 *   `binlog_format=STATEMENT`, InnoDB refuses a write made at READ COMMITTED
 *   (error 1665, "binlogging impossible"), so on such a server every write
 *   would fail. `MIXED` switches to row logging by itself for these writes,
 *   and `ROW` is row logging.
 * - The level is set by a one-shot `SET TRANSACTION` before the transaction
 *   begins, which MySQL refuses while a transaction is open on the connection
 *   (error 1568). Where sessions start with autocommit off, a pooled statement
 *   leaves one open, and the refused transaction would lose the write that
 *   statement made. There no level is sent, a configured `"repeatable read"`
 *   included: transactions run at the session's own level, and `START
 *   TRANSACTION` commits what the statement left open.
 *
 * @module transaction-isolation
 */
import type {
  TransactionIsolationLevel,
  TransactionIsolationReport,
} from "@nextlyhq/adapter-drizzle/types";

/** The levels a site may choose for the adapter's transactions. */
export type ConfiguredIsolation = "read committed" | "repeatable read";

/** Whether `value`, given at runtime, is one of the levels a site may choose. */
function isConfiguredIsolation(value: unknown): value is ConfiguredIsolation {
  return value === "read committed" || value === "repeatable read";
}

/**
 * The server's settings the level depends on, as `SHOW SESSION VARIABLES`
 * reports them for a session the pool just opened; each `undefined` where the
 * server reports no such variable.
 */
export interface SessionSettings {
  /** `log_bin`: `ON` or `OFF` (some servers answer `1` or `0`). */
  logBin: string | undefined;
  /** `binlog_format`: `ROW`, `STATEMENT` or `MIXED`. */
  format: string | undefined;
  /** `autocommit`, as a session starts with it: `ON` or `OFF` (or `1` or `0`). */
  autocommit: string | undefined;
}

/** What reading the settings needs of a connection: mysql2's `query`, answering `[rows, fields]`. */
export interface VariablesQueryClient {
  query(sql: string): Promise<unknown>;
}

/**
 * What the adapter decided at connect: what it reports, and the level it
 * sends before each transaction whose call names none.
 */
export interface IsolationDecision {
  /** What `getCapabilities().transactionIsolation` reports. */
  readonly report: TransactionIsolationReport;
  /**
   * The level sent before each transaction whose call names none, or
   * `undefined` to send none (sessions that start with autocommit off).
   */
  readonly send: ConfiguredIsolation | undefined;
}

/**
 * What each warning says before anyone changes the setting it names: it is
 * the whole server's, so other apps on that server are changed with it.
 */
const SERVER_WIDE =
  "It is a server-wide setting, so it also changes every other app on that server: check with whoever runs the server first.";

/** Where the docs say what each setting changes, and for whom. */
const DOCS =
  "See https://nextlyhq.com/docs/database/mysql#transaction-isolation";

/** The warning where the binary log is statement-based. */
const STATEMENT_LOG_WARNING =
  "MySQL's binary log is statement-based (binlog_format=STATEMENT), and InnoDB refuses writes made at READ COMMITTED under it, " +
  "so Nextly opens its MySQL transactions at REPEATABLE READ. For READ COMMITTED, as on PostgreSQL, the server needs " +
  `binlog_format=MIXED, the smaller change, or ROW. ${SERVER_WIDE} ${DOCS}`;

/** The warning where sessions start with autocommit off. */
const AUTOCOMMIT_OFF_WARNING =
  "MySQL sessions start with autocommit off, so a statement can leave a transaction open on its connection, where MySQL refuses a " +
  "level set for the next one (error 1568). Nextly therefore sets no level, and its MySQL transactions run at the session's own, " +
  "REPEATABLE READ unless the server says otherwise. For Nextly to set the level, the server needs " +
  `autocommit=1. ${SERVER_WIDE} ${DOCS}`;

/**
 * The adapter's own `transactionIsolation` option, checked where the adapter
 * is made: one of the two levels, or `undefined`. A JavaScript caller can
 * pass any value, and one that is neither level (`"REPEATABLE READ"`, a typo)
 * is refused rather than read as READ COMMITTED.
 *
 * @param value - The option as given
 * @returns The level, or `undefined` when none was given
 * @throws Error naming the option and the two levels, for any other value
 */
export function configuredIsolationFrom(
  value: unknown
): ConfiguredIsolation | undefined {
  if (value === undefined) return undefined;
  if (isConfiguredIsolation(value)) return value;
  throw new Error(
    `transactionIsolation must be "read committed" or "repeatable read"; got ${
      typeof value === "string" ? JSON.stringify(value) : typeof value
    }.`
  );
}

/**
 * The level the adapter's transactions open at when the call names none, and
 * the warning to show when the configured level could not be kept.
 *
 * - Sessions that start with autocommit off: REPEATABLE READ, the session's
 *   own level, with a warning; nothing is sent, whichever level is configured,
 *   since MySQL refuses any level set inside the transaction a pooled
 *   statement left open, and the write that statement made would be lost.
 * - Configured `"repeatable read"`: REPEATABLE READ, as asked, with no warning,
 *   sent before each transaction.
 * - The binary log on and statement-based: REPEATABLE READ, with a warning,
 *   since a write at READ COMMITTED would be refused; sent before each one.
 * - Anything else, including a server that reports none of the settings:
 *   READ COMMITTED. MySQL-compatible servers without the binary-log variables
 *   (Vitess and TiDB among them) log rows or nothing, never statements.
 *
 * @param configured - `MySqlAdapterConfig.transactionIsolation`, if set
 * @param settings - The server's settings, or `undefined` when they could not be read
 * @returns The decision, frozen: what is reported and what is sent
 */
export function decideTransactionIsolation(
  configured: ConfiguredIsolation | undefined,
  settings: SessionSettings | undefined
): IsolationDecision {
  const asked = configured === "repeatable read";
  const autocommitOff = settings !== undefined && startsInTransaction(settings);
  // Of no concern to a site that asked for REPEATABLE READ, which the log takes.
  const statementLog =
    !asked && settings !== undefined && logsStatements(settings);
  if (!asked && !statementLog && !autocommitOff) {
    return decision({ level: "read committed" }, "read committed");
  }
  const warnings = [
    ...(statementLog ? [STATEMENT_LOG_WARNING] : []),
    ...(autocommitOff ? [AUTOCOMMIT_OFF_WARNING] : []),
  ];
  return decision(
    {
      level: "repeatable read",
      ...(warnings.length === 0 ? {} : { warning: warnings.join(" ") }),
    },
    autocommitOff ? undefined : "repeatable read"
  );
}

/** A decision and its report, both frozen, so no caller can change the level a pool runs at. */
function decision(
  report: TransactionIsolationReport,
  send: ConfiguredIsolation | undefined
): IsolationDecision {
  return Object.freeze({ report: Object.freeze(report), send });
}

/** Whether `value` is MySQL's "on" (`ON`, or `1`), in any case. */
function isOn(value: string | undefined): boolean {
  return ["ON", "1"].includes((value ?? "").toUpperCase());
}

/** Whether the server writes a statement-based binary log. */
function logsStatements(settings: SessionSettings): boolean {
  return (
    isOn(settings.logBin) &&
    (settings.format ?? "").toUpperCase() === "STATEMENT"
  );
}

/**
 * Whether a session starts with autocommit off, so its first statement opens
 * a transaction it leaves open. Unreported is taken as on, MySQL's default.
 */
function startsInTransaction(settings: SessionSettings): boolean {
  return (
    settings.autocommit !== undefined &&
    ["OFF", "0"].includes(settings.autocommit.toUpperCase())
  );
}

/**
 * The server's settings the level depends on, read on `client`, a connection
 * the pool just opened: the session's values, which are those every session
 * the pool opens starts with. `SHOW VARIABLES` answers no row, rather than an
 * error, for a variable the server does not have. `undefined` when the read
 * itself fails, which the decision treats as none of the settings.
 *
 * @param client - A connection to read on
 * @returns The settings, or `undefined` when they could not be read
 */
export async function readSessionSettings(
  client: VariablesQueryClient
): Promise<SessionSettings | undefined> {
  let answer: unknown;
  try {
    answer = await client.query(
      "SHOW SESSION VARIABLES WHERE Variable_name IN ('log_bin', 'binlog_format', 'autocommit')"
    );
  } catch {
    return undefined;
  }
  const rows: unknown = Array.isArray(answer) ? answer[0] : undefined;
  if (!Array.isArray(rows)) return undefined;
  const settings: SessionSettings = {
    logBin: undefined,
    format: undefined,
    autocommit: undefined,
  };
  for (const row of rows as unknown[]) {
    if (typeof row !== "object" || row === null) continue;
    const name: unknown = Reflect.get(row, "Variable_name");
    const value: unknown = Reflect.get(row, "Value");
    if (typeof value !== "string") continue;
    if (name === "log_bin") settings.logBin = value;
    if (name === "binlog_format") settings.format = value;
    if (name === "autocommit") settings.autocommit = value;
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
 * or `undefined` for a level MySQL has no spelling for. Sent only on a
 * connection that is in no transaction: MySQL refuses it inside one (error
 * 1568). Once that transaction ends, the session's own level applies again.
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
