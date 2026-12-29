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
 * after it (`SKIP LOCKED`, `NOWAIT`), nor a lock inside brackets. The words are
 * read as the server reads them: `@for share` and `t.for share` name a variable
 * and a column, `foo$for` is one name, and a comment to the end of its line
 * asks for nothing. They can't end a value or a quoted name, which close with
 * their quote.
 *
 * @module for-share
 */
import type { SharedLockClause } from "@nextlyhq/adapter-drizzle/version-check";

/**
 * `FOR SHARE` as the last words of a statement. `for` is a word of its own:
 * nothing before it that a name goes on from (MySQL's names hold letters,
 * digits, `_`, `$` and every character past ASCII), no `@` of a variable, and
 * no `.` that would make it a column's name. The spaces are SQL's, so a
 * no-break space is part of a name.
 */
const ENDS_FOR_SHARE =
  /(?<![\w$@\u0080-\uffff]|\.[ \t-\r]*)for[ \t-\r]+share(?=[ \t-\r]*(?:;[ \t-\r]*)?$)/i;

/**
 * What a comment's mark is not read in, and the comments: a value, a quoted
 * name, a comment in brackets, then one to the end of its line. MySQL's `--`
 * opens one only before a space.
 */
const QUOTED_OR_COMMENT =
  /'[^'\\]*(?:\\[^][^'\\]*)*'|"[^"\\]*(?:\\[^][^"\\]*)*"|`[^`]*`|\/\*[^]*?\*\/|(?:--(?=[ \t-\r]|$)|#)[^\n]*/g;

/** Whether the character at `index` of `sql` is in a comment that runs to the end of its line. */
function inLineComment(sql: string, index: number): boolean {
  const line = sql.slice(sql.lastIndexOf("\n", index) + 1, index);
  // Almost every statement: no mark on the line, so nothing before it is read.
  if (!/--|#/.test(line)) return false;
  for (const { 0: text, index: start } of sql.matchAll(QUOTED_OR_COMMENT)) {
    if (start > index) return false;
    if (start + text.length > index) return true;
  }
  return false;
}

/** `sql` with the shared lock it ends in, if any, written as `clause`. */
export function withSharedLock(sql: string, clause: SharedLockClause): string {
  return sql.replace(ENDS_FOR_SHARE, (asked, index: number) =>
    inLineComment(sql, index) ? asked : clause
  );
}

/** Whether `value` is an object. */
function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Whether `value` is a statement handed as an object: an options object, or mysql2's own command. */
function carriesSql(value: unknown): value is { sql: string } {
  return (
    isObject(value) && typeof (value as { sql?: unknown }).sql === "string"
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
    isObject(value) && typeof (value as { then?: unknown }).then === "function"
  );
}

/** A view of one of mysql2's clients: a pool or a connection, in its callback or its promise form. */
export type ClientView = <T extends object>(client: T) => T;

/** Where a promise wrapper keeps the callback client under it, the one Drizzle takes. */
const UNDER_A_WRAPPER: ReadonlySet<string | symbol> = new Set([
  "pool",
  "connection",
]);

/** Read from a view as they are: `promise()` makes a wrapper around what it is called on, the view. */
const AS_THEY_ARE: ReadonlySet<string | symbol> = new Set([
  "promise",
  "constructor",
]);

/** A callback told of the connection a pool gives, told of its view instead. */
function toldOfAView(argument: unknown, viewOf: ClientView): unknown {
  if (typeof argument !== "function") return argument;
  return (error: unknown, connection: unknown) =>
    Reflect.apply(argument, undefined, [
      error,
      isObject(connection) ? viewOf(connection) : connection,
    ]);
}

/**
 * `method` of a client, called by `own` on the client itself, as its view has
 * it: a statement is sent in the server's words, and a connection is handed on
 * as a view.
 */
function methodOfAView(
  method: string,
  own: (args: unknown[]) => unknown,
  clause: SharedLockClause,
  viewOf: ClientView
): (...args: unknown[]) => unknown {
  switch (method) {
    case "query":
    case "execute":
      return (statement, ...rest) =>
        own([inServersWords(statement, clause), ...rest]);
    case "getConnection":
      return (...args) => {
        const got = own(args.map(argument => toldOfAView(argument, viewOf)));
        return isPromise(got) ? got.then(viewOf) : got;
      };
    default:
      return (...args) => own(args);
  }
}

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
  /** What a view of `target` has as `property`. */
  const get = (target: object, property: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, property, target);
    if (UNDER_A_WRAPPER.has(property) && isObject(value)) return viewOf(value);
    if (
      typeof value !== "function" ||
      typeof property !== "string" ||
      AS_THEY_ARE.has(property)
    ) {
      return value;
    }
    const own = (args: unknown[]): unknown =>
      Reflect.apply(value, target, args);
    return methodOfAView(property, own, clause, viewOf);
  };
  const viewOf: ClientView = client => {
    const known = views.get(client);
    if (known !== undefined) return known as typeof client;
    const view = new Proxy<typeof client>(client, { get });
    views.set(client, view);
    return view;
  };
  return viewOf;
}
