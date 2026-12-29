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
 * Only a statement whose last words are `FOR SHARE` is changed: not one that
 * goes on after them (`SKIP LOCKED`, `NOWAIT`), nor a lock inside brackets. The
 * statement is read in the pieces the server reads (`PIECE`), so a comment
 * says nothing wherever it stands and whatever it ends in, and a value or a
 * quoted name is one piece whatever it holds.
 *
 * @module for-share
 */
import type { SharedLockClause } from "@nextlyhq/adapter-drizzle/version-check";

/**
 * A statement's next piece. The first group holds one that says nothing:
 * blanks, or a comment. Then a value or a quoted name, a number that ends in
 * its point, a word, and any other single character.
 *
 * As MySQL reads them: `--` opens a comment only before a blank; a name holds
 * letters, digits, `_`, `$` and every character past ASCII, a no-break space
 * among them; and what is never closed goes on to the end.
 */
const PIECE =
  /([ \t-\r]+|(?:--(?=[ \t-\r]|$)|#)[^\n]*|\/\*[^]*?(?:\*\/|$))|'[^'\\]*(?:\\[^][^'\\]*)*(?:'|\\?$)|"[^"\\]*(?:\\[^][^"\\]*)*(?:"|\\?$)|`[^`]*(?:`|$)|\d+\.\d*(?![\w$\u0080-\uffff])|[\w$\u0080-\uffff]+|[^]/g;

/** `sql` with the shared lock it ends in, if any, written as `clause`. */
export function withSharedLock(sql: string, clause: SharedLockClause): string {
  // Almost every statement: none of it is read.
  if (!/share/i.test(sql)) return sql;
  // The last pieces that say something: the clause's two words, what stands
  // before them, and a `;` after.
  const last: { readonly text: string; readonly at: number }[] = [];
  for (const { 0: text, 1: blank, index: at } of sql.matchAll(PIECE)) {
    if (blank !== undefined) continue;
    last.push({ text, at });
    if (last.length > 4) last.shift();
  }
  if (last.at(-1)?.text === ";") last.pop();
  const [before, word, share] = last.slice(-3);
  if (
    word?.text.toLowerCase() !== "for" ||
    share?.text.toLowerCase() !== "share" ||
    // `t.for` is a column and `@for` a variable.
    before?.text === "." ||
    before?.text === "@"
  ) {
    return sql;
  }
  return (
    sql.slice(0, word.at) + clause + sql.slice(share.at + share.text.length)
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
