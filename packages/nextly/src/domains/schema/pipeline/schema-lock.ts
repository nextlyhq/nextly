/**
 * The schema lock: one per database, held for the whole of every operation that changes the
 * schema, the migration ledger or the registry of collections, Singles and field groups.
 *
 * ## The row
 *
 * The lock is the single row of `nextly_schema_lock`. A claim names its owner (`host:pid#uuid`),
 * the command that holds it and when it was taken, and carries an expiry the holder RENEWS for as
 * long as it runs. So a live holder keeps the lock however long its run lasts, and a holder that
 * died lets it lapse within one lease, with nobody clearing it by hand. Every time is the
 * database's own (`database/lease-clock`), so contenders on machines whose clocks disagree still
 * agree about who holds it.
 *
 * A row rather than a connection-scoped lock (an advisory lock, MySQL's `GET_LOCK`) for the reasons
 * the field-group lock gave: holding a pooled connection for a whole run wedges a pool of one, a
 * transaction-mode pooler can hand the unlock to another backend, and the row behaves the same on
 * all three dialects. On SQLite it is what gives a second process on the same file something to be
 * excluded by: the claim is read and written inside one `BEGIN IMMEDIATE` transaction, which SQLite
 * runs one at a time across connections.
 *
 * ## The earlier locks
 *
 * Earlier versions took one of two locks, `nextly_migrate_lock` (`migrate` and its family; on
 * MySQL a named `GET_LOCK`) or `nextly_field_group_lock` (`db:sync`, the development push, the
 * Builder saves and the field-group migration). During an upgrade a process of an earlier version
 * may share the database, and it knows only its own lock. So a run takes this lock and then each
 * earlier lock as well, and holds all of them to the end:
 *
 * - an earlier lock that is already held counts as this one being held, until it lapses or is
 *   released, so a run never starts beside an earlier process that is working;
 * - an earlier process that starts while a run holds this lock finds its own lock held, and waits
 *   or refuses exactly as that version does.
 *
 * A path that took no lock in the earlier version (on SQLite, `nextly migrate`) cannot be excluded
 * this way: it never looks. The release notes say to stop older processes before the first run of
 * this version for that reason.
 *
 * ## Waiting, refusing, releasing
 *
 * A command-line run that finds the lock held waits for it (about a minute) and then stops with a
 * message naming the holder, the command and when it started, and when the lock lapses if that
 * holder has gone. A Schema Builder save is refused at once. However the holder ends — success,
 * refusal, error or, for a command, an interrupt — it releases every lock it holds before the
 * process exits.
 *
 * On SQLite, a database another connection holds for a write of its own is busy, not a held lock:
 * the run waits for it in the busy-table tries, a command through all of them and a save through
 * one, and then stops with `NEXTLY_TABLE_BUSY` (`waitingForBusyDatabase`).
 *
 * @module domains/schema/pipeline/schema-lock
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";
import { is, sql, SQL } from "drizzle-orm";
import type {
  Connection as CallbackConnection,
  Pool as CallbackPool,
} from "mysql2";

import { createTableIfAbsent } from "../../../database/concurrent-create";
import {
  futureExpression,
  nowExpression,
  remainingSecondsExpression,
} from "../../../database/lease-clock";
import {
  deriveLeaseTimings,
  type LeaseTimings,
} from "../../../database/lease-timings";
import { NextlyError } from "../../../errors/nextly-error";
import { schemaLockColumnTypes } from "../../../schemas/field-group-lock";
import {
  raiseSignal,
  type RaisedSignal,
} from "../../../shared/lib/raise-signal";
import type { Logger } from "../../../shared/types";
import {
  isMissingTable,
  lockTableUnderstandsExpiry,
  observeMigrationLock,
  releaseMigrationClaim,
  withMigrationSession,
  type LockObservation,
  type MigrationSession,
} from "../../field-groups/migration/session";
import { busyTableBounds, type BusyTableBounds } from "../busy-table/bounds";
import { endedWaiting } from "../busy-table/ended-waiting";
import { readHolders } from "../busy-table/holder";
import { tableBusyError, tryNotice } from "../busy-table/report";
import { boundSqliteWait } from "../busy-table/sqlite-wait";
import { withBusyTableTries } from "../busy-table/tries";

import {
  UNIT_COMMENT_CLOSE,
  UNIT_COMMENT_OPEN,
  unitComment,
  unitOf,
} from "./lock-statement-unit";
import type { SnapshotReads } from "./read-snapshot";

/** The table the one schema lock lives in. */
export const SCHEMA_LOCK_TABLE = "nextly_schema_lock";

/** The earlier migrate lock's table, PostgreSQL only. */
export const EARLIER_MIGRATE_LOCK_TABLE = "nextly_migrate_lock";

/** The earlier field-group lock's table, held beside this lock through the field-group session. */
const FIELD_GROUP_LOCK_TABLE = "nextly_field_group_lock";

/** The lock is a single row; its key never varies. */
const ROW_ID = 1;

/**
 * How long a claim outlives a holder that stopped without releasing it, in seconds.
 *
 * Short because the holder renews: liveness is the renewal's job, so the lease only decides how
 * soon a dead holder's lock becomes free. Two minutes leaves room for many renewals to fail on a
 * slow database before a live holder could lose it, and is the same lease the field-group lock was
 * tuned to.
 */
const SCHEMA_LOCK_LEASE_SECONDS = 120;

/** How long a command-line run waits for a held lock before it stops, in milliseconds. */
const SCHEMA_LOCK_WAIT_MS = 60_000;

/** How often a waiting run asks again. */
const POLL_MS = 1_000;

/**
 * How long a run taking over a lapsed lock gives an earlier holder's statements to stop once
 * asked, at the least: a run that waits for nothing (a Builder save) still lets a cancelled
 * statement end before it refuses.
 */
const EARLIER_STATEMENT_MIN_WAIT_MS = 5_000;

/** How often a run taking over asks again whether an earlier holder's statements have ended. */
const EARLIER_STATEMENT_POLL_MS = 100;

/** How many renewals fit in one lease; every other timing is derived from it. */
const RENEW_DIVISOR = 8;

/**
 * How long an interrupted command waits for its releases before it lets the signal stop it.
 *
 * Bounded because a connection that has gone may never answer, and an interrupt that never stops
 * the process is worse than a lock left to lapse.
 */
const SHUTDOWN_WAIT_MS = 5_000;

/**
 * The MySQL named lock an earlier version's migrate takes, as SQL evaluated on the connection that
 * takes it: one name per database, hashed because MySQL caps a lock name at 64 characters.
 */
export const MYSQL_MIGRATE_LOCK_NAME: SQL = sql`CONCAT('nextly:migrate:', SHA1(COALESCE(DATABASE(), '')))`;

/**
 * The server-wide name every Nextly before the per-database name took. Still treated as held when
 * a process holds it, since such a process may be migrating this database.
 */
const MYSQL_LEGACY_LOCK_NAME = "nextly:migrate";

/** Who holds the lock, as far as a contender could learn. */
export type SchemaLockHolder =
  | {
      readonly kind: "schema";
      readonly owner: string;
      readonly command: string | null;
      /** Seconds since the claim was taken, on the database's clock. */
      readonly heldForSeconds: number | null;
      /** Seconds until the claim lapses if nothing renews it; negative once it has. */
      readonly lapsesInSeconds: number | null;
    }
  | {
      readonly kind: "earlier-migrate-lock";
      readonly owner: string | null;
      readonly lapsesInSeconds: number | null;
    }
  | {
      readonly kind: "earlier-mysql-lock";
      readonly name: string;
      readonly connectionId: string | null;
    }
  | { readonly kind: "earlier-field-group-lock"; readonly owner: string }
  | {
      /** A statement the lapsed holder sent that was still running when the wait ran out. */
      readonly kind: "earlier-statement";
      readonly owner: string;
      /** The database's id for the session running it. */
      readonly session: string;
      /**
       * What the statement was sent for: its migration file or ledger key, or the command that
       * sent it; null where its marker names nothing readable. Never the statement's text: a
       * hand-written statement can hold a literal value, such as a key or a password, that must
       * not reach a message or a log.
       */
      readonly unit: string | null;
    };

/** What the work is handed: the field-group session the lock holds beside its own row. */
export type SchemaLockSession = MigrationSession;

export interface SchemaLockOptions {
  adapter: DrizzleAdapter;
  /**
   * What holds the lock, in an operator's words (`nextly migrate`, `Schema Builder: single
   * update`). Stored with the claim, and named in the refusal another run prints.
   */
  command: string;
  /**
   * `wait`: a command-line run, which waits up to {@link SchemaLockOptions.waitMs} and then stops.
   * `refuse`: refused at once, as a Schema Builder save is.
   */
  whenHeld: "wait" | "refuse";
  /** How long `wait` waits, in milliseconds. Default {@link SCHEMA_LOCK_WAIT_MS}. */
  waitMs?: number;
  /** How often a waiting run asks again, in milliseconds. */
  pollMs?: number;
  /** The lease, in seconds. Default {@link SCHEMA_LOCK_LEASE_SECONDS}. */
  leaseSeconds?: number;
  /**
   * Whether the lock tables may be created when they are missing.
   *
   * False for a path that must issue no DDL (`--no-auto-sync`, a registry-only write by a role
   * without DDL rights). Such a path takes the locks whose tables exist and creates none.
   */
  mayCreateTables?: boolean;
  /**
   * Release every lock on SIGINT or SIGTERM, then let the signal stop the process.
   *
   * For a command, whose interrupt ends the process: it must not leave a lock behind for the next
   * run to wait out. Not for work inside a server, where a signal may begin a graceful shutdown
   * that lets the work run on; there the lock lapses within one lease instead.
   */
  releaseOnInterrupt?: boolean;
  /** `wait` only: stop waiting, without running the work, once this resolves true. */
  isSettled?: () => Promise<boolean>;
  /**
   * How a refusal is worded. `command` names the holder for an operator; `editor` tells a Builder
   * user that a migration is running and to save again once it ends, and keeps the holder's host
   * and process out of an API response.
   */
  refusal?: "command" | "editor";
  /**
   * The bounds a busy SQLite database is waited for with while the lock is taken, where the
   * caller has its own: a command's `--lock-timeout` and `--lock-timeout-total` over the
   * environment. Absent, the environment's, or the defaults. PostgreSQL and MySQL wait for the
   * lock's row and read none of them.
   */
  busyBounds?: BusyTableBounds;
  logger?: {
    warn?: (message: string, meta?: Record<string, unknown>) => void;
    info?: (message: string, meta?: Record<string, unknown>) => void;
  };
}

/**
 * Whether the work ran. `settled` is a waiting run that stopped because `isSettled` said the work
 * it waited to do had been done; it ran nothing and holds nothing.
 */
export type SchemaLockOutcome<T> =
  | { ran: true; value: T }
  | { ran: false; reason: "settled" };

/** A lock held in this async context, so work inside it that asks again is not refused by itself. */
interface HeldHere {
  readonly adapter: DrizzleAdapter;
  readonly claim: string;
  /** The command holding the lock, which names a statement sent for no unit. */
  readonly command: string;
  readonly session: MigrationSession;
  released: boolean;
  /** Throws the lost-lock refusal unless the hold can still show it holds the lock. */
  readonly assertHeld: () => Promise<void>;
  /** When the hold stops being able to show it holds the lock without a new renewal. */
  readonly confirmedUntil: () => number;
}

/**
 * The locks this async context holds.
 *
 * A holder's work can reach a path that takes the lock itself: a plugin install boots the runtime,
 * whose boot syncs code-first field groups under the lock. Two separate locks never met there; one
 * lock would refuse its own holder. Work started inside a holder's context and asking for the same
 * database runs inside the holder's claim instead. Recognised by adapter, or by the database
 * itself naming a claim this context holds, so another adapter on the same database is recognised
 * and an adapter on another database is not. A context whose lock was released is not a holder,
 * however long work started inside it lives on.
 */
const heldHere = new AsyncLocalStorage<readonly HeldHere[]>();

/** The innermost lock this async context holds, or undefined outside every holder. */
function heldNow(): HeldHere | undefined {
  const store = heldHere.getStore() ?? [];
  for (let at = store.length - 1; at >= 0; at -= 1) {
    if (!store[at].released) return store[at];
  }
  return undefined;
}

/**
 * Refuse, before a statement, a commit or a write to the ledger or the registry, a run that can no
 * longer show it holds the schema lock (`SchemaLockHold.assertHeld`). Outside every holder of the
 * lock there is no hold to lose, and nothing is refused.
 */
export async function assertSchemaLockHeld(): Promise<void> {
  await heldNow()?.assertHeld();
}

/**
 * The last moment, by this process's clock, at which the lock this context holds can still be
 * shown held without another renewal landing (the last confirmation plus the loss deadline);
 * undefined outside every holder. Work that cannot let a renewal land while it waits (SQLite's
 * tries for a busy database, which the holder's write lock keeps from renewing) ends by then, so it
 * stops with its own report rather than as a lost lock.
 */
