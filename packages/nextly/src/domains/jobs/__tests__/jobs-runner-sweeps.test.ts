/**
 * A sweep is queued by the trigger, because nothing else can queue it.
 *
 * `releases:drain` was registered and never ran: a release comes due at an
 * instant with no request attached, so no code path is ever in a position to
 * enqueue it. The queue stayed empty and looked exactly like a queue with
 * nothing to do.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import type { LimitStoreSweep } from "../../limits/limit-store-setting";
import {
  JobRegistry,
  MAX_JOB_SLUG_LENGTH,
  SWEEP_KEY_PREFIX,
  defineJob,
} from "../job-registry";
import { runJobsPass, runSweepNow, sweepDedupeKey } from "../jobs-runner";

function registryWith(...defs: ReturnType<typeof defineJob>[]): JobRegistry {
  const registry = new JobRegistry();
  for (const d of defs) registry.register(d);
  return registry;
}

/**
 * An adapter that records enqueues and claims nothing. Only rows of the jobs
 * table are enqueues: a pass also records when it started, in `nextly_meta`.
 */
function adapterSpy() {
  const inserted: Array<Record<string, unknown>> = [];
  return {
    inserted,
    insert: async (table: string, row: Record<string, unknown>) => {
      if (table === "nextly_jobs") inserted.push(row);
      return row;
    },
    select: async () => [],
    selectOne: async () => null,
    updateCount: async () => 0,
    delete: async () => 0,
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
      fn({ select: async () => [], updateCount: async () => 0 }),
  };
}

const noop = defineJob({ slug: "test:noop", handler: async () => {} });
const sweeper = defineJob({
  slug: "test:sweep",
  handler: async () => {},
  sweep: true,
});

describe("a sweep's slug is charged for its dedupe key", () => {
  it("refuses a sweep slug that would produce an over-long dedupe key", () => {
    // The two limits are equal (191), so a slug at the maximum yields a key
    // over it. Caught at definition, where a person is reading the error —
    // not at enqueue, which runs on a scheduler tick with nobody watching, and
    // where a refused sweep is deliberately swallowed so it cannot fail a pass.
    expect(() =>
      defineJob({
        slug: "s".repeat(MAX_JOB_SLUG_LENGTH),
        handler: async () => {},
        sweep: true,
      })
    ).toThrow(/dedupe key is derived from it/);
  });

  it("accepts the same slug when it is NOT a sweep", () => {
    // The control. Charging every job type for a prefix only sweeps use would
    // narrow a limit that works, and would make the case above pass for a
    // reason unrelated to sweeps.
    expect(() =>
      defineJob({
        slug: "s".repeat(MAX_JOB_SLUG_LENGTH),
        handler: async () => {},
      })
    ).not.toThrow();
  });

  it("accepts a sweep slug that leaves room for the prefix", () => {
    expect(() =>
      defineJob({
        slug: "s".repeat(MAX_JOB_SLUG_LENGTH - SWEEP_KEY_PREFIX.length),
        handler: async () => {},
        sweep: true,
      })
    ).not.toThrow();
  });
});

