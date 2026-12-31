/**
 * The one transaction every migration unit runs in — an app migration file,
 * a plugin module's UP, a DOWN — on one connection.
 *
 * @module domains/schema/migrate/migration-transaction
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SqlParam,
  StatementSession,
  SupportedDialect,
  TransactionContext,
  TransactionIsolationLevel,
} from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PgDialect } from "drizzle-orm/pg-core";

import { NextlyError } from "../../../errors/nextly-error";
import { assertNoOpenTransaction } from "../../../shared/lib/open-transaction";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import type { RegisteredSingles } from "../../singles/services/single-change-notices";
import {
  causeChain,
  endedWaiting,
  ownSessionId,
  ownSessionIdText,
  sessionIdOfRows,
} from "../busy-table/ended-waiting";
import { boundSqliteWait } from "../busy-table/sqlite-wait";
import { isPluginLedgerRow } from "../events/ledger-scope";
import {
  indexDropCheckpoint,
  type IndexDropTarget,
} from "../ownership/index-drop-targets";
import { querySqlRows } from "../pipeline/classifier/count-helpers";
import {
  assertSchemaLockHeld,
  markedForSchemaLock,
} from "../pipeline/schema-lock";

import { commitsOnMysql } from "./mysql-implicit-commit";
import { startMysqlTransaction } from "./mysql-transaction-start";
import { requiredColumnCheckpoint } from "./required-column-guard";
import {
  retirementCheckpoint,
  type RetirementContext,
} from "./retired-documents";
import { tableHold, type UnitConnection } from "./retirement-hold";
import { leadingWords } from "./split-sql";
import {
  assertForeignKeysOff,
  refusingNewDanglingReferences,
  sqliteSchemaTransaction,
  withSqliteForeignKeysOff,
  type SqliteForeignKeySession,
} from "./sqlite-foreign-keys";
import { reachStopPoint } from "./stop-points";
import { uniqueIndexCheckpoint } from "./unique-column-guard";

/**
 * What a migration's work runs through.
 *
 * `execute` runs a statement on the transaction's own connection, and `db` is
 * the Drizzle handle bound to it, for ledger writes that must commit or roll
 * back with the statements they record.
 */
export interface MigrationTransaction {
  execute(statement: string): Promise<void>;
  db: unknown;
  /**
   * Puts back the connection's own settings that a unit's statements may
   * have changed for the rest of the transaction, before the runner writes
   * through `db` (`restoreSessionDefaults`).
   */
  restoreSession(): Promise<void>;
  /**
   * The database's id for the connection the unit's statements run on (PostgreSQL's pid, MySQL's
   * connection id), so a try for a busy table can be watched from another; undefined on SQLite.
   */
  session(): Promise<string | undefined>;
  /**
   * The adapter's transaction the unit runs in, for a read that must ask on
   * its connection (whether a table exists, the registered Singles), never for
   * the unit's own statements. Set by the runner's own transactions; a handle
   * built elsewhere (a rebuild's) may leave it out, and then nothing reads
   * through it.
   */
  readonly context?: TransactionContext;
}

/**
 * One try for a busy table, as the runner bounds it (`busy-table/run-unit`): the try's bound, and
 * what the runner tells the tries about the try as it goes.
 */
export interface StatementTryBound {
  /** How long one try may wait for locks, in milliseconds. */
  readonly tryMs: number;
  /**
   * Run on every try before the unit's first statement, with the handle its statements run on:
   * inside the unit's transaction where it has one, under the try's bounds (`lock_timeout` on
   * PostgreSQL, the busy timeout on SQLite), else on the session the statements run on. What it
   * reads or locks there is what the statements then change, with nothing between. A wait for a
   * lock that ends here ends the try as a statement's would; any other failure is thrown as it is,
   * before any statement ran. A try resumed after statements that committed (outside a
   * transaction, or MySQL's schema statements, which commit on their own) does not run it again.
   */
  readonly before?: (db: unknown) => Promise<void>;
  /**
   * Run after every try that ran `before`, with the same handle, however the try ends: its
   * statements all ran, one failed, or it ended waiting. Inside the unit's transaction it runs
   * before the commit or the rollback, so the connection is still the try's: what `before` took that
   * belongs to the connection rather than to the transaction (a MySQL named lock) is let go there,
   * before the pool hands the connection to other work. A cancel the try's watch decided lands
   * before it, never on it. Its failure after a try that failed is passed over, so the try's own
   * failure is what the caller sees; after a try that succeeded it is thrown. Absent, or on a try
   * that did not run `before`, nothing runs.
   */
  readonly settled?: (db: unknown) => Promise<void>;
  /**
   * Run on a try that resumes past statements an earlier try made durable (`from` above 0), in
   * `before`'s place and as `before` runs: before the try's first statement, with the handle its
   * statements run on, under the try's bounds, and followed by `settled` however the try ends.
   * What `before` took on an earlier try was let go when that try ended, so a caller whose hold
   * must cover the statements still to run takes it again here. Absent, a resumed try runs as it
   * always has.
   */
  readonly beforeResume?: (db: unknown) => Promise<void>;
  /**
   * Run on MySQL where a schema statement's implicit commit ended the unit's transaction and the
   * transaction opens again for the statements after it: with the handle they run on, before the
   * next of them. A row lock `before` took was let go by that commit, so a caller whose lock must
   * come before what those statements lock takes it again here. Not run after the unit's last
   * statement, which leaves the session in autocommit, nor on another dialect. Absent, nothing
   * runs.
   */
  readonly reopened?: (db: unknown) => Promise<void>;
  /** Told the id of the connection the unit's statements run on, once it is known. */
  readonly onSession?: (session: string) => void;
  /**
   * Told each statement's index just before it is sent, and the number of statements once every
   * one has run, so a wait after the last (the ledger's write) is told apart from one on it.
   */
  readonly onStatement?: (index: number) => void;
  /**
   * The index of the first statement this try sends, 0 by default: the statements before it were
   * made durable by an earlier try and are not sent again, except a connection setting (`SET`),
   * which is sent again first so it is in force on this try's connection. Indexes stay those of
   * the whole unit, for `onStatement` and the required-column count alike.
   */
  readonly from?: number;
  /**
   * Awaited once every statement has run, before the unit's ledger write and its commit, while
   * the try's connection still runs this unit: the try's watch stops here, so nothing it sends can
   * reach a connection the pool has since handed to other work.
   */
  readonly settle?: () => Promise<void>;
  /**
   * Awaited before each statement is sent: the try's watch finishes a cancel under way first, so
   * a cancel meant for the statement that waited can never end the next one.
   */
  readonly beforeStatement?: () => Promise<void>;
  /**
   * Told each statement's index as it is sent, after its checkpoint: a try that ends between
   * `onStatement` and this waited in the checkpoint, and the statement itself never reached the
   * database.
   */
  readonly onSend?: (index: number) => void;
  /**
   * A watch for the ledger write of a unit run outside a transaction, which runs in a transaction
   * of its own on another connection than the statements did: made before that transaction opens,
   * given its session, and settled before it commits. It ends the write once its waits use up
   * what is left of the try, as the statements' watch would have.
   */
  readonly afterWatch?: () => AfterWatch;
  /**
   * A statement whose failure this accepts is passed over, and the unit goes on to the next, as
   * a runner that tolerates a statement already applied does; it counts as run. Honoured only
   * where a refused statement leaves the unit able to go on: outside a transaction, and on MySQL,
   * which rolls back the statement alone. In a PostgreSQL or SQLite transaction a refused
   * statement aborts the transaction, so there it is never consulted.
   */
  readonly passOver?: (error: unknown, statement: string) => boolean;
}

