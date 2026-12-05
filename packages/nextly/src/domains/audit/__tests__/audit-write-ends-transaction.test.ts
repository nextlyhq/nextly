/**
 * A security row written in the caller's MySQL transaction never lets the
 * change report success for work the database already undid.
 *
 * The row is written in a savepoint of the change. A row that cannot be
 * stored (an unknown column, say) is rolled back to the savepoint and the
 * writer goes on, as it always has. But a deadlock rolls back InnoDB's whole
 * transaction, and a savepoint that can no longer be rolled back to means the
 * same: both escape `write`, so the change fails instead of committing what
 * is left of it statement by statement.
 */
import { describe, expect, it, vi } from "vitest";

// The MySQL tables, as a MySQL install's adapter would load them.
vi.mock("../../../database/index", async () => {
  const { auditLog } = await import("../../../schemas/audit/mysql");
  const { users } = await import("../../../schemas/users/mysql");
  return { getDialectTables: () => ({ auditLog, users }) };
});

import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";

/** A driver error as Drizzle hands it on: wrapped, with the number on `cause`. */
function driverError(errno: number, message: string): Error {
  return Object.assign(new Error(`Failed query: ${message}`), {
    cause: Object.assign(new Error(message), { errno }),
  });
}

/**
 * The caller's transaction handle: every statement it sends is counted, the
 * row's insert fails with `insertError`, and the statement after the
 * SAVEPOINT fails when `failSecond` is set.
 */
function callerTransaction(insertError?: Error, failSecond = false) {
  const sent: number[] = [];
  const tx = {
    execute: async () => {
      sent.push(sent.length + 1);
      if (failSecond && sent.length === 2) {
        throw driverError(1305, "SAVEPOINT does not exist");
      }
      return [];
    },
    insert: () => ({
      values: async () => {
        if (insertError) throw insertError;
      },
    }),
  };
  return { tx, sent };
}

/** A MySQL adapter whose calling flow is, or is not, inside a transaction. */
function mysqlAdapter(inTransaction: boolean) {
  return {
    dialect: "mysql",
    getCapabilities: () => ({ dialect: "mysql", sharedRowLock: true }),
    transactionOpenInFlow: () => inTransaction,
  };
}

function writer(inTransaction = true) {
  const adapter = mysqlAdapter(inTransaction);
  return buildAuditLogWriter(
    name => (name === "adapter" ? adapter : undefined),
    {
      secrets: () => ["test-secret"],
    }
  );
}

/** A row naming no account, so the insert is the row's one statement. */
const CORE_ROW: AuditEvent = {
  kind: "role-assigned",
  actorKind: "core",
  metadata: { roleId: "r", role: "editor" },
};

describe("a MySQL security row in the caller's transaction", () => {
  it("lets a deadlock escape: the whole transaction is already rolled back", async () => {
    const deadlock = driverError(1213, "Deadlock found");
    const { tx } = callerTransaction(deadlock);

    await expect(writer().write(CORE_ROW, { tx })).rejects.toBe(deadlock);
  });

  it("lets a lost connection escape", async () => {
    const lost = Object.assign(new Error("Connection lost"), {
      code: "PROTOCOL_CONNECTION_LOST",
    });
    const { tx } = callerTransaction(lost);

    await expect(writer().write(CORE_ROW, { tx })).rejects.toBe(lost);
  });

  it("lets a failure escape when its savepoint can no longer be rolled back to", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const { tx } = callerTransaction(unknownColumn, true);

    await expect(writer().write(CORE_ROW, { tx })).rejects.toBe(unknownColumn);
  });

  it("goes on without a row that cannot be stored, rolled back to its savepoint", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const { tx, sent } = callerTransaction(unknownColumn);

    await expect(writer().write(CORE_ROW, { tx })).resolves.toBeUndefined();
    // SAVEPOINT, then ROLLBACK TO SAVEPOINT.
    expect(sent).toHaveLength(2);
  });

  it("sets no savepoint when the handle passed is not in a transaction", async () => {
    const { tx, sent } = callerTransaction();

    await expect(
      writer(false).write(CORE_ROW, { tx })
    ).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("releases its savepoint when the row is stored", async () => {
    const { tx, sent } = callerTransaction();

    await expect(writer().write(CORE_ROW, { tx })).resolves.toBeUndefined();
    // SAVEPOINT, then RELEASE SAVEPOINT.
    expect(sent).toHaveLength(2);
  });
});
