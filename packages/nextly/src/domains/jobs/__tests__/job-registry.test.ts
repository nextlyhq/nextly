/**
 * The job type registry: what `defineJob` guarantees, and what the registry
 * refuses.
 *
 * @module domains/jobs/__tests__/job-registry.test
 */
import { describe, expect, it } from "vitest";

import { JobRegistry, defineJob, retryPolicyOf } from "../job-registry";

const noop = async (): Promise<void> => {};

describe("defineJob", () => {
  it("defaults the retry budget rather than leaving it undefined", () => {
    // A job with no declared budget must still be BOUNDED. An undefined budget
    // would be read as "retry forever" by the runner, which is how a
    // permanently failing job becomes an infinite loop.
    expect(defineJob({ slug: "a", handler: noop }).retry.maxAttempts).toBe(5);
  });

  it("keeps an explicit retry budget", () => {
    expect(
      defineJob({ slug: "a", handler: noop, retry: { maxAttempts: 2 } }).retry
        .maxAttempts
    ).toBe(2);
  });

  it("refuses a budget below one attempt", () => {
    // Zero attempts means the job can never run at all, which is silently
    // indistinguishable from a job nobody enqueued.
    expect(() =>
      defineJob({ slug: "a", handler: noop, retry: { maxAttempts: 0 } })
    ).toThrow(/at least one attempt/i);
  });

  it("refuses a slug that is empty or only whitespace", () => {
    // The slug is the join between a stored row and the code that runs it. A
    // blank one stores rows nothing can ever claim.
    expect(() => defineJob({ slug: "", handler: noop })).toThrow(/slug/i);
    expect(() => defineJob({ slug: "   ", handler: noop })).toThrow(/slug/i);
  });
});

describe("JobRegistry", () => {
  it("returns the definition registered under a slug", () => {
    const registry = new JobRegistry();
    const job = defineJob({ slug: "releases:apply", handler: noop });
    registry.register(job);
    expect(registry.get("releases:apply")).toBe(job);
  });

  it("REFUSES a second registration of one slug rather than replacing it", () => {
    // Silently replacing would mean the job that runs depends on plugin load
    // order, and the losing handler would never run with nothing to say so.
    const registry = new JobRegistry();
    registry.register(defineJob({ slug: "a", handler: noop }));
    expect(() =>
      registry.register(defineJob({ slug: "a", handler: noop }))
    ).toThrow(/already registered/i);
  });

  it("returns undefined for a slug nobody registered", () => {
    // The control for the case above: a registry that threw for everything
    // would satisfy the refusal test while being useless.
    expect(new JobRegistry().get("never-registered")).toBeUndefined();
  });

  it("lists registered slugs, so a runner can report an orphaned row", () => {
    // A stored row whose slug no longer exists in code — a job type deleted
    // while rows were still queued — must be reportable rather than silently
    // skipped on every pass forever.
    const registry = new JobRegistry();
    registry.register(defineJob({ slug: "b", handler: noop }));
    registry.register(defineJob({ slug: "a", handler: noop }));
    expect(registry.slugs()).toEqual(["a", "b"]);
  });
});

describe("who registered a job", () => {
  it("keeps the plugin that declared a job, and none for one core or the app declared", () => {
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "acme:sweep", sweep: true, handler: async () => {} }),
      { plugin: "acme" }
    );
    registry.register(
      defineJob({ slug: "core:thing", handler: async () => {} })
    );

    expect(registry.pluginOf("acme:sweep")).toBe("acme");
    expect(registry.pluginOf("core:thing")).toBeUndefined();
    expect(registry.pluginOf("never:registered")).toBeUndefined();
    // Asked as the registry keys it, trimmed.
    expect(registry.pluginOf(" acme:sweep ")).toBe("acme");
  });
});