/** The watch over a ledger write outside the unit's statements (`StatementTryBound.afterWatch`). */
export interface AfterWatch {
  watch(session: string): void;
  /** Stops the watch; awaited before the write's transaction commits, and again after it ends. */
  settle(): Promise<void>;
}

/**
 * What PostgreSQL resets before the runner's own writes in a unit's
 * transaction: the settings a unit may change with SET LOCAL that decide
 * which table an unqualified name reaches, and with what rights. Fixed
 * keywords, never built from input.
 */
const POSTGRES_SESSION_RESETS = [
  "RESET SESSION AUTHORIZATION",
  "RESET ROLE",
  "RESET search_path",
] as const;

/**
 * Restores, inside the transaction, the settings a PostgreSQL unit may have
 * changed with `SET LOCAL search_path`, `SET LOCAL ROLE` or
 * `SET LOCAL SESSION AUTHORIZATION`, so the ledger and owner tables the
 * runner writes after the statements, by their unqualified names, are the
 * ones the connection was opened on, written with its own rights.
 *
 * RESET returns a setting to its session default: the value the connection
 * started with, which includes a `search_path` the adapter sets in its
 * startup options for a configured schema. Inside a transaction it undoes a
 * SET LOCAL, and like one ends with the transaction. A plain SET, which
 * would outlive the unit, is refused before anything runs
 * (`statementRefusals`).
 */
async function restoreSessionDefaults(ctx: {
  runStatement(statement: ReturnType<typeof sql.raw>): Promise<void>;
}): Promise<void> {
  for (const reset of POSTGRES_SESSION_RESETS) {
    await ctx.runStatement(sql.raw(reset));
  }
}

/**
 * Runs `work` in one database transaction, through the adapter's own
 * transaction API.
 *
 * The adapter reserves a single connection for it — a pooled PostgreSQL or
 * MySQL client, SQLite's one connection — and issues BEGIN, the work and
 * COMMIT or ROLLBACK on it. Sending those as separate `executeQuery` calls
 * would hand each to whichever pooled connection was free: the BEGIN on one,
 * the statements on others, so nothing was atomic and the ROLLBACK undid
 * nothing.
 *
 * On SQLite the unit runs with foreign-key enforcement OFF and is checked
 * before it commits — SQLite's documented contract for changing a table's
 * shape:
 *
 * 1. `PRAGMA foreign_keys = OFF` before BEGIN (inside a transaction the
 *    pragma is silently ignored), after reading the setting in force.
 * 2. Inside the transaction, the setting is read back; if enforcement is
 *    still on — another transaction was open on the connection, so the pragma
 *    did nothing — the unit is refused before any statement runs.
 * 3. The statements run. With enforcement off, dropping a parent table in a
 *    rebuild (`__new_x` created, rows copied, `x` dropped, `__new_x` renamed
 *    to `x`) neither cascades into its children nor fails on them.
 * 4. `PRAGMA foreign_key_check`: a row it returns is a reference the unit
 *    left dangling, and the unit is rolled back and refused.
 * 5. COMMIT, then the setting read in step 1 is restored — whether the unit
 *    committed, was refused or failed.
 *
 * PostgreSQL and MySQL enforce foreign keys as the statements run, as their
 * migrations always have.
 *
 * On SQLite a busy answer that ends the work is this process waiting for its
 * own lock, and stops as that (`refusingOwnWriteLockWait`); `change` names
 * what ran in that stop's message (a migration file), where the caller has a
 * name for it.
 */
export async function executeTransaction<T>(
  adapter: DrizzleAdapter,
  work: (tx: MigrationTransaction) => Promise<T>,
  change?: string
): Promise<T> {
  // A precondition, on every dialect: a transaction opened inside another
  // joins it, and a migration must not. On MySQL its DDL would commit the
  // outer transaction implicitly; on SQLite the foreign-key switch it needs
  // does nothing inside one.
  assertNoOpenTransaction(adapter, "A migration");
  const dialect = adapter.getCapabilities().dialect;
  if (dialect !== "sqlite") {
    return adapter.transaction(
      ctx =>
        work({
          execute: async statement => {
            await ctx.execute(statement);
          },
          db: ctx.getDrizzle(),
          context: ctx,
          // MySQL has no transaction-scoped setting a unit can change that
          // reroutes a table name: `USE` is refused before anything runs.
          restoreSession: () =>
            dialect === "postgresql"
              ? restoreSessionDefaults(ctx)
              : Promise.resolve(),
          session: async () => {
            const query = ownSessionId(dialect);
            if (query === undefined) return undefined;
            return sessionIdOfRows(
              await ctx.queryStatement<Record<string, unknown>>(query)
            );
          },
        }),
      // A migration runs with nobody there to read a warning, so on MySQL it
      // runs in strict mode whatever the server's own mode: a statement that
      // would cut a value short, such as a column narrowed below a stored
      // value's length, fails and changes nothing instead.
      dialect === "mysql" ? { strictSqlMode: true } : undefined
    );
  }

  // SQLite's contract for a change to a table's shape, shared with the dev push
  // (`sqliteSchemaTransaction`); a busy answer inside it is this process
  // waiting for its own lock (`refusingOwnWriteLockWait`).
  return sqliteSchemaTransaction(
    adapter,
    ctx =>
      work({
        execute: async statement => {
          await ctx.execute(statement);
        },
        db: ctx.getDrizzle(),
        context: ctx,
        // SQLite has no setting a statement can change that reroutes a
        // table name: ATTACH and DETACH are refused before anything runs.
        restoreSession: () => Promise.resolve(),
        // SQLite names no connection: its busy timeout bounds the one write lock.
        session: () => Promise.resolve(undefined),
      }),
    {
      subject: "this migration",
      dangling: (count, pairs) =>
        `This migration would leave ${String(count)} row(s) referencing rows that do not exist (${pairs}). It was rolled back, and nothing was applied.`,
    },
    run => refusingOwnWriteLockWait(change, run)
  );
}

