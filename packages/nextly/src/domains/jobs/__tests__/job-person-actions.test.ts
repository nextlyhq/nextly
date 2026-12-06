/**
 * The one refusal a real database can't be made to give on demand: a job that
 * keeps changing between the rule's read and its write. Every conditional
 * write matches nothing, the rule reads again a few times, and then refuses
 * with the `changed` reason, which a client reads to know to try again.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors";
import {
  cancelJob,
  retryJob,
  type JobPersonActionDeps,
} from "../job-person-actions";
import type { JobRow } from "../jobs-repository";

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
  const deps: JobPersonActionDeps = {
    db: {
      insert: async () => undefined as never,
      select: async <T>() => [job(state)] as T[],
      update: async () => [],
      delete: async () => 0,
      updateCount,
      transaction: async () => undefined as never,
    },
    registry: { get: () => undefined },
    runAs: { findUser: async () => null, listRoleSlugs: async () => [] },
    alerts: { cancelled: async () => {} },
    now: () => NOW,
  };
  return { deps, updateCount };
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
