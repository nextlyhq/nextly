/**
 * What the rule does that a real database can't be made to show on demand:
 *
 * - a job that keeps changing between the rule's read and its write: every
 *   conditional write matches nothing, the rule reads again a few times, and
 *   then refuses with the `changed` reason, which a client reads to know to
 *   try again;
 * - the order of its precondition: a caller who may not manage background
 *   jobs is refused before the job is even read, through the one decision
 *   every door asks;
 * - a write that finds the job changed writes no activity row: the row
 *   records what happened, never what was asked.
 */
import { describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";

/** The one decision, answering as `allowed` says; real everywhere else. */
const allowed = { now: true };
vi.mock("../../../auth/middleware", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../../auth/middleware")>();
  return {
    ...real,
    authorizeCallerForAny: vi.fn(async (caller: AuthContext) =>
      allowed.now
        ? caller
        : { statusCode: 403, success: false, message: "Forbidden" }
    ),
  };
});

import { container } from "../../../di/container";
import { NextlyError } from "../../../errors";
import {
  cancelJob,
  retryJob,
  type JobPersonActionDeps,
} from "../job-person-actions";
import { defineJob } from "../job-registry";
import type { JobRow, JobsTx } from "../jobs-repository";
import type { RowLockServer } from "../../../shared/lib/row-lock";
import type { SelectOptions } from "@nextlyhq/adapter-drizzle/types";

const NOW = new Date("2026-01-01T00:00:00.000Z");

