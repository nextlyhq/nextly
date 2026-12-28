/**
 * A shared row lock in the words of the server it is sent to.
 *
 * Everything that asks for one asks for `FOR SHARE`: the adapter's `forShare`
 * reads, Drizzle's `.for("share")` on any handle this adapter hands out, and a
 * statement written as text. MySQL 8 takes it as it is. MariaDB has the same
 * lock under its older name only, and TiDB has none it holds unless a setting
 * says so (`sharedLockClause`). Drizzle has no way to write either, so the
 * lock is put in the server's words here, in a view of the driver's pool that
 * the adapter sends everything through on such a server: two ways of asking
 * can't come to differ. On a server that takes `FOR SHARE` there is no view.
 * The driver's own objects are left as they are.
 *
 * Only a statement that ENDS in `FOR SHARE` is changed: not one that goes on
 * after it (`SKIP LOCKED`, `NOWAIT`), nor a lock inside brackets. A
 * statement's end is never a value: values are bound apart from the text, and
 * one written into it closes with a quote.
 *
 * @module for-share
 */
import type { SharedLockClause } from "@nextlyhq/adapter-drizzle/version-check";

/** `FOR SHARE` as the last words of a statement. */
const ENDS_FOR_SHARE = /\bfor\s+share(?=\s*;?\s*$)/i;

/** `sql` with the shared lock it ends in, if any, written as `clause`. */
export function withSharedLock(sql: string, clause: SharedLockClause): string {
  return sql.replace(ENDS_FOR_SHARE, clause);
}

/** Whether `value` is a statement handed as an object: an options object, or mysql2's own command. */
function carriesSql(value: unknown): value is { sql: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { sql?: unknown }).sql === "string"
  );
}

/** The first argument of a call that sends a statement, with its lock in the server's words. */
function inServersWords(statement: unknown, clause: SharedLockClause): unknown {
  if (typeof statement === "string") return withSharedLock(statement, clause);
  if (!carriesSql(statement)) return statement;
  const sql = withSharedLock(statement.sql, clause);
  if (sql === statement.sql) return statement;
  // The pool hands its connection a command it made, which must stay the one
  // object it listens to. Options a caller made are left as they are.
  if (Object.getPrototypeOf(statement) !== Object.prototype) {
    statement.sql = sql;
    return statement;
  }
  return { ...statement, sql };
}

/** Whether `value` is a promise, as the promise wrappers' methods answer with. */
function isPromise(value: unknown): value is Promise<object> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** A view of one of mysql2's clients: a pool or a connection, in its callback or its promise form. */
export type ClientView = <T extends object>(client: T) => T;

/**
 * Views of mysql2's clients whose every statement asks for a shared lock as
 * `clause`.
 *
 * What a client hands on is a view too: the connection a pool gives, and the
 * callback client under a promise wrapper, which is the one Drizzle takes.
 * Everything else is the client's own, called on the client itself, so a
 * connection goes back to its pool as the object the pool knows. One view for
 * each client, so what is kept by it is found again.
 */
export function viewsInServersWords(clause: SharedLockClause): ClientView {
  const views = new WeakMap<object, object>();
  const viewOf: ClientView = client => {
    const known = views.get(client);
    if (known !== undefined) return known as typeof client;
    const view = new Proxy(client, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === "pool" || property === "connection") {
          return typeof value === "object" && value !== null
            ? viewOf(value)
            : value;
        }
        if (typeof value !== "function" || typeof property !== "string") {
          return value;
        }
        // `promise()` makes a wrapper around what it is called on: the view.
        if (property === "promise" || property === "constructor") return value;
        const own = (args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
        if (property === "query" || property === "execute") {
          return (statement: unknown, ...rest: unknown[]) =>
            own([inServersWords(statement, clause), ...rest]);
        }
        if (property === "getConnection") {
          return (...args: unknown[]) => {
            const got = own(args.map(handedAView));
            return isPromise(got) ? got.then(viewOf) : got;
          };
        }
        return (...args: unknown[]) => own(args);
      },
    });
    views.set(client, view);
    return view;
  };
  /** A callback told of the connection a pool gives, told of its view instead. */
  const handedAView = (argument: unknown): unknown =>
    typeof argument === "function"
      ? (error: unknown, connection: unknown) =>
          Reflect.apply(argument, undefined, [
            error,
            typeof connection === "object" && connection !== null
              ? viewOf(connection)
              : connection,
          ])
      : argument;
  return viewOf;
}
