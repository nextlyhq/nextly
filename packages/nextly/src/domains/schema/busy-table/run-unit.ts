/**
 * A migration unit (an app file, a down section) run in tries for a busy table: each try bounded
 * as `runMigrationStatements` bounds it, watched where the database needs a watch to bound the try
 * as a whole, judged when it ends, and reported when the tries stop.
 *
 * What an ended try keeps decides where the next starts (`TryKeeping`):
 *
 * - one transaction on PostgreSQL or SQLite keeps nothing, so the next try runs the unit from its
 *   start, while everything that ran may run again;
 * - one transaction on MySQL keeps every statement up to its last schema statement, whose implicit
 *   commit made it durable; the rest, the open transaction, was rolled back, and the next try runs
 *   it again from its first statement, while each statement of it may run again. A schema
 *   statement that waited is sent again alone: the commit before it made everything before it
 *   durable, and an InnoDB schema change that waited out its try did not run;
 * - a unit run outside a transaction keeps every statement before the one that waited, each having
 *   committed as it ran; the next try sends the waiting statement again, where it may run again.
 *
 * Statements a try kept are never sent again, and are reported by their position, never their
 * text.
 *
 * @module domains/schema/busy-table/run-unit
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { commitsOnMysql } from "../migrate/mysql-implicit-commit";
import { leadingWords } from "../migrate/split-sql";

import {
  isConnectionSetting,
  runMigrationStatements,
  type MigrationUnit,
} from "../migrate/migration-transaction";
import {
  assertSchemaLockHeld,
  schemaLockConfirmedUntil,
} from "../pipeline/schema-lock";
import { assertSaveHoldKept } from "../pipeline/save-hold-check";

import type { BusyTableBounds } from "./bounds";
import { endedWaiting } from "./ended-waiting";
import { readHolders } from "./holder";
import {
  firstNoRetry,
  renamedTables,
  targetTable,
  type JudgeContext,
  type StatementJudgement,
  type TriggerTables,
} from "./judge";
import { tableBusyError, tryNotice } from "./report";
import { withBusyTableTries, type TryResult } from "./tries";
import type { HolderReport } from "./types";
import { prepareTryWatchdog, type PreparedTryWatchdog } from "./watchdog";

/** The table a unit's ledger write records it in. */
const LEDGER_TABLE = "nextly_schema_events";

/** What a run hands every unit it runs in tries. */
export interface BusyTableRun {
  readonly bounds: BusyTableBounds;
  /** Prints a line on standard error, so a `--json` run keeps one document on standard output. */
  readonly notify: (line: string) => void;
  /** The units this run applied before the one about to run. */
  readonly appliedBefore: () => readonly string[];
  /** The report's next step for a unit that is no migration file (`BusyTableStop.resume`). */
  readonly resume?: string;
  /**
   * A statement whose failure this accepts is passed over and counts as run (a runner that
   * tolerates a statement already applied); see `StatementTryBound.passOver` for where it is
   * honoured.
   */
  readonly passOver?: (error: unknown, statement: string) => boolean;
  /**
   * Run on every try before the unit's first statement, inside its transaction where it has one
   * (`StatementTryBound.before`): a caller's read or lock that must hold until the statements have
   * run. Absent, the unit runs as it always has.
   */
  readonly before?: (db: unknown) => Promise<void>;
  /**
   * Run after every try that ran `before`, on the same handle, however the try ends
   * (`StatementTryBound.settled`): where `before` took something that belongs to the try's
   * connection, such as a MySQL named lock, it is let go there. Absent, nothing runs.
   */
  readonly settled?: (db: unknown) => Promise<void>;
  /**
   * Run on a try that resumes past statements an earlier try made durable, in `before`'s place
   * (`StatementTryBound.beforeResume`). Absent, a resumed try runs as it always has.
   */
  readonly beforeResume?: (db: unknown) => Promise<void>;
  /**
   * Run on MySQL where a schema statement's implicit commit ended the transaction and it opens
   * again for the statements after it, before the next of them (`StatementTryBound.reopened`): a
   * row lock `before` took is taken again there. Absent, nothing runs.
   */
  readonly reopened?: (db: unknown) => Promise<void>;
}