export function schemaLockConfirmedUntil(): number | undefined {
  return heldNow()?.confirmedUntil();
}

/** The comment a statement is marked with while `claim` holds the lock (`markedForSchemaLock`). */
function schemaLockMarker(claim: string): string {
  return `/* nextly-lock:${claim} */`;
}

/**
 * What follows the claim's comment on every statement `held` marks: the comment naming the unit it
 * was sent for, or, for a statement sent for none, the command holding the lock, so a run refused
 * by the statement can name it without reading its text (`lock-statement-unit`).
 */
function markerOf(held: HeldHere, unit: string | undefined): string {
  return `${schemaLockMarker(held.claim)} ${unitComment(unit ?? held.command)}`;
}

/**
 * `markedForSchemaLock` for a statement built as Drizzle SQL: the claim's comment goes first, so a
 * run taking the lock over finds it by the same prefix. Anything else is returned as it is.
 */
export function markedSqlForSchemaLock(statement: unknown): unknown {
  const held = heldNow();
  if (held === undefined || !is(statement, SQL)) return statement;
  return sql`${sql.raw(markerOf(held, undefined))}${statement}`;
}

/**
 * `statement` marked with the claim of the lock this context holds, so a run that takes over a
 * lapsed lock can find it still running in the database and stop it (`outlastEarlierStatements`).
 * Unmarked outside every holder.
 *
 * `unit` is the migration file or ledger key the statement belongs to; without one, the statement
 * is named by the command holding the lock.
 */
export function markedForSchemaLock(statement: string, unit?: string): string {
  const held = heldNow();
  return held === undefined ? statement : `${markerOf(held, unit)}${statement}`;
}

/** The `logContext.reason` every refusal of a run that lost the schema lock carries. */
export const SCHEMA_LOCK_LOST_REASON = "schema lock lost while held";

/**
 * The refusal of a run that lost the schema lock. `lastApplied`, where the caller knows it, is the
 * last file the run applied, which the operator checks the database against; `null` when it
 * applied none.
 */
export function lostLockError(
  command: string,
  lastApplied?: string | null,
  /** The file it was running when it lost the lock, whose statements may have applied. */
  stoppedIn?: string
): NextlyError {
  const finished =
    lastApplied === undefined
      ? ""
      : lastApplied === null
        ? " It applied no migration before it lost the lock."
        : ` The last migration it applied is ${lastApplied}.`;
  const applied =
    stoppedIn === undefined
      ? finished
      : ` It stopped while running ${stoppedIn}, some of whose statements may have applied.${finished}`;
  return NextlyError.serviceUnavailable({
    publicMessage:
      `${command} lost the schema lock: it could no longer show it held it, so it started no ` +
      `further statement and recorded nothing further.${applied} Check the database before ` +
      "running it again.",
    logContext: {
      reason: SCHEMA_LOCK_LOST_REASON,
      command,
      ...(lastApplied === undefined ? {} : { lastApplied }),
    },
  });
}

/**
 * Whether `error` is the refusal of a run that lost the schema lock (`lostLockError`), the one
 * error a caller that otherwise carries on past a failure must let through: the run may change
 * nothing further.
 */
export function isSchemaLockLost(error: unknown): error is NextlyError {
  return (
    NextlyError.is(error) &&
    error.logContext?.reason === SCHEMA_LOCK_LOST_REASON
  );
}

/** The claim this process would write: who it is, unique per acquisition. */
function newClaim(): string {
  return `${hostname()}:${process.pid}#${randomUUID()}`;
}

/** DDL for the schema lock table, built from its declaration. */
export function getSchemaLockDdl(dialect: SupportedDialect): string[] {
  const types = schemaLockColumnTypes(dialect);
  return [
    `CREATE TABLE IF NOT EXISTS ${SCHEMA_LOCK_TABLE} (id ${types.id} PRIMARY KEY, owner ${types.owner}, command ${types.command}, acquired_at ${types.acquired_at}, expires_at ${types.expires_at})`,
  ];
}

/** DDL for the earlier migrate lock's table, as the earlier version creates it. PostgreSQL only. */
export function getEarlierMigrateLockDdl(dialect: SupportedDialect): string[] {
  if (dialect !== "postgresql") return [];
  return [
    `CREATE TABLE IF NOT EXISTS ${EARLIER_MIGRATE_LOCK_TABLE} (
        id integer PRIMARY KEY,
        owner text NOT NULL,
        acquired_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL
      )`,
  ];
}

const id = (name: string) => sql.identifier(name);

/** The row as the database reports it, with liveness decided there, in one statement. */
function stateQuery(dialect: SupportedDialect, marginSeconds: number): SQL {
  return sql`SELECT ${id("owner")}, ${id("command")},
      CASE WHEN ${id("owner")} IS NOT NULL AND ${id("expires_at")} > ${nowExpression(dialect)}
           THEN 1 ELSE 0 END AS ${id("live")},
      CASE WHEN ${id("owner")} IS NOT NULL
            AND ${id("expires_at")} > ${futureExpression(dialect, marginSeconds)}
           THEN 1 ELSE 0 END AS ${id("usable")},
      ${remainingSecondsExpression(dialect, "expires_at")} AS ${id("lapses_in")},
      ${remainingSecondsExpression(dialect, "acquired_at")} AS ${id("started_in")}
      FROM ${id(SCHEMA_LOCK_TABLE)}
      WHERE ${id("id")} = ${ROW_ID}`;
}

interface RowState {
  readonly owner: string | null;
  readonly command: string | null;
  /** Would this claim exclude a contender right now. */
  readonly live: boolean;
  /** Will this claim outlast the window in which its holder will not ask again. */
  readonly usable: boolean;
  readonly lapsesInSeconds: number | null;
  readonly heldForSeconds: number | null;
}

type RawState = {
  owner: string | null;
  command: string | null;
  live: unknown;
  usable: unknown;
  lapses_in: unknown;
  started_in: unknown;
};

