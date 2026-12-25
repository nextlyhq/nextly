/**
 * `db.mysql.transactionIsolation`: the level the MySQL adapter Nextly builds
 * opens its transactions at, carried from `nextly.config.ts` to the adapter's
 * `transactionIsolation` option.
 *
 * The adapter opens its transactions at READ COMMITTED, as on PostgreSQL;
 * `"repeatable read"` keeps InnoDB's own default instead. The setting reaches
 * every adapter Nextly builds from the environment: the one a start builds
 * (`resolveAdapter`) and the one each CLI command opens (`createForTarget`,
 * which reads the value its config load published here). An adapter the
 * application builds and passes in keeps its own option, and Nextly never
 * reconfigures it.
 *
 * MySQL only, under `db.mysql` as the PostgreSQL-only setting sits under
 * `db.postgres`, and handled the same way on the other dialects: ignored with
 * a warning, so a config shared across dialects does not have to branch. A
 * value that is neither level is refused on every dialect, before anything
 * connects.
 *
 * @module database/mysql-transaction-isolation
 */
import { NextlyError } from "../errors/nextly-error";

/** The levels `db.mysql.transactionIsolation` takes. */
export type MysqlTransactionIsolation = "read committed" | "repeatable read";

/**
 * `configured` as a level, or `undefined` when unset.
 *
 * @throws NextlyError `CONFIGURATION_ERROR` for any other value: the config
 *   may come from plain JavaScript, which no type checker read
 */
export function mysqlTransactionIsolationFrom(
  configured: unknown
): MysqlTransactionIsolation | undefined {
  if (configured === undefined) return undefined;
  if (configured === "read committed" || configured === "repeatable read") {
    return configured;
  }
  throw NextlyError.configuration({
    logMessage: `db.mysql.transactionIsolation must be "read committed" or "repeatable read".`,
    logContext: {
      value: typeof configured === "string" ? configured : typeof configured,
    },
  });
}

/** What an adapter says of itself, as far as the warnings below read it. */
interface ReportingAdapter {
  getCapabilities(): {
    dialect: string;
    transactionIsolation?: { level?: string; warning?: string };
  };
}

/**
 * The warnings a start prints about the level its transactions open at, in
 * order: the adapter's own, as the adapter wrote it (the MySQL adapter keeps
 * REPEATABLE READ on a server whose binary log is statement-based, and says
 * what to change); then the setting's, where it was given and could not
 * apply: on another dialect, or to an adapter passed in that runs at another
 * level. Nothing about the setting where the adapter warned already, since
 * that warning names why the level differs.
 *
 * @param adapter - The connected adapter the start runs on
 * @param configured - `db.mysql.transactionIsolation`, checked
 * @param provided - Whether the application built the adapter and passed it in
 * @returns Each warning, as it is to be shown
 */
export function transactionIsolationWarnings(
  adapter: ReportingAdapter,
  configured: MysqlTransactionIsolation | undefined,
  provided: boolean
): string[] {
  const { dialect, transactionIsolation: reported } = adapter.getCapabilities();
  if (reported?.warning !== undefined) return [reported.warning];
  if (configured === undefined) return [];
  if (dialect !== "mysql") {
    return [
      `db.mysql.transactionIsolation is set to "${configured}" but the dialect is ${dialect}; it applies to MySQL only and is ignored.`,
    ];
  }
  if (provided && reported?.level !== configured) {
    return [
      `db.mysql.transactionIsolation is set to "${configured}", but the adapter passed in opens its transactions at ${reported?.level ?? "the server's default level"}. ` +
        `Nextly does not reconfigure an adapter it did not build: set transactionIsolation on createMySqlAdapter() instead.`,
    ];
  }
  return [];
}

/**
 * What was already shown of each adapter's transactions' level, kept on
 * `globalThis` so every copy of this module shares it: a command opens an
 * adapter, and the site it may start is handed that same adapter.
 */
const SHOWN = Symbol.for("nextly/transaction-isolation-warnings-shown");

function shownOf(adapter: object): Set<string> {
  const holder = globalThis as unknown as Record<
    symbol,
    WeakMap<object, Set<string>>
  >;
  holder[SHOWN] ??= new WeakMap();
  const known = holder[SHOWN].get(adapter);
  if (known !== undefined) return known;
  const shown = new Set<string>();
  holder[SHOWN].set(adapter, shown);
  return shown;
}

/**
 * Prints `adapter`'s warnings ({@link transactionIsolationWarnings}) through
 * `print`, each once for that adapter whoever prints it: the command that
 * opened it, or a start it was handed to. A warning `print` throws on counts
 * as not shown.
 *
 * @param adapter - The connected adapter
 * @param configured - `db.mysql.transactionIsolation`, checked
 * @param provided - Whether the application built the adapter and passed it in
 * @param print - Shows one warning
 */
export function showTransactionIsolationWarnings(
  adapter: ReportingAdapter,
  configured: MysqlTransactionIsolation | undefined,
  provided: boolean,
  print: (warning: string) => void
): void {
  const shown = shownOf(adapter);
  for (const warning of transactionIsolationWarnings(
    adapter,
    configured,
    provided
  )) {
    if (shown.has(warning)) continue;
    print(warning);
    shown.add(warning);
  }
}

/**
 * The value the CLI's last config load published, for the adapter each
 * command opens. Published on every load, an unset one included, so a later
 * load that drops the setting does not keep an earlier load's value.
 */
let published: MysqlTransactionIsolation | undefined;

/** Publishes the loaded config's value (`cli/utils/config-loader`). */
export function publishMysqlTransactionIsolation(
  level: MysqlTransactionIsolation | undefined
): void {
  published = level;
}

/** The value the last config load published, if any. */
export function publishedMysqlTransactionIsolation():
  | MysqlTransactionIsolation
  | undefined {
  return published;
}