/** The run's hooks around each try (`before`, `settled`, `beforeResume`, `reopened`). */
function tryHoldOf(
  run: BusyTableRun
): Pick<BusyTableRun, "before" | "settled" | "beforeResume" | "reopened"> {
  return {
    ...(run.before === undefined ? {} : { before: run.before }),
    ...(run.settled === undefined ? {} : { settled: run.settled }),
    ...(run.beforeResume === undefined
      ? {}
      : { beforeResume: run.beforeResume }),
    ...(run.reopened === undefined ? {} : { reopened: run.reopened }),
  };
}

/** Where `triggerTables` looks on PostgreSQL. */
export interface TriggerTablesScope {
  /**
   * Every schema, not only those the connection's search path reaches: for a unit that changes its
   * search path, whose unqualified names may then reach a schema the path did not.
   */
  readonly everySchema?: boolean;
}

/** The tables of this database with a trigger a row change would fire. */
function triggerTablesQuery(
  dialect: SupportedDialect,
  scope: TriggerTablesScope
): SQL {
  if (dialect === "postgresql") {
    // Only the schemas an unqualified name reaches, unless the unit moves the path: a trigger on a
    // same-named table elsewhere is not this table's.
    const reached =
      scope.everySchema === true
        ? sql``
        : sql` AND n.nspname = ANY (current_schemas(false))`;
    return sql`SELECT DISTINCT c.relname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal${reached}`;
  }
  if (dialect === "mysql") {
    return sql`SELECT DISTINCT EVENT_OBJECT_TABLE AS name FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = DATABASE()`;
  }
  return sql`SELECT DISTINCT tbl_name AS name FROM sqlite_master WHERE type = 'trigger'`;
}

/**
 * Whether this MySQL account holds `TRIGGER` on the whole database, globally or on its schema:
 * MySQL lists a table's triggers only to an account holding `TRIGGER` on that table, while a row
 * change still fires them. Read from the privilege tables the account sees of its own grants. A
 * grant this does not find (on single tables, through a role, by a schema pattern) answers no,
 * which only makes the reading more cautious.
 */
function mysqlSeesEveryTriggerQuery(): SQL {
  // `CURRENT_USER()` is `name@host`; the privilege tables name the grantee as `'name'@'host'`.
  const grantee = sql`CONCAT('''', SUBSTRING_INDEX(CURRENT_USER(), '@', 1), '''@''', SUBSTRING_INDEX(CURRENT_USER(), '@', -1), '''')`;
  return sql`SELECT 1 AS seen FROM information_schema.USER_PRIVILEGES
      WHERE PRIVILEGE_TYPE = 'TRIGGER' AND GRANTEE = ${grantee}
    UNION ALL
    SELECT 1 AS seen FROM information_schema.SCHEMA_PRIVILEGES
      WHERE PRIVILEGE_TYPE = 'TRIGGER' AND TABLE_SCHEMA = DATABASE() AND GRANTEE = ${grantee}`;
}

/**
 * The tables with a trigger, lower-cased; read once before a unit's first try. On MySQL, `"unseen"`
 * unless the account can see every trigger of the database: a table missing from the list could
 * still have one, so the list is trusted only where it is whole.
 */
export async function triggerTables(
  adapter: Pick<DrizzleAdapter, "queryStatement">,
  dialect: SupportedDialect,
  scope: TriggerTablesScope = {}
): Promise<TriggerTables> {
  if (dialect === "mysql") {
    const seen = await adapter.queryStatement<{ seen: unknown }>(
      mysqlSeesEveryTriggerQuery()
    );
    if (seen.length === 0) return "unseen";
  }
  const rows = await adapter.queryStatement<{ name: unknown }>(
    triggerTablesQuery(dialect, scope)
  );
  return new Set(rows.map(row => String(row.name).toLowerCase()));
}

/**
 * Whether PostgreSQL has an enabled DDL event trigger (one on `ddl_command_start`,
 * `ddl_command_end`, `sql_drop` or `table_rewrite`, not a `login` one) that no installed extension
 * owns: one runs code the system does not know on every CREATE, ALTER and DROP, so a schema
 * statement may not be sent again (`JudgeContext`). An extension's own is vetted code installed
 * with it. False on the other dialects, which have none. A read that fails answers yes, failing
 * closed.
 */
