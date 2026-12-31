/**
 * One drain pass: what it runs, what it defers, and what it refuses.
 *
 * Driven against a fake store rather than a database. What is under test here
 * is the DECISION sequence — claim, establish identity, run, record — and the
 * repository's own guarantees (the lease, the fence, the unique index) are
 * proved against a real database in `jobs-repository.integration.test.ts`.
 *
 * @module domains/jobs/__tests__/run-jobs.test
 */
import { describe, expect, it, vi } from "vitest";

import { buildUserContext } from "../../../auth/user-context";
import type { JobRow } from "../jobs-repository";
import { JobRegistry, defineJob } from "../job-registry";
import type { RunAsDeps } from "../../../shared/lib/resolve-run-as";
import { runJobs, type JobsStore } from "../run-jobs";
import { UnrecoverableJobError } from "../unrecoverable-job-error";

const NOW = new Date("2026-01-01T00:00:00.000Z");

function row(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "j1",
    slug: "test:noop",
    input: { n: 1 },
    state: "pending",
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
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
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

/** A store that hands out each row once, so a pass cannot loop forever. */
function store(rows: JobRow[]): JobsStore & { finalized: unknown[] } {
  let handed = false;
  const finalized: unknown[] = [];
  return {
    finalized,
    findDue: async () => {
      if (handed) return [];
      handed = true;
      return rows;
    },
    claimForRun: async id => {
      const job = rows.find(r => r.id === id);
      return job === undefined ? { kind: "none" } : { kind: "claimed", job };
    },
    markAttempt: async () => true,
    renewLease: async () => true,
    confirmStart: async () => "held",
    cancelBeforeStart: async () => true,
    finalizeOutcome: async input => {
      finalized.push(input);
      return input.outcome;
    },
  };
}

/**
 * A content API that refuses to be called.
 *
 * These cases do not exercise content operations, and a silent no-op would let
 * one start using it without saying so — the assertion would then pass against
 * a handler whose reads returned nothing.
 */
const noContentApi = new Proxy({} as never, {
  get: (_target, name) => () => {
    throw new Error(
      `content.${String(name)} called by a test that does not stub it`
    );
  },
});

const runAs = (over: Partial<RunAsDeps> = {}): RunAsDeps => ({
  findUser: async () => ({ id: "u1", isActive: true }),
  listRoleSlugs: async () => ["editor"],
  ...over,
});

function registryWith(...defs: ReturnType<typeof defineJob>[]): JobRegistry {
  const registry = new JobRegistry();
  for (const d of defs) registry.register(d);
  return registry;
}

describe("a job that shares its pass", () => {
  /**
   * A pass of 20 seconds over the jobs named, oldest first: `long` works until
   * the deadline it is given and queues itself again `more` times, any other
   * job takes a second. Answers what ran, when it began and, for `long`, how
   * long it was given.
   */
  async function passOver(slugs: string[], options: { more?: number } = {}) {
    let at = NOW.getTime();
    let more = options.more ?? 0;
    const ran: string[] = [];
    const queue = slugs.map((slug, i) =>
      row({ id: `${slug}-${i}`, slug, input: null })
    );
    const rows = [...queue];
    const long = {
      ...defineJob({
        slug: "long",
        handler: async (_input, context) => {
          const given = context.deadline.getTime();
          ran.push(
            `long at ${at - NOW.getTime()}, until ${given - NOW.getTime()}`
          );
          at = given;
          if (more > 0) {
            more -= 1;
            const next = row({ id: `long-again-${more}`, slug: "long" });
            queue.push(next);
            rows.push(next);
          }
        },
      }),
      sharesPass: true as const,
    };
    const short = defineJob({
      slug: "short",
      handler: async () => {
        ran.push(`short at ${at - NOW.getTime()}`);
        at += 1_000;
      },
    });
    const held = store(rows);
    await runJobs({
      store: {
        ...held,
        findDue: async ({ limit }) => queue.slice(0, limit),
        claimForRun: async id => {
          const found = queue.findIndex(job => job.id === id);
          if (found === -1) return { kind: "none" };
          const [job] = queue.splice(found, 1);
          return { kind: "claimed", job };
        },
      },
      registry: registryWith(long, short),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => new Date(at),
      maxDurationMs: 20_000,
    });
    return ran;
  }

  it("is given the first half of the pass while others are due, which then run, and the rest once they ran", async () => {
    expect(await passOver(["long", "short", "short"], { more: 1 })).toEqual([
      "long at 0, until 10000",
      "short at 10000",
      "short at 11000",
      "long at 12000, until 20000",
    ]);
  });

  it("waits past the first half until the others ran, however many share the pass", async () => {
    expect(await passOver(["long", "long", "short"])).toEqual([
      "long at 0, until 10000",
      "short at 10000",
      "long at 11000, until 20000",
    ]);
  });

  it("has the whole pass where nothing else is due, or nothing after it (controls)", async () => {
    expect(await passOver(["long"])).toEqual(["long at 0, until 20000"]);
    expect(await passOver(["short", "long"])).toEqual([
      "short at 0",
      "long at 1000, until 20000",
    ]);
  });
});

describe("runJobs", () => {
  it("runs a due job and records it done", async () => {
    const handler = vi.fn(async () => {});
    const s = store([row()]);
    const result = await runJobs({
      store: s,
      registry: registryWith(defineJob({ slug: "test:noop", handler })),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      claimed: 1,
      done: 1,
      failed: 0,
      retried: 0,
    });
    expect(s.finalized).toEqual([expect.objectContaining({ outcome: "done" })]);
  });

  it("hands the handler the RESOLVED identity, roles included", async () => {
    // The reason resolve-run-as exists at all: the handler must act as the
    // person, so the context it receives has to be the full one.
    let seen: unknown;
    const s = store([row({ runAsUserId: "u1" })]);
    await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async (_input, ctx) => {
            seen = ctx.user;
          },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(seen).toEqual(
      buildUserContext({
        id: "u1",
        name: undefined,
        email: undefined,
        roles: ["editor"],
      })
    );
  });

  it("fails a job whose identity is gone TERMINALLY, never retrying it", async () => {
    // Retrying cannot help — a deleted user does not come back next pass — and
    // retrying would also keep an unrunnable row cycling forever.
    const handler = vi.fn(async () => {});
    const s = store([row({ runAsUserId: "ghost" })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(defineJob({ slug: "test:noop", handler })),
      runAs: runAs({ findUser: async () => null }),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(result).toMatchObject({ failed: 1, retried: 0 });
    expect(s.finalized).toEqual([
      expect.objectContaining({
        outcome: "failed",
        lastError: "JOB_IDENTITY_UNRESOLVABLE",
      }),
    ]);
  });

  it("retries a handler that throws while its budget lasts", async () => {
    const s = store([row({ attemptCount: 0 })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            throw new Error("receiver down");
          },
          retry: { maxAttempts: 3 },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(result).toMatchObject({ retried: 1, failed: 0 });
    expect(s.finalized[0]).toMatchObject({ outcome: "retry" });
  });

  it("fails a handler that throws once its budget is spent", async () => {
    // The control for the case above: an implementation that always retried
    // would satisfy it while never giving up on anything.
    const s = store([row({ attemptCount: 2 })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            throw new Error("still down");
          },
          retry: { maxAttempts: 3 },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(result).toMatchObject({ failed: 1, retried: 0 });
  });

  /** One pass over a fresh job whose handler throws `error`, with attempts to spare. */
  async function afterThrowing(error: unknown) {
    const s = store([row({ attemptCount: 0 })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            throw error;
          },
          retry: { maxAttempts: 5 },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    return { result, recorded: s.finalized[0] };
  }

  it("fails a job at once when its handler says it can never be done, keeping only the code", async () => {
    const { result, recorded } = await afterThrowing(
      new UnrecoverableJobError("SOURCE_DELETED")
    );
    expect(result).toMatchObject({ failed: 1, retried: 0 });
    expect(recorded).toMatchObject({
      outcome: "failed",
      nextAttemptAt: null,
      lastError: "SOURCE_DELETED",
    });
  });

  it("knows that error when another loaded copy of the module made it", async () => {
    vi.resetModules();
    const copy = await import("../unrecoverable-job-error");
    expect(copy.UnrecoverableJobError).not.toBe(UnrecoverableJobError);

    const { result, recorded } = await afterThrowing(
      new copy.UnrecoverableJobError("SOURCE_DELETED")
    );
    expect(result).toMatchObject({ failed: 1, retried: 0 });
    expect(recorded).toMatchObject({ lastError: "SOURCE_DELETED" });
  });

  it("never keeps a sentence given as the code", async () => {
    const { recorded } = await afterThrowing(
      new UnrecoverableJobError("no page at https://example.com/?token=abc")
    );
    expect(recorded).toMatchObject({
      outcome: "failed",
      lastError: "UnrecoverableJobError",
    });
  });

  it("still retries an ordinary error that carries the same code", async () => {
    // The control: the mark ends a job, not a code, which any error may have.
    const { result, recorded } = await afterThrowing(
      Object.assign(new Error("SOURCE_DELETED"), { code: "SOURCE_DELETED" })
    );
    expect(result).toMatchObject({ failed: 0, retried: 1 });
    expect(recorded).toMatchObject({ outcome: "retry" });
  });

  it("records a row whose job type no longer exists instead of skipping it", async () => {
    // A slug deleted from the code while rows were still queued. Skipping it
    // silently means the row is passed over on every drain forever, and a queue
    // that never drains looks exactly like an empty one. Treated as a normal
    // failure so a temporary deploy skew recovers on a later pass, while a
    // genuinely deleted type gives up when its budget runs out and says why.
    const s = store([row({ slug: "gone:type", attemptCount: 0 })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(result.claimed).toBe(1);
    expect(s.finalized[0]).toMatchObject({
      outcome: "retry",
      lastError: expect.stringContaining("gone:type"),
    });
  });

  it("does not count a job another runner claimed first", async () => {
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row()]),
      claimForRun: async () => ({ kind: "none" }),
    };
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });
    expect(result).toMatchObject({ claimed: 0, done: 0 });
  });

  it("stops claiming once the wall-clock budget is spent", async () => {
    // A serverless cron tick is killed by its platform at a fixed limit. The
    // pass has to return before that on its own; the rows it did not reach are
    // durable and the next tick continues.
    let clock = NOW.getTime();
    const rows = Array.from({ length: 50 }, (_, i) => row({ id: `j${i}` }));
    const s = store(rows);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            clock += 10_000;
          },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => new Date(clock),
      maxDurationMs: 25_000,
    });
    expect(result.claimed).toBeGreaterThan(0);
    expect(result.claimed).toBeLessThan(50);
  });

  it("records a transient identity-lookup FAILURE as a retryable attempt, not as an aborted pass", async () => {
    // A failed lookup is not the same as a missing user. Letting it throw would
    // abort the whole drain after the row was claimed: the row keeps its lease
    // until expiry, the candidates behind it are never reached, and a
    // persistent lookup failure on an early row aborts every scheduled pass
    // rather than exhausting one job's budget.
    const s = store([row({ runAsUserId: "u1", attemptCount: 0 })]);
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: {
        findUser: async () => {
          throw new Error("rbac database unreachable");
        },
        listRoleSlugs: async () => [],
      },
      contentApi: noContentApi,
      now: () => NOW,
    });

    expect(result).toMatchObject({ retried: 1, failed: 0 });
    expect(s.finalized[0]).toMatchObject({
      outcome: "retry",
      lastError: expect.stringContaining("unreachable"),
    });
  });

  it("does not count an outcome the fence refused to record", async () => {
    // A lease reclaimed before finalization means the write did not land. It
    // must be reported as unrecorded and NOT also as done, or the same attempt
    // is counted twice and completed work is overstated.
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row()]),
      finalizeOutcome: async () => null,
    };
    const result = await runJobs({
      store: s,
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });

    expect(result).toMatchObject({ claimed: 1, unrecorded: 1, done: 0 });
  });

  it("extends the lease while a handler is still working", async () => {
    // The lease is otherwise a wall-clock guess about how long the work takes,
    // and a handler that outruns it is reclaimed and run a second time
    // CONCURRENTLY. The fence refuses the stale runner's write but cannot undo
    // what it already did outside the database.
    const renewals: string[] = [];
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row()]),
      renewLease: async (_id, runnerId) => {
        renewals.push(runnerId);
        return true;
      },
    };

    await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            await new Promise(resolve => setTimeout(resolve, 40));
          },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      runnerId: "runner-a",
      renewIntervalMs: 5,
    });

    expect(renewals.length).toBeGreaterThan(0);
    expect(renewals.every(r => r === "runner-a")).toBe(true);
  });

  it("stops renewing once the lease is no longer this runner's", async () => {
    // Continuing would issue writes that can never apply, against a job another
    // runner has already taken over.
    let calls = 0;
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row()]),
      renewLease: async () => {
        calls += 1;
        return false;
      },
    };

    await runJobs({
      store: s,
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async () => {
            await new Promise(resolve => setTimeout(resolve, 60));
          },
        })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      renewIntervalMs: 5,
    });

    // One refusal is enough to stop it; without that check this would be ~12.
    expect(calls).toBeLessThanOrEqual(2);
  });

  it("refuses to start the handler when the lease lapsed while the identity was resolving", async () => {
    // `markAttempt` fences the row, but resolving the identity is two database
    // reads and renewal does not begin until the handler is already running.
    // A lease that expires in that window is claimed by a successor, and this
    // runner would otherwise wake up and do the work a second time — the fence
    // it passed describes a lease it no longer holds.
    const handler = vi.fn(async () => {});
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row({ runAsUserId: "u1" })]),
      // Refuse from the first call: the successor took the row during the
      // identity reads below.
      confirmStart: async () => "lost",
    };

    const result = await runJobs({
      store: s,
      registry: registryWith(defineJob({ slug: "test:noop", handler })),
      runAs: runAs({
        listRoleSlugs: async () => {
          // Stand in for identity reads slow enough to outlive the lease.
          await new Promise(resolve => setTimeout(resolve, 5));
          return ["editor"];
        },
      }),
      contentApi: noContentApi,
      now: () => NOW,
    });

    expect(handler).not.toHaveBeenCalled();
    // Nothing is written either: the row belongs to whoever holds it now, and
    // a finalize from this runner would overwrite their outcome.
    expect(s.finalized).toEqual([]);
    expect(result).toMatchObject({ claimed: 1, done: 0 });
  });

  it("does not let a THROWN lease fence abort the rest of the drain", async () => {
    // The fence sits between the two failure boundaries in `runOne`, so a
    // transient adapter error there escaped `runJobs` entirely: the row stayed
    // leased and every later candidate in the batch was skipped. One unlucky
    // write would stop the whole drain.
    const handler = vi.fn(async () => {});
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row({ id: "j1" }), row({ id: "j2" })]),
      confirmStart: async () => {
        throw new Error("adapter blew up");
      },
    };

    const result = await runJobs({
      store: s,
      registry: registryWith(defineJob({ slug: "test:noop", handler })),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });

    // Both rows were claimed and both were RECORDED, rather than the pass
    // dying on the first one.
    expect(result.claimed).toBe(2);
    expect(s.finalized).toHaveLength(2);
    // Charged as an ordinary attempt, so the job comes back on its own backoff.
    expect(handler).not.toHaveBeenCalled();
    expect((s.finalized[0] as { lastError?: string }).lastError).toContain(
      "adapter blew up"
    );
  });

  it("hands the handler a content client already bound to the resolved user", async () => {
    // The identity is only real if it reaches the CALLS. The Direct API
    // defaults to overrideAccess: true, so a handler importing `nextly`
    // directly would run every scheduled operation with trusted-system
    // authority while the resolved user sat unused in its context.
    const find = vi.fn(async (_args: Record<string, unknown>) => ({
      items: [],
    }));
    await runJobs({
      store: store([row({ runAsUserId: "u1" })]),
      registry: registryWith(
        defineJob({
          slug: "test:noop",
          handler: async (_input, ctx) => {
            // No cast: the bound client carries the Direct API's own
            // signatures, so a handler calls it the way it calls `nextly`.
            await ctx.content.find({ collection: "posts" });
          },
        })
      ),
      runAs: runAs(),
      contentApi: { find } as never,
      now: () => NOW,
    });

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "posts",
        overrideAccess: false,
        user: buildUserContext({
          id: "u1",
          name: undefined,
          email: undefined,
          roles: ["editor"],
        }),
      })
    );
  });

  it("does NOT run the handler when the attempt fence says the lease is gone", async () => {
    // markAttempt is fenced on locked_by, so `false` means a successor took the
    // job between the claim and that write. Running the handler anyway would do
    // the work twice — and the finalize fence would refuse to record it either
    // way, so the second run would be invisible as well as duplicated.
    const handler = vi.fn(async () => {});
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row()]),
      markAttempt: async () => false,
    };

    const result = await runJobs({
      store: s,
      registry: registryWith(defineJob({ slug: "test:noop", handler })),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });

    expect(handler).not.toHaveBeenCalled();
    expect(s.finalized).toEqual([]);
    expect(result).toMatchObject({ claimed: 1, unrecorded: 1, done: 0 });
  });

  it("does NOT charge an attempt for a slug this instance does not know", async () => {
    // A rolling deployment leaves old instances without a type the new ones
    // already enqueue. If that costs the job an attempt, the old workers can
    // exhaust its budget before a new one gets a turn — and the job fails
    // permanently for a reason that had already fixed itself.
    const marked: number[] = [];
    const s: JobsStore & { finalized: unknown[] } = {
      ...store([row({ slug: "gone:type", attemptCount: 0 })]),
      markAttempt: async (_id, _runner, attemptCount) => {
        marked.push(attemptCount);
        return true;
      },
    };

    await runJobs({
      store: s,
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
    });

    expect(marked).toEqual([]);
  });
});

