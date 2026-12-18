/**
 * Whether the database refused a statement because the login may not write,
 * from each dialect's error as it reaches a caller: raw from the driver,
 * wrapped by the adapter, or a `NextlyError` keeping the code as `dbCode`.
 */
import { describe, expect, it } from "vitest";

import { refusedForRights, refusedWrite } from "../write-refusal";

/** `error` wrapped as the adapter and then a service wrap a driver's error. */
function wrapped(error: object): Error {
  const adapter = Object.assign(new Error("select operation failed"), {
    kind: "unknown",
    cause: error,
  });
  return Object.assign(new Error("An unexpected error occurred."), {
    cause: adapter,
  });
}

describe("refusedWrite", () => {
  it.each([
    ["PostgreSQL, a login without the right", { code: "42501" }],
    ["PostgreSQL, a read-only transaction", { code: "25006" }],
    [
      "MySQL, a login without the right, by name",
      { code: "ER_TABLEACCESS_DENIED_ERROR" },
    ],
    ["MySQL, a login without the right, by number", { errno: 1142 }],
    ["MySQL, a read-only server", { code: "ER_OPTION_PREVENTS_STATEMENT" }],
    ["MySQL, a read-only server, by number", { errno: 1290 }],
    [
      "MySQL, a read-only transaction",
      { code: "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION", errno: 1792 },
    ],
    ["SQLite, a file opened to read", { code: "SQLITE_READONLY" }],
    [
      "SQLite, a file in a folder it may not write",
      { code: "SQLITE_READONLY_DIRECTORY" },
    ],
    ["SQLite, a file moved while open", { code: "SQLITE_READONLY_DBMOVED" }],
    ["a converted error keeping the code", { logContext: { dbCode: "25006" } }],
  ])("is a refused write: %s, raw and wrapped", (_label, error) => {
    expect(refusedWrite(error)).toBe(true);
    expect(refusedWrite(wrapped(error))).toBe(true);
  });

  it.each([
    ["a duplicate key", { code: "23505" }],
    ["a lock wait that timed out", { code: "55P03" }],
    ["a MySQL deadlock", { code: "ER_LOCK_DEADLOCK", errno: 1213 }],
    ["SQLite busy", { code: "SQLITE_BUSY" }],
    ["SQLite, a code that only starts alike", { code: "SQLITE_READONLYX" }],
    ["no code at all", new Error("connection reset")],
  ])("is not a refused write: %s", (_label, error) => {
    expect(refusedWrite(error)).toBe(false);
    expect(refusedWrite(wrapped(error))).toBe(false);
  });

  it("reads a chain that points back at itself to its bound", () => {
    const loop: { cause?: unknown } = {};
    loop.cause = loop;
    expect(refusedWrite(loop)).toBe(false);
  });
});

describe("refusedForRights", () => {
  it("answers a refusal for the login's rights, and not one for a read-only database", () => {
    expect(refusedForRights(wrapped({ code: "42501" }))).toBe(true);
    expect(refusedForRights(wrapped({ errno: 1044 }))).toBe(true);
    expect(refusedForRights(wrapped({ code: "25006" }))).toBe(false);
    expect(refusedForRights(wrapped({ errno: 1290 }))).toBe(false);
  });
});