async function hasDdlEventTriggers(
  adapter: Pick<DrizzleAdapter, "queryStatement">,
  dialect: SupportedDialect
): Promise<boolean> {
  return (await ddlEventTriggerTags(adapter, dialect)) !== "none";
}

/**
 * The command tags PostgreSQL's DDL event triggers fire on (`hasDdlEventTriggers` reads which
 * count): `"none"` where there is no such trigger, `"all"` where one fires on every command (no
 * `WHEN TAG IN`), else the tags they are limited to, upper-cased. A read that fails answers
 * `"all"`, failing closed.
 */
export async function ddlEventTriggerTags(
  adapter: Pick<DrizzleAdapter, "queryStatement">,
  dialect: SupportedDialect
): Promise<"none" | "all" | ReadonlySet<string>> {
  if (dialect !== "postgresql") return "none";
  try {
    const rows = await adapter.queryStatement<{ tags: unknown }>(
      sql`SELECT e.evttags AS tags FROM pg_event_trigger e
        WHERE e.evtenabled <> 'D'
          AND e.evtevent IN ('ddl_command_start', 'ddl_command_end', 'sql_drop', 'table_rewrite')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid = 'pg_event_trigger'::regclass AND d.objid = e.oid AND d.deptype = 'e')`
    );
    return tagsOf(rows);
  } catch {
    return "all";
  }
}

/** The tags of the event triggers read, as `ddlEventTriggerTags` answers. */
function tagsOf(
  rows: readonly { tags: unknown }[]
): "none" | "all" | ReadonlySet<string> {
  if (rows.length === 0) return "none";
  const tags = new Set<string>();
  for (const row of rows) {
    if (!Array.isArray(row.tags)) return "all";
    for (const tag of row.tags) tags.add(String(tag).toUpperCase());
  }
  return tags;
}

/** What a judgement reads of the event triggers (`JudgeContext`), from their tags. */
export function eventTriggerContext(
  tags: "none" | "all" | ReadonlySet<string>
): JudgeContext {
  if (tags === "none") return { ddlEventTriggers: false };
  return tags === "all"
    ? { ddlEventTriggers: true }
    : { ddlEventTriggers: true, ddlEventTriggerTags: tags };
}

/** What a unit's judgements read of the database: its triggers and its DDL event triggers. */
interface UnitCatalog {
  readonly triggers: TriggerTables;
  readonly context: JudgeContext;
}

/**
 * Whether `statement` sets PostgreSQL's search path (`SET [LOCAL | SESSION] search_path`), after
 * which an unqualified name may reach a schema the connection's path did not.
 */
function setsSearchPath(statement: string, dialect: SupportedDialect): boolean {
  const [first, second, third] = leadingWords(statement, dialect, 3);
  if (first !== "SET") return false;
  const name = second === "LOCAL" || second === "SESSION" ? third : second;
  return name === "SEARCH_PATH";
}

/** Reads the catalog a unit is judged against (`UnitCatalog`). */
async function readUnitCatalog(
  adapter: Pick<DrizzleAdapter, "queryStatement">,
  dialect: SupportedDialect,
  statements: readonly string[]
): Promise<UnitCatalog> {
  const everySchema =
    dialect === "postgresql" &&
    statements.some(statement => setsSearchPath(statement, dialect));
  return {
    triggers: await triggerTables(adapter, dialect, { everySchema }),
    context: eventTriggerContext(await ddlEventTriggerTags(adapter, dialect)),
  };
}

/**
 * Whether `statement` makes state of its own session alone, which a statement on another session
 * cannot see and which ends with the session: a temporary table (or view or sequence), a prepared
 * statement, a cursor. A connection setting (`SET`) is not one: the next try sends it again
 * (`isConnectionSetting`).
 */
