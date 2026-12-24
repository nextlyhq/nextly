/**
 * A recurring job that keeps failing: it becomes Stuck instead of failing for
 * good, keeps its row and its dedupe key, is tried on a slow schedule, and is
 * reported once.
 *
 * Driven against an in-memory store and a fake clock, over many passes. The
 * store applies each recorded outcome as the repository does, so what is under
 * test is the runner's decision on each pass; the repository's own writes are
 * checked below against a database fake that records them, and against real
 * databases in `stuck-jobs.integration.test.ts`.
 *
 * @module domains/jobs/__tests__/stuck-jobs.test
 */
import { describe, expect, it, vi } from "vitest";

import type { FailedJob, JobFailureAlerts } from "../job-failed-notice";
import { JobRegistry, defineJob } from "../job-registry";
import { jobErrorFingerprint } from "../job-stuck";
import {
  JobsRepository,
  type FinalizeInput,
  type JobRow,
  type JobsDatabase,
} from "../jobs-repository";
import { runSweepNow, sweepDedupeKey } from "../jobs-runner";
import { runJobs, type JobsStore } from "../run-jobs";
import { UnrecoverableJobError } from "../unrecoverable-job-error";

const START = new Date("2026-03-01T00:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SLUG = "test:report";

function row(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "j1",
    slug: SLUG,
    input: null,
    state: "pending",
    runAt: null,
    runAsUserId: null,
    dedupeKey: sweepDedupeKey(SLUG),
    attemptCount: 0,
    nextAttemptAt: null,
    lockedBy: null,
    lockedUntil: null,
    lastError: null,
    cancelRequestedAt: null,
    personActions: null,
    releasedDedupeKey: null,
    errorFingerprint: null,
    stuckSince: null,
    alertedFingerprint: null,
    alertedAt: null,
    createdAt: START,
    updatedAt: START,
    ...over,
  };
}

/**
 * The jobs table in memory: due rows by the repository's rule, and each
 * recorded outcome applied to its row as the repository writes it.
 */
function memoryStore(
  rows: JobRow[]
): JobsStore & { finalized: FinalizeInput[] } {
  const finalized: FinalizeInput[] = [];
  const find = (id: string): JobRow => {
    const found = rows.find(r => r.id === id);
    if (found === undefined) throw new Error(`no row ${id}`);
    return found;
  };
  const due = (r: JobRow, now: Date): boolean =>
    r.state === "pending" &&
    (r.runAt === null || r.runAt <= now) &&
    (r.nextAttemptAt === null || r.nextAttemptAt <= now);
  return {
    finalized,
    findDue: async ({ now }) =>
      rows.filter(r => due(r, now)).map(r => ({ ...r })),
    claimForRun: async (id, _runner, now) => {
      const r = find(id);
      return due(r, now)
        ? { kind: "claimed", job: { ...r } }
        : { kind: "none" };
    },
    markAttempt: async (id, _runner, attemptCount) => {
      find(id).attemptCount = attemptCount;
      return true;
    },
    renewLease: async () => true,
    confirmStart: async () => "held",
    cancelBeforeStart: async () => true,
    finalizeOutcome: async input => {
      finalized.push(input);
      const r = find(input.id);
      r.lastError = input.lastError;
      r.nextAttemptAt = input.nextAttemptAt;
      if (input.errorFingerprint !== undefined) {
        r.errorFingerprint = input.errorFingerprint;
      }
      if (input.alerted !== undefined) {
        r.alertedFingerprint = input.alerted.fingerprint;
        r.alertedAt = input.alerted.at;
      }
      if (input.outcome === "stuck")
        r.stuckSince = input.stuckSince ?? input.now;
      if (input.outcome === "done" || input.outcome === "failed") {
        r.state = input.outcome;
        r.dedupeKey = null;
      }
      if (input.outcome === "done") {
        r.stuckSince = null;
        r.errorFingerprint = null;
        r.alertedFingerprint = null;
        r.alertedAt = null;
      }
      return input.outcome;
    },
    forgetReport: async ({ id, fingerprint }) => {
      const r = find(id);
      if (r.alertedFingerprint === fingerprint) r.alertedFingerprint = null;
    },
  };
}

