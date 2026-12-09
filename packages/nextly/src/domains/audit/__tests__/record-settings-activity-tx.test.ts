/**
 * A settings row handed its change's transaction is written in it, and a
 * failure to write it reaches the change; the site's own change is recorded
 * as the System, never as the actor it was handed.
 *
 * A person's change recorded strictly (`recordSettingsActivityIn`) writes its
 * row under the transaction's own savepoint, never a nested transaction: a
 * row the log refuses for any reason but a missing column refuses the
 * change, and a log behind the code keeps the change with a warning.
 *
 * A run recorded as one (`run`) is always a row of its own, never counted
 * into a system run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import { isWriteIntegrityFailure } from "../../../shared/write-integrity";
import {
  recordSettingsActivity,
  recordSettingsActivityIn,
} from "../record-settings-activity";
import { countRunWrite, currentSystemRun } from "../system-run";

vi.mock("../system-run", async importOriginal => ({
  ...(await importOriginal<typeof import("../system-run")>()),
  currentSystemRun: vi.fn(() => undefined),
  countRunWrite: vi.fn(async () => {}),
}));

const service = {
  logActivity: vi.fn(async (_row: unknown) => {}),
  logActivityOrThrow: vi.fn(async (_row: unknown) => {}),
  logActivityInTx: vi.fn(async (_tx: unknown, _row: unknown) => {}),
};

beforeEach(() => {
  container.register("activityLogService", () => service);
});

afterEach(() => {
  container.clear();
  vi.clearAllMocks();
});

const input = {
  action: "update" as const,
  collection: "webhooks" as const,
  entityId: "w1",
  entityTitle: "Orders",
  changedFields: ["enabled"],
  actor: { type: "user" as const, id: "u1" },
};

describe("recordSettingsActivity with the change's transaction", () => {
  it("writes the row through the transaction it is handed, and nowhere else", async () => {
    const tx = { marker: "the change's transaction" };
    await recordSettingsActivity(input, { tx });
    expect(service.logActivityInTx).toHaveBeenCalledTimes(1);
    expect(service.logActivityInTx.mock.calls[0]?.[0]).toBe(tx);
    expect(service.logActivity).not.toHaveBeenCalled();
    expect(service.logActivityOrThrow).not.toHaveBeenCalled();
  });

  it("lets a failed write reach the change, so the change rolls back with it", async () => {
    service.logActivityInTx.mockRejectedValueOnce(new Error("insert refused"));
    await expect(recordSettingsActivity(input, { tx: {} })).rejects.toThrow(
      "insert refused"
    );
  });

  it("writes after the change, as it always did, when handed no transaction", async () => {
    await recordSettingsActivity(input);
    expect(service.logActivity).toHaveBeenCalledTimes(1);
    expect(service.logActivityInTx).not.toHaveBeenCalled();
  });

  it("records the site's own change as the System, whoever it was handed", async () => {
    await recordSettingsActivity(
      { ...input, actor: { type: "user", id: "u1" }, bySite: true },
      { tx: {} }
    );
    expect(service.logActivityInTx.mock.calls[0]?.[1]).toMatchObject({
      actorType: "system",
      userId: "system",
    });
  });
});

/** A transaction context that records what was asked of it. */
function context(options: { savepoints?: boolean } = {}) {
  const calls: string[] = [];
  const drizzle = { marker: "the context's own handle" };
  const base = {
    getDrizzle: () => drizzle,
    transaction: vi.fn(async () => {
      calls.push("transaction");
    }),
  };
  const savepoints = {
    savepoint: async (name: string) => {
      calls.push(`savepoint ${name.replace(/_\d+$/, "")}`);
    },
    rollbackToSavepoint: async () => {
      calls.push("rollback");
    },
    releaseSavepoint: async () => {
      calls.push("release");
    },
  };
  return {
    tx: options.savepoints === false ? base : { ...base, ...savepoints },
    calls,
    drizzle,
  };
}

/** An error as a driver reports a column the table does not have. */
function missingColumn(): Error {
  return Object.assign(new Error("query failed"), {
    cause: Object.assign(
      new Error(
        'column "entry_title" of relation "activity_log" does not exist'
      ),
      { code: "42703" }
    ),
  });
}