export function makesSessionState(
  statement: string,
  dialect: SupportedDialect
): boolean {
  const [first, second, third] = leadingWords(statement, dialect, 3);
  if (first === "PREPARE" || first === "DECLARE") return true;
  if (first !== "CREATE") return false;
  // PostgreSQL's `CREATE GLOBAL|LOCAL TEMP|TEMPORARY`: the scope word comes first.
  const kind = second === "GLOBAL" || second === "LOCAL" ? third : second;
  return kind === "TEMP" || kind === "TEMPORARY";
}

/**
 * The first statement before `start` that made state of its own session, as a judgement that
 * stops the run: those statements were kept and are not sent again, yet the next try runs on a
 * new session, which does not have what they made. Not on SQLite, whose one connection the next
 * try runs on too.
 */
function sessionStateBefore(
  statements: readonly string[],
  start: number,
  dialect: SupportedDialect
):
  | {
      readonly statementNumber: number;
      readonly judgement: Extract<StatementJudgement, { kind: "no-retry" }>;
    }
  | undefined {
  // Nothing left to send: the next try writes only the ledger, which needs no session state.
  if (dialect === "sqlite" || start >= statements.length) return undefined;
  const index = statements
    .slice(0, start)
    .findIndex(statement => makesSessionState(statement, dialect));
  if (index < 0) return undefined;
  return {
    statementNumber: index + 1,
    judgement: { kind: "no-retry", reason: "session-state" },
  };
}

/** What a try that ended keeps of a unit, by how the unit runs (see the module's comment). */
type TryKeeping = "rolled-back" | "open-transaction" | "each-statement";

function keepingOf(unit: MigrationUnit, dialect: SupportedDialect): TryKeeping {
  if (!unit.transaction) return "each-statement";
  return dialect === "mysql" ? "open-transaction" : "rolled-back";
}

/**
 * The index of the first statement an ended try did not keep, from the try's first (`from`), the
 * index it was told last (`waiting`: the statement that waited, or the statements' count where the
 * wait came after the last) and whether that statement was sent (`sent`): a wait in its
 * checkpoint, before it, is not one on it.
 */
function keptUntil(
  keeping: TryKeeping,
  statements: readonly string[],
  from: number,
  waiting: number,
  sent: boolean
): number {
  if (keeping === "rolled-back") return from;
  if (keeping === "each-statement") return waiting;
  // MySQL: a schema statement that waited had the transaction before it committed first. One that
  // was never sent committed nothing: the transaction before it rolled back with the try.
  const waited = statements[waiting];
  if (sent && waited !== undefined && commitsOnMysql(waited)) return waiting;
  for (let index = waiting - 1; index >= from; index--) {
    const statement = statements[index];
    if (statement !== undefined && commitsOnMysql(statement)) return index + 1;
  }
  return from;
}

/**
 * The first statement from `start` up to `end` (not included) that a later try may not send
 * again, by its position in the whole unit; `firstNoRetry`'s reading, with the tables the
 * statements before `start` renamed carried into it, since a renamed table keeps its triggers,
 * and the connection settings before `start` judged too, since the next try sends them again
 * first (`SET @x = site_fn()` would run its function twice). Only those are read before `start`:
 * the other statements there were kept and are not sent again. A rename or a setting there that
 * may not run again is named as the statement that stops the run, failing closed.
 */
function firstNoRetryBetween(
  statements: readonly string[],
  start: number,
  end: number,
  dialect: SupportedDialect,
  catalog: UnitCatalog
): ReturnType<typeof firstNoRetry> {
  // Asked first, whatever the next try sends: it runs on a new session either way.
  const sessionState = sessionStateBefore(statements, start, dialect);
  if (sessionState !== undefined) return sessionState;
  if (end <= start) return undefined;
  const replayedBefore: number[] = [];
  for (const [index, statement] of statements.slice(0, start).entries()) {
    const renamed = renamedTables(statement, dialect);
    if (
      renamed === "unread" ||
      renamed.length > 0 ||
      isConnectionSetting(statement, dialect)
    ) {
      replayedBefore.push(index);
    }
  }
  const found = firstNoRetry(
    [
      ...replayedBefore.map(index => statements[index] ?? ""),
      ...statements.slice(start, end),
    ],
    dialect,
    catalog.triggers,
    // The kept statements read again only to follow renames and settings are not sent again as
    // schema statements: only those from `start` fire an event trigger again.
    { ...catalog.context, ddlEventTriggersFrom: replayedBefore.length }
  );
  if (found === undefined) return undefined;
  const at = found.statementNumber - 1;
  const index =
    at < replayedBefore.length
      ? (replayedBefore[at] ?? 0)
      : start + at - replayedBefore.length;
  return { statementNumber: index + 1, judgement: found.judgement };
}