/** The failure alert, recording what the runner told it. */
function alertsSpy() {
  const failed: Array<{ job: FailedJob; error: string }> = [];
  const alerts: JobFailureAlerts = {
    failed: vi.fn(async (job: FailedJob, error: string) => {
      failed.push({ job, error });
    }),
    earlierFailures: vi.fn(async () => [
      { subjectId: "work:x", occurrence: "j1@earlier" },
    ]),
    finished: vi.fn(async () => {}),
    cancelled: vi.fn(async () => {}),
  };
  return { alerts, failed };
}

const noContentApi = new Proxy({} as never, {
  get: () => () => {
    throw new Error("content API not stubbed");
  },
});

/** A sweep whose handler throws `failure.error` while it is set. */
function failingSweep(over: Parameters<typeof defineJob>[0]["retry"] = {}) {
  const failure: { error: Error | null } = {
    error: new Error("Not found."),
  };
  const registry = new JobRegistry();
  registry.register(
    defineJob({
      slug: SLUG,
      sweep: true,
      retry: over,
      handler: async (_input: null) => {
        if (failure.error !== null) throw failure.error;
      },
    })
  );
  return { registry, failure };
}

/** One pass at `at`, its jitter pinned to the middle. */
function pass(
  store: JobsStore,
  registry: JobRegistry,
  alerts: JobFailureAlerts,
  at: Date
) {
  return runJobs({
    store,
    registry,
    runAs: { findUser: async () => null, listRoleSlugs: async () => [] },
    contentApi: noContentApi,
    failureAlerts: alerts,
    now: () => at,
    random: () => 0.5,
  });
}

/** Run passes every `stepMs` from `from`, `count` times; the last instant. */
async function passes(
  store: JobsStore,
  registry: JobRegistry,
  alerts: JobFailureAlerts,
  from: Date,
  count: number,
  stepMs: number
): Promise<Date> {
  let at = from;
  for (let n = 0; n < count; n += 1) {
    at = new Date(from.getTime() + n * stepMs);
    await pass(store, registry, alerts, at);
  }
  return at;
}

