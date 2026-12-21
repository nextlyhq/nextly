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
  PASS_TEARDOWN_WAIT_MS,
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