describe("runJobs tells the failure alert what it recorded", () => {
  /** Alerts that note each call, in order. */
  function alerts() {
    const calls: [string, string, string?][] = [];
    return {
      calls,
      failed: vi.fn(async (job: { id: string }, lastError: string) => {
        calls.push(["failed", job.id, lastError]);
      }),
      earlierFailures: vi.fn(async (job: { id: string }) => {
        calls.push(["earlier", job.id]);
        return [{ subjectId: "work:k", occurrence: "j-old" }];
      }),
      finished: vi.fn(
        async (
          job: { id: string },
          items?: readonly { occurrence: string }[]
        ) => {
          calls.push([
            "finished",
            job.id,
            items?.map(item => item.occurrence).join(","),
          ]);
        }
      ),
      cancelled: vi.fn(async (job: { id: string }) => {
        calls.push(["cancelled", job.id]);
      }),
    };
  }

  const throwing = (message: string) =>
    defineJob({
      slug: "test:noop",
      handler: async () => {
        throw new Error(message);
      },
      retry: { maxAttempts: 3 },
    });

  it("raises it for a job that failed for good, with the job's last error", async () => {
    const a = alerts();
    await runJobs({
      store: store([row({ id: "j5", attemptCount: 2, dedupeKey: "k" })]),
      registry: registryWith(throwing("still down")),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([
      ["failed", "j5", expect.stringContaining("still down")],
    ]);
    expect(a.failed.mock.calls[0]?.[0]).toMatchObject({
      id: "j5",
      slug: "test:noop",
      dedupeKey: "k",
    });
  });

  it("raises nothing for a failure that will be retried", async () => {
    // The control for the case above: a runner that alerted on every thrown
    // attempt would satisfy it while alerting on work still in hand.
    const a = alerts();
    await runJobs({
      store: store([row({ attemptCount: 0 })]),
      registry: registryWith(throwing("blip")),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([]);
  });

  it("says a job finished, so its work's earlier failures close", async () => {
    const a = alerts();
    await runJobs({
      store: store([row({ id: "j6", dedupeKey: "k" })]),
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([
      ["earlier", "j6"],
      ["finished", "j6", "j-old"],
    ]);
  });

  it("reads the work's open failures before the finish is written, and closes only those", async () => {
    // Writing the finish releases the work's key, after which another job of
    // the same work can fail and raise an alert; only what was open before
    // is this job's to fix.
    const a = alerts();
    const s = store([row({ id: "j7", dedupeKey: "k" })]);
    await runJobs({
      store: {
        ...s,
        finalizeOutcome: async input => {
          a.calls.push(["finalize", "j7"]);
          return s.finalizeOutcome(input);
        },
      },
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([
      ["earlier", "j7"],
      ["finalize", "j7"],
      ["finished", "j7", "j-old"],
    ]);
  });

  it("reads nothing for a finished job with no key, which has no earlier work", async () => {
    const a = alerts();
    await runJobs({
      store: store([row({ id: "j8", dedupeKey: null })]),
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.earlierFailures).not.toHaveBeenCalled();
  });

  it("raises nothing for a failure a person's cancel ended, and fixes a retried job's own alert", async () => {
    // A person cancelled the job while this attempt ran, so the store records
    // the failure as `cancelled`. The job is not failed: no alert is raised,
    // and the one it had from failing before it was retried is fixed.
    const a = alerts();
    const result = await runJobs({
      store: {
        ...store([
          row({
            id: "j9",
            attemptCount: 2,
            personActions: JSON.stringify([
              { action: "retry", at: NOW.toISOString(), by: null },
            ]),
          }),
        ]),
        finalizeOutcome: async () => "cancelled",
      },
      registry: registryWith(throwing("still down")),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([["cancelled", "j9"]]);
    expect(result).toMatchObject({ cancelled: 1, failed: 0, retried: 0 });
  });

  it("asks a retried job's own failures when it finishes, and closes them", async () => {
    // A retried job no longer holds the key it failed under, so without the
    // retry it would ask nothing (the case below); with it, its own alert is
    // found and fixed by the runner when the retry succeeds.
    const a = alerts();
    // Its own alert, by the subject and occurrence that identify it.
    const own = { subjectId: "job:j10", occurrence: "j10" };
    a.earlierFailures.mockImplementationOnce(async (job: { id: string }) => {
      a.calls.push(["earlier", job.id]);
      return [own];
    });
    await runJobs({
      store: store([
        row({
          id: "j10",
          dedupeKey: null,
          personActions: JSON.stringify([
            { action: "retry", at: NOW.toISOString(), by: null },
          ]),
        }),
      ]),
      registry: registryWith(
        defineJob({ slug: "test:noop", handler: async () => {} })
      ),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.earlierFailures.mock.calls[0]?.[0]).toMatchObject({
      id: "j10",
      retried: true,
    });
    expect(a.calls).toEqual([
      ["earlier", "j10"],
      ["finished", "j10", "j10"],
    ]);
    // The exact item found is the one handed on to be fixed, subject and all.
    expect(a.finished.mock.calls[0]?.[1]).toEqual([own]);
  });

  it("says nothing of an outcome the fence refused to record", async () => {
    // The job is another runner's now; that runner reports what it records.
    const a = alerts();
    await runJobs({
      store: {
        ...store([row({ attemptCount: 2 })]),
        finalizeOutcome: async () => null,
      },
      registry: registryWith(throwing("still down")),
      runAs: runAs(),
      contentApi: noContentApi,
      now: () => NOW,
      failureAlerts: a,
    });
    expect(a.calls).toEqual([]);
  });
});