describe("recordSettingsActivityIn, a person's change recorded strictly", () => {
  const saved = getNextlyLogger();
  afterEach(() => setNextlyLogger(saved));

  it("writes the row under the context's own savepoint, through its own handle, never a nested transaction", async () => {
    const { tx, calls, drizzle } = context();
    await recordSettingsActivityIn(tx, input);
    expect(calls).toEqual(["savepoint nextly_activity_row", "release"]);
    expect(service.logActivityInTx).toHaveBeenCalledTimes(1);
    expect(service.logActivityInTx.mock.calls[0]?.[0]).toBe(drizzle);
    expect(tx.transaction).not.toHaveBeenCalled();
  });

  it("refuses the change when the row is refused for any reason but a missing column, after undoing the row alone", async () => {
    const { tx, calls } = context();
    service.logActivityInTx.mockRejectedValueOnce(
      Object.assign(new Error("relation does not exist"), { code: "42P01" })
    );
    await expect(recordSettingsActivityIn(tx, input)).rejects.toThrow(
      "relation does not exist"
    );
    expect(calls).toEqual([
      "savepoint nextly_activity_row",
      "rollback",
      "release",
    ]);
  });

  it("keeps the change when the log is behind the code, and says so with the code, never the database's words", async () => {
    const warnings: object[] = [];
    setNextlyLogger({
      error: () => {},
      warn: payload => warnings.push(payload as object),
      info: () => {},
      debug: () => {},
    });
    const { tx, calls } = context();
    service.logActivityInTx.mockRejectedValueOnce(missingColumn());
    await expect(recordSettingsActivityIn(tx, input)).resolves.toBeUndefined();
    expect(calls).toContain("rollback");
    // Picked by kind: a worker shared with other files may hand this logger
    // a warning of theirs too.
    const lost = warnings.filter(
      warning => (warning as { kind?: unknown }).kind === "activity-row-lost"
    );
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({
      collection: "webhooks",
      entityId: "w1",
    });
    expect(JSON.stringify(warnings)).not.toContain("entry_title");
  });

  it("refuses the change when its savepoint is gone with the transaction, whatever the cause", async () => {
    const { tx } = context();
    const failing = {
      ...tx,
      rollbackToSavepoint: async () => {
        throw new Error("no such savepoint");
      },
    };
    service.logActivityInTx.mockRejectedValueOnce(missingColumn());
    const error = await recordSettingsActivityIn(failing, input).catch(
      (thrown: unknown) => thrown
    );
    expect(isWriteIntegrityFailure(error)).toBe(true);
  });

  it("writes plainly where the server takes no savepoints, and refuses on any failure but a missing column", async () => {
    const { tx, calls } = context({ savepoints: false });
    service.logActivityInTx.mockRejectedValueOnce(new Error("deadlock"));
    await expect(recordSettingsActivityIn(tx, input)).rejects.toThrow(
      "deadlock"
    );
    expect(calls).toEqual([]);
  });

  it("writes nothing for an actor it names no one by, nor where the host keeps no log", async () => {
    const { tx } = context();
    await recordSettingsActivityIn(tx, { ...input, actor: null });
    expect(service.logActivityInTx).not.toHaveBeenCalled();
    container.clear();
    await recordSettingsActivityIn(tx, input);
    expect(service.logActivityInTx).not.toHaveBeenCalled();
  });
});

describe("recordSettingsActivity with a run's own row", () => {
  /** A system run open around the write, as an import or a job holds one. */
  function insideASystemRun(): void {
    vi.mocked(currentSystemRun).mockReturnValue({
      id: "run-1",
    } as ReturnType<typeof currentSystemRun>);
  }

  afterEach(() => vi.mocked(currentSystemRun).mockReturnValue(undefined));

  it("writes a run as its own row with the action run, even inside a system run", async () => {
    insideASystemRun();
    await recordSettingsActivity({
      ...input,
      action: "run",
      collection: "operation-runs",
      changedFields: undefined,
      metadata: { operation: "posts.publish", outcome: "done" },
    });
    expect(countRunWrite).not.toHaveBeenCalled();
    expect(service.logActivity).toHaveBeenCalledTimes(1);
    expect(service.logActivity.mock.calls[0]?.[0]).toMatchObject({
      action: "run",
      collection: "operation-runs",
      subjectKind: "settings",
    });
  });

  it("counts a settings change made inside a system run into it, as before (control)", async () => {
    insideASystemRun();
    await recordSettingsActivity(input);
    expect(countRunWrite).toHaveBeenCalledTimes(1);
    expect(service.logActivity).not.toHaveBeenCalled();
  });
});