describe("a sweep that runs out of attempts", () => {
  it("becomes Stuck, keeps its row and its key, and is reported once", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry } = failingSweep();
    const { alerts, failed } = alertsSpy();

    // Twelve passes, five minutes apart: the four back-off waits (at most
    // four minutes with the 30 s base) all fit, so the fifth pass spends the
    // last attempt.
    await passes(store, registry, alerts, START, 12, 5 * MINUTE);

    expect(job.attemptCount).toBe(5);
    expect(job.state).toBe("pending");
    expect(job.dedupeKey).toBe(sweepDedupeKey(SLUG));
    expect(job.stuckSince).toEqual(new Date(START.getTime() + 20 * MINUTE));
    // Tried again an hour after it became Stuck (the jitter pinned mid-way).
    expect(job.nextAttemptAt).toEqual(new Date(START.getTime() + 80 * MINUTE));
    expect(store.finalized.map(f => f.outcome)).toEqual([
      "retry",
      "retry",
      "retry",
      "retry",
      "stuck",
    ]);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.job).toMatchObject({ id: "j1", stuck: true });
    expect(job.alertedFingerprint).toBe(
      jobErrorFingerprint(SLUG, "Error", "Not found.")
    );
  });

  it("is tried once an hour while Stuck, and the same error is not reported again", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry } = failingSweep();
    const { alerts, failed } = alertsSpy();
    await passes(store, registry, alerts, START, 5, 5 * MINUTE);
    expect(failed).toHaveLength(1);

    // Passes every five minutes for three hours: an attempt only when the
    // hour is up.
    await passes(
      store,
      registry,
      alerts,
      new Date(START.getTime() + 25 * MINUTE),
      36,
      5 * MINUTE
    );
    expect(job.attemptCount).toBe(8);
    expect(store.finalized.slice(5).map(f => f.outcome)).toEqual([
      "stuck",
      "stuck",
      "stuck",
    ]);
    expect(failed).toHaveLength(1);
  });

  it("reports a changed error only once a day has passed since the last report", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry, failure } = failingSweep();
    const { alerts, failed } = alertsSpy();
    await passes(store, registry, alerts, START, 5, 5 * MINUTE);
    const stuckAt = job.stuckSince ?? START;

    // A different error two hours on: under a day since the report.
    failure.error = new Error("connect ECONNREFUSED 10.0.0.4:5432");
    await pass(store, registry, alerts, new Date(stuckAt.getTime() + 2 * HOUR));
    expect(failed).toHaveLength(1);

    // Another changed error 25 hours after the report: reported.
    failure.error = new Error("permission denied for table pages");
    await pass(
      store,
      registry,
      alerts,
      new Date(stuckAt.getTime() + 25 * HOUR)
    );
    expect(failed).toHaveLength(2);
    expect(failed[1]?.error).toBe("permission denied for table pages");
  });

  it("reports a failure after a person's Retry now", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry } = failingSweep();
    const { alerts, failed } = alertsSpy();
    await passes(store, registry, alerts, START, 5, 5 * MINUTE);
    expect(failed).toHaveLength(1);

    // What Retry now writes (`makeStuckDueNow`): due at once, nothing on
    // record as reported.
    job.nextAttemptAt = null;
    job.alertedFingerprint = null;
    await pass(
      store,
      registry,
      alerts,
      new Date(START.getTime() + 30 * MINUTE)
    );
    expect(failed).toHaveLength(2);
    expect(job.stuckSince).toEqual(new Date(START.getTime() + 20 * MINUTE));
  });

  it("is cleared by a success, which closes its alert", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry, failure } = failingSweep();
    const { alerts } = alertsSpy();
    await passes(store, registry, alerts, START, 5, 5 * MINUTE);

    failure.error = null;
    await pass(store, registry, alerts, new Date(START.getTime() + 2 * HOUR));
    expect(job).toMatchObject({
      state: "done",
      stuckSince: null,
      alertedFingerprint: null,
    });
    expect(alerts.finished).toHaveBeenCalledWith(
      expect.objectContaining({ id: "j1", reported: true }),
      [{ subjectId: "work:x", occurrence: "j1@earlier" }]
    );
  });

  it("takes back the record of a report the alert could not record, so the next failure reports it", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry } = failingSweep();
    const { alerts, failed } = alertsSpy();
    // The notices write fails once (logged inside the alert), as it does
    // while the database is briefly unreachable.
    vi.mocked(alerts.failed).mockImplementationOnce(async (stuck, error) => {
      failed.push({ job: stuck, error });
      return false;
    });
    await passes(store, registry, alerts, START, 5, 5 * MINUTE);
    expect(failed).toHaveLength(1);
    expect(job.stuckSince).not.toBeNull();
    expect(job.alertedFingerprint).toBeNull();

    // The hourly try fails the same way: reported now, rather than passing
    // as already told.
    await pass(store, registry, alerts, new Date(START.getTime() + 2 * HOUR));
    expect(failed).toHaveLength(2);
    expect(job.alertedFingerprint).not.toBeNull();
  });

  it("stays Stuck, and reports, when a try after Retry now fails with attempts to spare", async () => {
    // Stuck on its first attempt (an unrecoverable error), then a person's
    // Retry now: due at once, with nothing on record as reported.
    const job = row({
      attemptCount: 1,
      stuckSince: START,
      nextAttemptAt: null,
      lastError: "UnrecoverableJobError",
      errorFingerprint: "aaaaaaaaaaaaaaaa",
      alertedFingerprint: null,
      alertedAt: START,
    });
    const store = memoryStore([job]);
    const { registry } = failingSweep();
    const { alerts, failed } = alertsSpy();
    const at = new Date(START.getTime() + 10 * MINUTE);
    await pass(store, registry, alerts, at);
    // Not back to the ordinary back-off with nothing said: still Stuck, on
    // its slow schedule, and the failure the person asked for is reported.
    expect(store.finalized.map(f => f.outcome)).toEqual(["stuck"]);
    expect(failed).toHaveLength(1);
    expect(job.nextAttemptAt).toEqual(new Date(at.getTime() + HOUR));
  });

  it("goes straight to Stuck on an unrecoverable error, rather than ending", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry, failure } = failingSweep();
    failure.error = new UnrecoverableJobError("gone");
    const { alerts, failed } = alertsSpy();
    await pass(store, registry, alerts, START);
    expect(store.finalized[0]?.outcome).toBe("stuck");
    expect(job.dedupeKey).toBe(sweepDedupeKey(SLUG));
    expect(failed).toHaveLength(1);
  });
});