describe("a job type's retry policy", () => {
  const HOUR = 60 * 60 * 1000;
  const nullable = async (_input: null): Promise<void> => {};

  it("resolves every default: 30 s base, 1 h cap, 5 attempts, hourly keep-trying", () => {
    const policy = retryPolicyOf(defineJob({ slug: "a", handler: noop }));
    expect(policy).toEqual({
      maxAttempts: 5,
      baseMs: 30_000,
      capMs: HOUR,
      whenExhausted: "fail",
      keepTryingEveryMs: HOUR,
    });
  });

  it("keeps trying by default for a sweep and for a job a schedule runs, and fails otherwise", () => {
    const sweep = defineJob({ slug: "s", handler: nullable, sweep: true });
    const plain = defineJob({ slug: "p", handler: noop });
    expect(retryPolicyOf(sweep).whenExhausted).toBe("keepTrying");
    expect(retryPolicyOf(plain).whenExhausted).toBe("fail");
    expect(retryPolicyOf(plain, true).whenExhausted).toBe("keepTrying");
  });

  it("honours each override a definition sets", () => {
    const job = defineJob({
      slug: "a",
      handler: noop,
      retry: {
        maxAttempts: 8,
        baseMs: 2_000,
        capMs: 10 * 60_000,
        whenExhausted: "keepTrying",
        keepTryingEveryMs: 15 * 60_000,
      },
    });
    expect(retryPolicyOf(job)).toEqual({
      maxAttempts: 8,
      baseMs: 2_000,
      capMs: 10 * 60_000,
      whenExhausted: "keepTrying",
      keepTryingEveryMs: 15 * 60_000,
    });
    // A sweep may still choose to fail for good.
    const sweep = defineJob({
      slug: "s",
      handler: nullable,
      sweep: true,
      retry: { whenExhausted: "fail" },
    });
    expect(retryPolicyOf(sweep).whenExhausted).toBe("fail");
  });

  it("refuses each setting outside its bounds", () => {
    const define = (retry: Record<string, unknown>) => () =>
      defineJob({ slug: "a", handler: noop, retry });
    expect(define({ maxAttempts: 0 })).toThrow(/at least one attempt/);
    expect(define({ maxAttempts: 26 })).toThrow(/at most 25 attempts/);
    expect(define({ baseMs: 999 })).toThrow(/retry\.baseMs/);
    expect(define({ capMs: 24 * HOUR + 1 })).toThrow(/retry\.capMs/);
    expect(define({ baseMs: 60_000, capMs: 30_000 })).toThrow(/retry\.capMs/);
    expect(define({ keepTryingEveryMs: 5 * 60_000 - 1 })).toThrow(
      /keepTryingEveryMs/
    );
    expect(define({ keepTryingEveryMs: 24 * HOUR + 1 })).toThrow(
      /keepTryingEveryMs/
    );
    expect(define({ whenExhausted: "never" })).toThrow(/whenExhausted/);
    // The controls: each bound itself is accepted.
    expect(define({ maxAttempts: 25 })).not.toThrow();
    expect(define({ baseMs: 1_000, capMs: 24 * HOUR })).not.toThrow();
    expect(define({ keepTryingEveryMs: 5 * 60_000 })).not.toThrow();
  });

  it("checks the base and the cap as they apply, the defaults included", () => {
    const define = (retry: Record<string, unknown>) => () =>
      defineJob({ slug: "a", handler: noop, retry });
    // A cap under the default 30 s base, and a base over the default one-hour
    // cap: each set alone, so the other is the default it would run with.
    expect(define({ capMs: 1_000 })).toThrow(/retry\.capMs/);
    expect(define({ baseMs: 2 * HOUR })).toThrow(/retry\.baseMs/);
    // The controls: a long base with a cap to match, and a cap at the default
    // base, are accepted.
    expect(define({ baseMs: 2 * HOUR, capMs: 3 * HOUR })).not.toThrow();
    expect(define({ capMs: 30_000 })).not.toThrow();
  });

  it("asks the registry whether a schedule runs the job", () => {
    const registry = new JobRegistry();
    registry.register(defineJob({ slug: "plugin:report", handler: noop }));
    expect(registry.retryPolicy("plugin:report")?.whenExhausted).toBe("fail");
    registry.useSchedules({
      sweep: async () => {},
      prune: async () => 0,
      jobs: () => ["plugin:report"],
    });
    expect(registry.retryPolicy("plugin:report")?.whenExhausted).toBe(
      "keepTrying"
    );
    expect(registry.retryPolicy("unknown")).toBeUndefined();
  });
});
