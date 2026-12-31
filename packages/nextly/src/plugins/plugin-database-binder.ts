/**
 * A plugin's `ctx.db`, bound to a transaction core opened.
 *
 * For core code a plugin hands its own database to, so that it may write beside a save core makes for
 * it, in that save's transaction. The binder is kept by the very `ctx.db` it belongs to: no plugin's
 * tables are written through another's.
 *
 * @module plugins/plugin-database-binder
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../errors/nextly-error";

import type { PluginTransaction } from "./database/plugin-database";

/** Runs `work` with a plugin's database bound to `tx`. */
export type DatabaseBinder = <T>(
  tx: TransactionContext,
  work: (db: PluginTransaction) => Promise<T>
) => Promise<T>;

const binders = new WeakMap<object, DatabaseBinder>();

/** Keep `bind` as the binder of `db`, a plugin's `ctx.db`. */
export function keepDatabaseBinder(db: object, bind: DatabaseBinder): void {
  binders.set(db, bind);
}

/** The binder of `db`, or a refusal where it is no plugin's `ctx.db`. */
export function databaseBinderOf(db: object): DatabaseBinder {
  const bind = binders.get(db);
  if (bind === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "not-a-plugins-database" },
    });
  }
  return bind;
}