/** The first words of the statements that change rows or settings, none of which commits MySQL's transaction. */
const ROW_CHANGE_WORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "SELECT",
  "SET",
]);

/**
 * Whether every one of `statements` changes rows or a setting: on MySQL none commits the
 * transaction implicitly, as a schema statement, a trigger's or a view's CREATE or a TRUNCATE does.
 */
function onlyRowChanges(statements: readonly string[]): boolean {
  return statements.every(statement =>
    ROW_CHANGE_WORDS.has(leadingWords(statement, "mysql", 1)[0] ?? "")
  );
}

/** The positions (1 for the first) of the statements from `from` up to `kept`, not included. */
function positionsBetween(from: number, kept: number): number[] {
  return Array.from(
    { length: Math.max(0, kept - from) },
    (_, i) => from + i + 1
  );
}

/**
 * Runs `unit`'s statements as `runMigrationStatements` does, in tries for a busy table: each try
 * starts where the one before stopped keeping (see the module's comment). Throws
 * `NEXTLY_TABLE_BUSY` once the tries run out, or at once where the next try would send a statement
 * that may not run again.
 */
export async function runUnitInTries(
  adapter: DrizzleAdapter,
  statements: readonly string[],
  unit: MigrationUnit,
  after: (db: unknown, statementsExecuted: number) => Promise<void>,
  run: BusyTableRun
): Promise<number> {
  const dialect = adapter.getCapabilities().dialect;
  const keeping = keepingOf(unit, dialect);
  // Where the next try starts: past every statement an earlier try kept.
  let from = 0;
  return withBusyTableTries(
    {
      bounds: run.bounds,
      change: unit.source,
      ...(unit.direction === undefined ? {} : { direction: unit.direction }),
      appliedBefore: run.appliedBefore(),
      ...(run.resume === undefined ? {} : { resume: run.resume }),
      notify: run.notify,
      notice: tryNotice,
      assertHeld: assertSchemaLockHeld,
      stopped: tableBusyError,
      // On SQLite the holder's write lock keeps the schema lock from renewing while the tries
      // wait, so they end where the lock can still be shown held, and say why.
      ...(dialect === "sqlite"
        ? { leaseDeadline: schemaLockConfirmedUntil }
        : {}),
    },
    async (_tryNumber, tryMs): Promise<TryResult<number>> => {
      let session: string | undefined;
      // The index last told: a statement about to be sent, or the count once all have run; -1
      // while none has been told.
      let reached = -1;
      // The index last sent to the database: behind `reached` while its checkpoint runs.
      let sentIndex = -1;
      // Made before the unit's transaction or session opens, so the watch's asks on another
      // connection never run inside that flow; it starts once the session is known.
      // What holds the table, read by the watch just before it ends the try, while the session
      // still waits; after the rollback it waits for nothing and the database names no holder.
      let holder: HolderReport | undefined;
      const beforeCancel = async (waiting: string): Promise<void> => {
        holder = await readHolders(adapter, dialect, waiting);
      };
      const watchdog = prepareTryWatchdog(adapter, dialect, tryMs, {
        beforeCancel,
      });
      // The watch of a ledger write that runs on a connection of its own, once the statements'
      // session has closed: it has what the statements' waits left of the try.
      let ledgerWatch: PreparedTryWatchdog | undefined;
      const stopWatches = async (): Promise<{ fired: boolean }> => {
        const [statements, ledger] = await Promise.all([
          watchdog.stop(),
          ledgerWatch?.stop() ?? Promise.resolve({ fired: false }),
        ]);
        return { fired: statements.fired || ledger.fired };
      };
      try {
        const value = await runMigrationStatements(
          adapter,
          statements,
          unit,
          after,
          {
            tryMs,
            from,
            onSession: id => {
              session = id;
              watchdog.watch(id);
            },
            onStatement: index => {
              reached = index;
              // The watch cancels only the statement it saw waiting, never a later one.
              watchdog.moveTo(index);
            },
            // The watch stops before the commit hands the connection back to the pool.
            settle: async () => {
              await watchdog.stop();
            },
            beforeStatement: async () => {
              await watchdog.idle();
              // Not past the last statement: what follows it records what ran.
              if (reached < statements.length) await assertSaveHoldKept();
            },
            onSend: index => {
              sentIndex = index;
            },
            afterWatch: () => {
              const watch = prepareTryWatchdog(
                adapter,
                dialect,
                Math.max(1, tryMs - watchdog.waited()),
                { beforeCancel }
              );
              watch.moveTo(statements.length);
              ledgerWatch = watch;
              return {
                watch: session => watch.watch(session),
                settle: async () => {
                  await watch.stop();
                },
              };
            },
            ...(run.passOver === undefined ? {} : { passOver: run.passOver }),
            ...tryHoldOf(run),
          }
        );
        await stopWatches();
        return { kind: "done", value };
      } catch (error) {
        const { fired } = await stopWatches();
        if (!endedWaiting(error, dialect, fired)) throw error;
        const started = from;
        // A statement this try or an earlier one kept may have made a trigger: outside a
        // transaction each statement committed as it ran, and on MySQL a trigger's CREATE commits
        // on its own. The list is read again, after the try let go of its session, before judging
        // what the next try sends; a read that fails counts every table as having one.
        // Read once the try let go of its session, never before the first try: a statement a try
        // kept may have made a trigger, so an earlier read would only be read again.
        const catalog = await readUnitCatalog(
          adapter,
          dialect,
          statements
        ).catch(
          (): UnitCatalog => ({
            triggers: "unseen",
            context: { ddlEventTriggers: true },
          })
        );
        // Nothing of this try's own was sent where no index was told: a setting sent again first
        // waited, and the try kept nothing.
        const toldNone = reached < 0;
        const waiting = toldNone ? started : reached;
        const kept = toldNone
          ? started
          : keptUntil(
              keeping,
              statements,
              started,
              waiting,
              sentIndex === waiting
            );
        from = kept;
        // What the next try sends again from the statements this one ran: from its start where
        // the transaction kept nothing, from the open transaction's first on MySQL, the waiting
        // statement alone outside a transaction.
        // A try that sent none of its own still leaves the next on a new session, without the
        // state the statements kept before it made.
        // The statements the next try sends again end at the waiting one where it was sent; a
        // wait in its checkpoint, before it, leaves it unsent, and sending it is no repeat.
        const sentUntil =
          sentIndex === waiting
            ? Math.min(waiting + 1, statements.length)
            : waiting;
        const lasting = toldNone
          ? sessionStateBefore(statements, kept, dialect)
          : firstNoRetryBetween(statements, kept, sentUntil, dialect, catalog);
        // A wait after the last statement is the ledger write's, on the ledger's own table.
        const waited = statements[waiting];
        return {
          kind: "ended",
          ended: {
            table:
              waited === undefined
                ? waiting >= statements.length && !toldNone
                  ? LEDGER_TABLE
                  : null
                : targetTable(waited, dialect),
            holder: holder ?? (await readHolders(adapter, dialect, session)),
          },
          ...(lasting === undefined ? {} : { lasting }),
          // Only a transaction that kept nothing undid the rest of the change: on MySQL, one whose
          // statements sent were all row changes, none of which commits the transaction.
          undone:
            keeping === "rolled-back" ||
            (keeping === "open-transaction" &&
              kept === 0 &&
              onlyRowChanges(statements.slice(0, sentIndex + 1))),
          // A setting kept ended with its session and is sent again first: nothing durable.
          committed: positionsBetween(started, kept).filter(
            position =>
              !isConnectionSetting(statements[position - 1] ?? "", dialect)
          ),
        };
      }
    }
  );
}