/**
 * Runs `work`, the whole of a SQLite transaction's work, and stops a busy answer that ends it as
 * this process waiting for its own write lock (`ownWriteLockError`), never as a table another
 * party holds.
 *
 * Why that reading is exact rather than a guess: the SQLite adapter opens every transaction with
 * `BEGIN IMMEDIATE`, so by the time `work` runs this connection holds the database's one write
 * lock, and keeps it until the COMMIT or ROLLBACK after `work` ends. A connection holding that lock
 * is never answered busy for a statement of its own: in WAL mode nothing it does waits for a reader,
 * and in rollback-journal mode only its COMMIT does, which runs after `work`, while a page spill
 * that cannot take its lock is skipped, not failed. So a `SQLITE_BUSY` that ends `work` came from
 * another connection of this process, called from inside `work`, that waited for the write lock
 * this transaction holds; and the transaction lets it go only once `work`, which waits for that
 * call, is done. No wait, and no try after it, could ever end that. Only the plain code is read:
 * an extended busy code names another wait, and keeps the reading it had.
 *
 * A busy answer to the `BEGIN IMMEDIATE` itself, a lock another party holds, ends the transaction
 * before `work` runs, and reaches the caller as it was.
 */
async function refusingOwnWriteLockWait<T>(
  change: string | undefined,
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!causeChain(error).some(link => link.code === "SQLITE_BUSY")) {
      throw error;
    }
    throw ownWriteLockError(change, error);
  }
}

/**
 * The stop of a schema change whose own SQLite transaction held the write lock that a write inside
 * it, on another connection to the same database, waited for (`refusingOwnWriteLockWait`). Its
 * message is three lines, read by the CLI as what happened, why, and what to do: it names this
 * process as the holder, so it is never read as a table another session holds. `change` names the
 * change (a migration file), where the caller has a name for it.
 */
export function ownWriteLockError(
  change: string | undefined,
  cause?: unknown
): NextlyError {
  const what =
    change === undefined
      ? "The schema change stopped"
      : `\`${change}\` stopped`;
  return new NextlyError({
    code: "NEXTLY_LOCK_HELD_BY_THIS_PROCESS",
    publicMessage: [
      `${what}: the database is locked by this process, nothing changed.`,
      "A write made inside its transaction, on another connection to the same SQLite database, waited for the write lock that transaction holds. The transaction lets the lock go only once that write is done, so no wait could free it: it was not tried again, and the transaction was rolled back.",
      "Make that write through the transaction's own handle, or after it commits. A second connection to the same SQLite file in one process, such as a second adapter or an instance booted beside a command run in-process, is what makes this happen.",
    ].join("\n"),
    logContext: { reason: "own-write-lock" },
    ...(cause instanceof Error ? { cause } : {}),
  });
}

/**
 * The Singles registered before each unit's first statement, kept per unit
 * across its tries: a MySQL try that resumes after statements that committed
 * reads the registry after them, so the first try's reading stands.
 */
const singlesBeforeUnit = new WeakMap<MigrationUnit, RegisteredSingles>();

/**
 * Note the Singles registered before `unit`'s statements, on its transaction.
 * Loaded here so the migration runner takes on no static import of the hook
 * registry.
 */
async function noteSinglesBefore(
  adapter: DrizzleAdapter,
  tx: MigrationTransaction,
  unit: MigrationUnit
): Promise<void> {
  const { registeredSingles } = await import(
    "../../singles/services/single-change-notices"
  );
  const singles =
    tx.context === undefined
      ? undefined
      : await registeredSingles(adapter, tx.context);
  if (singles === undefined) singlesBeforeUnit.delete(unit);
  else singlesBeforeUnit.set(unit, singles);
}

/**
 * Tell plugins, after the commit, of each Single `unit`'s statements registered
 * or relabelled, against what was registered before its first statement. A unit
 * that made the registry table itself had none before it.
 */
async function announceSinglesOfUnit(
  adapter: DrizzleAdapter,
  tx: MigrationTransaction,
  unit: MigrationUnit
): Promise<void> {
  const { registeredSingles, announceSinglesChangedBy } = await import(
    "../../singles/services/single-change-notices"
  );
  if (tx.context === undefined) return;
  const after = await registeredSingles(adapter, tx.context);
  if (after === undefined) return;
  await announceSinglesChangedBy(
    adapter,
    singlesBeforeUnit.get(unit) ?? new Map(),
    after
  );
}

/** One migration unit as its runner needs it: a name, and how it runs. */
export interface MigrationUnit {
  /** The file or ledger key, as the operator reads it. */
  source: string;
  /**
   * False for a file marked `-- nextly:no-transaction` or a module with
   * `transaction: false`: its statements run outside a transaction.
   */
  transaction: boolean;
  /**
   * Which way the unit runs: its UP, the default, or a DOWN undoing it. Read
   * by the advice a failure outside a transaction gives, because recording a
   * unit applied is the recovery for an UP alone, and by the capture of the
   * documents a DOWN's drop retires (`retired-documents.ts`).
   */
  direction?: "up" | "down";
  /**
   * The entities the unit retires, whose documents end with it (`retired-documents.ts`): given by a
   * run of `nextly migrate` or `migrate:down`, absent for a Builder save, whose delete records its
   * own.
   */
  retirements?: RetirementContext;
  /**
   * The indexes the unit drops by a name the history does not record: each is looked up again just
   * before its drop runs (`indexDropCheckpoint`), as it was before the run's first file.
   */
  indexDrops?: readonly IndexDropTarget[];
}

/**
 * The line a run prints before a unit that runs outside a transaction, so
 * the operator knows which unit has no all-or-nothing guarantee before it
 * starts.
 */
export function outsideTransactionNotice(source: string): string {
  return `${source} runs outside a transaction, as it is marked to: each statement commits as it runs, and if one fails the statements before it stay applied.`;
}

/**
 * Runs one migration unit's statements the way the unit is marked to run,
 * and returns how many ran.
 *
 * In a transaction, the default: `executeTransaction`, so where the dialect
 * can undo schema changes a failure leaves none of the unit applied. `after`
 * runs inside that transaction, with its Drizzle handle and the number of
 * statements run, for a ledger row that must commit or roll back with the
 * statements it records; if it throws, the transaction rolls back. Before
 * it runs, the connection's own settings are put back
 * (`restoreSessionDefaults`), so a unit's SET LOCAL does not reroute it.
 *
 * Outside one: each statement runs on its own through the adapter and commits
 * as it runs, which is what lets PostgreSQL's `CREATE INDEX CONCURRENTLY`
 * run at all. A statement that fails stops the unit, and nothing undoes the
 * statements before it; the error says how many of them stayed applied.
 * `after` runs once every statement has, with the adapter's own handle. On
 * MySQL the statements share one connection whose session runs in strict
 * mode, as a unit run in a transaction does, so a statement that would cut a
 * stored value short fails rather than applying with a warning.
 *
 * Bounded as one try for a busy table (`bound`), a unit is watched on the connection its
 * statements run on: in a transaction, the transaction's; outside one on the servers, one
 * connection a session holds for the whole unit (`boundSessionTry`). A try that resumes
 * (`bound.from`) skips the statements an earlier try made durable.
 *
 * On SQLite a unit run outside a transaction keeps the foreign-key contract
 * `executeTransaction` gives one run in a transaction, except the rollback:
 * enforcement is switched off before its first statement (and the unit
 * refused if it stayed on), so a table rebuild neither cascades into the rows
 * of tables that reference it nor fails on them; `PRAGMA foreign_key_check`
 * runs after its last statement; and the setting in force before it is
 * restored, whether the unit finished, failed or was refused. A unit that
 * left new dangling references is refused with them named, but its
 * statements stay applied, so `after` does not run and the caller records it
 * failed.
 */