/** A number the driver may hand back as a string (PostgreSQL's `numeric`), or null. */
function seconds(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function toState(row: RawState | undefined): RowState | undefined {
  if (row === undefined) return undefined;
  const startedIn = seconds(row.started_in);
  return {
    owner: row.owner,
    command: row.command,
    live: Number(row.live) === 1,
    usable: Number(row.usable) === 1,
    lapsesInSeconds: seconds(row.lapses_in),
    heldForSeconds: startedIn === null ? null : -startedIn,
  };
}

async function readState(
  run: { queryStatement: TransactionContext["queryStatement"] },
  dialect: SupportedDialect,
  timings: LeaseTimings
): Promise<RowState | undefined> {
  const rows = await run.queryStatement<RawState>(
    stateQuery(dialect, timings.renewMarginSeconds)
  );
  return toState(rows[0]);
}

/** Free the row, but only while this claim holds it. */
function clearStatement(claim: string): SQL {
  return sql`UPDATE ${id(SCHEMA_LOCK_TABLE)}
      SET ${id("owner")} = NULL, ${id("command")} = NULL,
          ${id("acquired_at")} = NULL, ${id("expires_at")} = NULL
      WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${claim}`;
}

/**
 * Make sure the row exists, creating its table first when that is allowed.
 *
 * Returns false only when the table is missing and may not be created: a path that issues no DDL
 * on a database no run of this version has touched. Such a path still takes the earlier locks.
 *
 * The row is looked for and seeded inside one transaction. Losing the seed to another process is
 * expected — the primary key decides — and the row that then exists is the one to contend for; a
 * row that is still missing is refused by the claim that reads it next.
 */
async function ensureRow(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  mayCreateTables: boolean
): Promise<boolean> {
  if (mayCreateTables) {
    // Every run creates the table before contending for its row, so runs started together create
    // it together; see `createTableIfAbsent`.
    for (const statement of getSchemaLockDdl(dialect)) {
      await createTableIfAbsent(adapter, dialect, SCHEMA_LOCK_TABLE, statement);
    }
  }
  try {
    await adapter.transaction(async ctx => {
      // Taken first, as every transaction on this row takes it, so contenders seeding at once queue.
      await ctx.lockRow(SCHEMA_LOCK_TABLE, ROW_ID);
      const rows = await ctx.queryStatement(
        sql`SELECT ${id("id")} FROM ${id(SCHEMA_LOCK_TABLE)} WHERE ${id("id")} = ${ROW_ID}`
      );
      if (rows.length > 0) return;
      await ctx.runStatement(
        sql`INSERT INTO ${id(SCHEMA_LOCK_TABLE)} (${id("id")}) VALUES (${ROW_ID})`
      );
    });
  } catch (error) {
    if (!mayCreateTables && isMissingTable(error, dialect)) return false;
    // SQLite's busy answer is another connection holding the whole database: it is waited for
    // in tries (`waitingForBusyDatabase`), never taken for a seed the claim can settle.
    if (dialect === "sqlite" && endedWaiting(error, dialect, false)) {
      throw error;
    }
    // Any other failure, a lost seed race among them, leaves the claim below to decide: it reads
    // the row, and refuses when there is none.
  }
  return true;
}

/**
 * `step`, a part of taking the lock, waited for on a busy SQLite database as a schema change
 * waits for a busy table.
 *
 * On SQLite the lock's row is seeded and claimed inside a `BEGIN IMMEDIATE` transaction, and a
 * connection with a write transaction open holds the whole database, so the transaction cannot
 * begin and SQLite answers that it is busy. The step then runs in the busy-table tries, with
 * their bounds ({@link busyBoundsOf}) and their pauses: a holder that ends within the total lets
 * the step run, and one that does not ends the run with `NEXTLY_TABLE_BUSY`, naming the lock's
 * table and why SQLite names no holder. SQLite's own answer never reaches the caller as the
 * error; it is the stop's cause.
 *
 * A run that refuses a held lock at once (a Schema Builder save, a request) makes one try, with
 * the wait its connection is set to and none of the bounds: its caller is not kept waiting
 * through the pauses, nor through a try an operator set long for a command. A command that
 * waits for a held lock makes every try, and all its steps share the one total.
 *
 * A try that ended this way began no transaction, so nothing of the step is left and it runs
 * again whole. No lock is held yet, so there is none to show held between tries, and no lease to
 * end them by. PostgreSQL and MySQL wait for the row itself and run the step as it is.
 */
async function waitingForBusyDatabase<T>(
  options: SchemaLockOptions,
  dialect: SupportedDialect,
  waited: BusyWait,
  step: () => Promise<T>
): Promise<BusyOutcome<T>> {
  if (dialect !== "sqlite") return { kind: "ran", value: await step() };
  // A run that refuses a held lock at once asks once, waiting as its connection is set to and no
  // longer: the bounds are a command's, and a request must not wait an operator's long try.
  if (options.whenHeld === "refuse") {
    return oneTryForBusyDatabase(options, dialect, waited, step);
  }
  return inBusyDatabaseTries(options, dialect, waited, step, {
    holder: true,
  });
}

/**
 * When one run began waiting for a busy SQLite database: every step that waits for it counts from
 * here, so their waits share the one total and never add up.
 */
interface BusyWait {
  startedAt: number;
  /**
   * Set once the lock's row could not be read beside the writer (a journal mode that makes a
   * reader wait): reading it again would only wait again, so the run asks no more.
   */
  holderUnreadable?: boolean;
}

/**
 * What a step of taking the lock came to on SQLite: it ran, or the database was busy and the
 * lock's row names a live holder, another Nextly run at work, which is then a held lock like any
 * other and is waited for, or refused, as one.
 */
type BusyOutcome<T> =
  | { kind: "ran"; value: T }
  | { kind: "held"; holder: SchemaLockHolder };

/**
 * The run that holds the schema lock, read while the database is busy: the row is read without
 * a transaction, which SQLite allows beside another connection's open write in its default
 * journal mode. Null where no live holder is named, the row could not be read (and is then
 * not asked for again in this run, `BusyWait.holderUnreadable`), or the holder is this
 * context's own run: the database is then busy for a reason that is not a run to wait for.
 */
async function liveHolderOf(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  waited: BusyWait
): Promise<SchemaLockHolder | null> {
  if (waited.holderUnreadable === true) return null;
  let holder: SchemaLockHolder | null;
  try {
    holder = await readSchemaRowHolder(adapter, dialect);
  } catch {
    waited.holderUnreadable = true;
    return null;
  }
  // The lock this very context holds, through another adapter on the same database, is not a
  // run to wait for: the database is busy with this process's own write, which the busy stop's
  // cause lets its caller say (`ownWriteLockError`).
  const own = (heldHere.getStore() ?? []).some(
    held =>
      !held.released && holder?.kind === "schema" && held.claim === holder.owner
  );
  return own ? null : holder;
}

/**
 * `step` on SQLite for a run that refuses a held lock at once. The lock's row is read first:
 * where a Nextly run holds it, that is the answer at once, whether or not the database is busy
 * with that run's write, and nothing is waited for. Otherwise the step is asked once, waiting as
 * the connection itself is set to, and a busy answer ends it with `NEXTLY_TABLE_BUSY`, or with
 * the holder where one has appeared meanwhile.
 */
async function oneTryForBusyDatabase<T>(
  options: SchemaLockOptions,
  dialect: SupportedDialect,
  waited: BusyWait,
  step: () => Promise<T>
): Promise<BusyOutcome<T>> {
  const { adapter } = options;
  const holder = await liveHolderOf(adapter, dialect, waited);
  if (holder !== null) return { kind: "held", holder };
  const startedAt = Date.now();
  try {
    return { kind: "ran", value: await step() };
  } catch (error) {
    if (!endedWaiting(error, dialect, false)) throw error;
    const later = await liveHolderOf(adapter, dialect, waited);
    if (later !== null) return { kind: "held", holder: later };
    throw await busyAfterOneTry(options, dialect, error, startedAt);
  }
}

/** The busy stop of a step asked once, with SQLite's own answer as its cause. */
async function busyAfterOneTry(
  options: SchemaLockOptions,
  dialect: SupportedDialect,
  busy: unknown,
  startedAt: number
): Promise<NextlyError> {
  const stopped = tableBusyError({
    change: options.command,
    ended: {
      table: SCHEMA_LOCK_TABLE,
      holder: await readHolders(options.adapter, dialect, undefined),
    },
    tries: 1,
    elapsedMs: Date.now() - startedAt,
    appliedBefore: [],
    outcome: { kind: "nothing-changed" },
    cause: "table-busy",
    endedAtLease: false,
  });
  return withCause(stopped, busy);
}

/** `stopped` with SQLite's own answer as its cause, where there is one to keep. */
function withCause(stopped: NextlyError, busy: unknown): NextlyError {
  if (!(busy instanceof Error)) return stopped;
  return new NextlyError({
    code: stopped.code,
    publicMessage: stopped.publicMessage,
    logContext: stopped.logContext,
    cause: busy,
  });
}

/**
 * `step` in the busy-table tries on SQLite. With `holder`, a busy answer first asks whether a
 * Nextly run holds the lock (`liveHolderOf`), and ends the tries with that holder where one
 * does; without it, every busy answer is tried again. With `leaseDeadline`, for a step taken
 * while the lock is held, no try starts that would end past the moment the lock can still be
 * shown held: a busy database keeps it from being renewed.
 */
async function inBusyDatabaseTries<T>(
  options: SchemaLockOptions,
  dialect: SupportedDialect,
  waited: BusyWait,
  step: () => Promise<T>,
  how: { holder: boolean; leaseDeadline?: () => number | undefined }
): Promise<BusyOutcome<T>> {
  const { adapter } = options;
  const bounds = busyBoundsOf(options, waited);
  if (bounds.kind === "invalid") {
    // The bounds matter only to a database found busy: an idle one is not refused for them.
    try {
      return { kind: "ran", value: await step() };
    } catch (error) {
      throw endedWaiting(error, dialect, false) ? bounds.error : error;
    }
  }
  // SQLite's own answer to the last try, kept as the stop's cause: a caller that holds the
  // database's write lock itself, on another connection of this process, reads it there and
  // reports its own lock, never a table another party holds.
  let busy: unknown;
  try {
    return await withBusyTableTries<BusyOutcome<T>>(
      {
        bounds: bounds.value,
        // The run, as the operator knows it: the command that asked for the lock.
        change: options.command,
        appliedBefore: [],
        // One line at each try after the first: to the caller's logger, or, for a caller with
        // none, to standard error, so no run waits through its tries in silence.
        notify: line => {
          if (options.logger?.warn !== undefined) options.logger.warn(line);
          else process.stderr.write(`${line}\n`);
        },
        notice: tryNotice,
        assertHeld: () => Promise.resolve(),
        stopped: tableBusyError,
        ...(how.leaseDeadline === undefined
          ? {}
          : { leaseDeadline: how.leaseDeadline }),
      },
      (_tryNumber, tryMs) =>
        boundedSqliteTry(adapter, tryMs, async () => {
          try {
            return {
              kind: "done",
              value: { kind: "ran", value: await step() },
            };
          } catch (error) {
            if (!endedWaiting(error, dialect, false)) throw error;
            busy = error;
            const holder = how.holder
              ? await liveHolderOf(adapter, dialect, waited)
              : null;
            // Busy because a Nextly run is at work: a held lock, not a busy table.
            if (holder !== null) {
              return { kind: "done", value: { kind: "held", holder } };
            }
            return {
              kind: "ended",
              ended: {
                table: SCHEMA_LOCK_TABLE,
                holder: await readHolders(adapter, dialect, undefined),
              },
              // The transaction never began, so nothing was written or is left to undo.
              undone: true,
              committed: [],
            };
          }
        })
    );
  } catch (error) {
    if (!NextlyError.isCode(error, "NEXTLY_TABLE_BUSY")) throw error;
    throw withCause(error, busy);
  }
}

/**
 * A step of the lock after it is taken (the field-group claim, the check at the work's end, a
 * release), waited for on a busy SQLite database in the busy-table tries: a busy answer is the
 * database's, never a sign the lock was lost. The tries end where the lock can still be shown
 * held (`leaseDeadline`). A run that refuses at once asks once. PostgreSQL and MySQL run the
 * step as it is.
 */
async function whileBusy<T>(
  options: SchemaLockOptions,
  dialect: SupportedDialect,
  waited: BusyWait,
  leaseDeadline: () => number | undefined,
  step: () => Promise<T>
): Promise<T> {
  if (dialect !== "sqlite") return step();
  if (options.whenHeld === "refuse") {
    // Asked once, waiting as the connection is set to: a request reads none of a command's bounds.
    const startedAt = Date.now();
    try {
      return await step();
    } catch (error) {
      if (!endedWaiting(error, dialect, false)) throw error;
      throw await busyAfterOneTry(options, dialect, error, startedAt);
    }
  }
  const outcome = await inBusyDatabaseTries(options, dialect, waited, step, {
    holder: false,
    leaseDeadline,
  });
  // No holder is asked for here, so the step ran.
  if (outcome.kind !== "ran") {
    throw NextlyError.internal({
      logContext: {
        reason: "a lock step ended with a holder it never asked for",
      },
    });
  }
  return outcome.value;
}

/**
 * The bounds a run waits for a busy SQLite database with: its caller's (`busyBounds`), else the
 * environment's, else the defaults; or, where the environment's are out of range, the refusal
 * that says so.
 *
 * The total is counted from when the run began waiting (`waited`), so every step shares it, and
 * with the lock's own wait for a held lock, which counts from the same moment, the longest a run
 * waits is the larger of the two, not their sum. Never less than one try.
 */
function busyBoundsOf(
  options: SchemaLockOptions,
  waited: BusyWait
):
  | { kind: "valid"; value: BusyTableBounds }
  | { kind: "invalid"; error: unknown } {
  let bounds: BusyTableBounds;
  try {
    bounds = options.busyBounds ?? busyTableBounds({ env: process.env });
  } catch (error) {
    return { kind: "invalid", error };
  }
  return {
    kind: "valid",
    value: {
      tryMs: bounds.tryMs,
      totalMs: Math.max(
        bounds.tryMs,
        bounds.totalMs - (Date.now() - waited.startedAt)
      ),
    },
  };
}

/** Each adapter's bounded tries for the lock, in turn: see {@link boundedSqliteTry}. */
const boundedTries = new WeakMap<object, Promise<unknown>>();

/**
 * `attempt` with SQLite's busy timeout, which bounds its wait for the database, at `tryMs`.
 *
 * The timeout is the connection's, and a server's requests share one connection, so two runs
 * taking the lock at once would each read the other's bound as the connection's own and one
 * would leave it changed for good. So the tries of one adapter run in turn, and the timeout is
 * written only where it differs from the try's bound: with the default bounds it already is the
 * bound, and nothing is written at all.
 */
function boundedSqliteTry<T>(
  adapter: DrizzleAdapter,
  tryMs: number,
  attempt: () => Promise<T>
): Promise<T> {
  const bounded = async (): Promise<T> => {
    const [row] = await adapter.executeQuery<Record<string, unknown>>(
      "PRAGMA busy_timeout"
    );
    if (Number(Object.values(row ?? {})[0]) === Math.round(tryMs)) {
      return attempt();
    }
    const restore = await boundSqliteWait(adapter, tryMs);
    try {
      return await attempt();
    } finally {
      await restore();
    }
  };
  const turn = (boundedTries.get(adapter) ?? Promise.resolve()).then(
    bounded,
    bounded
  );
  boundedTries.set(
    adapter,
    turn.then(
      () => undefined,
      () => undefined
    )
  );
  return turn;
}

type RowAttempt =
  | {
      ok: true;
      /** The claim of a holder whose row lapsed rather than being released, if any. */
      earlier: string | undefined;
    }
  | { ok: false; state: RowState | undefined };

/**
 * The run whose lapsed row `claim` took over: a row still names the run that held it when that run
 * stalled or was killed, whose statements may still be running; one that released it cleared the
 * owner, and this run's own claim is no earlier holder.
 */
function earlierHolderOf(before: RowState, claim: string): string | undefined {
  return before.owner !== null && before.owner !== claim
    ? before.owner
    : undefined;
}

/** Claim the row, or report who holds it. */
function claimRow(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  claim: string,
  command: string,
  timings: LeaseTimings
): Promise<RowAttempt> {
  return adapter.transaction(async ctx => {
    // Serialises contenders: each waits here until the transaction before it ends, so the read
    // below cannot be overtaken between reading and writing. On SQLite the transaction itself is
    // `BEGIN IMMEDIATE`, which does the same across processes.
    await ctx.lockRow(SCHEMA_LOCK_TABLE, ROW_ID);
    const before = await readState(ctx, dialect, timings);
    if (before === undefined) return { ok: false, state: undefined };
    if (before.live) return { ok: false, state: before };

    const write = async (): Promise<RowState | undefined> => {
      await ctx.runStatement(
        sql`UPDATE ${id(SCHEMA_LOCK_TABLE)}
            SET ${id("owner")} = ${claim}, ${id("command")} = ${command},
                ${id("acquired_at")} = ${nowExpression(dialect)},
                ${id("expires_at")} = ${futureExpression(dialect, timings.ttlSeconds)}
            WHERE ${id("id")} = ${ROW_ID}`
      );
      // Read back rather than trusting an affected-row count, which the dialects report
      // differently.
      return readState(ctx, dialect, timings);
    };
    let after = await write();
    // SQLite's and MySQL's clocks count whole seconds here, so a second that turns between the
    // write and the read takes one off a claim just made, and a short lease then reads as near
    // its end. The row is still ours alone inside this transaction, so it is dated once more.
    if (after?.owner === claim && !after.usable) after = await write();
    if (after?.owner === claim && after.usable) {
      return { ok: true, earlier: earlierHolderOf(before, claim) };
    }
    // Ours but near its end twice over: not a claim to start work on.
    if (after?.owner === claim) await ctx.runStatement(clearStatement(claim));
    return { ok: false, state: after };
  });
}

/** Where a renewal's statements run: a transaction on the adapter, or a connection of its own. */
interface StatementRunner {
  run(statement: SQL): Promise<void>;
  query<T>(statement: SQL): Promise<T[]>;
}

/** What a renewal extends: this lock's row, and each earlier lock held beside it. */
interface RenewalTargets {
  readonly row: boolean;
  readonly earlierRow: boolean;
  /** The field-group claim, when the table it lives in has an expiry to extend. */
  readonly fieldGroupClaim: string | undefined;
}

/**
 * Extend every lease this run holds, and report whether any of them was taken from it.
 *
 * The answer is ownership, not timeliness: a renewal held up — behind a long migration
 * transaction on a pool of two, or behind SQLite's one connection — and then run still finds the
 * row naming this run unless another run took it. The earlier locks are extended in the same
 * sequence, so an earlier process keeps finding them held for as long as this run holds the lock.
 */
async function renewAll(
  runner: StatementRunner,
  dialect: SupportedDialect,
  claim: string,
  timings: LeaseTimings,
  targets: RenewalTargets
): Promise<{ disproved: boolean }> {
  const expiry = futureExpression(dialect, timings.ttlSeconds);
  if (targets.row) {
    await runner.run(
      sql`UPDATE ${id(SCHEMA_LOCK_TABLE)}
          SET ${id("expires_at")} = ${expiry}
          WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${claim}`
    );
  }
  if (targets.earlierRow) {
    await runner.run(
      sql`UPDATE ${id(EARLIER_MIGRATE_LOCK_TABLE)}
          SET ${id("expires_at")} = ${expiry}
          WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${claim}`
    );
  }
  if (targets.fieldGroupClaim !== undefined) {
    await runner.run(
      sql`UPDATE ${id(FIELD_GROUP_LOCK_TABLE)}
          SET ${id("expires_at")} = ${expiry}
          WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${targets.fieldGroupClaim}`
    );
  }
  return { disproved: !(await ownsAll(runner, claim, targets)) };
}

/** Whether this lock's row, and the earlier migrate lock's row it holds, still name this run. */
async function ownsAll(
  runner: Pick<StatementRunner, "query">,
  claim: string,
  targets: Pick<RenewalTargets, "row" | "earlierRow">
): Promise<boolean> {
  const ownerOf = async (table: string): Promise<string | null> => {
    const rows = await runner.query<{ owner: string | null }>(
      sql`SELECT ${id("owner")} FROM ${id(table)} WHERE ${id("id")} = ${ROW_ID}`
    );
    return rows[0]?.owner ?? null;
  };
  if (targets.row && (await ownerOf(SCHEMA_LOCK_TABLE)) !== claim) return false;
  if (
    targets.earlierRow &&
    (await ownerOf(EARLIER_MIGRATE_LOCK_TABLE)) !== claim
  ) {
    return false;
  }
  return true;
}

/** A runner over one adapter transaction. */
function transactionRunner(ctx: TransactionContext): StatementRunner {
  return {
    run: statement => ctx.runStatement(statement),
    query: <T>(statement: SQL) => ctx.queryStatement<T>(statement),
  };
}

/** A connection this run opened for its renewals alone, and how to close it. */
interface RenewalConnection {
  readonly runner: StatementRunner;
  /** The connection failed and was given up; renewals go back to the adapter's own pool. */
  readonly broken: () => boolean;
  close(): Promise<void>;
}

/** What `pg_stat_activity` names the renewal connection, so an operator can tell what it is. */
export const RENEWAL_APPLICATION_NAME = "nextly schema lock renewal";

/**
 * A connection of its own for renewals, on a pool that cannot spare one.
 *
 * With a pool of one, the work's own transaction holds the only connection for as long as it
 * runs, so a renewal through the pool waits behind it and the lease lapses under a migration that
 * is still running, letting another run in. On PostgreSQL one connection opened beside the pool
 * keeps the renewal independent of the work; a pool of two or more can spare one. MySQL needs none:
 * a pool of two or more gives the named lock a connection of its own, which renewals use, and with
 * a pool of one the named lock is held on the only connection for the whole run, so every other
 * run is refused by it even while the row's renewal waits. SQLite has one connection whatever is
 * asked of it, and while its work holds a write transaction no other process can take the lock.
 */
async function openRenewalConnection(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect
): Promise<RenewalConnection | undefined> {
  const client = adapter.getDrizzle<{ $client?: unknown }>().$client;
  return dialect === "postgresql" ? openPostgresRenewal(client) : undefined;
}

/** node-postgres's pool, as far as a second connection beside it needs. */
interface PgPoolLike {
  options?: { max?: number };
  Client?: new (options: unknown) => {
    connect(): Promise<void>;
    query(text: string, params: unknown[]): Promise<{ rows: unknown[] }>;
    end(): Promise<void>;
    on(event: "error", listener: (error: unknown) => void): unknown;
  };
}

async function openPostgresRenewal(
  client: unknown
): Promise<RenewalConnection | undefined> {
  const pool = client as PgPoolLike | undefined;
  if (pool?.Client === undefined || (pool.options?.max ?? 10) >= 2) {
    return undefined;
  }
  // The pool's own client class and options, so the connection is made exactly as the pool's are.
  const connection = new pool.Client({
    ...pool.options,
    application_name: RENEWAL_APPLICATION_NAME,
  });
  // A connection that drops between renewals is reported as an event rather than through a query.
  // Unheard, that event would end the process; heard, the connection is given up and renewals go
  // back through the adapter's pool, as on any pool that can spare a connection.
  let broken = false;
  connection.on("error", () => {
    broken = true;
  });
  await connection.connect();
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const compiler = new PgDialect();
  const query = async <T>(statement: SQL): Promise<T[]> => {
    const compiled = compiler.sqlToQuery(statement);
    return (await connection.query(compiled.sql, compiled.params)).rows as T[];
  };
  return {
    runner: {
      run: async statement => {
        await query(statement);
      },
      query,
    },
    broken: () => broken,
    close: () => connection.end(),
  };
}

/** A runner over a MySQL connection this run holds for itself. */
function connectionRunner(executor: Executor): StatementRunner {
  return {
    run: async statement => {
      await executor.execute(statement);
    },
    query: async <T>(statement: SQL) =>
      toRows(await executor.execute(statement)) as T[],
  };
}

/**
 * SQLite's one connection, used directly: better-sqlite3 answers synchronously, and a statement on
 * it runs inside whatever transaction that connection has open, where an adapter transaction
 * would wait for that one to end.
 */
function sqliteDirectRunner(db: unknown): StatementRunner {
  const direct = db as {
    run(query: SQL): unknown;
    all(query: SQL): unknown[];
  };
  return {
    run: statement => {
      direct.run(statement);
      return Promise.resolve();
    },
    query: <T>(statement: SQL) => Promise.resolve(direct.all(statement) as T[]),
  };
}

async function releaseRow(
  adapter: DrizzleAdapter,
  claim: string
): Promise<void> {
  await adapter.transaction(async ctx => {
    await ctx.lockRow(SCHEMA_LOCK_TABLE, ROW_ID);
    await ctx.runStatement(clearStatement(claim));
  });
}

// ---------------------------------------------------------------------------
// The earlier migrate lock
// ---------------------------------------------------------------------------

/** How the earlier migrate lock is held, so it can be given back. */
interface EarlierMigrateLock {
  /** PostgreSQL's row, renewed with this lock's own. */
  readonly row: boolean;
  /** Releases it: the row deleted, or MySQL's named lock given back. */
  readonly release: () => Promise<void>;
  /**
   * MySQL: the connection the named lock is held on, when it is one of its own. Renewals run on
   * it, so they never wait for a connection a migration's transaction holds.
   */
  readonly connection?: Executor;
}

type EarlierAttempt =
  | { ok: true; held: EarlierMigrateLock | undefined }
  | { ok: false; holder: SchemaLockHolder };

/**
 * Take the earlier migrate lock, as an earlier version's `nextly migrate` would find it.
 *
 * PostgreSQL: the `nextly_migrate_lock` row, taken by the same atomic upsert the earlier version
 * uses (it succeeds only when the row is absent or lapsed), owned by this claim and renewed with
 * this lock. MySQL: the per-database named lock, on a connection of its own for the whole run,
 * with the earlier server-wide name refused when another process holds it. SQLite: none, since no
 * earlier version took one there.
 */
async function takeEarlierMigrateLock(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  claim: string,
  timings: LeaseTimings,
  mayCreateTables: boolean
): Promise<EarlierAttempt> {
  if (dialect === "postgresql") {
    return takeEarlierMigrateRow(adapter, claim, timings, mayCreateTables);
  }
  if (dialect === "mysql") return takeEarlierMysqlLock(adapter);
  return { ok: true, held: undefined };
}

async function takeEarlierMigrateRow(
  adapter: DrizzleAdapter,
  claim: string,
  timings: LeaseTimings,
  mayCreateTables: boolean
): Promise<EarlierAttempt> {
  if (mayCreateTables) {
    // Created before any lock is held, so runs started together create it together.
    for (const statement of getEarlierMigrateLockDdl("postgresql")) {
      await createTableIfAbsent(
        adapter,
        "postgresql",
        EARLIER_MIGRATE_LOCK_TABLE,
        statement
      );
    }
  }
  const now = nowExpression("postgresql");
  const expires = futureExpression("postgresql", timings.ttlSeconds);
  let taken: unknown[];
  try {
    taken = await adapter.queryStatement(
      sql`INSERT INTO ${id(EARLIER_MIGRATE_LOCK_TABLE)}
            (${id("id")}, ${id("owner")}, ${id("acquired_at")}, ${id("expires_at")})
          VALUES (${ROW_ID}, ${claim}, ${now}, ${expires})
          ON CONFLICT (${id("id")}) DO UPDATE
            SET ${id("owner")} = EXCLUDED.${id("owner")},
                ${id("acquired_at")} = EXCLUDED.${id("acquired_at")},
                ${id("expires_at")} = EXCLUDED.${id("expires_at")}
            WHERE ${id(EARLIER_MIGRATE_LOCK_TABLE)}.${id("expires_at")} < ${now}
          RETURNING ${id("id")}`
    );
  } catch (error) {
    // No table and none may be made: no earlier `nextly migrate` has run here, and one that
    // starts now creates it and takes it, which is the residual a path without DDL rights has.
    if (!mayCreateTables && isMissingTable(error, "postgresql")) {
      return { ok: true, held: undefined };
    }
    throw error;
  }
  if (taken.length === 1) {
    return {
      ok: true,
      held: {
        row: true,
        release: async () => {
          await adapter.transaction(async ctx => {
            await ctx.runStatement(
              sql`DELETE FROM ${id(EARLIER_MIGRATE_LOCK_TABLE)}
                  WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${claim}`
            );
          });
        },
      },
    };
  }
  const rows = await adapter.queryStatement<{
    owner: string | null;
    lapses_in: unknown;
  }>(
    sql`SELECT ${id("owner")},
          ${remainingSecondsExpression("postgresql", "expires_at")} AS ${id("lapses_in")}
        FROM ${id(EARLIER_MIGRATE_LOCK_TABLE)} WHERE ${id("id")} = ${ROW_ID}`
  );
  return {
    ok: false,
    holder: {
      kind: "earlier-migrate-lock",
      owner: rows[0]?.owner ?? null,
      lapsesInSeconds: seconds(rows[0]?.lapses_in),
    },
  };
}

/** Normalise a driver result to rows (`[rows, fields]` from mysql2). */
function toRows(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) {
    return (Array.isArray(result[0]) ? result[0] : result) as Array<
      Record<string, unknown>
    >;
  }
  return (result as { rows?: Array<Record<string, unknown>> }).rows ?? [];
}

