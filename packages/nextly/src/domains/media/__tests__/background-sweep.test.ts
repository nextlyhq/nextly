/**
 * The library reads' backstop sweep runs in the background: a read only
 * offers it, and returns without waiting; at most one sweep starts a minute on
 * a server, never while one is still running; it runs after the response
 * through `after()` where there is one, here otherwise; and a sweep that
 * fails is tried again on a later offer, without reaching the read.
 */
import { describe, expect, it, vi } from "vitest";

import {
  BACKGROUND_SWEEP_INTERVAL_MS,
  createBackgroundSweep,
} from "../pending-delete";

/** A sweep that stays running until released. */
function heldSweep() {
  const releases: Array<() => void> = [];
  const sweep = vi.fn(
    () => new Promise<void>(resolve => releases.push(resolve))
  );
  return { sweep, releaseAll: () => releases.splice(0).forEach(r => r()) };
}

/** Let promise callbacks run. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the library reads' background sweep", () => {
  it("returns from an offer at once, the sweep still running", () => {
    const { sweep } = heldSweep();
    const background = createBackgroundSweep({ sweep, loadAfter: () => null });

    // An offer that awaited the held sweep would not return at all here.
    expect(background.offer()).toBeUndefined();
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("starts at most one sweep a minute, however many reads offer", async () => {
    let now = 1_000_000;
    const sweep = vi.fn(async () => {});
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => null,
      now: () => now,
    });

    background.offer();
    await settle();
    now += BACKGROUND_SWEEP_INTERVAL_MS - 1;
    background.offer();
    background.offer();
    await settle();
    expect(sweep).toHaveBeenCalledTimes(1);

    now += 1;
    background.offer();
    await settle();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it("starts no second sweep while one is still running, even past the minute", async () => {
    let now = 0;
    const { sweep, releaseAll } = heldSweep();
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => null,
      now: () => now,
    });

    background.offer();
    now += 2 * BACKGROUND_SWEEP_INTERVAL_MS;
    background.offer();
    expect(sweep).toHaveBeenCalledTimes(1);

    releaseAll();
    await settle();
    background.offer();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it("tries again after a sweep that failed, and never throws to the read", async () => {
    let now = 0;
    const sweep = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("database away"))
      .mockResolvedValue(undefined);
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => null,
      now: () => now,
    });

    expect(() => background.offer()).not.toThrow();
    await settle();
    now += BACKGROUND_SWEEP_INTERVAL_MS;
    background.offer();
    await settle();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it("runs the sweep after the response through after(), and not before", async () => {
    const sweep = vi.fn(async () => {});
    const scheduled: Array<() => void | Promise<void>> = [];
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => callback => scheduled.push(callback),
    });

    background.offer();
    await settle();
    expect(sweep).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);

    await scheduled[0]();
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("runs the sweep here when after() cannot be used, as outside a request", async () => {
    const sweep = vi.fn(async () => {});
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => () => {
        throw new Error("after() was called outside a request scope");
      },
    });

    background.offer();
    await settle();
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("starts another sweep, and says so, when one has run so long it is taken as stuck", async () => {
    let now = 0;
    const warnStale = vi.fn();
    // A sweep that never settles, as a storage call that never returns.
    const sweep = vi.fn(() => new Promise<void>(() => {}));
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => null,
      warnStale,
      now: () => now,
    });

    background.offer();
    now += 4 * BACKGROUND_SWEEP_INTERVAL_MS;
    background.offer();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(warnStale).not.toHaveBeenCalled();

    now += BACKGROUND_SWEEP_INTERVAL_MS;
    background.offer();
    await settle();
    expect(sweep).toHaveBeenCalledTimes(2);
    expect(warnStale).toHaveBeenCalledTimes(1);
  });

  it("drops a queued sweep that was replaced as stale before it started", async () => {
    let now = 0;
    const sweep = vi.fn(async () => {});
    // after() callbacks the platform holds and has not run yet.
    const scheduled: Array<() => void | Promise<void>> = [];
    const background = createBackgroundSweep({
      sweep,
      loadAfter: () => callback => scheduled.push(callback),
      warnStale: () => {},
      now: () => now,
    });

    background.offer();
    now += 5 * BACKGROUND_SWEEP_INTERVAL_MS;
    background.offer();
    expect(scheduled).toHaveLength(2);

    // The platform runs both late: only the newer one may start a sweep.
    await scheduled[0]();
    await scheduled[1]();
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  describe("when the services it sweeps through are released", () => {
    // The count of releases, as `servicesReleaseCount` keeps it.
    let releases = 0;
    const release = () => {
      releases += 1;
    };

    it("drops a queued sweep the platform runs after the release", async () => {
      releases = 0;
      const sweep = vi.fn(async (_released: () => boolean) => {});
      const scheduled: Array<() => void | Promise<void>> = [];
      const background = createBackgroundSweep({
        sweep,
        loadAfter: () => callback => scheduled.push(callback),
        releases: () => releases,
      });

      background.offer();
      release();
      await scheduled[0]();

      expect(sweep).not.toHaveBeenCalled();
    });

    it("starts afresh for the next registration, its minute not carried over", async () => {
      releases = 0;
      const now = 1_000_000;
      const sweep = vi.fn(async (_released: () => boolean) => {});
      const background = createBackgroundSweep({
        sweep,
        loadAfter: () => null,
        releases: () => releases,
        now: () => now,
      });

      background.offer();
      await settle();
      release();
      background.offer();
      await settle();

      expect(sweep).toHaveBeenCalledTimes(2);
    });

    it("lets a run that finishes after a release leave the next registration's run its hold", async () => {
      releases = 0;
      let now = 1_000_000;
      const finishes: Array<() => void> = [];
      const sweep = vi.fn(
        (_released: () => boolean) =>
          new Promise<void>(resolve => finishes.push(resolve))
      );
      const background = createBackgroundSweep({
        sweep,
        loadAfter: () => null,
        releases: () => releases,
        now: () => now,
      });

      // The old registration's run, then a release and the next one's run, all
      // in the same millisecond.
      background.offer();
      release();
      background.offer();
      expect(sweep).toHaveBeenCalledTimes(2);

      // The old run finishes; the new one is still under way.
      finishes[0]();
      await settle();
      now += BACKGROUND_SWEEP_INTERVAL_MS;
      background.offer();

      expect(sweep).toHaveBeenCalledTimes(2);
    });

    it("tells a sweep under way that the services went, and starts the next one beside it", async () => {
      releases = 0;
      const told: Array<() => boolean> = [];
      // A sweep that stays running, as one mid-way through its deletes.
      const sweep = vi.fn(
        (released: () => boolean) =>
          new Promise<void>(() => {
            told.push(released);
          })
      );
      const background = createBackgroundSweep({
        sweep,
        loadAfter: () => null,
        releases: () => releases,
      });

      background.offer();
      expect(told[0]()).toBe(false);
      release();
      expect(told[0]()).toBe(true);

      // The next registration's read is not held back by the old run.
      background.offer();
      expect(sweep).toHaveBeenCalledTimes(2);
      expect(told[1]()).toBe(false);
    });
  });
});