export async function runMigrationStatements(
  adapter: DrizzleAdapter,
  statements: readonly string[],
  unit: MigrationUnit,
  after?: (db: unknown, statementsExecuted: number) => Promise<void>,
  bound?: StatementTryBound
): Promise<number> {
  // On SQLite one try's bound is the busy timeout of the one connection, for every wait of the
  // unit, set before it and put back after it whatever its outcome.
  if (bound !== undefined && adapter.getCapabilities().dialect === "sqlite") {
    const restore = await boundSqliteWait(adapter, bound.tryMs);
    try {
      return await runUnitStatements(adapter, statements, unit, after, bound);
    } finally {
      await restore();
    }
  }
  return runUnitStatements(adapter, statements, unit, after, bound);
}

/**
 * Runs `write` (a ledger record) in one short transaction whose every lock wait is bounded by
 * `tryMs`: on PostgreSQL by `lock_timeout`, on MySQL by its two lock-wait timeouts, on SQLite by
 * the busy timeout, each put back afterwards. For a record written after a busy-table stop, which
 * must not wait for the ledger table past the bounds the stop kept. A wait that runs out throws as
 * the database ends it, and the transaction undoes what of the record was written.
 */
export async function writeLedgerBounded(
  adapter: DrizzleAdapter,
  tryMs: number,
  write: (db: unknown) => Promise<void>,
  /**
   * A watch over the record's transaction on the servers, which ends it once its waits together
   * use up the try (`boundedStopRecord`): each wait's own timeout bounds that wait alone.
   */
  watch?: () => AfterWatch
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  if (dialect === "sqlite") {
    const restore = await boundSqliteWait(adapter, tryMs);
    try {
      await adapter.transaction(ctx => write(ctx.getDrizzle()));
    } finally {
      await restore();
    }
    return;
  }
  // Made before the transaction opens, so its asks on another connection never run in its flow.
  const watching = watch?.();
  try {
    await executeTransaction(adapter, tx =>
      withMysqlTryBackstop(tx, dialect, { tryMs }, async () => {
        if (dialect === "postgresql") {
          // Fixed text with a whole number of milliseconds, never caller input.
          await tx.execute(
            `SET LOCAL lock_timeout = '${String(Math.max(1, Math.round(tryMs)))}ms'`
          );
        }
        const session = await tx.session();
        if (session !== undefined) watching?.watch(session);
        await write(tx.db);
        // Stopped before the commit hands the connection back to the pool.
        await watching?.settle();
      })
    );
  } finally {
    await watching?.settle();
  }
}

/** MySQL's per-try bounds, whole seconds half a second past the try: metadata locks and rows. */
function mysqlTryBounds(tryMs: number): string[] {
  const seconds = String(Math.ceil((tryMs + 500) / 1000));
  return [
    `SET SESSION lock_wait_timeout = ${seconds}`,
    `SET SESSION innodb_lock_wait_timeout = ${seconds}`,
  ];
}

/** MySQL's two lock-wait timeouts as the session has them now, read before a try changes them. */
const MYSQL_WAITS_NOW =
  "SELECT @@SESSION.lock_wait_timeout AS lock_wait, @@SESSION.innodb_lock_wait_timeout AS innodb";

/**
 * Sets MySQL's per-try bounds on a session (`mysqlTryBounds`) and returns what puts back the values
 * the session had before, its own where it carries some (a pool's connection set up with its own
 * timeouts), not the server's defaults; `DEFAULT` only for a value that could not be read. Putting
 * them back is best effort: the try has already ended, and a failure here must not change how.
 */
async function boundMysqlTryWaits(
  read: () => Promise<readonly Record<string, unknown>[]>,
  execute: (statement: string) => Promise<unknown>,
  tryMs: number
): Promise<() => Promise<void>> {
  const [row] = await read();
  // A whole number of seconds read from the server, never caller input.
  const own = (value: unknown): string => {
    const seconds = Number(value);
    return Number.isInteger(seconds) && seconds > 0
      ? String(seconds)
      : "DEFAULT";
  };
  const previous = [
    `SET SESSION lock_wait_timeout = ${own(row?.lock_wait)}`,
    `SET SESSION innodb_lock_wait_timeout = ${own(row?.innodb)}`,
  ];
  for (const statement of mysqlTryBounds(tryMs)) await execute(statement);
  return async () => {
    for (const statement of previous) {
      await Promise.resolve(execute(statement)).catch(() => undefined);
    }
  };
}

/**
 * Runs `work` in a MySQL transaction with each wait for a lock, a table's metadata lock or a
 * row's, bounded half a second past the try, as a backstop for a watch that could not ask (a pool
 * with no connection to spare). A session setting outlives the transaction on its pooled
 * connection, so both are set back to what the connection had before the transaction ends,
 * whatever its outcome (`boundMysqlTryWaits`). Anywhere else, `work` runs as it is.
 */
async function withMysqlTryBackstop<T>(
  tx: MigrationTransaction,
  dialect: SupportedDialect,
  bound: StatementTryBound | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (bound === undefined || dialect !== "mysql") return work();
  const restore = await boundMysqlTryWaits(
    () =>
      querySqlRows<Record<string, unknown>>(
        tx.db,
        "mysql",
        sql.raw(MYSQL_WAITS_NOW)
      ),
    statement => tx.execute(statement),
    bound.tryMs
  );
  try {
    return await work();
  } finally {
    await restore();
  }
}

/**
 * A try that resumes past every statement on MySQL writes only the ledger: the try before ended in
 * its ledger write, after the unit's statements had all committed (a try resumes at the open
 * transaction's first statement, so none was left open). The transaction this try opened is
 * committed first, leaving the ledger write outside it, as the last statement left the try that
 * ran it: each ledger write then commits on its own (`writeLedgerInTry`), and a stop between a
 * rollback row and the retirement of the applied row it names keeps the rollback. Returns whether
 * the ledger write is left outside the unit's transaction.
 */