type Executor = { execute: (query: SQL) => Promise<unknown> };

/** A MySQL connection a named lock is held on, and how it is given back. */
interface PinnedMysql {
  db: Executor;
  /** Whether `db` is a connection of its own, rather than the shared handle. */
  own: boolean;
  release: () => void;
  destroy: () => void;
}

/** mysql2's default `connectionLimit`, used when a pool does not state one. */
const MYSQL_DEFAULT_CONNECTION_LIMIT = 10;

/**
 * The connection a MySQL named lock is held on. `GET_LOCK` belongs to the connection that runs it
 * and the pool hands out any idle one, so the lock and its release share a connection of their
 * own. A pool of one is used as it is: holding its only connection would wedge the work, and with
 * one connection the lock and its release share it anyway.
 */
async function pinMysqlConnection(db: unknown): Promise<PinnedMysql> {
  const client = (db as { $client?: Partial<CallbackPool> }).$client;
  const limit =
    client?.config?.connectionLimit ?? MYSQL_DEFAULT_CONNECTION_LIMIT;
  if (
    typeof client?.getConnection !== "function" ||
    typeof client.promise !== "function" ||
    limit < 2
  ) {
    return {
      db: db as Executor,
      own: false,
      release: () => {},
      destroy: () => {},
    };
  }
  // Loaded here rather than at the top: the MySQL driver is a dependency of the MySQL adapter
  // only, so a PostgreSQL or SQLite install must not need it.
  const { drizzle } = await import("drizzle-orm/mysql2");
  const connection = await client.promise().getConnection();
  const callback = (connection as unknown as { connection: CallbackConnection })
    .connection;
  return {
    db: drizzle({ client: callback }) as unknown as Executor,
    own: true,
    release: () => connection.release(),
    destroy: () => connection.destroy(),
  };
}

async function takeEarlierMysqlLock(
  adapter: DrizzleAdapter
): Promise<EarlierAttempt> {
  const pinned = await pinMysqlConnection(adapter.getDrizzle());
  const giveBack = async (): Promise<void> => {
    try {
      await pinned.db.execute(
        sql`SELECT RELEASE_LOCK(${MYSQL_MIGRATE_LOCK_NAME})`
      );
      pinned.release();
    } catch {
      // A connection that cannot give the lock back is closed instead, which is what frees it.
      pinned.destroy();
    }
  };
  try {
    const [taken] = toRows(
      await pinned.db.execute(
        sql`SELECT GET_LOCK(${MYSQL_MIGRATE_LOCK_NAME}, 0) AS ${id("locked")}, IS_USED_LOCK(${MYSQL_MIGRATE_LOCK_NAME}) AS ${id("holder")}`
      )
    );
    if (!(Number(taken?.locked) === 1)) {
      pinned.release();
      return {
        ok: false,
        holder: {
          kind: "earlier-mysql-lock",
          name: "nextly:migrate:<this database>",
          connectionId: connectionIdOf(taken?.holder),
        },
      };
    }
    const [legacy] = toRows(
      await pinned.db.execute(
        sql`SELECT IS_USED_LOCK(${MYSQL_LEGACY_LOCK_NAME}) AS ${id("holder")}`
      )
    );
    if (legacy?.holder !== null && legacy?.holder !== undefined) {
      await giveBack();
      return {
        ok: false,
        holder: {
          kind: "earlier-mysql-lock",
          name: MYSQL_LEGACY_LOCK_NAME,
          connectionId: connectionIdOf(legacy.holder),
        },
      };
    }
    return {
      ok: true,
      held: {
        row: false,
        release: giveBack,
        ...(pinned.own ? { connection: pinned.db } : {}),
      },
    };
  } catch (error) {
    pinned.destroy();
    throw error;
  }
}

