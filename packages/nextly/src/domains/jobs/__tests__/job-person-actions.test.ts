/**
 * What the rule does that a real database can't be made to show on demand:
 *
 * - a job that keeps changing between the rule's read and its write: every
 *   conditional write matches nothing, the rule reads again a few times, and
 *   then refuses with the `changed` reason, which a client reads to know to
 *   try again;
 * - the order of its precondition: a caller who may not manage background
 *   jobs is refused before the job is even read, through the one decision
 *   every door asks.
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

import { NextlyError } from "../../../errors";
import {
  cancelJob,
  retryJob,
  type JobPersonActionDeps,
} from "../job-person-actions";
import type { JobRow, JobsTx } from "../jobs-repository";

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
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** A database whose job always reads as `state` and whose writes never land. */
function changing(state: JobRow["state"]) {
  const updateCount = vi.fn(async () => 0);
  // Each read of the job, by the table it read.
  const reads: string[] = [];
  const handle: JobsTx = {
    insert: async <T>() => undefined as T,
    select: async <T>(table: string) => {
      reads.push(table);
      return [job(state)] as T[];
    },
    update: async <T>() => [] as T[],
    delete: async () => 0,
    updateCount,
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
    now: () => NOW,
  };
  return { deps, updateCount, reads };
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
