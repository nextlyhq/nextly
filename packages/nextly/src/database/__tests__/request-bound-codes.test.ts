/**
 * The two ways a request's transaction meets its bounds, as core reads the
 * driver's error and answers the caller.
 *
 * A request transaction waits for a lock at most its lock-wait bound, and is
 * ended by the database when it sits idle past its idle bound. The first is
 * PostgreSQL's 55P03 (lock_not_available) or MySQL's 1205
 * (ER_LOCK_WAIT_TIMEOUT): the statement never ran because another save was
 * still working, so the answer is DATABASE_BUSY with a retry hint. The second
 * is PostgreSQL's 25P03 (idle_in_transaction_session_timeout): the work that
 * held the transaction stopped going on, the database rolled it back, and the
 * caller is told the save was cancelled and nothing was saved. The errors
 * start as each driver throws them, Drizzle's wrapping included.
 */
import { describe, expect, it } from "vitest";

import { buildSingleErrorResult } from "../../domains/singles/services/single-utils";
import { NextlyError } from "../../errors/nextly-error";
import { toDbError } from "../errors";

/** What node-postgres throws for a server error with this SQLSTATE. */
function pgError(code: string, message: string, severity = "ERROR"): Error {
  return Object.assign(new Error(message), { code, severity });
}

/** What mysql2 throws for a server error. */
function mysqlError(code: string, errno: number, message: string): Error {
  return Object.assign(new Error(message), { code, errno });
}

/** What Drizzle throws for a failed query: its own error, the driver's on `cause`. */
function wrappedByDrizzle(cause: Error): Error {
  return new Error("Failed query: select ...", { cause });
}

describe("a lock wait past its bound", () => {
  it.each([
    [
      "PostgreSQL 55P03",
      "postgresql",
      pgError("55P03", "canceling statement due to lock timeout"),
    ],
    [
      "MySQL 1205 by name",
      "mysql",
      mysqlError(
        "ER_LOCK_WAIT_TIMEOUT",
        1205,
        "Lock wait timeout exceeded; try restarting transaction"
      ),
    ],
  ] as const)("is the database busy (%s)", (_, dialect, error) => {
    for (const thrown of [error, wrappedByDrizzle(error)]) {
      const read = toDbError(dialect, thrown);
      expect(read.kind).toBe("busy");
      const answer = NextlyError.fromDatabaseError(read);
      expect(answer.code).toBe("DATABASE_BUSY");
      expect(answer.statusCode).toBe(503);
      expect(answer.publicData).toMatchObject({
        retryAfterSeconds: expect.any(Number),
      });
    }
  });
});

describe("a transaction the database ended at its idle bound", () => {
  it("is a cancelled save, nothing of it kept, with the detail in the log", () => {
    const error = pgError(
      "25P03",
      "terminating connection due to idle-in-transaction timeout",
      "FATAL"
    );
    for (const thrown of [error, wrappedByDrizzle(error)]) {
      const read = toDbError("postgresql", thrown);
      expect(read.kind).toBe("transaction-ended");
      const answer = NextlyError.fromDatabaseError(read);
      expect(answer.code).toBe("SERVICE_UNAVAILABLE");
      expect(answer.statusCode).toBe(503);
      expect(answer.publicMessage).toBe(
        "This save took too long and was cancelled. Nothing was saved. Try again."
      );
      // The database's own words never reach the caller; the code reaches the log.
      expect(answer.publicMessage).not.toContain("idle");
      expect(answer.logContext).toMatchObject({ dbCode: "25P03" });
    }
  });
});

/** What an adapter raises for a failed statement: its own error, the driver's code kept. */
function adapterError(cause: Error): Error {
  const code = (cause as { code?: string }).code;
  return Object.assign(new Error(cause.message), {
    name: "DatabaseError",
    kind: "unknown",
    code,
    cause,
  });
}

// A Single's write answers with whatever its work threw, in an envelope of its
// own: the same bounds have to give it the same answers a collection write gets.
describe("a Single's write meeting the bounds", () => {
  it.each([
    [
      "PostgreSQL 55P03",
      "postgresql",
      pgError("55P03", "canceling statement due to lock timeout"),
    ],
    [
      "MySQL 1205",
      "mysql",
      mysqlError("ER_LOCK_WAIT_TIMEOUT", 1205, "Lock wait timeout exceeded"),
    ],
  ] as const)(
    "is answered busy with a retry hint (%s)",
    (_, dialect, error) => {
      for (const thrown of [
        error,
        wrappedByDrizzle(error),
        adapterError(error),
      ]) {
        const result = buildSingleErrorResult(
          thrown,
          "Could not save",
          dialect
        );
        expect(result).toMatchObject({
          success: false,
          statusCode: 503,
          code: "DATABASE_BUSY",
          publicData: { retryAfterSeconds: expect.any(Number) },
        });
      }
    }
  );

  it("is answered as a cancelled save when the database ended it idle (PostgreSQL 25P03)", () => {
    const error = pgError(
      "25P03",
      "terminating connection due to idle-in-transaction timeout",
      "FATAL"
    );
    for (const thrown of [
      error,
      wrappedByDrizzle(error),
      adapterError(error),
    ]) {
      const result = buildSingleErrorResult(
        thrown,
        "Could not save",
        "postgresql"
      );
      expect(result).toMatchObject({
        success: false,
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
      });
      expect(result.message).toBe(
        "This save took too long and was cancelled. Nothing was saved. Try again."
      );
    }
  });
});