/** MySQL's connection id, a number on every driver setting this runs under. */
function connectionIdOf(value: unknown): string | null {
  if (typeof value === "number" || typeof value === "bigint")
    return String(value);
  return typeof value === "string" ? value : null;
}

// ---------------------------------------------------------------------------
// Holding the lock
// ---------------------------------------------------------------------------

/** One attempt at every lock: taken, already this context's own, or held by someone. */
type Attempt =
  | { kind: "acquired" }
  | { kind: "reentrant"; held: HeldHere }
  | { kind: "held"; holder: SchemaLockHolder };

/**
 * What one run holds, at every moment, and how each piece is given back.
 *
 * Kept as state rather than locals so every ending — success, refusal, error and an interrupt,
 * which arrives on its own schedule — releases exactly what is held at that moment, no more and
 * no less.
 */
class SchemaLockHold {
  readonly claim = newClaim();
  readonly timings: LeaseTimings;
  readonly dialect: SupportedDialect;
  /** False only for a path that may create no table, on a database whose lock table is missing. */
  rowReady = false;
  rowHeld = false;
  earlier: EarlierMigrateLock | undefined;
  fieldGroupClaim: string | undefined;
  /** The acquisition in flight, which an interrupt waits for before releasing. */
  pending: Promise<unknown> = Promise.resolve();
  interrupted = false;
  /** Another run took a lock this run held. */
  lost = false;
  /** The claim of the holder whose lapsed row this run took, whose statements it must outlast. */
  earlierClaim: string | undefined;
  /**
   * Whether this run has outlasted `earlierClaim`'s statements (`outlastEarlierStatements`).
   * Until it has, a release gives the row back to that claim rather than freeing it, so the next
   * run finds the claim and waits for its statements in turn.
   */
  earlierOutlasted = false;
  /**
   * When the lease was last confirmed, by this process's clock, dated from before the attempt
   * that confirmed it: the acquisition, then each renewal that found the lock still this run's.
   * Zero until the lock is taken.
   */
  private confirmedAt = 0;

  /** The last confirmation plus the loss deadline: see `schemaLockConfirmedUntil`. */
  confirmedUntil(): number {
    return this.confirmedAt + this.timings.lossAfterMs;
  }
  /** Whether the field-group claim's table has an expiry for the renewal to extend. */
  fieldGroupRenewable = false;
  /** When this run began taking the lock: its waits for a busy SQLite database count from here. */
  readonly busyWait: BusyWait = { startedAt: Date.now() };
  /** Whether the work has ended: the lock's steps after it share a wait of their own. */
  workEnded = false;
  /** Whether the work ended by failing: its own error is then the run's, and nothing delays it. */
  workFailed = false;
  /** The holder the row's seeding already found on a busy SQLite database, for the first wait. */
  heldAtStart: SchemaLockHolder | undefined;
  private endWait: BusyWait | undefined;

  /** The wait a step that meets a busy SQLite database counts against, now. */
  busyBudget(): BusyWait {
    if (!this.workEnded) return this.busyWait;
    this.endWait ??= { startedAt: Date.now() };
    return this.endWait;
  }
  private renewal: ReturnType<typeof setInterval> | undefined;
  private outstandingRenewal: Promise<unknown> = Promise.resolve();
  /** A connection opened for renewals alone, on a pool that cannot spare one. */
  private renewalConnection: RenewalConnection | undefined;

  constructor(
    readonly options: SchemaLockOptions,
    readonly leaseSeconds: number
  ) {
    this.timings = deriveLeaseTimings(leaseSeconds, RENEW_DIVISOR);
    this.dialect = options.adapter.getCapabilities().dialect;
  }

  get adapter(): DrizzleAdapter {
    return this.options.adapter;
  }

  get mayCreateTables(): boolean {
    return this.options.mayCreateTables ?? true;
  }

  /** Every lock at once, all or nothing. */
  async acquireOnce(): Promise<Attempt> {
    const asked = Date.now();
    // The earlier migrate lock first. On MySQL it is the named lock, held on a connection for the
    // whole run, so a contender refused by it leaves this lock's row alone: taking the row first
    // would let a contender overwrite a row whose renewal was waiting behind a long transaction
    // on a pool of one, and the holder would then find its row gone at the end.
    const taken = await takeEarlierMigrateLock(
      this.adapter,
      this.dialect,
      this.claim,
      this.timings,
      this.mayCreateTables
    );
    if (!taken.ok) return this.heldByEarlierLock(taken.holder);
    this.earlier = taken.held;
    if (this.rowReady) {
      const claimed = await waitingForBusyDatabase(
        this.options,
        this.dialect,
        this.busyWait,
        () =>
          claimRow(
            this.adapter,
            this.dialect,
            this.claim,
            this.options.command,
            this.timings
          )
      );
      // SQLite, busy because a Nextly run holds the lock and is writing: held, as by its row.
      if (claimed.kind === "held") {
        await this.releaseAll();
        return { kind: "held", holder: claimed.holder };
      }
      const row = claimed.value;
      if (!row.ok) {
        await this.releaseAll();
        return this.heldByRow(row.state);
      }
      this.rowHeld = true;
      this.earlierClaim = row.earlier;
      this.earlierOutlasted = false;
    }
    this.confirmedAt = asked;
    // The earlier field-group lock is taken by the session the work runs in; asked first so a
    // held one is waited for like any other, rather than refused by the session outright.
    const fieldGroup = await observeMigrationLock(this.adapter, this.dialect);
    if (fieldGroup.kind === "held") {
      await this.releaseAll();
      return {
        kind: "held",
        holder: { kind: "earlier-field-group-lock", owner: fieldGroup.owner },
      };
    }
    return { kind: "acquired" };
  }

  /**
   * The earlier migrate lock was held: by a run of this version, which holds it beside this lock's
   * row — reported as that run, with its command and start — by this very context, whose own run
   * holds it on another adapter, or by a process of an earlier version. The row says which.
   */
  private async heldByEarlierLock(holder: SchemaLockHolder): Promise<Attempt> {
    if (!this.rowReady) return { kind: "held", holder };
    const state = await this.adapter.transaction(ctx =>
      readState(ctx, this.dialect, this.timings)
    );
    if (state?.live !== true) return { kind: "held", holder };
    return this.heldByRow(state);
  }

  /** The row was not ours to take: someone holds it, or this very context does. */
  private heldByRow(state: RowState | undefined): Attempt {
    if (state === undefined) {
      // Running on would be running unprotected: nothing here could exclude anyone.
      throw NextlyError.serviceUnavailable({
        logMessage:
          "the schema lock row could not be established; refusing to run unprotected",
        logContext: {
          reason: "schema lock row missing",
          table: SCHEMA_LOCK_TABLE,
        },
      });
    }
    const mine = (heldHere.getStore() ?? []).find(
      held => !held.released && state.live && held.claim === state.owner
    );
    if (mine !== undefined) return { kind: "reentrant", held: mine };
    return { kind: "held", holder: holderOf(state) };
  }

  /**
   * Renew for as long as the work runs, so a run lasting many leases keeps the lock. Only one
   * attempt is ever in flight, and a confirmation is dated from before its attempt, so the time
   * left is only ever understated.
   */
  /** Open a connection of renewals' own where the pool cannot spare one; see `openRenewalConnection`. */
  async prepareRenewal(): Promise<void> {
    if (
      this.renewalConnection !== undefined ||
      this.earlier?.connection !== undefined
    ) {
      return;
    }
    this.renewalConnection = await openRenewalConnection(
      this.adapter,
      this.dialect
    );
  }

  /** The runner a renewal uses when it does not open an adapter transaction. */
  private ownRunner(): StatementRunner | undefined {
    const connection = this.earlier?.connection;
    if (connection !== undefined) return connectionRunner(connection);
    const renewal = this.renewalConnection;
    return renewal !== undefined && !renewal.broken()
      ? renewal.runner
      : undefined;
  }

  /** Close the renewal connection, once nothing will renew again. */
  async closeRenewal(): Promise<void> {
    const connection = this.renewalConnection;
    this.renewalConnection = undefined;
    await connection?.close().catch(() => undefined);
  }

  startRenewal(): void {
    let renewing = false;
    this.renewal = setInterval(() => {
      // Only one attempt in flight: a renewal held up behind a long transaction must not have a
      // second queued beneath it.
      if (renewing) return;
      renewing = true;
      const asked = Date.now();
      this.outstandingRenewal = this.renewOnce().then(
        ({ disproved }) => {
          renewing = false;
          if (disproved) this.lost = true;
          else this.confirmedAt = Math.max(this.confirmedAt, asked);
        },
        () => {
          // A failed attempt proves nothing either way; the next one asks again, and the end of
          // the run asks once more whether the lock is still this run's.
          renewing = false;
        }
      );
    }, this.timings.renewIntervalMs);
    this.renewal.unref?.();
  }

  /** What a renewal extends right now. */
  private targets(): RenewalTargets {
    return {
      row: this.rowHeld,
      earlierRow: this.earlier?.row === true,
      fieldGroupClaim: this.fieldGroupRenewable
        ? this.fieldGroupClaim
        : undefined,
    };
  }

  /**
   * One renewal, on MySQL's held connection where there is one, so it never waits for a
   * connection the work's own transaction holds; otherwise in an adapter transaction.
   */
  private renewOnce(): Promise<{ disproved: boolean }> {
    const targets = this.targets();
    const own = this.ownRunner();
    if (own !== undefined) {
      return renewAll(own, this.dialect, this.claim, this.timings, targets);
    }
    return this.adapter.transaction(ctx =>
      renewAll(
        transactionRunner(ctx),
        this.dialect,
        this.claim,
        this.timings,
        targets
      )
    );
  }

  /**
   * Refuse to go on unless this run can still show it holds the lock: no other run has taken it,
   * and a confirmation of its lease is younger than the loss deadline, which leaves two renewal
   * intervals of lease in hand (`lossAfterMs`). A run that stalled past that, or whose renewals
   * all failed, cannot show it, and a run that lost the lock starts no further statement and
   * records nothing further.
   */
  async assertHeld(): Promise<void> {
    if (!this.lost && this.confirmedAt > 0) {
      if (Date.now() - this.confirmedAt < this.timings.lossAfterMs) return;
      // No renewal has landed in time, which a long statement does to them on SQLite (its one
      // connection, and a synchronous driver that holds the timers) without any other run near
      // the lock: asked of the database now, the lease is extended and confirmed where the row
      // still names this run.
      if (await this.reconfirm().catch(() => false)) return;
    }
    this.lost = true;
    throw lostLockError(this.options.command);
  }

  /**
   * Extend the lease now and confirm it still names this run, on a connection that cannot wait
   * behind the run's own work: SQLite's one connection directly (inside the run's transaction where
   * one is open, which no other process can take the row through), and the renewal's own runner
   * elsewhere. Undecided (false) where it cannot ask.
   */
  private async reconfirm(): Promise<boolean> {
    const asked = Date.now();
    const runner =
      this.dialect === "sqlite"
        ? sqliteDirectRunner(this.adapter.getDrizzle())
        : this.ownRunner();
    const { disproved } =
      runner === undefined
        ? await this.renewOnce()
        : await renewAll(
            runner,
            this.dialect,
            this.claim,
            this.timings,
            this.targets()
          );
    if (disproved) {
      this.lost = true;
      return false;
    }
    const before = this.confirmedAt;
    this.confirmedAt = Math.max(this.confirmedAt, asked);
    // On SQLite the extension was written on the one connection, inside the transaction this flow
    // has open there, where it has one: a rollback of that transaction takes the extension back,
    // so it takes this confirmation back too, and the next check asks the database again. Only
    // ever back to an earlier confirmation, so the check is stricter for it, never looser.
    if (this.dialect === "sqlite" && this.adapter.transactionOpenInFlow()) {
      await this.adapter.afterRollback(() => {
        this.confirmedAt = Math.min(this.confirmedAt, before);
      });
    }
    return true;
  }