async function commitBeforeLedgerOnlyTry(
  tx: MigrationTransaction,
  dialect: SupportedDialect,
  from: number,
  total: number
): Promise<boolean> {
  if (dialect !== "mysql" || from === 0 || from !== total) return false;
  await tx.execute("COMMIT");
  return true;
}

/**
 * MySQL committed the transaction at `statement` and left the session in autocommit: the
 * transaction opens again, so the statements after it roll back together. The watch moves past the
 * statement first, and a cancel decided while it waited lands before the transaction opens, never
 * on it (MySQL's kill ends whatever runs when it arrives).
 *
 * Only where statements of the unit follow, for them to roll back together. After the unit's last
 * statement the session stays in autocommit, so each ledger write after it commits on its own: a
 * rollback row, which names the applied row it retires in its own insert, lands before that row is
 * retired, and a stop between the two still leaves the migration rolled back, as the DOWN's
 * statements, committed already, left it. Opened again here, the two would commit together at the
 * end, and a stop between them would lose the rollback row over a DOWN that ran. Returns whether
 * the session is left outside the unit's transaction: only after its last statement.
 *
 * Opened again at `level`, the level the adapter opened the unit's transaction at
 * (`startMysqlTransaction`): a bare `START TRANSACTION` would run the statements after the commit
 * at the session's own level.
 */
async function reopenAfterMysqlImplicitCommit(
  tx: MigrationTransaction,
  dialect: SupportedDialect,
  bound: StatementTryBound | undefined,
  at: { statement: string; index: number; total: number },
  level: TransactionIsolationLevel | undefined
): Promise<boolean> {
  if (dialect !== "mysql" || !commitsOnMysql(at.statement)) return false;
  bound?.onStatement?.(at.index + 1);
  await bound?.beforeStatement?.();
  if (at.index === at.total - 1) return true;
  await startMysqlTransaction(level, statement => tx.execute(statement));
  // The commit let go of every row lock the transaction held, so what must be locked before the
  // statements still to run is locked again here, first in the new transaction.
  await bound?.reopened?.(tx.db);
  return false;
}

/**
 * The ledger write that ends a unit's try in a transaction. A cancel decided while the last
 * statement waited lands before it starts, never on it (MySQL's kill ends whatever runs when it
 * arrives). It is part of the try: watched on the same session, and on SQLite bounded by what is
 * left of it.
 *
 * Outside the unit's transaction (`outside`, MySQL only) each ledger write must commit on its own,
 * and a server whose sessions start with autocommit off would open a transaction at the first of
 * them instead, and commit the writes together after all. Autocommit is turned on for the write and
 * the session's own value put back after it, kept in a user variable since `execute` returns no
 * rows: not the server's default, which a pooled connection starts at but a session of the
 * adapter's own does not (it runs with autocommit on, `withSession`). The connection is left as it
 * was found.
 */
async function writeLedgerInTry(
  tx: MigrationTransaction,
  bound: StatementTryBound | undefined,
  sqliteWaitLeft: (
    execute: (statement: string) => Promise<unknown>
  ) => Promise<void>,
  write: () => Promise<void>,
  outside: boolean
): Promise<void> {
  await bound?.beforeStatement?.();
  await tx.restoreSession();
  await sqliteWaitLeft(statement => tx.execute(statement));
  if (!outside) {
    await write();
    return;
  }
  await tx.execute("SET @nextly_ledger_autocommit = @@SESSION.autocommit");
  await tx.execute("SET SESSION autocommit = 1");
  try {
    await write();
  } finally {
    await tx.execute("SET SESSION autocommit = @nextly_ledger_autocommit");
  }
}

/**
 * Bounds a try in a transaction on PostgreSQL (`SET LOCAL lock_timeout`, half a second past the
 * try, as a backstop for the watch) and tells the try the transaction's session, so the watch can
 * follow it; on MySQL the session alone (its bounds are `withMysqlTryBackstop`'s). Nothing on
 * SQLite, whose busy timeout bounds the unit.
 */
async function boundTransactionTry(
  tx: MigrationTransaction,
  dialect: SupportedDialect,
  bound: StatementTryBound | undefined
): Promise<void> {
  if (bound === undefined || dialect === "sqlite") return;
  if (dialect === "postgresql") {
    await tx.execute(
      `SET LOCAL lock_timeout = '${String(Math.round(bound.tryMs) + 500)}ms'`
    );
  }
  const session = await tx.session();
  if (session !== undefined) bound.onSession?.(session);
}

/**
 * Sends one statement of a transaction, passing over a failure the try tolerates where the
 * transaction can go on after it: only on MySQL, which rolls back the statement alone.
 */
async function executeTolerated(
  tx: MigrationTransaction,
  marked: string,
  statement: string,
  dialect: SupportedDialect,
  bound: StatementTryBound | undefined
): Promise<void> {
  try {
    await tx.execute(marked);
  } catch (error) {
    if (dialect !== "mysql" || !passesOver(bound, error, statement, dialect)) {
      throw error;
    }
  }
}

/** MySQL's ER_LOCK_DEADLOCK: the transaction was rolled back whole, the deadlock's victim. */
const MYSQL_DEADLOCK = { code: "ER_LOCK_DEADLOCK", errno: 1213 };

/**
 * Whether a try passes over `statement`'s failure: the caller's `passOver` accepts it, and it is
 * not one that ended the try or the transaction. A lock wait ended or cancelled is the try's to
 * judge, never a statement already applied, and a MySQL deadlock rolled back the whole
 * transaction, so the unit cannot go on in it.
 */
function passesOver(
  bound: StatementTryBound | undefined,
  error: unknown,
  statement: string,
  dialect: SupportedDialect
): boolean {
  if (bound?.passOver === undefined) return false;
  if (endedWaiting(error, dialect, true)) return false;
  const deadlock = causeChain(error).some(
    ({ code, errno }) =>
      code === MYSQL_DEADLOCK.code || errno === MYSQL_DEADLOCK.errno
  );
  return !deadlock && bound.passOver(error, statement);
}

/**
 * Whether `statement` sets something on its connection (`SET`): sent again before a try that
 * resumes past it, since the try may run on another connection than the one it was set on.
 */
export function isConnectionSetting(
  statement: string,
  dialect: SupportedDialect
): boolean {
  return leadingWords(statement, dialect, 1)[0] === "SET";
}

/**
 * Bounds each lock wait of a session that runs a unit outside a transaction, half a second past
 * the try's bound, as a backstop for a watch that could not ask; and tells the try the session's
 * id, so the watch can follow it. The session is one `withSession` holds and closes afterwards,
 * so the setting ends with it; on PostgreSQL it is put back all the same, best effort, before the
 * session runs anything else.
 */