/** A job in `state`, as the rule reads it. */
function job(state: JobRow["state"]): JobRow {
  return {
    id: "j1",
    slug: "test:changing",
    input: null,
    state,
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
    attemptCount: 1,
    nextAttemptAt: null,
    lockedBy: null,
    lockedUntil: null,
    lastError: "boom",
    cancelRequestedAt: null,
    personActions: null,
    releasedDedupeKey: null,
    errorFingerprint: null,
    stuckSince: null,
    alertedFingerprint: null,
    alertedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/**
 * A database whose job always reads as `state` and whose writes never land,
 * on a server described by `rowLock`.
 */
function changing(
  state: JobRow["state"],
  rowLock: RowLockServer = { dialect: "postgresql" }
) {
  const updateCount = vi.fn(async () => 0);
  // Each read, by the table it read.
  const reads: string[] = [];
  // The options of each read of the people table.
  const userReads: (SelectOptions | undefined)[] = [];
  const handle: JobsTx = {
    insert: async <T>() => undefined as T,
    select: async <T>(table: string, options?: SelectOptions) => {
      reads.push(table);
      if (table === "users") userReads.push(options);
      return [job(state)] as T[];
    },
    update: async <T>() => [] as T[],
    delete: async () => 0,
    updateCount,
    // These cases never reach a write that needs the Drizzle handle: every
    // write in them matches nothing. A read of it fails the case loudly.
    getDrizzle: <T>(): T => {
      throw new Error("this fake has no Drizzle handle");
    },
  };
  const deps: JobPersonActionDeps = {
    db: {
      ...handle,
      // The action's transaction, on the same fake: every write in it
      // matches nothing.
      transaction: fn => fn(handle),
    },
    registry: { get: () => undefined },
    runAs: { findUser: async () => null, listRoleSlugs: async () => [] },
    alerts: { cancelled: async () => {} },
    rowLock,
    now: () => NOW,
  };
  return { deps, updateCount, reads, userReads };
}

const call = { id: "j1", caller: null, actor: undefined };

describe("a job that keeps changing under the action", () => {
  for (const [name, action, state] of [
    ["Retry", retryJob, "failed"],
    ["Cancel", cancelJob, "pending"],
  ] as const) {
    it(`${name} tries again, then refuses with the changed reason`, async () => {
      const { deps, updateCount } = changing(state);
      const error = await action(deps, call).then(
        () => null,
        (thrown: unknown) => thrown
      );
      expect(NextlyError.is(error)).toBe(true);
      expect(error).toMatchObject({
        code: "CONFLICT",
        publicData: { reason: "changed" },
      });
      // The control: it did try to write, more than once, before refusing,
      // so the refusal is the retry loop's and not an earlier one.
      expect(updateCount.mock.calls.length).toBeGreaterThan(1);
    });
  }
});

describe("a caller who may not manage background jobs", () => {
  const caller = { userId: "u1", authMethod: "session" } as AuthContext;

  for (const [name, action] of [
    ["Retry", retryJob],
    ["Cancel", cancelJob],
  ] as const) {
    it(`is refused by ${name} before the job is read`, async () => {
      allowed.now = false;
      const { deps, reads } = changing("failed");
      await expect(
        action(deps, { id: "j1", caller, actor: undefined })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(reads).toEqual([]);

      // The control: allowed, the same call reads the job.
      allowed.now = true;
      const control = changing("failed");
      await action(control.deps, {
        id: "j1",
        caller,
        actor: undefined,
      }).catch(() => undefined);
      expect(control.reads).toContain("nextly_jobs");
    });
  }
});

describe("the lock on who acted", () => {
  // The existence check's strength, from the one policy: shared where the
  // server accepts it, `FOR UPDATE` on a MySQL server that rejects
  // `FOR SHARE` or whose variant is not known yet, none on SQLite.
  for (const [server, lock] of [
    [{ dialect: "postgresql" }, { forShare: true }],
    [{ dialect: "mysql", sharedRowLock: true }, { forShare: true }],
    [{ dialect: "mysql", sharedRowLock: false }, { forUpdate: true }],
    [{ dialect: "mysql" }, { forUpdate: true }],
    [{ dialect: "sqlite" }, {}],
  ] as const) {
    it(`takes the policy's strength on ${JSON.stringify(server)}`, async () => {
      const { deps, userReads } = changing("failed", server);
      await retryJob(deps, {
        id: "j1",
        caller: null,
        actor: { type: "user", id: "u1" },
      }).catch(() => undefined);
      expect(userReads.length).toBeGreaterThan(0);
      for (const options of userReads) {
        expect(options?.forShare).toBe(
          "forShare" in lock ? lock.forShare : undefined
        );
        expect(options?.forUpdate).toBe(
          "forUpdate" in lock ? lock.forUpdate : undefined
        );
      }
    });
  }
});

describe("the person's activity row", () => {
  /** The activity log the host registered, recording every row it is handed. */
  function activityLog() {
    const rows: unknown[] = [];
    container.register("activityLogService", () => ({
      logActivityInTx: async (_tx: unknown, row: unknown) => {
        rows.push(row);
      },
    }));
    return rows;
  }

  const person = {
    id: "j1",
    caller: null,
    actor: { type: "user" as const, id: "u1" },
  };

  for (const [name, action, state] of [
    ["Retry", retryJob, "failed"],
    ["Cancel", cancelJob, "pending"],
  ] as const) {
    it(`is not written by a ${name} whose every write found the job changed`, async () => {
      const rows = activityLog();
      try {
        const { deps, updateCount } = changing(state);
        await expect(action(deps, person)).rejects.toMatchObject({
          publicData: { reason: "changed" },
        });
        expect(updateCount).toHaveBeenCalled();
        expect(rows).toEqual([]);
      } finally {
        container.clear();
      }
    });
  }

  it("is written once by a Retry whose write lands, the control", async () => {
    const rows = activityLog();
    try {
      const { deps, updateCount } = changing("failed");
      updateCount.mockResolvedValueOnce(1);
      const handle = await deps.db.transaction(async tx => tx);
      Object.assign(handle, { getDrizzle: <T>(): T => ({}) as T });
      await retryJob(deps, person);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        collection: "background-jobs",
        entryId: "j1",
        metadata: { operation: "retried", attempts: 1 },
      });
    } finally {
      container.clear();
    }
  });
});

describe("Retry now, on a Stuck job", () => {
  const HOUR = 60 * 60 * 1000;
  const sweepDefinition = defineJob({
    slug: "test:sweep",
    sweep: true,
    handler: async (_input: null) => {},
  });

  /** The rule's deps over a Stuck sweep read as `over` says; writes count. */
  function stuck(over: Partial<JobRow>) {
    const updateCount = vi.fn(async () => 0);
    const read: JobRow = {
      ...job("pending"),
      slug: "test:sweep",
      dedupeKey: "sweep:test:sweep",
      attemptCount: 5,
      stuckSince: new Date(NOW.getTime() - HOUR),
      nextAttemptAt: new Date(NOW.getTime() + HOUR),
      ...over,
    };
    const handle: JobsTx = {
      insert: async <T>() => undefined as T,
      select: async <T>() => [read] as T[],
      update: async <T>() => [] as T[],
      delete: async () => 0,
      updateCount,
      getDrizzle: <T>(): T => {
        throw new Error("this fake has no Drizzle handle");
      },
    };
    const deps: JobPersonActionDeps = {
      db: { ...handle, transaction: fn => fn(handle) },
      // A sweep: Retry of a sweep that is not Stuck is refused.
      registry: { get: () => sweepDefinition },
      runAs: { findUser: async () => null, listRoleSlugs: async () => [] },
      alerts: { cancelled: async () => {} },
      rowLock: { dialect: "postgresql" },
      now: () => NOW,
    };
    return { deps, updateCount };
  }

  it("is allowed on a Stuck sweep: it writes", async () => {
    const { deps, updateCount } = stuck({});
    // The fake's writes match nothing, so the rule ends refusing `changed`;
    // what is asserted is that it tried to write, rather than refusing a
    // sweep before reading its state.
    await expect(retryJob(deps, call)).rejects.toMatchObject({
      publicData: { reason: "changed" },
    });
    expect(updateCount).toHaveBeenCalled();
  });

  it("refuses Retry now of a Stuck job whose run-as person is gone or deactivated, writing nothing", async () => {
    // The runner would refuse to run it as either, so Retry now would only
    // charge an attempt and end the job failed without its handler running.
    const gone = stuck({ runAsUserId: "u-gone" });
    await expect(retryJob(gone.deps, call)).rejects.toMatchObject({
      code: "CONFLICT",
      publicData: { reason: "run-as-missing" },
    });
    expect(gone.updateCount).not.toHaveBeenCalled();

    const inactive = stuck({ runAsUserId: "u-off" });
    inactive.deps.runAs = {
      findUser: async id => ({ id, isActive: false }),
      listRoleSlugs: async () => [],
    };
    await expect(retryJob(inactive.deps, call)).rejects.toMatchObject({
      code: "CONFLICT",
      publicData: { reason: "run-as-inactive" },
    });
    expect(inactive.updateCount).not.toHaveBeenCalled();
  });

  it("refuses a sweep that is not Stuck, as before (the control)", async () => {
    const { deps, updateCount } = stuck({ stuckSince: null, state: "failed" });
    await expect(retryJob(deps, call)).rejects.toMatchObject({
      publicData: { reason: "sweep" },
    });
    expect(updateCount).not.toHaveBeenCalled();
  });

  it("refuses while a runner is trying it, in plain words, writing nothing", async () => {
    const { deps, updateCount } = stuck({
      lockedBy: "runner-1",
      lockedUntil: new Date(NOW.getTime() + 30_000),
    });
    await expect(retryJob(deps, call)).rejects.toMatchObject({
      code: "CONFLICT",
      publicData: { reason: "running" },
      publicMessage:
        "This job is being tried right now. Wait for this try to finish.",
    });
    expect(updateCount).not.toHaveBeenCalled();
  });

  it("still writes for a Stuck job its slow schedule already made due, so a failure of that try is reported", async () => {
    // Due an hour ago and reported: the person's ask must clear the record
    // of the report, or a failure of the try they asked for stays silent.
    // On a scheduler that calls the jobs route rarely, a Stuck job is due
    // for most of each hour, so this is the usual case, not a corner.
    const { deps, updateCount } = stuck({
      nextAttemptAt: new Date(NOW.getTime() - HOUR),
      alertedFingerprint: "0123456789abcdef",
      alertedAt: new Date(NOW.getTime() - 2 * HOUR),
    });
    await expect(retryJob(deps, call)).rejects.toMatchObject({
      publicData: { reason: "changed" },
    });
    expect(updateCount).toHaveBeenCalled();
  });

  it("changes nothing for a Stuck job already due with nothing on record as reported (a repeat)", async () => {
    const { deps, updateCount } = stuck({ nextAttemptAt: null });
    const answer = await retryJob(deps, call);
    expect(answer.message).toBe(
      "This job is already due to run on the next pass."
    );
    expect(updateCount).not.toHaveBeenCalled();
  });
});
