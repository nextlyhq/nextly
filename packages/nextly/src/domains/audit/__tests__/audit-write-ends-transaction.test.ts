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
 * A handle the row may be written through: every statement it sends is
 * counted in `sent`, and every insert it runs in `inserted`. The row's
 * insert fails with `insertError`, and the statement after the SAVEPOINT
 * fails when `failSecond` is set. Its `transaction` runs the work on the
 * handle itself, as a pool handle's own transaction would.
 */
function handle(insertError?: Error, failSecond = false) {
  const sent: number[] = [];
  const inserted: number[] = [];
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
        inserted.push(inserted.length + 1);
      },
    }),
    transaction: async <T>(work: (inner: unknown) => Promise<T>) => work(tx),
  };
  return { tx, sent, inserted };
}

/**
 * A MySQL adapter whose calling flow has a transaction open with `own` as
 * one of its handles, or has none open when `own` is omitted.
 */
function mysqlAdapter(own?: unknown, open = own !== undefined) {
  return {
    dialect: "mysql",
    getCapabilities: () => ({ dialect: "mysql", sharedRowLock: true }),
    transactionOpenInFlow: () => open,
    transactionInFlow: () =>
      open
        ? {
            transaction: {},
            undone: () => false,
            runsOn: (executor: unknown) => executor === own,
          }
        : undefined,
  };
}

/** The writer, on the adapter `mysqlAdapter(own, open)` describes. */
function writer(own?: unknown, open = own !== undefined) {
  const adapter = mysqlAdapter(own, open);
  return buildAuditLogWriter(
    name => (name === "adapter" ? adapter : undefined),
    {
      secrets: () => ["test-secret"],
    }
  );
}

/** A handle of the flow's open transaction, and the writer over it. */
function callerTransaction(insertError?: Error, failSecond = false) {
  const h = handle(insertError, failSecond);
  return { ...h, write: writer(h.tx) };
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
    const { tx, write } = callerTransaction(deadlock);

    await expect(write.write(CORE_ROW, { tx })).rejects.toBe(deadlock);
  });

  it("lets a lost connection escape", async () => {
    const lost = Object.assign(new Error("Connection lost"), {
      code: "PROTOCOL_CONNECTION_LOST",
    });
    const { tx, write } = callerTransaction(lost);

    await expect(write.write(CORE_ROW, { tx })).rejects.toBe(lost);
  });

  it("lets a failure escape when its savepoint can no longer be rolled back to", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const { tx, write } = callerTransaction(unknownColumn, true);

    await expect(write.write(CORE_ROW, { tx })).rejects.toBe(unknownColumn);
  });

  it("lets a lock-wait timeout escape when it took the savepoint with it", async () => {
    const timeout = driverError(1205, "Lock wait timeout exceeded");
    const { tx, write } = callerTransaction(timeout, true);

    await expect(write.write(CORE_ROW, { tx })).rejects.toBe(timeout);
  });

  it("goes on after a lock-wait timeout that undid only the row", async () => {
    const timeout = driverError(1205, "Lock wait timeout exceeded");
    const { tx, sent, write } = callerTransaction(timeout);

    await expect(write.write(CORE_ROW, { tx })).resolves.toBeUndefined();
    // SAVEPOINT, then ROLLBACK TO SAVEPOINT.
    expect(sent).toHaveLength(2);
  });

  it("goes on without a row that cannot be stored, rolled back to its savepoint", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const { tx, sent, write } = callerTransaction(unknownColumn);

    await expect(write.write(CORE_ROW, { tx })).resolves.toBeUndefined();
    // SAVEPOINT, then ROLLBACK TO SAVEPOINT.
    expect(sent).toHaveLength(2);
  });

  it("stores the row and releases its savepoint", async () => {
    const { tx, sent, inserted, write } = callerTransaction();

    await expect(write.write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(inserted).toHaveLength(1);
    // SAVEPOINT, then RELEASE SAVEPOINT.
    expect(sent).toHaveLength(2);
  });
});

describe("a MySQL security row on Drizzle's own transaction handle", () => {
  it("is written in a savepoint while the flow has a transaction open, though the adapter did not build the handle", async () => {
    // The handle an outermost transaction opened through a Drizzle handle
    // gives its work: Drizzle's transaction object, with its `rollback`,
    // which the adapter records nowhere.
    const { tx, sent, inserted } = handle();
    const native = Object.assign(tx, {
      rollback: () => {
        throw new Error("rolled back");
      },
    });
    const other = handle();

    await expect(
      writer(other.tx, true).write(CORE_ROW, { tx: native })
    ).resolves.toBeUndefined();
    expect(inserted).toHaveLength(1);
    // SAVEPOINT, then RELEASE SAVEPOINT.
    expect(sent).toHaveLength(2);
  });
});

describe("a MySQL security row on a handle that is not the open transaction's", () => {
  it("stores the row through the handle's own transaction when no transaction is open", async () => {
    const { tx, sent, inserted } = handle();

    await expect(writer().write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(inserted).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("stores the row through the handle's own transaction while another handle's is open", async () => {
    // The pool's handle, passed while the flow has a transaction open on
    // another: a savepoint sent through it could land on any connection.
    const { tx, sent, inserted } = handle();
    const other = handle();

    await expect(
      writer(other.tx, true).write(CORE_ROW, { tx })
    ).resolves.toBeUndefined();
    expect(inserted).toHaveLength(1);
    expect(sent).toHaveLength(0);
    expect(other.sent).toHaveLength(0);
  });
});
