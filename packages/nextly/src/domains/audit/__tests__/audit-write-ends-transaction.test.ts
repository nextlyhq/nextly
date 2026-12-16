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
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it, vi } from "vitest";

// The MySQL tables, as a MySQL install's adapter would load them.
vi.mock("../../../database/index", async () => {
  const { auditLog } = await import("../../../schemas/audit/mysql");
  const { users } = await import("../../../schemas/users/mysql");
  return { getDialectTables: () => ({ auditLog, users }) };
});

import { runInPluginTransactionFlow } from "../../../plugins/database/plugin-transaction-in-flow";
import { linkPluginTransaction } from "../../../plugins/database/plugin-transaction-link";
// Whether a person was deleted, read as nobody: the row's routing is under
// test here, not the deleted-people key.
vi.mock("../principal-digest", async importOriginal => ({
  ...(await importOriginal<typeof import("../principal-digest")>()),
  principalDigestTablesOf: () => ({}),
  readPrincipalDigests: async () => ({
    digest: () => "digest",
    isDeleted: async () => false,
  }),
}));

import { isWriteIntegrityFailure } from "../../../shared/write-integrity";
import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";
import { markHoldsDeletionLock } from "../principal-digest";

/** A driver error as Drizzle hands it on: wrapped, with the number on `cause`. */
function driverError(errno: number, message: string): Error {
  return Object.assign(new Error(`Failed query: ${message}`), {
    cause: Object.assign(new Error(message), { errno }),
  });
}

/** How MySQL reads the statements the writer sends. */
const MYSQL = new MySqlDialect();