export async function boundSessionTry<T>(
  session: StatementSession,
  dialect: "postgresql" | "mysql",
  bound: StatementTryBound,
  work: () => Promise<T>
): Promise<T> {
  // Fixed text with a whole number of milliseconds or seconds, never caller input.
  const restoreMysql =
    dialect === "mysql"
      ? await boundMysqlTryWaits(
          () => session.execute<Record<string, unknown>>(MYSQL_WAITS_NOW),
          statement => session.execute(statement),
          bound.tryMs
        )
      : undefined;
  if (dialect === "postgresql") {
    await session.execute(
      `SET lock_timeout = '${String(Math.round(bound.tryMs) + 500)}ms'`
    );
  }
  const query = ownSessionIdText(dialect);
  const id =
    query === undefined
      ? undefined
      : sessionIdOfRows(await session.execute<Record<string, unknown>>(query));
  if (id !== undefined) bound.onSession?.(id);
  try {
    return await work();
  } finally {
    if (restoreMysql !== undefined) {
      await restoreMysql();
    } else {
      await session.execute("RESET lock_timeout").then(
        () => undefined,
        () => undefined
      );
    }
  }
}

/**
 * One try's `before` (or `beforeResume`) and `settled` (`StatementTryBound`): `bound` is `given`
 * with each noting the handle it ran on, and `around` runs `settled` on that same handle once the
 * try's work has ended, however it ended, where either ran.
 */
function heldTry(given: StatementTryBound | undefined): {
  bound: StatementTryBound | undefined;
  around<T>(work: () => Promise<T>): Promise<T>;
} {
  // The handle `before` ran on, once it has: `settled` runs on it.
  let heldOn: { db: unknown } | undefined;
  const settle = async (failed: boolean): Promise<void> => {
    const held = heldOn;
    heldOn = undefined;
    if (held === undefined || given?.settled === undefined) return;
    const { settled } = given;
    // A cancel the try's watch decided is finished first, so it never ends this.
    const settling = (async () => {
      await given.beforeStatement?.();
      await settled(held.db);
    })();
    // After a failed try its own failure is what the caller sees.
    if (failed) await settling.catch(() => undefined);
    else await settling;
  };
  // `before` and `beforeResume`, each noting the handle it ran on.
  const noting = (hook: ((db: unknown) => Promise<void>) | undefined) =>
    hook === undefined
      ? undefined
      : async (db: unknown) => {
          heldOn = { db };
          await hook(db);
        };
  const before = noting(given?.before);
  const beforeResume = noting(given?.beforeResume);
  return {
    bound:
      given === undefined
        ? given
        : {
            ...given,
            ...(before === undefined ? {} : { before }),
            ...(beforeResume === undefined ? {} : { beforeResume }),
          },
    async around(work) {
      let failed = false;
      try {
        return await work();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        await settle(failed);
      }
    },
  };
}