describe("a pass keeps its sweeps queued", () => {
  it("enqueues a registered sweep", async () => {
    const adapter = adapterSpy();

    await runJobsPass(adapter as never, registryWith(sweeper), {
      retentionMs: null,
    });

    const slugs = adapter.inserted.map(row => row.slug);
    expect(slugs).toContain("test:sweep");
  });

  it("does NOT enqueue a job type that is not a sweep", async () => {
    // The control. A pass that queued every registered type would fill the
    // table with work nobody asked for, and would make the assertion above
    // pass for a reason that has nothing to do with `sweep`.
    const adapter = adapterSpy();

    await runJobsPass(adapter as never, registryWith(noop), {
      retentionMs: null,
    });

    const slugs = adapter.inserted.map(row => row.slug);
    expect(slugs).not.toContain("test:noop");
  });

  it("queues it under a stable dedupe key, so a second trigger adds no copy", async () => {
    // The key is what makes this safe to do on every tick. Two schedulers, or
    // one scheduler and an impatient operator, must not stack up sweeps.
    const adapter = adapterSpy();

    await runJobsPass(adapter as never, registryWith(sweeper), {
      retentionMs: null,
    });

    expect(adapter.inserted[0]?.dedupe_key).toBe(sweepDedupeKey("test:sweep"));
  });

  it("gives the sweep no principal", async () => {
    // A sweep acts as nobody and resolves each item's own identity when it
    // performs it. A user here would be an authority lent to work that never
    // asked for it — a privilege escalation with a delay on it.
    const adapter = adapterSpy();

    await runJobsPass(adapter as never, registryWith(sweeper), {
      retentionMs: null,
    });

    expect(adapter.inserted[0]?.run_as_user_id).toBeNull();
  });

  it("still drains when a sweep cannot be queued", async () => {
    // Housekeeping is not the work. The jobs already in the table are real, and
    // refusing to run them because an insert failed turns a hiccup into a
    // stalled queue.
    const adapter = adapterSpy();
    adapter.insert = async () => {
      throw new Error("insert refused");
    };
    const onSweepError = vi.fn();

    const result = await runJobsPass(adapter as never, registryWith(sweeper), {
      retentionMs: null,
      onSweepError,
    });

    expect(onSweepError).toHaveBeenCalledTimes(1);
    expect(result.claimed).toBe(0);
  });
});

describe("running a sweep now", () => {
  it.each([
    ["a job type that is not a sweep", "test:noop"],
    ["a slug nothing registered", "test:unknown"],
  ])("refuses %s, and queues nothing", async (_case, slug) => {
    // Queueing it would leave a row under a sweep's dedupe key that no pass
    // keeps, or one no runner can perform: refused before any write.
    const adapter = adapterSpy();

    await expect(
      runSweepNow(adapter as never, registryWith(noop, sweeper), slug)
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(adapter.inserted).toEqual([]);
  });

  it("queues a registered sweep under its dedupe key", async () => {
    // The control: the refusal above is about the slug, not about every call.
    const adapter = adapterSpy();

    await runSweepNow(
      adapter as never,
      registryWith(noop, sweeper),
      "test:sweep"
    );

    expect(adapter.inserted.map(row => row.dedupe_key)).toEqual([
      sweepDedupeKey("test:sweep"),
    ]);
  });
});

describe("the limit store's sweep on a pass", () => {
  const sweep = vi.fn(async () => 0);

  /** A started site whose `rateLimit.sweep` is `setting`. */
  function siteSweptBy(setting: LimitStoreSweep | undefined): void {
    container.registerSingleton("config", () => ({
      rateLimit: { sweep: setting },
    }));
    container.registerSingleton("limitStore", () => ({ sweep }));
  }

  const pass = () =>
    runJobsPass(adapterSpy() as never, registryWith(noop), {
      retentionMs: null,
    });

  beforeEach(() => {
    sweep.mockReset().mockResolvedValue(0);
  });

  afterEach(() => {
    container.clear();
  });

  it("sweeps on each pass where the site said the job runner does, whoever calls the pass", async () => {
    siteSweptBy("jobs");

    await pass();
    expect(sweep).toHaveBeenCalledTimes(1);

    await pass();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "timer", "app"] as const)(
    "leaves the store alone where something else sweeps it (%s)",
    async setting => {
      siteSweptBy(setting);

      await pass();

      expect(sweep).not.toHaveBeenCalled();
    }
  );

  it("never fails a pass that ran its jobs, however the sweep fails", async () => {
    siteSweptBy("jobs");
    sweep.mockRejectedValue(new Error("connection cut"));

    await expect(pass()).resolves.toMatchObject({ failed: 0 });
    expect(sweep).toHaveBeenCalledTimes(1);

    // A store that cannot even be made fails no pass either.
    container.registerSingleton("limitStore", () => {
      throw new Error("no store");
    });
    await expect(pass()).resolves.toMatchObject({ failed: 0 });
  });
});