  /**
   * Whether this run still holds its lock now that its work has ended. The question that decides
   * whether it was excluded throughout: a row that still names this run was taken by no other.
   */
  async stillOwned(): Promise<boolean> {
    const targets = this.targets();
    const own = this.ownRunner();
    if (own !== undefined) return ownsAll(own, this.claim, targets);
    // Read as every other read of the lock rows is, inside a transaction.
    return this.adapter.transaction(ctx =>
      ownsAll(transactionRunner(ctx), this.claim, targets)
    );
  }

  /** Stop renewing, and let an attempt already in flight land before anything is released. */
  async stopRenewal(): Promise<void> {
    if (this.renewal !== undefined) clearInterval(this.renewal);
    await Promise.race([
      Promise.allSettled([this.outstandingRenewal]),
      new Promise(resolve => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref?.()),
    ]);
  }

  /**
   * One release, waiting for a busy SQLite database: a release given up on leaves the claim
   * standing for its whole lease, and the next run refused for it. Not once the work has failed:
   * its error is the run's, and nothing waits before it.
   */
  private releasing(release: () => Promise<void>): Promise<void> {
    if (this.workFailed) return release();
    // Nothing is renewed any more: the release is tried for as long as the wait allows.
    return whileBusy(
      this.options,
      this.dialect,
      this.busyBudget(),
      () => undefined,
      release
    );
  }

  /** Give back whatever is held, the field-group claim first and this lock's row last. */
  async releaseAll(): Promise<void> {
    const releases: Array<() => Promise<void>> = [];
    const fieldGroupClaim = this.fieldGroupClaim;
    if (fieldGroupClaim !== undefined) {
      releases.push(() => releaseMigrationClaim(this.adapter, fieldGroupClaim));
    }
    const earlier = this.earlier;
    if (earlier !== undefined) releases.push(() => earlier.release());
    const earlierClaim = this.earlierClaim;
    if (this.rowHeld) {
      // Every way out before the earlier holder's statements are outlasted (the field-group lock
      // found held, an interrupt, a listing that fails) leaves the row naming that holder, lapsed,
      // as a refusal at the wait's deadline does: a freed row would let the next run start beside
      // a statement of it still running.
      releases.push(
        earlierClaim !== undefined && !this.earlierOutlasted
          ? () => handBackToEarlier(this, earlierClaim)
          : () => releaseRow(this.adapter, this.claim)
      );
    }
    this.fieldGroupClaim = undefined;
    this.earlier = undefined;
    this.rowHeld = false;

    let failed = false;
    for (const release of releases) {
      await this.releasing(release).catch(() => {
        failed = true;
      });
    }
    if (failed) {
      this.options.logger?.warn?.(
        `[Nextly] The schema lock could not be released; it lapses on its own within ${this.leaseSeconds} s.`
      );
    }
  }

  /**
   * Release every lock on SIGINT or SIGTERM, then let the signal stop the process. Returns how to
   * take this hold off the interrupt again.
   *
   * Every such hold in the process is served by one pair of listeners (`releasingOnInterrupt`),
   * which stops the process only once each hold's release has settled.
   */
  installSignals(): () => void {
    if (this.options.releaseOnInterrupt !== true) return () => {};
    if (releasingOnInterrupt.size === 0) {
      process.on("SIGINT", onProcessInterrupt);
      process.on("SIGTERM", onProcessTerminate);
    }
    releasingOnInterrupt.add(this);
    return () => {
      // A hold the interrupt already took has nothing to take off: the listeners present now
      // belong to holds that started after it.
      if (!releasingOnInterrupt.delete(this)) return;
      if (releasingOnInterrupt.size === 0) detachInterruptListeners();
    };
  }
}

/**
 * The holds in this process that release their locks on an interrupt.
 *
 * One pair of listeners serves them all, and stops the process once every one has released or
 * the wait for them has run out. A pair per hold would stop it as soon as the quickest finished,
 * and a hold re-entered inside another's claim holds nothing and finishes at once: the process
 * would end while the hold that owns the claim was still giving it back, and the claim would
 * stand until its lease lapsed. Listeners are attached exactly while this set is not empty.
 */
const releasingOnInterrupt = new Set<SchemaLockHold>();

function onProcessInterrupt(): void {
  releaseThenStop("SIGINT");
}

function onProcessTerminate(): void {
  releaseThenStop("SIGTERM");
}

function detachInterruptListeners(): void {
  process.off("SIGINT", onProcessInterrupt);
  process.off("SIGTERM", onProcessTerminate);
}

/**
 * Release every hold the interrupt finds, each once its acquisition in flight has landed, and
 * re-send `signal` once all of them have settled. A second interrupt meanwhile finds no listener
 * and stops the process at once, as an operator pressing it twice expects.
 */
function releaseThenStop(signal: RaisedSignal): void {
  const holds = [...releasingOnInterrupt];
  releasingOnInterrupt.clear();
  detachInterruptListeners();
  for (const hold of holds) hold.interrupted = true;
  void Promise.race([
    Promise.allSettled(
      holds.map(hold =>
        Promise.allSettled([hold.pending]).then(() => hold.releaseAll())
      )
    ),
    new Promise(resolve => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref?.()),
  ])
    .catch(() => undefined)
    .finally(() => {
      raiseSignal(signal);
    });
}

/**
 * The wait one run makes for a held lock, across however many attempts it takes: one deadline,
 * one notice, and the refusal once the deadline has passed.
 */
class LockWait {
  private readonly waitMs: number;
  private readonly started = Date.now();
  private readonly deadline: number;
  private announced = false;

  constructor(private readonly options: SchemaLockOptions) {
    this.waitMs =
      options.whenHeld === "wait" ? (options.waitMs ?? SCHEMA_LOCK_WAIT_MS) : 0;
    this.deadline = this.started + this.waitMs;
  }

  /** When an earlier holder's statements must have ended by: the wait's end, or a short floor. */
  earlierStatementsDeadline(): number {
    return Math.max(this.deadline, Date.now() + EARLIER_STATEMENT_MIN_WAIT_MS);
  }

  /** The refusal for `holder` once the wait is over, naming how long this run waited. */
  refusal(holder: SchemaLockHolder): NextlyError {
    return refusalFor(this.options, holder, Date.now() - this.started);
  }

  /**
   * After an attempt found `holder` in the way: refuse once the wait is over, stop when
   * `isSettled` says the work is done, and otherwise pause before the next attempt.
   */
  async after(holder: SchemaLockHolder): Promise<"retry" | "settled"> {
    const { options } = this;
    if (Date.now() >= this.deadline) {
      throw refusalFor(options, holder, this.waitMs);
    }
    if (!this.announced) {
      this.announced = true;
      options.logger?.info?.(
        `[Nextly] Waiting up to ${Math.round(this.waitMs / 1000)} s for the schema lock: ${describeHolder(holder)}`
      );
    }
    if (options.isSettled && (await options.isSettled())) return "settled";
    await new Promise(resolve =>
      setTimeout(
        resolve,
        Math.max(
          0,
          Math.min(options.pollMs ?? POLL_MS, this.deadline - Date.now())
        )
      )
    );
    return "retry";
  }
}

/**
 * Take every lock, waiting as the run's `LockWait` says. Returns the context's own hold when this
 * is work inside a holder, or `settled` when `isSettled` ended the wait.
 */
async function acquire(
  hold: SchemaLockHold,
  wait: LockWait
): Promise<
  | { kind: "acquired" }
  | { kind: "reentrant"; held: HeldHere }
  | { kind: "settled" }
> {
  for (;;) {
    if (hold.interrupted) throw interruptedBeforeStart(hold.options.command);
    const known = hold.heldAtStart;
    hold.heldAtStart = undefined;
    if (known !== undefined) {
      if ((await wait.after(known)) === "settled") return { kind: "settled" };
      continue;
    }
    const attempt = hold.acquireOnce();
    hold.pending = attempt;
    const outcome = await attempt;
    if (outcome.kind !== "held") return outcome;
    if ((await wait.after(outcome.holder)) === "settled") {
      return { kind: "settled" };
    }
  }
}

/** The field-group session's refusal of a claim another process holds, as that holder. */
function heldFieldGroupOwner(error: unknown): string | undefined {
  if (!NextlyError.is(error)) return undefined;
  const context = error.logContext;
  if (context?.reason !== "migration lock is held elsewhere") return undefined;
  return typeof context.heldBy === "string"
    ? context.heldBy
    : "another process";
}

/**
 * Run `work` in the field-group session the lock holds beside its own row, inside this context's
 * record of what it holds.
 *
 * Returns `field-group-held` when the session could not take the field-group lock because another
 * process holds it — on a table that predates its expiry column the observation before it cannot
 * see that — so the run waits for it, or refuses, as for any held lock, rather than failing with
 * the session's own error. Once the work has started, the session's errors are the work's.
 */
async function runHeld<T>(
  hold: SchemaLockHold,
  work: (session: SchemaLockSession) => Promise<T>
): Promise<
  { kind: "ran"; value: T } | { kind: "field-group-held"; owner: string }
> {
  // The session decides its claim before the work starts; until then an interrupt waits for it,
  // so the claim it lands is one the release can see.
  let decided: () => void = () => {};
  hold.pending = new Promise<void>(resolve => {
    decided = resolve;
  });
  // The work itself, which can outlive the session: a session that cannot confirm its own lease
  // rejects at once while the work runs on, and nothing may be released while it does.
  let running: Promise<unknown> | undefined;
  // The work's own result, kept so an interrupted run that finished reports it: the interrupt
  // freed the field-group lock under the session, which the session would otherwise report as a
  // lock it did not hold to the end.
  let finished: { value: T } | undefined;
  try {
    const value = await withMigrationSession(
      {
        adapter: hold.adapter,
        dialect: hold.dialect,
        label: hold.options.command,
        requireExistingLock: !hold.mayCreateTables,
        // The interrupt is handled by the hold, for every lock at once.
        releaseOnInterrupt: false,
        leaseSeconds: hold.leaseSeconds,
        // Renewed with this lock's own row, on this lock's connection; see `renewAll`.
        renewal: "caller",
        // Where the session says it fell back to an owner-only claim on a table that predates
        // its expiry column, which an operator should hear about.
        logger: sessionLogger(hold.options.logger),
        // The session's own claim and release wait for a busy SQLite database as the lock's do.
        // Not once the work has failed: its error is the run's, and a release that waited and
        // then stopped for a busy database would be thrown in its place.
        whileBusy: step =>
          hold.workFailed
            ? step()
            : whileBusy(
                hold.options,
                hold.dialect,
                hold.busyBudget(),
                () => hold.confirmedUntil(),
                step
              ),
      },
      async session => {
        if (session.lock.kind === "held") {
          hold.fieldGroupClaim = session.lock.owner;
          // A table that predates the expiry column has nothing to extend: its claim is
          // owner-only, and holds until it is released.
          hold.fieldGroupRenewable = await lockTableUnderstandsExpiry(
            hold.adapter,
            hold.dialect
          );
        }
        decided();
        if (hold.interrupted) {
          throw interruptedBeforeStart(hold.options.command);
        }
        const held: HeldHere = {
          adapter: hold.adapter,
          claim: hold.claim,
          command: hold.options.command,
          session,
          released: false,
          assertHeld: () => hold.assertHeld(),
          confirmedUntil: () => hold.confirmedUntil(),
        };
        const result = heldHere
          .run([...(heldHere.getStore() ?? []), held], () => work(session))
          .then(value => {
            finished = { value };
            return value;
          })
          .catch((error: unknown) => {
            hold.workFailed = true;
            throw error;
          })
          .finally(() => {
            held.released = true;
            hold.workEnded = true;
          });
        running = result;
        return await result;
      }
    );
    return { kind: "ran", value };
  } catch (error) {
    if (running === undefined) {
      const owner = heldFieldGroupOwner(error);
      if (owner !== undefined) return { kind: "field-group-held", owner };
      throw error;
    }
    // Released only once the work has stopped, whatever the session reported first.
    await Promise.allSettled([running]);
    if (hold.interrupted && finished !== undefined) {
      return { kind: "ran", value: finished.value };
    }
    // The work ran to its end, and the session's own release then waited for a busy SQLite
    // database past its bounds: the same ending as a lock that could not be confirmed.
    if (finished !== undefined) {
      const unconfirmed = finishedUnconfirmed(hold, error);
      if (unconfirmed !== undefined) throw unconfirmed;
    }
    throw error;
  } finally {
    decided();
  }
}

/** The lease a caller asked for, refused when it could not bound anything. */
function leaseOf(options: SchemaLockOptions): number {
  const leaseSeconds = options.leaseSeconds ?? SCHEMA_LOCK_LEASE_SECONDS;
  if (!(Number.isFinite(leaseSeconds) && leaseSeconds >= 1)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "db.migrateLockTtlSeconds",
          code: "INVALID",
          message: "The schema lock's lease must be at least one second.",
        },
      ],
    });
  }
  return leaseSeconds;
}

