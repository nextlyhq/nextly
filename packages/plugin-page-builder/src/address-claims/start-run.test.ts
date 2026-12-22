/**
 * Which starts run the address store's passes, how often a build tries them,
 * what it refuses with, and how long a teardown waits for them.
 *
 * What separates these rules from plausibly broken ones: a build that never
 * tries again refuses over a moment's contention; one that tries forever is
 * the hang again; a serving start that refused would stop the site over
 * claims the next start settles; a teardown that waits without a bound holds
 * the command that booted the site.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  boundedRun,
  PASS_TEARDOWN_WAIT_MS,
  PASS_TRANSACTION_BOUNDS,
  passTransactionBounds,
  runsStartPasses,
  settleAtStart,
  unsettledBuildMessage,
  unsettledPlace,
  waitForPassesAtTeardown,
} from "./start-run";

/** Passes answering `results` in turn, where the last could not settle `places`. */
function passes(results: boolean[], places: string[] = []) {
  const run = vi.fn(() => Promise.resolve(results.shift() ?? false));
  return { run, unsettled: () => places };
}

describe("which starts run the passes", () => {
  it("is every start but one booted only for plugin hooks", () => {
    expect(runsStartPasses("serve")).toBe(true);
    expect(runsStartPasses("build")).toBe(true);
    expect(runsStartPasses(undefined)).toBe(true);
    expect(runsStartPasses("plugin-hooks")).toBe(false);
  });
});

describe("the bounds a pass transaction is opened with", () => {
  it("is both bounds for a start that serves, and the idle bound alone in a build", () => {
    expect(passTransactionBounds("serve")).toEqual(PASS_TRANSACTION_BOUNDS);
    expect(passTransactionBounds(undefined)).toEqual(PASS_TRANSACTION_BOUNDS);
    // A build waits for a working holder; one that stops is ended by its own
    // idle bound. The lock wait is named off, so the site's default lock
    // wait does not fill it in.
    expect(passTransactionBounds("build")).toEqual({
      lockWaitMs: 0,
      idleMs: PASS_TRANSACTION_BOUNDS.idleMs,
    });
  });
});

describe("a run of passes once a transaction met its bound", () => {
  /** A failure carrying the database's code under a wrapper, as core raises it. */
  const wrapped = (code: string) =>
    Object.assign(new Error("wrapped"), {
      cause: Object.assign(new Error("database"), { code }),
    });

  it.each([
    ["waited for a lock past its bound", "55P03"],
    ["was ended idle inside its transaction", "25P03"],
  ])(
    "refuses every later transaction at once after one %s, until reset",
    async (_, code) => {
      const opened = vi.fn();
      const run = boundedRun(async <T>(work: (tx: string) => Promise<T>) => {
        opened();
        return work("tx");
      });
      await expect(
        run.withTransaction(() => Promise.reject(wrapped(code)))
      ).rejects.toThrow("wrapped");
      await expect(
        run.withTransaction(() => Promise.resolve("later"))
      ).rejects.toThrow();
      expect(opened).toHaveBeenCalledTimes(1);
      run.reset();
      await expect(
        run.withTransaction(() => Promise.resolve("next run"))
      ).resolves.toBe("next run");
    }
  );

  it("goes on after a failure that is no bound", async () => {
    const run = boundedRun(async <T>(work: (tx: string) => Promise<T>) =>
      work("tx")
    );
    await expect(
      run.withTransaction(() => Promise.reject(wrapped("23505")))
    ).rejects.toThrow();
    await expect(
      run.withTransaction(() => Promise.resolve("later"))
    ).resolves.toBe("later");
  });
});

describe("settling the claims at a start", () => {
  it("runs the passes once where they settle, for every start", async () => {
    for (const purpose of ["serve", "build", undefined] as const) {
      const run = passes([true]);
      await expect(settleAtStart(purpose, run)).resolves.toBeNull();
      expect(run.run).toHaveBeenCalledTimes(1);
    }
  });

  it("goes on after one unsettled run at a start that serves: the next start runs them again", async () => {
    const run = passes([false, true]);
    await expect(settleAtStart("serve", run)).resolves.toBeNull();
    expect(run.run).toHaveBeenCalledTimes(1);
  });

  it("tries once more in a build, and goes on where the second run settles", async () => {
    const run = passes([false, true]);
    await expect(settleAtStart("build", run)).resolves.toBeNull();
    expect(run.run).toHaveBeenCalledTimes(2);
  });

  it("refuses a build after two unsettled runs, naming where, and tries no third", async () => {
    const run = passes([false, false, true], ['the collection "posts"']);
    const refusal = await settleAtStart("build", run);
    expect(run.run).toHaveBeenCalledTimes(2);
    expect(refusal).toBe(unsettledBuildMessage(['the collection "posts"']));
    expect(refusal).toMatch(/the collection "posts"/);
    expect(refusal).toMatch(/another build or start/);
    expect(refusal).toMatch(/Try the build again/);
  });
});

describe("where a pass's warning says it could not settle", () => {
  it("names the collection, the pages, or the store", () => {
    expect(unsettledPlace({ collection: "posts", error: "x" })).toBe(
      'the collection "posts"'
    );
    expect(unsettledPlace({ page: "p1", error: "x" })).toBe("the pages");
    expect(unsettledPlace({ error: "x" })).toBe("the address store");
  });

  it("names each place once, and the store where none was said", () => {
    expect(unsettledBuildMessage(["the pages", "the pages"])).toMatch(
      /claims of the pages during/
    );
    expect(unsettledBuildMessage([])).toMatch(/claims of the address store/);
  });
});

describe("a teardown waiting for the passes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes on as soon as the passes end", async () => {
    await expect(waitForPassesAtTeardown(Promise.resolve())).resolves.toBe(
      undefined
    );
  });

  it("goes on without passes that never end, once its bound has passed", async () => {
    vi.useFakeTimers();
    let done = false;
    const waiting = waitForPassesAtTeardown(new Promise(() => undefined)).then(
      () => {
        done = true;
      }
    );
    await vi.advanceTimersByTimeAsync(PASS_TEARDOWN_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
  });
});