/** `runMigrationStatements`'s unit, run once, bounded as one try where `bound` is given. */
async function runUnitStatements(
  adapter: DrizzleAdapter,
  statements: readonly string[],
  unit: MigrationUnit,
  after:
    | ((db: unknown, statementsExecuted: number) => Promise<void>)
    | undefined,
  boundGiven: StatementTryBound | undefined
): Promise<number> {
  // This try's `before` and `settled`, on the handle its statements run on (`heldTry`): `bound`
  // is the one given, with its `before` noting that handle.
  const held = heldTry(boundGiven);
  const { bound } = held;
  const dialect = adapter.getCapabilities().dialect;
  // The level the adapter opens the unit's transaction at, for a MySQL transaction this unit
  // opens again by a statement of its own (`startMysqlTransaction`).
  const level = adapter.getCapabilities().transactionIsolation?.level;
  // A column made required after an earlier statement of the unit filled its rows is counted at
  // its statement, after the fill, through the handle the statements run on; undefined when the
  // unit has no such column, so this costs nothing.
  // A unique index over a table an earlier statement wrote is judged at its statement the same
  // way (`uniqueIndexCheckpoint`).
  const required = requiredColumnCheckpoint(statements, dialect, unit);
  const unique = uniqueIndexCheckpoint(statements, dialect, unit);
  // A drop by name is looked up once more just before it, where the name can mean another index.
  const named = indexDropCheckpoint(statements, dialect, unit);
  // The documents of each entity the unit retires are named just before the statement that drops
  // its table, after whatever the unit's own statements wrote there (`retirementCheckpoint`).
  const retirement = retirementCheckpoint(
    statements,
    dialect,
    unit,
    unit.transaction,
    // Made here, before the unit's transaction opens (`tableHold`).
    tableHold(adapter, dialect),
    level
  );
  const checkpoint =
    required === undefined &&
    unique === undefined &&
    named === undefined &&
    !retirement.retires
      ? undefined
      : async (db: unknown, index: number) => {
          await required?.(db, index);
          await unique?.(db, index);
          await named?.(db, index);
          await retirement.before(db, index);
        };
  // Each statement is marked with the lock's claim on the servers, where a run taking over a
  // lapsed lock looks for an earlier holder's statements still running. SQLite runs one writer at
  // a time, so a taker cannot start while a statement of the holder runs, and its adapter reads a
  // statement's first word.
  // The unit's name goes with the claim, so a run refused by one of these statements names the
  // file, never the statement's text.
  const sent = (statement: string) =>
    dialect === "sqlite"
      ? statement
      : markedForSchemaLock(statement, unit.source);
  /** The connection the unit's statements run on, for a hold of the tables it drops. */
  const connectionOf = (
    db: unknown,
    execute: (statement: string) => Promise<unknown>,
    index: number
  ): UnitConnection => ({
    db,
    send: statement => execute(sent(statement)),
    sending: () => bound?.onSend?.(index),
    idle: async () => {
      await bound?.beforeStatement?.();
    },
  });
  // A try that resumes starts at `from`; the settings made before it are made again first.
  const from = Math.max(0, Math.min(bound?.from ?? 0, statements.length));
  const settingsBefore = statements
    .slice(0, from)
    .filter(statement => isConnectionSetting(statement, dialect));
  // On SQLite the try has one deadline, whatever its statements do: SQLite's busy timeout bounds
  // each wait on its own, so before each statement, and before the ledger write, the timeout is set
  // to what is left of the try (at least a millisecond). Several waits then end within the try
  // together, and a unit's own `PRAGMA busy_timeout` lasts only until its next statement.
  const sqliteDeadline =
    dialect === "sqlite" && bound !== undefined
      ? performance.now() + bound.tryMs
      : undefined;
  const sqliteWaitLeft = async (
    execute: (statement: string) => Promise<unknown>
  ): Promise<void> => {
    if (sqliteDeadline === undefined) return;
    // A whole number of milliseconds, never caller input.
    const left = Math.max(1, Math.round(sqliteDeadline - performance.now()));
    await execute(`PRAGMA busy_timeout = ${String(left)}`);
  };
  if (unit.transaction) {
    const inTransaction = (tx: MigrationTransaction) =>
      withMysqlTryBackstop(tx, dialect, bound, async () => {
        await boundTransactionTry(tx, dialect, bound);
        for (const setting of settingsBefore) await tx.execute(sent(setting));
        // Inside the transaction, before the first statement, on every try that starts there: a
        // MySQL try resumed after statements that committed on their own skips it, as below.
        if (from > 0) await bound?.beforeResume?.(tx.db);
        if (from === 0) await bound?.before?.(tx.db);
        // The Singles registered before the unit's first statement, read once, on the try that
        // starts there, so each Single its statements register or relabel is told to plugins after the commit.
        if (from === 0) await noteSinglesBefore(adapter, tx, unit);
        await retirement.begin(tx.db, from);
        // Whether the ledger write is left outside the unit's transaction (MySQL only).
        let outside = await commitBeforeLedgerOnlyTry(
          tx,
          dialect,
          from,
          statements.length
        );
        for (const [offset, statement] of statements.slice(from).entries()) {
          const index = from + offset;
          // A run that lost the lock starts no further statement (`assertSchemaLockHeld`).
          await assertSchemaLockHeld();
          await reachStopPoint(`${unit.source}: before statement ${index + 1}`);
          await bound?.beforeStatement?.();
          // Told before the statement's checkpoint, which belongs to it: a wait the checkpoint
          // ends on is the statement's, so a try that resumes starts at it, never before it.
          bound?.onStatement?.(index);
          await checkpoint?.(tx.db, index);
          // A cancel the checkpoint's wait drew is settled before the statement is sent.
          await bound?.beforeStatement?.();
          await sqliteWaitLeft(statement => tx.execute(statement));
          await retirement.sending(
            connectionOf(tx.db, marked => tx.execute(marked), index),
            index,
            () =>
              executeTolerated(tx, sent(statement), statement, dialect, bound)
          );
          outside = await reopenAfterMysqlImplicitCommit(
            tx,
            dialect,
            bound,
            { statement, index, total: statements.length },
            level
          );
          await retirement.after(tx.db, index);
          await reachStopPoint(`${unit.source}: after statement ${index + 1}`);
        }
        bound?.onStatement?.(statements.length);
        // Each Single the unit's own statements registered or relabelled, told once the unit commits; read before
        // the ledger write and the registry writer, whose own inserts tell plugins themselves.
        await announceSinglesOfUnit(adapter, tx, unit);
        // A capture whose table the drop left standing goes with the unit's own commit.
        await retirement.done(tx.db);
        // A unit may rewrite registry rows (a schema save's upsert of its own
        // row): what the transaction read of them before is read again.
        clearRegistryRowCache();
        if (after !== undefined) {
          await writeLedgerInTry(
            tx,
            bound,
            sqliteWaitLeft,
            () => after(tx.db, statements.length),
            outside
          );
        }
        // The watch stops before the commit hands the connection back to the pool.
        await bound?.settle?.();
        // The commit is what lands the file: refused, and the transaction undone, as a statement.
        // Not on MySQL, whose DDL committed as it ran: the file has landed by now, and refusing
        // here would report it as not recorded.
        if (dialect !== "mysql") await assertSchemaLockHeld();
      });
    // `settled` runs inside the transaction, before its commit or rollback, on the try's connection.
    const inTransactionHeld = (tx: MigrationTransaction) =>
      held.around(() => inTransaction(tx));
    // A stop for this process's own write lock names the unit, as the operator knows it.
    await executeTransaction(adapter, inTransactionHeld, unit.source);
    return statements.length;
  }
  // On SQLite outside a transaction each statement takes the write lock anew: the try's one
  // deadline (`sqliteWaitLeft`) bounds the waits together. A statement that has the lock at once
  // waits for nothing, whatever is left.
  const runEach = async (
    execute: (statement: string) => Promise<unknown>,
    // What the checkpoints read through: the connection the statements run on where a session
    // holds one, so a checkpoint neither waits for a pooled connection the session holds nor
    // escapes the try's bounds.
    checkpointDb: unknown
  ): Promise<void> => {
    for (const setting of settingsBefore) await execute(sent(setting));
    // Before the first statement, on the session the statements run on, on every try that starts
    // there. A try resumed past statements that committed as they ran skips it: what it read is
    // already changed by them, and a refusal now would undo none of them.
    if (from > 0) await bound?.beforeResume?.(checkpointDb);
    if (from === 0) await bound?.before?.(checkpointDb);
    await retirement.begin(checkpointDb, from);
    for (const [offset, statement] of statements.slice(from).entries()) {
      const index = from + offset;
      // Asked before the statement, outside the failure below: refused here, nothing of it ran.
      await assertSchemaLockHeld();
      await reachStopPoint(`${unit.source}: before statement ${index + 1}`);
      await bound?.beforeStatement?.();
      // Told before the statement's checkpoint, which belongs to it: the statements before it
      // committed as they ran, so a try that ends in the checkpoint resumes at this statement and
      // never sends the one before it again.
      bound?.onStatement?.(index);
      // Outside a transaction each statement has committed, so the checkpoint reads what they
      // left. The refusal names the statements that ran and says they stayed applied, so it
      // reaches the caller as it is, not as a statement that failed part-way.
      await checkpoint?.(checkpointDb, index);
      // A cancel the checkpoint's wait drew is settled before the statement is sent.
      await bound?.beforeStatement?.();
      await sqliteWaitLeft(statement => adapter.executeQuery(statement));
      try {
        await retirement.sending(
          connectionOf(checkpointDb, execute, index),
          index,
          async run => {
            await run(statement);
          }
        );
      } catch (error) {
        if (passesOver(bound, error, statement, dialect)) continue;
        throw partialFailure(unit, index, statements.length, error);
      }
      await retirement.after(checkpointDb, index);
      await reachStopPoint(`${unit.source}: after statement ${index + 1}`);
    }
    bound?.onStatement?.(statements.length);
    await retirement.done(checkpointDb);
    await bound?.settle?.();
  };
  // `settled` follows on the handle the statements ran on, however they ended.
  const runEachHeld = (
    execute: (statement: string) => Promise<unknown>,
    checkpointDb: unknown
  ): Promise<void> => held.around(() => runEach(execute, checkpointDb));
  const onPool = (statement: string) => adapter.executeQuery(statement);
  if (dialect === "sqlite") {
    const session: SqliteForeignKeySession = {
      read: statement => adapter.executeQuery(statement),
      run: async statement => {
        await adapter.executeQuery(statement);
      },
    };
    await withSqliteForeignKeysOff(session, async () => {
      await assertForeignKeysOff(session, "this migration");
      await refusingNewDanglingReferences(
        session,
        () => runEachHeld(onPool, adapter.getDrizzle()),
        (count, pairs) =>
          `${unit.source} ran outside a transaction, and left ${String(count)} row(s) referencing rows that do not exist (${pairs}). Its statements stayed applied: repair or remove those rows${unit.direction === "down" ? "" : `, then ${markAppliedAdvice(unit.source)}`}.`
      );
    });
  } else if (dialect === "mysql" || bound !== undefined || retirement.retires) {
    // On MySQL, strict mode, as `executeTransaction` gives a unit run in a
    // transaction: a statement that would cut a value short, such as a column
    // narrowed below a stored value's length, fails instead of applying with a
    // warning nobody reads. A session setting covers only its own connection,
    // so every statement runs on the one connection the session holds, which
    // is closed afterwards rather than pooled.
    // On PostgreSQL, a try is watched on one session, so a bounded unit runs on
    // one too, rather than each statement on whichever pooled one is free; and
    // a drop's short transaction (`retirement.sending`) is that session's.
    await adapter.withSession(
      session => {
        const each = () =>
          runEachHeld(
            statement => session.execute(statement),
            sessionReader(session, dialect)
          );
        return bound === undefined
          ? each()
          : boundSessionTry(session, dialect, bound, each);
      },
      dialect === "mysql" ? { strictSqlMode: true } : undefined
    );
  } else {
    await runEachHeld(onPool, adapter.getDrizzle());
  }
  if (after !== undefined) {
    await assertSchemaLockHeld();
    await afterBounded(
      adapter,
      dialect,
      bound,
      db => after(db, statements.length),
      () => sqliteWaitLeft(statement => adapter.executeQuery(statement))
    );
  }
  return statements.length;
}