/**
 * Run `work` holding the schema lock, and every earlier lock beside it, for the whole of it.
 *
 * Throws `NEXTLY_MIGRATE_LOCK_BUSY` when a command-line run still finds the lock held after its
 * wait, and a 503 when a Builder save finds it held, in both cases before anything is written.
 */
export async function withSchemaLock<T>(
  options: SchemaLockOptions,
  work: (session: SchemaLockSession) => Promise<T>
): Promise<SchemaLockOutcome<T>> {
  const leaseSeconds = leaseOf(options);
  if (options.command.length === 0) {
    throw NextlyError.internal({
      logContext: { reason: "schema lock command must be a non-empty string" },
    });
  }

  // Work inside a holder's own context runs in its claim; see `heldHere`.
  const outer = (heldHere.getStore() ?? []).find(
    held => held.adapter === options.adapter && !held.released
  );
  if (outer !== undefined)
    return { ran: true, value: await work(outer.session) };

  const hold = new SchemaLockHold(options, leaseSeconds);
  const wait = new LockWait(options);
  const removeSignals = hold.installSignals();
  try {
    const ready = await waitingForBusyDatabase(
      options,
      hold.dialect,
      hold.busyWait,
      () => ensureRow(hold.adapter, hold.dialect, hold.mayCreateTables)
    );
    // A live holder was read from the row, so the row is there to contend for; and the holder
    // is the wait's first answer, with no second attempt spent finding it again.
    hold.rowReady = ready.kind === "held" ? true : ready.value;
    if (ready.kind === "held") hold.heldAtStart = ready.holder;
    const outcome = await runWhenHeld(hold, wait, work);
    if (!outcome.ran) return outcome;
    await assertHeldToTheEnd(hold);
    return outcome;
  } finally {
    await hold.stopRenewal();
    await hold.closeRenewal();
    // An interrupt releases on its own path, and then stops the process.
    if (!hold.interrupted) {
      removeSignals();
      await hold.releaseAll();
    }
  }
}

/**
 * A statement of an earlier holder still running, as the database lists it: its session, and the
 * still-encoded unit its marker names (`unitOf` decodes it), or null.
 */
type EarlierStatement = { session: unknown; unit: unknown };

/**
 * The statements marked with `claim` (see `markedForSchemaLock`) that are running on the database
 * now, on any connection but this one; undefined on SQLite, which runs one writer at a time, so a
 * run cannot claim the row while a statement of the holder is still running. Only a running
 * statement is listed: one that has ended inside a transaction left open lands nothing unless that
 * transaction commits, which its run refuses once it cannot show it holds the lock.
 *
 * Only the unit comment's content is read back, cut out by the database itself, never the
 * statement: its text can hold a literal value that must not leave the database through a refusal
 * or a log. A comment whose closing is missing, as where PostgreSQL kept only the start of a long
 * statement, reads as none, so a name cut short is never passed on as a whole one.
 */
function earlierStatementsQuery(
  dialect: SupportedDialect,
  claim: string
): SQL | undefined {
  const marker = schemaLockMarker(claim);
  const unitPrefix = `${marker} ${UNIT_COMMENT_OPEN}`;
  // Where the encoded unit starts, 1-based and in characters, as both databases count a string's
  // positions; an integer built here, so it is written into the statement rather than bound.
  const unitStart = sql.raw(String([...unitPrefix].length + 1));
  if (dialect === "postgresql") {
    return sql`SELECT ${id("pid")} AS ${id("session")},
          CASE WHEN position(${unitPrefix} in ${id("query")}) = 1
              AND position(${UNIT_COMMENT_CLOSE} in substr(${id("query")}, ${unitStart})) > 0
            THEN split_part(substr(${id("query")}, ${unitStart}), ${UNIT_COMMENT_CLOSE}, 1)
          END AS ${id("unit")}
        FROM ${id("pg_stat_activity")}
        WHERE ${id("state")} IN ('active', 'idle in transaction', 'idle in transaction (aborted)')
          AND position(${marker} in ${id("query")}) = 1
          AND ${id("pid")} <> pg_backend_pid()`;
  }
  if (dialect === "mysql") {
    return sql`SELECT ${id("ID")} AS ${id("session")},
          CASE WHEN LOCATE(${unitPrefix}, ${id("INFO")}) = 1
              AND LOCATE(${UNIT_COMMENT_CLOSE}, SUBSTRING(${id("INFO")}, ${unitStart})) > 0
            THEN SUBSTRING_INDEX(SUBSTRING(${id("INFO")}, ${unitStart}), ${UNIT_COMMENT_CLOSE}, 1)
          END AS ${id("unit")}
        FROM ${id("information_schema")}.${id("PROCESSLIST")}
        WHERE ${id("COMMAND")} = 'Query' AND LOCATE(${marker}, ${id("INFO")}) = 1
          AND ${id("ID")} <> CONNECTION_ID()`;
  }
  return undefined;
}

/**
 * Gives the row back to the claim this run took it from, as lapsed as it found it, so the release
 * that follows a refusal leaves it naming that claim.
 */
async function handBackToEarlier(
  hold: SchemaLockHold,
  earlier: string
): Promise<void> {
  await hold.adapter.transaction(async ctx => {
    await ctx.runStatement(
      sql`UPDATE ${id(SCHEMA_LOCK_TABLE)}
          SET ${id("owner")} = ${earlier}, ${id("expires_at")} = ${nowExpression(hold.dialect)}
          WHERE ${id("id")} = ${ROW_ID} AND ${id("owner")} = ${hold.claim}`
    );
  });
  hold.rowHeld = false;
}

/**
 * Ask the database to stop one running statement, leaving its session open: PostgreSQL's
 * `pg_cancel_backend`, MySQL's `KILL QUERY`. Undefined for a session id that is not a number.
 */
function cancelStatement(
  dialect: SupportedDialect,
  session: unknown,
  claim: string
): SQL | undefined {
  const number = Number(session);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  if (dialect === "postgresql") {
    // Only while that session still runs a statement of the earlier claim, asked in the same
    // statement as the cancel: a session that moved on to other work is left alone.
    return sql`SELECT pg_cancel_backend(${id("pid")}) FROM ${id("pg_stat_activity")}
        WHERE ${id("pid")} = ${number} AND ${id("state")} = 'active'
          AND position(${schemaLockMarker(claim)} in ${id("query")}) = 1`;
  }
  // MySQL cannot make the kill conditional: it stops what the session runs at that moment, so a
  // session that ended the statement and took up other work in between is stopped too.
  // `KILL` takes a literal id, not a parameter; the id is a checked integer.
  return sql`KILL QUERY ${sql.raw(String(number))}`;
}

/**
 * The statement a refusal names: one that names what it was sent for, where any does, over one
 * that names nothing. `running` is never empty here.
 */
function namedStatement(
  running: readonly EarlierStatement[]
): EarlierStatement {
  return (
    running.find(statement => unitOf(statement.unit) !== null) ?? running[0]
  );
}

/**
 * A run that took over a lapsed lock outlasts the earlier holder's statements before its first
 * change: it asks the database to stop each one still running, and waits until none is, so no
 * change of the earlier holder lands after one of this run's. A statement that outlives the wait
 * (one the database will not stop, or that this run's role may not stop) refuses the run, naming
 * the statement and its session; the lock is then released with nothing changed.
 *
 * It finds them by the claim each statement is marked with, so it outlasts a holder of this
 * version only; a statement this run's role cannot see is not found.
 */
async function outlastEarlierStatements(
  hold: SchemaLockHold,
  wait: LockWait
): Promise<void> {
  const claim = hold.earlierClaim;
  if (claim === undefined) return;
  const listing = earlierStatementsQuery(hold.dialect, claim);
  if (listing === undefined) {
    // SQLite runs one writer at a time, so none of the earlier holder's statements is running.
    hold.earlierOutlasted = true;
    return;
  }
  const deadline = wait.earlierStatementsDeadline();
  // The sessions already sent MySQL's `KILL QUERY`, which stops whatever the session runs when it
  // arrives: sent once, so a session that ends the statement and takes up other work is not
  // stopped by a later poll. PostgreSQL's cancel asks for the marked statement itself, so it is
  // sent again on each poll, in case the first raced the statement's start.
  const killed = new Set<string>();
  for (;;) {
    const running =
      await hold.adapter.queryStatement<EarlierStatement>(listing);
    if (running.length === 0) {
      hold.earlierOutlasted = true;
      return;
    }
    if (Date.now() >= deadline) {
      // The row goes back to the earlier claim, lapsed, rather than being freed: the next run then
      // finds that claim and waits for its statements in turn, where a freed row would let it
      // start beside one still running.
      await handBackToEarlier(hold, claim);
      const named = namedStatement(running);
      throw wait.refusal({
        kind: "earlier-statement",
        owner: claim,
        session: String(named.session),
        unit: unitOf(named.unit),
      });
    }
    for (const statement of running) {
      if (hold.dialect === "mysql") {
        const session = String(statement.session);
        if (killed.has(session)) continue;
        killed.add(session);
      }
      const cancel = cancelStatement(hold.dialect, statement.session, claim);
      // A cancel this role may not make, or one racing the statement's own end, is waited out.
      if (cancel !== undefined) {
        await hold.adapter.queryStatement(cancel).catch(() => undefined);
      }
    }
    await new Promise(resolve =>
      setTimeout(
        resolve,
        Math.max(0, Math.min(EARLIER_STATEMENT_POLL_MS, deadline - Date.now()))
      )
    );
  }
}

/**
 * Take every lock and run `work` in them, as many attempts as the wait allows: an attempt whose
 * field-group session finds that lock held after all gives back what it took and waits again.
 */
async function runWhenHeld<T>(
  hold: SchemaLockHold,
  wait: LockWait,
  work: (session: SchemaLockSession) => Promise<T>
): Promise<SchemaLockOutcome<T>> {
  for (;;) {
    const acquired = await acquire(hold, wait);
    if (acquired.kind === "settled") return { ran: false, reason: "settled" };
    if (acquired.kind === "reentrant") {
      return { ran: true, value: await work(acquired.held.session) };
    }
    await hold.prepareRenewal();
    hold.startRenewal();
    // Held and renewed, so no third run can take the lock while the earlier holder's statements
    // end; the work starts only once they have.
    await outlastEarlierStatements(hold, wait);
    const ran = await runHeld(hold, work);
    if (ran.kind === "ran") return { ran: true, value: ran.value };
    await hold.stopRenewal();
    await hold.releaseAll();
    const holder: SchemaLockHolder = {
      kind: "earlier-field-group-lock",
      owner: ran.owner,
    };
    if ((await wait.after(holder)) === "settled") {
      return { ran: false, reason: "settled" };
    }
  }
}

/**
 * Refuse a run that finished without holding its lock to the end: another run took it while the
 * work ran. Asked once the work has stopped and the last renewal has landed, because a row that
 * still names this run was taken by no other.
 */
async function assertHeldToTheEnd(hold: SchemaLockHold): Promise<void> {
  if (hold.interrupted) return;
  await hold.stopRenewal();
  hold.workEnded = true;
  const { command } = hold.options;
  // A renewal that found the row taken has already settled it: nothing is read for that.
  let owned = false;
  try {
    owned =
      !hold.lost &&
      (await whileBusy(
        hold.options,
        hold.dialect,
        hold.busyBudget(),
        () => hold.confirmedUntil(),
        () => hold.stillOwned()
      ));
  } catch (error) {
    const unconfirmed = finishedUnconfirmed(hold, error);
    if (unconfirmed !== undefined) throw unconfirmed;
    owned = false;
  }
  if (!owned) hold.lost = true;
  if (!hold.lost) return;
  throw NextlyError.serviceUnavailable({
    publicMessage:
      `${command} finished, but could not keep the schema lock to the end: another run took ` +
      "it while the work ran. Check the database before running it again.",
    logContext: { reason: SCHEMA_LOCK_LOST_REASON, command },
  });
}

/**
 * The ending of a run whose work finished while a step of the lock after it (the check that no
 * other run took it, or a release) waited for a busy SQLite database past its bounds; undefined
 * for any other error. A database still busy says nothing of who holds the lock: not a lost
 * lock, and not a success either, since the run cannot show it was the only one throughout.
 */