describe("a job type's own retry policy", () => {
  it("fails a one-off job for good once its attempts run out (the control)", async () => {
    const job = row({ dedupeKey: null, slug: "test:once" });
    const store = memoryStore([job]);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:once",
        retry: { maxAttempts: 2 },
        handler: async () => {
          throw new Error("down");
        },
      })
    );
    const { alerts, failed } = alertsSpy();
    await passes(store, registry, alerts, START, 3, 5 * MINUTE);
    expect(job.state).toBe("failed");
    expect(store.finalized.map(f => f.outcome)).toEqual(["retry", "failed"]);
    expect(failed[0]?.job.stuck).toBeUndefined();
  });

  it("keeps a one-off job trying when its type says so, on its own schedule and back-off", async () => {
    const job = row({ dedupeKey: null, slug: "test:once" });
    const store = memoryStore([job]);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:once",
        retry: {
          maxAttempts: 2,
          baseMs: 2_000,
          whenExhausted: "keepTrying",
          keepTryingEveryMs: 10 * MINUTE,
        },
        handler: async () => {
          throw new Error("down");
        },
      })
    );
    const { alerts } = alertsSpy();
    await pass(store, registry, alerts, START);
    // The type's 2 s base, jitter mid-way: 1.5 s.
    expect(job.nextAttemptAt).toEqual(new Date(START.getTime() + 1_500));
    await pass(store, registry, alerts, new Date(START.getTime() + MINUTE));
    expect(store.finalized.map(f => f.outcome)).toEqual(["retry", "stuck"]);
    expect(job.nextAttemptAt).toEqual(new Date(START.getTime() + 11 * MINUTE));
  });

  it("lets a sweep choose to fail for good", async () => {
    const job = row();
    const store = memoryStore([job]);
    const { registry } = failingSweep({
      maxAttempts: 1,
      whenExhausted: "fail",
    });
    const { alerts } = alertsSpy();
    await pass(store, registry, alerts, START);
    expect(store.finalized[0]?.outcome).toBe("failed");
  });
});

describe("a job whose type no running instance knows", () => {
  it("is tried every ten minutes, never charged, and reported once", async () => {
    const job = row({ slug: "gone:type", dedupeKey: null });
    const store = memoryStore([job]);
    const { alerts, failed } = alertsSpy();
    const empty = new JobRegistry();

    await pass(store, empty, alerts, START);
    expect(job.nextAttemptAt).toEqual(new Date(START.getTime() + 10 * MINUTE));
    // Not yet: an older instance in a rolling deploy meets new types this
    // way, and a newer one runs them.
    expect(failed).toHaveLength(0);

    // Every minute for an hour: only each tenth minute reaches it.
    await passes(
      store,
      empty,
      alerts,
      new Date(START.getTime() + MINUTE),
      60,
      MINUTE
    );
    expect(store.finalized).toHaveLength(7);
    expect(job.attemptCount).toBe(0);
    expect(failed).toHaveLength(1);
    expect(job.stuckSince).toEqual(new Date(START.getTime() + 10 * MINUTE));
    expect(failed[0]?.error).toBe('No job type is registered for "gone:type".');
  });
});

