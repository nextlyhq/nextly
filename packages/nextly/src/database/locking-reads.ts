/**
 * A transaction whose reads answer what is stored now.
 *
 * On MySQL at REPEATABLE READ, which a site or its server may keep, a
 * transaction's plain reads answer from the snapshot its first plain read took,
 * so a write another transaction committed since is missed, while the same
 * transaction's deletes and updates
 * act on the rows as they stand. A caller that judges a write by what it reads
 * (a restore writing over a document: what it removes, what no update may
 * change) reads through this view, whose every read is a locking read with a
 * shared lock (`FOR SHARE`): the latest committed rows, held against change
 * until the transaction ends, at READ COMMITTED too. Other readers may share
 * the lock.
 *
 * Only MySQL needs it. PostgreSQL reads what committed before each statement
 * at its default, and fails a write over a row changed since its snapshot at
 * the stricter levels; SQLite runs one writing transaction at a time. Elsewhere
 * the view is the transaction itself.
 *
 * A read through the view's own query builder (`getDrizzle()`) or its table
 * reads (`select`, `selectOne`) takes the lock; a statement it runs as text
 * does not, so a reader issuing one asks {@link readsUnderLock} and locks it
 * itself.
 *
 * @module database/locking-reads
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { SupportedDialect } from "../types/database";

/** The mark a query builder handle of a locking view carries. */
const LOCKING_READS = Symbol.for("nextly.lockingReads");

/**
 * Whether a property is one of the handle's own steps to wrap: not its
 * constructor or a symbol, which the query builder's type checks read as they
 * are.
 */
function isStep(property: string | symbol, value: unknown): boolean {
  return (
    typeof value === "function" &&
    typeof property === "string" &&
    property !== "constructor"
  );
}

/** Whether `value` is an object whose method `name` can be called. */
function hasMethod(value: unknown, name: string): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)[name] === "function"
  );
}

/**
 * `builder`, a query being built, made a locking read when it runs: on being
 * awaited it takes a shared lock, unless it asked for a lock of its own. Each
 * step of the chain stays wrapped, so the lock is the last thing set.
 */
function lockedWhenRun<T extends object>(builder: T): T {
  let ownLock = false;
  const view: T = new Proxy(builder, {
    get(target, property) {
      if (property === "then") {
        const run =
          !ownLock && hasMethod(target, "for")
            ? (target as unknown as { for(strength: "share"): T }).for("share")
            : target;
        const then = Reflect.get(run, "then", run) as (
          ...args: unknown[]
        ) => unknown;
        return then.bind(run);
      }
      const value = Reflect.get(target, property, target) as unknown;
      if (!isStep(property, value)) return value;
      if (property === "for") ownLock = true;
      return (...args: unknown[]) => {
        const next = (value as (...a: unknown[]) => unknown).apply(
          target,
          args
        );
        if (next === target) return view;
        // A step that hands back a new query (`from` after `select`).
        return hasMethod(next, "then") || hasMethod(next, "from")
          ? lockedWhenRun(next as object)
          : next;
      };
    },
  });
  return view;
}

/** `db`, a query builder handle, whose every select is a locking read. */
function lockingHandle<T extends object>(db: T): T {
  return new Proxy(db, {
    get(target, property) {
      if (property === LOCKING_READS) return true;
      const value = Reflect.get(target, property, target) as unknown;
      if (!isStep(property, value)) return value;
      if (property === "select" || property === "selectDistinct") {
        return (...args: unknown[]) =>
          lockedWhenRun(
            (value as (...a: unknown[]) => object).apply(target, args)
          );
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

/**
 * Whether `executor`, a query builder handle, is a locking view's: a reader
 * running a statement as text on it locks the rows itself.
 */
export function readsUnderLock(executor: unknown): boolean {
  return (
    typeof executor === "object" &&
    executor !== null &&
    (executor as Record<symbol, unknown>)[LOCKING_READS] === true
  );
}

/**
 * `tx` with every read a locking read, on MySQL; `tx` itself elsewhere. Its
 * writes are the transaction's own.
 */
export function lockingReads(
  tx: TransactionContext,
  dialect: SupportedDialect
): TransactionContext {
  if (dialect !== "mysql") return tx;
  const handle = lockingHandle(tx.getDrizzle<object>());
  return new Proxy(tx, {
    get(target, property) {
      if (property === "getDrizzle") return () => handle;
      if (property === "select" || property === "selectOne") {
        const read = Reflect.get(target, property, target) as (
          table: string,
          options?: Record<string, unknown>
        ) => Promise<unknown>;
        return (table: string, options: Record<string, unknown> = {}) =>
          read.call(target, table, {
            ...options,
            // The read's own lock, where it asked for the stronger one.
            ...(options.forUpdate ? {} : { forShare: true }),
          });
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
