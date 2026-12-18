/**
 * The database a plugin context is built on: the adapter's transactions
 * and the raw database a plugin is given.
 */

import type { TransactionOptions } from "@nextlyhq/adapter-drizzle/types";
import type { AnyRelations } from "drizzle-orm";

import type { OpenTransactionProbe } from "../../shared/lib/open-transaction";
import type { AfterCommitAdapter } from "../../shared/lib/run-adapter-transaction";
import type { DatabaseInstance } from "../../types/database-operations";
import type { PluginTransactionBounds } from "../database/plugin-database";

/**
 * The slice of the database adapter core's own stores need: a transaction
 * that can carry awaited work on EVERY dialect. Drizzle's better-sqlite3
 * transaction cannot (the driver refuses an async callback), so SQLite
 * writes ride the adapter's manual `BEGIN IMMEDIATE` implementation — this
 * type names the one method that makes dialect-correct transactions
 * reachable without binding plugin-context to an adapter class, and the
 * `afterCommit` a store announces its committed change through.
 */
export interface AdapterTransactions
  extends AfterCommitAdapter,
    OpenTransactionProbe {
  /**
   * The callback receives the transaction's own context, whose `getDrizzle()`
   * is bound to the transaction's connection. Ignoring it and using the pooled
   * handle runs the work on a DIFFERENT connection on PostgreSQL and MySQL,
   * outside the transaction. Passing a relations config returns an instance
   * on that same connection with the relational query API enabled. On SQLite
   * a call made inside an open transaction nests as a savepoint.
   */
  transaction: <T>(
    work: (tx: AdapterTransactionHandles) => Promise<T>,
    /** The isolation and access mode, where the caller asked for one. */
    options?: TransactionOptions
  ) => Promise<T>;
  /**
   * Run work with every outermost transaction it opens bounded by the
   * database (the adapter's `withTransactionBounds`); absent on an adapter
   * that offers none, where the work runs as given.
   */
  withTransactionBounds?: <T>(
    bounds: PluginTransactionBounds,
    work: () => Promise<T>
  ) => Promise<T>;
  /**
   * The pooled Drizzle handle, relations-enabled when given a config. Used
   * for `ctx.db.query` OUTSIDE a transaction; inside one, the transaction
   * context's `drizzleWithRelations(relations)` is the handle to use.
   */
  getDrizzle: <D = unknown>(relations?: AnyRelations) => D;
}

/** The Drizzle handles bound to one transaction's connection. */
export interface AdapterTransactionHandles {
  getDrizzle: <D = unknown>() => D;
  drizzleWithRelations: <D = unknown>(relations: AnyRelations) => D;
}

/**
 * @experimental The handle a plugin receives as `ctx.db.raw`: Drizzle's fluent
 * builder and a transaction whose handle is the same restricted builder. For
 * a plugin that declares `capabilities.db.rawSql` and that the app lists in
 * `db.rawSqlPlugins`, it is the live Drizzle instance instead, `execute` and
 * `run` included. No ownership check: it reaches every table.
 */
export interface PluginRawDatabase extends DatabaseInstance {
  /**
   * Run `work` in one transaction: it commits when `work` resolves and rolls
   * back when it throws. The handle `work` receives is the restricted builder,
   * without a nested `transaction`; with `rawSql` it is the live handle, whose
   * `transaction` nests as a savepoint. Write through it: another service
   * called inside runs on its own connection on PostgreSQL and MySQL, outside
   * this transaction. `ctx.settings.set` is refused inside it on every
   * dialect: write the setting after the transaction.
   *
   * On SQLite the transaction holds the database's only connection until it
   * ends. A service called inside joins it as a savepoint,
   * and its rows roll back with it; what it does after its write (after
   * hooks, events, cache revalidation, webhook delivery) waits until this
   * transaction commits, runs before `transaction` resolves, and never runs if
   * it rolls back. Deleting media is refused inside it,
   * including from a collection hook a service runs inside it, since a
   * rollback could not bring the stored files back with the row, and a
   * focal-point change keeps the superseded image variants rather than
   * deleting them. Core's own transactions are unaffected: a collection hook
   * that deletes media outside a plugin's transaction still deletes it.
   * Other requests' statements wait for it or run inside it.
   * On SQLite, nested transactions (a nested `ctx.db.transaction`, or a
   * service called inside) run one at a time, in the order they are started.
   * A nested transaction must never wait for one started after it in the same
   * transaction, such as a memoised promise a later sibling started: neither
   * settles, the database's only connection stays in the open transaction,
   * every later transaction waits, and other requests' writes land in it
   * uncommitted and are lost on restart.
   * Keep it short, and never await network I/O (`ctx.fetch`) inside it.
   *
   * `tx` lives only as long as `work`: once `work` has settled, every method
   * of `tx` refuses. A builder made from `tx` inside `work` and run after it
   * is not refused, so finish every statement before `work` returns.
   */
  transaction<T>(work: (tx: DatabaseInstance) => Promise<T>): Promise<T>;
}