function finishedUnconfirmed(
  hold: SchemaLockHold,
  error: unknown
): NextlyError | undefined {
  if (hold.dialect !== "sqlite") return undefined;
  if (!NextlyError.isCode(error, "NEXTLY_TABLE_BUSY")) return undefined;
  const { command } = hold.options;
  return new NextlyError({
    code: "NEXTLY_TABLE_BUSY",
    publicMessage: [
      `\`${command}\` finished, but its schema lock could not be confirmed: table busy.`,
      `The work ran to its end; the last reading of the lock, which shows no other run took it meanwhile, waited for the database past its bounds. ${describeBusyHolder(error)}`,
      "Check the database before running it again.",
    ].join("\n"),
    // Not the lock step's own stop: that one says nothing changed, of a step, and this run's
    // work did run. A reader of a busy stop's outcome finds none here.
    logContext: { reason: "table busy", command, unconfirmed: true },
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
}

/** Why SQLite names no holder for a busy database, as the busy stop `error` says it. */
function describeBusyHolder(error: NextlyError): string {
  const holder = (
    error.logContext as
      | { stop?: { ended?: { holder?: { reason?: unknown } } } }
      | undefined
  )?.stop?.ended?.holder;
  return typeof holder?.reason === "string" ? holder.reason : "";
}

/** The caller's two-method logger, widened to the session's `Logger`. */
function sessionLogger(logger: SchemaLockOptions["logger"]): Logger {
  const noop = (): void => {};
  return {
    debug: noop,
    info: (message, meta) => logger?.info?.(message, meta),
    warn: (message, meta) => logger?.warn?.(message, meta),
    error: (message, meta) => logger?.warn?.(message, meta),
  };
}

// ---------------------------------------------------------------------------
// What a refusal says
// ---------------------------------------------------------------------------

/** An instant as UTC, to the second. */
function utc(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A span an operator reads at a glance. */
function span(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

/** `host:pid#uuid` as the process it names, or the owner as written when it is not that shape. */
function processOf(owner: string): string {
  const who = owner.split("#")[0] ?? owner;
  const at = who.lastIndexOf(":");
  if (at <= 0) return owner;
  return `process ${who.slice(at + 1)} on ${who.slice(0, at)}`;
}

/** When a lapsing claim lapses, said once for every kind that has a lease. */
function lapse(lapsesInSeconds: number | null, now: number): string {
  if (lapsesInSeconds === null) return "";
  if (lapsesInSeconds <= 0)
    return " Its lease has run out, so it is free to take now.";
  return (
    ` If that process has stopped, the lock lapses in ${span(lapsesInSeconds)}, at ` +
    `${utc(now + lapsesInSeconds * 1000)}, with nobody clearing it by hand.`
  );
}

/**
 * Who holds the lock, in an operator's words: the command and when it started for this lock, and
 * when it lapses if its holder has gone.
 */
export function describeHolder(
  holder: SchemaLockHolder,
  now: number = Date.now()
): string {
  switch (holder.kind) {
    case "schema": {
      const what =
        holder.command === null ? "another run" : `\`${holder.command}\``;
      const since =
        holder.heldForSeconds === null
          ? ""
          : `, started ${span(holder.heldForSeconds)} ago at ${utc(now - holder.heldForSeconds * 1000)}`;
      return `${what} holds it (${processOf(holder.owner)}${since}).${lapse(holder.lapsesInSeconds, now)}`;
    }
    case "earlier-migrate-lock":
      return (
        "a process of an earlier Nextly version holds the earlier migrate lock " +
        `(\`${EARLIER_MIGRATE_LOCK_TABLE}\`${holder.owner === null ? "" : `, ${processOf(holder.owner)}`}).` +
        lapse(holder.lapsesInSeconds, now)
      );
    case "earlier-mysql-lock":
      return (
        `another process — this version's or an earlier one's — holds the MySQL lock \`${holder.name}\`` +
        `${holder.connectionId === null ? "" : ` (connection ${holder.connectionId})`}. ` +
        "MySQL frees it when that connection ends."
      );
    case "earlier-field-group-lock":
      return (
        "another process, such as one of an earlier Nextly version, holds the field-group lock " +
        `(\`nextly_field_group_lock\`, ${processOf(holder.owner)}). If no such process is running, ` +
        "clear it with `nextly migrate --force-unlock`."
      );
    case "earlier-statement":
      // What it was sent for and its session, never its text, which can hold a literal value.
      return (
        `a statement${holder.unit === null ? "" : ` for \`${holder.unit}\``} that the earlier ` +
        `holder of the lock (${processOf(holder.owner)}) sent is still running in database ` +
        `session ${holder.session} and did not stop when asked. Stop that session.`
      );
  }
}

/** The holder as the row described it, or an unknown one when the row could not be read. */
function holderOf(state: RowState | undefined): SchemaLockHolder {
  return {
    kind: "schema",
    owner: state?.owner ?? "an unknown process",
    command: state?.command ?? null,
    heldForSeconds: state?.heldForSeconds ?? null,
    lapsesInSeconds: state?.lapsesInSeconds ?? null,
  };
}

/** The refusal of a run that could not take the lock, raised before anything was written. */
function refusalFor(
  options: SchemaLockOptions,
  holder: SchemaLockHolder,
  waitedMs: number
): NextlyError {
  const logContext = {
    reason: "schema lock held",
    command: options.command,
    holder,
    waitedMs,
  };
  if (options.refusal === "editor") {
    // The editor is told what to do; the holder's host and process stay in the log.
    return NextlyError.serviceUnavailable({
      publicMessage:
        "A migration is running on this database, so this change was not saved. " +
        "Save it again once the migration ends.",
      logMessage: `${options.command} refused: ${describeHolder(holder)}`,
      logContext,
    });
  }
  const waited = waitedMs > 0 ? ` after waiting ${span(waitedMs / 1000)}` : "";
  return new NextlyError({
    code: "NEXTLY_MIGRATE_LOCK_BUSY",
    publicMessage:
      `\`${options.command}\` did not start, and changed nothing: the schema lock is still ` +
      `held${waited}. ${capitalise(describeHolder(holder))} Run it again once that finishes.`,
    logContext,
  });
}

function capitalise(text: string): string {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1);
}

/**
 * What a read of the schema lock learned. `unknown` is its own answer: a lock this run could not
 * read (a role without SELECT on a lock table, a database another connection holds) is not a lock
 * nothing holds, and reporting it as free would tell a reader no schema change is running when
 * none could be ruled out.
 */
export type SchemaLockReading =
  | { readonly state: "free" }
  | { readonly state: "held"; readonly holder: SchemaLockHolder }
  | { readonly state: "unknown"; readonly reason: string };

/** The driver's code for a failed read, from the error or the first cause that names one. */
function errorCode(error: unknown): string | null {
  let link: unknown = error;
  for (
    let depth = 0;
    depth < 5 && typeof link === "object" && link !== null;
    depth++
  ) {
    const code = (link as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    link = (link as { cause?: unknown }).cause;
  }
  return null;
}

/** One lock's holder, or what kept it from being read. */
async function readOneLock(
  name: string,
  read: () => Promise<SchemaLockHolder | null>
): Promise<SchemaLockHolder | null | { unreadable: string }> {
  try {
    return await read();
  } catch (error) {
    const code = errorCode(error);
    return {
      unreadable: `${name} could not be read${code === null ? "" : ` (${code})`}`,
    };
  }
}

/** Where a lock's rows are read: the adapter (the pool), or a snapshot's connection. */
type LockReads = Pick<SnapshotReads, "queryStatement">;

/**
 * Who holds the schema lock now, read without taking it.
 *
 * For a run that must write nothing, such as a report: taking the lock writes a claim, so this only
 * reads each lock a schema change takes and creates no table. A lock table that does not exist yet
 * is free, since the first run that claims it creates it. Any lock found held makes the answer
 * held; otherwise any lock that could not be read makes it unknown. The answer can be stale the
 * moment it is read; a run that acts on it takes the lock instead.
 *
 * Read inside a read-only snapshot (`inReadSnapshot`), `reads` is the snapshot's, so that what the
 * lock says and what the ledger says are of the same moment, and `fieldGroup` is the field-group
 * lock as `observeFieldGroupLock` read it just before the snapshot began. Only an earlier version's
 * run holds that lock alone (a run of this one takes it inside the schema lock, whose row the
 * snapshot reads), so, like MySQL's named locks, which are the server's and not rows, it is read
 * as it is around the snapshot rather than in it: its own read takes a connection of its own,
 * which inside the snapshot would be a second connection beside the snapshot's.
 */
export async function readSchemaLockState(
  adapter: DrizzleAdapter,
  inSnapshot?: { reads: LockReads; fieldGroup: LockObservation }
): Promise<SchemaLockReading> {
  const dialect = adapter.getCapabilities().dialect;
  const reads = inSnapshot?.reads ?? adapter;
  const observed =
    inSnapshot?.fieldGroup ?? (await observeFieldGroupLock(adapter));
  const readings = [
    await readOneLock("the schema lock", () =>
      readSchemaRowHolder(reads, dialect)
    ),
    await readOneLock("the earlier migrate lock", () =>
      readEarlierLockHolder(reads, dialect)
    ),
    // The field-group lock's own read already tells a free lock from one it could not read.
    observed.kind === "unknown"
      ? {
          unreadable: `the field-group lock could not be read (${observed.reason})`,
        }
      : observed.kind === "held"
        ? { kind: "earlier-field-group-lock" as const, owner: observed.owner }
        : null,
  ];
  for (const reading of readings) {
    if (reading !== null && !("unreadable" in reading)) {
      return { state: "held", holder: reading };
    }
  }
  const unreadable = readings
    .filter((r): r is { unreadable: string } => r !== null && "unreadable" in r)
    .map(r => r.unreadable);
  return unreadable.length === 0
    ? { state: "free" }
    : { state: "unknown", reason: unreadable.join("; ") };
}

/**
 * The field-group lock as it is now, read on a connection of its own: the earlier lock
 * `readSchemaLockState` reports, read by its caller before a snapshot begins.
 */
export function observeFieldGroupLock(
  adapter: DrizzleAdapter
): Promise<LockObservation> {
  return observeMigrationLock(adapter, adapter.getCapabilities().dialect);
}

/** The schema lock's row while a claim on it is live; a table never created holds nothing. */
async function readSchemaRowHolder(
  reads: LockReads,
  dialect: SupportedDialect
): Promise<SchemaLockHolder | null> {
  let state: RowState | undefined;
  try {
    const rows = await reads.queryStatement<RawState>(stateQuery(dialect, 0));
    state = toState(rows[0]);
  } catch (error) {
    if (isMissingTable(error, dialect)) return null;
    throw error;
  }
  return state?.live === true ? holderOf(state) : null;
}

/**
 * The earlier migrate lock's holder, read without taking it: PostgreSQL's row while its lease runs,
 * and MySQL's named locks, this database's and the server-wide one earlier versions took.
 */
async function readEarlierLockHolder(
  reads: LockReads,
  dialect: SupportedDialect
): Promise<SchemaLockHolder | null> {
  if (dialect === "mysql") return readMysqlNamedLockHolder(reads);
  if (dialect === "postgresql") return readEarlierMigrateRowHolder(reads);
  return null;
}

/** MySQL's named locks: this database's, then the server-wide one earlier versions took. */
async function readMysqlNamedLockHolder(
  reads: LockReads
): Promise<SchemaLockHolder | null> {
  const [used] = toRows(
    await reads.queryStatement(
      sql`SELECT IS_USED_LOCK(${MYSQL_MIGRATE_LOCK_NAME}) AS ${id("current")},
            IS_USED_LOCK(${MYSQL_LEGACY_LOCK_NAME}) AS ${id("legacy")}`
    )
  );
  const named: Array<[string, string | null]> = [
    // The connection holding each, or null where it is free.
    ["nextly:migrate:<this database>", connectionIdOf(used?.current)],
    [MYSQL_LEGACY_LOCK_NAME, connectionIdOf(used?.legacy)],
  ];
  const held = named.find(([, connection]) => connection !== null);
  return held === undefined
    ? null
    : {
        kind: "earlier-mysql-lock",
        name: held[0],
        connectionId: held[1],
      };
}

/** PostgreSQL's earlier migrate row while its lease runs; a table never created holds nothing. */
async function readEarlierMigrateRowHolder(
  reads: LockReads
): Promise<SchemaLockHolder | null> {
  let rows: Array<{ owner: string | null; lapses_in: unknown }>;
  try {
    rows = await reads.queryStatement(
      sql`SELECT ${id("owner")},
            ${remainingSecondsExpression("postgresql", "expires_at")} AS ${id("lapses_in")}
          FROM ${id(EARLIER_MIGRATE_LOCK_TABLE)}
          WHERE ${id("id")} = ${ROW_ID} AND ${id("expires_at")} > ${nowExpression("postgresql")}`
    );
  } catch (error) {
    if (isMissingTable(error, "postgresql")) return null;
    throw error;
  }
  const row = rows[0];
  return row === undefined
    ? null
    : {
        kind: "earlier-migrate-lock",
        owner: row.owner,
        lapsesInSeconds: seconds(row.lapses_in),
      };
}

/** An interrupt that arrived before the work began: nothing ran, and nothing is held. */
function interruptedBeforeStart(command: string): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: `\`${command}\` was interrupted before it started; nothing was changed.`,
    logContext: { reason: "interrupted before the work started", command },
  });
}