describe("the repository's write for a Stuck job", () => {
  /** A database that records each conditional update and matches it. */
  function recordingDb() {
    const writes: Array<Record<string, unknown>> = [];
    const db = {
      updateCount: async (_table: string, data: Record<string, unknown>) => {
        writes.push(data);
        return 1;
      },
    } as unknown as JobsDatabase;
    return { db, writes };
  }

  const base: FinalizeInput = {
    id: "j1",
    runnerId: "r1",
    outcome: "stuck",
    nextAttemptAt: new Date(START.getTime() + HOUR),
    lastError: "Not found.",
    now: START,
    dedupeKey: sweepDedupeKey(SLUG),
    errorFingerprint: "aaaaaaaaaaaaaaaa",
    stuckSince: START,
    alerted: { fingerprint: "aaaaaaaaaaaaaaaa", at: START },
  };

  it("keeps the dedupe key, so the next pass queues no second copy", async () => {
    const { db, writes } = recordingDb();
    expect(await new JobsRepository(db).finalizeOutcome(base)).toBe("stuck");
    expect(writes[0]).toMatchObject({
      state: "pending",
      stuck_since: START,
      error_fingerprint: "aaaaaaaaaaaaaaaa",
      alerted_fingerprint: "aaaaaaaaaaaaaaaa",
      alerted_at: START,
    });
    expect(writes[0]).not.toHaveProperty("dedupe_key");
  });

  it("releases it on a failure for good (the control)", async () => {
    const { db, writes } = recordingDb();
    await new JobsRepository(db).finalizeOutcome({
      ...base,
      outcome: "failed",
      nextAttemptAt: null,
    });
    expect(writes[0]).toMatchObject({ state: "failed", dedupe_key: null });
  });

  it("clears every Stuck mark on a success", async () => {
    const { db, writes } = recordingDb();
    await new JobsRepository(db).finalizeOutcome({
      id: "j1",
      runnerId: "r1",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: START,
    });
    expect(writes[0]).toMatchObject({
      state: "done",
      stuck_since: null,
      error_fingerprint: null,
      alerted_fingerprint: null,
      alerted_at: null,
    });
  });
});

describe("a kick of a Stuck sweep (runSweepNow)", () => {
  it("queues no fresh row, runs nothing, and leaves its marks as they were", async () => {
    const stuck = row({
      attemptCount: 5,
      stuckSince: START,
      nextAttemptAt: new Date(START.getTime() + HOUR),
      lastError: "Not found.",
      errorFingerprint: "aaaaaaaaaaaaaaaa",
      alertedFingerprint: "aaaaaaaaaaaaaaaa",
      alertedAt: START,
    });
    const handler = vi.fn(async (_input: null) => {});
    const registry = new JobRegistry();
    registry.register(defineJob({ slug: SLUG, sweep: true, handler }));
    const inserts: unknown[] = [];
    const writes: unknown[] = [];
    // The stuck row holds the sweep's key: the insert is refused as a
    // duplicate, and every read finds that row.
    const read = async () => [{ ...stuck }];
    const adapter = {
      insert: async (table: string, data: unknown) => {
        if (table === "nextly_jobs") {
          inserts.push(data);
          throw Object.assign(new Error("duplicate key"), { code: "23505" });
        }
        return data;
      },
      select: read,
      update: async (_t: string, data: unknown) => {
        writes.push(data);
        return [];
      },
      updateCount: async (_t: string, data: unknown) => {
        writes.push(data);
        return 1;
      },
      delete: async () => 0,
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          select: read,
          update: async (_t: string, data: unknown) => {
            writes.push(data);
            return [];
          },
          updateCount: async () => 1,
        }),
    };

    const result = await runSweepNow(adapter as never, registry, SLUG, {
      now: () => new Date(START.getTime() + 10 * MINUTE),
    });

    // The positive control: the kick did try to queue, and was told the
    // row exists.
    expect(inserts).toHaveLength(1);
    expect(result.claimed).toBe(0);
    expect(handler).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