/**
 * Runs a unit's `after` (its ledger write) once its statements have run outside a transaction,
 * bounded as the try was, in one short transaction of its own, so a ledger table another session
 * holds ends the try as a busy table does, its writes all undone together, and the next try, which
 * resumes past every statement, writes them again from the first.
 *
 * On PostgreSQL and MySQL the transaction is watched (`afterWatch`) for what is left of the try,
 * and each of its lock waits ends half a second past the try as a backstop. The session the
 * statements ran on has closed by now, so this takes no connection a one-connection pool has to
 * spare. On SQLite the busy timeout is set to what is left of the try first (`sqliteWaitLeft`).
 * Where no try is bounded, it runs as it did, through the adapter's own handle.
 */
async function afterBounded(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  bound: StatementTryBound | undefined,
  write: (db: unknown) => Promise<void>,
  sqliteWaitLeft: () => Promise<void>
): Promise<void> {
  if (bound === undefined) {
    await write(adapter.getDrizzle());
    return;
  }
  if (dialect === "sqlite") {
    await sqliteWaitLeft();
    await adapter.transaction(ctx => write(ctx.getDrizzle()));
    return;
  }
  // Made before the transaction opens, so its asks on another connection never run in its flow.
  const watch = bound.afterWatch?.();
  try {
    await executeTransaction(adapter, tx =>
      withMysqlTryBackstop(tx, dialect, bound, async () => {
        if (dialect === "postgresql") {
          // Fixed text with a whole number of milliseconds, never caller input.
          await tx.execute(
            `SET LOCAL lock_timeout = '${String(Math.round(bound.tryMs) + 500)}ms'`
          );
        }
        const session = await tx.session();
        if (session !== undefined) watch?.watch(session);
        await write(tx.db);
        // Stopped before the commit hands the connection back to the pool.
        await watch?.settle();
      })
    );
  } finally {
    await watch?.settle();
  }
}

/**
 * A reader over the session the unit's statements run on, shaped as the adapter's own Drizzle
 * handle answers `execute` (PostgreSQL's `{ rows }`, MySQL's `[rows, fields]`), for the
 * required-column checkpoints, which read through `execute` alone on these dialects.
 */
function sessionReader(
  session: StatementSession,
  dialect: "postgresql" | "mysql"
): { execute(query: SQL): Promise<unknown> } {
  const compiler =
    dialect === "postgresql" ? new PgDialect() : new MySqlDialect();
  return {
    execute: async (query: SQL) => {
      const compiled = compiler.sqlToQuery(query);
      const rows = await session.execute(
        compiled.sql,
        compiled.params as SqlParam[]
      );
      return dialect === "postgresql" ? { rows } : [rows, []];
    },
  };
}

/**
 * How the operator records a unit whose statements were completed by hand:
 * an app file is marked applied; a plugin module's failed attempt is cleared
 * and `nextly migrate` records it, because recording a module also records
 * the tables it owns, which only `nextly migrate` does.
 */
function markAppliedAdvice(source: string): string {
  return isPluginLedgerRow(source)
    ? `run \`nextly migrate:resolve --failed-cleanup ${source}\` and then \`nextly migrate\`, which records it applied`
    : `mark it applied with \`nextly migrate:resolve --applied ${source}\``;
}

/**
 * What the operator does about a unit that stopped part-way. A unit finished
 * by hand is recorded, never run again: running it would repeat the
 * statements that already ran. A unit whose statements were reversed by hand
 * stands at its start, and runs again once its failed attempt is cleared:
 * while that attempt is the newest, `nextly migrate` refuses to run it,
 * because it cannot tell a reversed unit from one whose data statements
 * stayed.
 */
export function partiallyAppliedAdvice(source: string): string {
  return `If you finish its remaining statements by hand, ${markAppliedAdvice(source)} rather than running it again; if you reverse the statements that ran, run \`nextly migrate:resolve --failed-cleanup ${source}\` and then \`nextly migrate\` again.`;
}

/**
 * The error for a unit run outside a transaction whose statement at `index`
 * failed: which statement, how many before it stayed applied, and what to
 * do about them.
 *
 * The database's own reason is kept out of the public message — a driver's
 * text can carry identifiers and values from the statement — and travels in
 * `logMessage` and `cause`, which the CLI prints and the ledger records.
 */
function partialFailure(
  unit: MigrationUnit,
  index: number,
  total: number,
  error: unknown
): NextlyError {
  const { source } = unit;
  const reason = error instanceof Error ? error.message : String(error);
  const advice =
    unit.direction === "down"
      ? "Finish or reverse them by hand before running it again."
      : partiallyAppliedAdvice(source);
  const kept =
    index === 0
      ? "No statement before it had run, so it can run again once the cause is fixed."
      : `The ${String(index)} statement(s) before it stayed applied, and were not undone. ${advice}`;
  return new NextlyError({
    code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
    publicMessage: `${source} ran outside a transaction, and its statement ${String(index + 1)} of ${String(total)} failed. ${kept}`,
    logMessage: `${source}: statement ${String(index + 1)} of ${String(total)} failed: ${reason}`,
    logContext: {
      source,
      failedStatement: index + 1,
      statements: total,
      reason: "partially-applied",
    },
    ...(error instanceof Error ? { cause: error } : {}),
  });
}