/** A statement as sent, without the savepoint's generated name. */
function statementOf(query: SQL): string {
  return MYSQL.sqlToQuery(query)
    .sql.replace(/`[^`]*`/g, "")
    .trim();
}

/**
 * A handle the row may be written through: every statement it sends is
 * kept in `sent`, as its text without the savepoint's name, and every row
 * it inserts in `inserted`. The row's insert fails with `insertError`, and
 * the statement after the SAVEPOINT fails when `failSecond` is set. Its
 * `transaction` runs the work on the handle itself, as a pool handle's own
 * transaction would.
 */
function handle(insertError?: Error, failSecond = false) {
  const sent: string[] = [];
  const inserted: unknown[] = [];
  const tx = {
    execute: async (query: SQL) => {
      sent.push(statementOf(query));
      if (failSecond && sent.length === 2) {
        throw driverError(1305, "SAVEPOINT does not exist");
      }
      return [];
    },
    insert: () => ({
      values: async (row: unknown) => {
        if (insertError) throw insertError;
        inserted.push(row);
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

/** The row `CORE_ROW` is stored as, in the parts that name it. */
const STORED_ROW = expect.objectContaining({
  kind: "role-assigned",
  actorKind: "core",
  actorUserId: null,
});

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
    expect(sent).toEqual(["SAVEPOINT", "ROLLBACK TO SAVEPOINT"]);
  });

  it("goes on without a row that cannot be stored, rolled back to its savepoint", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const { tx, sent, write } = callerTransaction(unknownColumn);

    await expect(write.write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(sent).toEqual(["SAVEPOINT", "ROLLBACK TO SAVEPOINT"]);
  });

  it("stores the row and releases its savepoint", async () => {
    const { tx, sent, inserted, write } = callerTransaction();

    await expect(write.write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(inserted).toEqual([STORED_ROW]);
    expect(sent).toEqual(["SAVEPOINT", "RELEASE SAVEPOINT"]);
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
    expect(inserted).toEqual([STORED_ROW]);
    expect(sent).toEqual(["SAVEPOINT", "RELEASE SAVEPOINT"]);
  });
});

/** `h`'s handle as Drizzle's own transaction handle, with its `rollback`. */
function asDrizzleTransaction<H extends { tx: object }>(h: H): H {
  Object.assign(h.tx, {
    rollback: () => {
      throw new Error("rolled back");
    },
  });
  return h;
}

describe("a MySQL security row on Drizzle's own transaction handle, with no adapter transaction open", () => {
  it("is written in a savepoint of that transaction", async () => {
    const { tx, sent, inserted } = asDrizzleTransaction(handle());

    await expect(writer().write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(inserted).toEqual([STORED_ROW]);
    expect(sent).toEqual(["SAVEPOINT", "RELEASE SAVEPOINT"]);
  });

  it("lets a deadlock on its insert escape", async () => {
    const deadlock = driverError(1213, "Deadlock found");
    const { tx } = asDrizzleTransaction(handle(deadlock));

    await expect(writer().write(CORE_ROW, { tx })).rejects.toBe(deadlock);
  });
});

describe("a MySQL security row on a handle that is not the open transaction's", () => {
  it("stores the row through the handle's own transaction when no transaction is open", async () => {
    const { tx, sent, inserted } = handle();

    await expect(writer().write(CORE_ROW, { tx })).resolves.toBeUndefined();
    expect(inserted).toEqual([STORED_ROW]);
    expect(sent).toEqual([]);
  });

  it("stores the row through the handle's own transaction while another handle's is open", async () => {
    // The pool's handle, passed while the flow has a transaction open on
    // another: a savepoint sent through it could land on any connection.
    const { tx, sent, inserted } = handle();
    const other = handle();

    await expect(
      writer(other.tx, true).write(CORE_ROW, { tx })
    ).resolves.toBeUndefined();
    expect(inserted).toEqual([STORED_ROW]);
    expect(sent).toEqual([]);
    expect(other.sent).toEqual([]);
  });
});

describe("a security row naming a person, joined to the caller's transaction, in a plugin transaction holding the deleted-people lock", () => {
  /** A PostgreSQL adapter whose flow's open transaction owns `own`. */
  function postgresWriter(own: unknown) {
    const adapter = {
      dialect: "postgresql",
      getCapabilities: () => ({ dialect: "postgresql" }),
      transactionOpenInFlow: () => true,
      transactionInFlow: () => ({
        transaction: {},
        undone: () => false,
        runsOn: (executor: unknown) => executor === own,
      }),
    };
    return buildAuditLogWriter(
      name => (name === "adapter" ? adapter : undefined),
      { secrets: () => ["test-secret"] }
    );
  }

  /**
   * Run `work` in a plugin transaction's flow that holds the lock, the
   * transaction running its statements through `pluginTx`.
   */
  function inLockingPluginTransaction<T>(
    pluginTx: unknown,
    work: () => Promise<T>
  ): Promise<T> {
    const pluginHandle = {};
    linkPluginTransaction(
      pluginHandle,
      { getDrizzle: () => pluginTx } as unknown as TransactionContext,
      {
        assertOpen: () => {},
        track: work => Promise.resolve(work),
        started: () => 0,
        quiet: () => true,
        quiesce: async () => {},
        fail: () => {},
      },
      () => {}
    );
    markHoldsDeletionLock(pluginHandle);
    return runInPluginTransactionFlow(pluginHandle, work);
  }

  const NAMING_A_PERSON: AuditEvent = {
    kind: "role-assigned",
    actorKind: "core",
    targetPrincipal: { kind: "member", id: "m-1" },
    metadata: { roleId: "r", role: "editor" },
  };

  it("fails the change when `tx` is not that transaction, rather than write the row into the plugin's", async () => {
    const { tx, inserted } = handle();
    const plugin = handle();

    await expect(
      inLockingPluginTransaction(plugin.tx, () =>
        postgresWriter(plugin.tx).write(NAMING_A_PERSON, { tx })
      )
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      logContext: { reason: "audit-row-outside-its-transaction" },
    });
    expect(inserted).toEqual([]);
    expect(plugin.inserted).toEqual([]);
  });

  it("keeps writing a row naming no person through the caller's transaction", async () => {
    const { tx, inserted } = handle();
    const plugin = handle();

    await expect(
      inLockingPluginTransaction(plugin.tx, () =>
        postgresWriter(plugin.tx).write(CORE_ROW, { tx })
      )
    ).resolves.toBeUndefined();
    expect(inserted).toEqual([STORED_ROW]);
    expect(plugin.inserted).toEqual([]);
  });

  it("writes a row whose `tx` is the flow's own transaction there, unrefused", async () => {
    // `tx` is the plugin transaction's own: the row goes where it always
    // has, into that transaction, and is written.
    const { tx, inserted } = handle();

    await expect(
      inLockingPluginTransaction(tx, () =>
        postgresWriter(tx).write(NAMING_A_PERSON, { tx })
      )
    ).resolves.toBeUndefined();
    expect(inserted).toEqual([
      expect.objectContaining({ kind: "role-assigned", actorKind: "core" }),
    ]);
  });
});

/**
 * A handle on a server that refuses `SAVEPOINT` (TiDB): any statement sent
 * through it that sets one fails, as the server answers it.
 */
function refusingSavepoints(insertError?: Error) {
  const h = handle(insertError);
  const execute = h.tx.execute;
  h.tx.execute = async (query: SQL) => {
    if (statementOf(query).startsWith("SAVEPOINT")) {
      throw driverError(
        1235,
        "This version of TiDB doesn't yet support 'SAVEPOINT'"
      );
    }
    return execute(query);
  };
  return h;
}

/**
 * The transaction context the adapter hands a change's work, over `h`'s
 * handle: with its own savepoint methods, kept in `calls`, where the server
 * takes them, and none where it does not, as the MySQL adapter builds it.
 */
function contextOver(h: { tx: object }, takesSavepoints: boolean) {
  const calls: string[] = [];
  const own = takesSavepoints
    ? {
        savepoint: async () => {
          calls.push("savepoint");
        },
        rollbackToSavepoint: async () => {
          calls.push("rollback");
        },
        releaseSavepoint: async () => {
          calls.push("release");
        },
      }
    : {};
  return { context: { getDrizzle: () => h.tx, ...own }, calls };
}

describe("a strict row handed a transaction that takes no savepoints (TiDB)", () => {
  it("is written as it is, setting no savepoint", async () => {
    const h = refusingSavepoints();
    const { context } = contextOver(h, false);

    await expect(
      writer(h.tx).write(CORE_ROW, { tx: context, strict: true })
    ).resolves.toBeUndefined();
    expect(h.inserted).toEqual([STORED_ROW]);
    expect(h.sent).toEqual([]);
  });

  it("keeps the change without a row the log behind the code cannot store", async () => {
    // A failed insert undoes only itself there: the transaction goes on.
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const h = refusingSavepoints(unknownColumn);
    const { context } = contextOver(h, false);

    await expect(
      writer(h.tx).write(CORE_ROW, { tx: context, strict: true })
    ).resolves.toBeUndefined();
    expect(h.sent).toEqual([]);
  });

  it("fails the change for any other refusal of the row", async () => {
    const tooLong = driverError(1406, "Data too long for column 'reason'");
    const h = refusingSavepoints(tooLong);
    const { context } = contextOver(h, false);

    const failed = await writer(h.tx)
      .write(CORE_ROW, { tx: context, strict: true })
      .then(
        () => undefined,
        (error: unknown) => error
      );
    expect(failed).toBe(tooLong);
    expect(isWriteIntegrityFailure(failed)).toBe(false);
  });

  it.each([
    [1213, "Deadlock found"],
    [1205, "Lock wait timeout exceeded"],
  ])(
    "fails the change as a write that cannot be kept on a %s, which may have ended the transaction",
    async (errno, message) => {
      const ended = driverError(errno, message);
      const h = refusingSavepoints(ended);
      const { context } = contextOver(h, false);

      const failed = await writer(h.tx)
        .write(CORE_ROW, { tx: context, strict: true })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(failed).toBe(ended);
      expect(isWriteIntegrityFailure(failed)).toBe(true);
    }
  );
});

describe("a strict row handed a transaction that takes savepoints", () => {
  it("is written in the context's own savepoint, sending none through the handle", async () => {
    const h = handle();
    const { context, calls } = contextOver(h, true);

    await expect(
      writer(h.tx).write(CORE_ROW, { tx: context, strict: true })
    ).resolves.toBeUndefined();
    expect(h.inserted).toEqual([STORED_ROW]);
    expect(calls).toEqual(["savepoint", "release"]);
    expect(h.sent).toEqual([]);
  });

  it("rolls the row a log behind the code cannot store back to that savepoint, keeping the change", async () => {
    const unknownColumn = driverError(1054, "Unknown column 'agent_name'");
    const h = handle(unknownColumn);
    const { context, calls } = contextOver(h, true);

    await expect(
      writer(h.tx).write(CORE_ROW, { tx: context, strict: true })
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["savepoint", "rollback", "release"]);
  });
});
