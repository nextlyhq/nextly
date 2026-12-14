/**
 * The hand-off from a request to the site's usage data: nothing runs in the
 * request's own path, asks made while a run goes on are merged into one more
 * run, a failing run never reaches the request, and this process's note
 * keeps a request that owes nothing from reading anything.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  offerSiteUsage,
  resetSiteUsageOffer,
  type ScheduleRun,
} from "../after-response";
import type { SiteUsageAsk } from "../site-sends";
import { noteAfter, runOwed, type SiteUsageNote } from "../site-sends-run";

afterEach(() => resetSiteUsageOffer());

/** A site's server, run outside any test run. */
const SITE = {};

/** A schedule that holds each run until the test lets it go. */
function heldSchedule() {
  const runs: (() => Promise<void>)[] = [];
  const schedule: ScheduleRun = run => {
    runs.push(run);
  };
  return { runs, schedule };
}

describe("offering the site's usage data a turn", () => {
  it("runs nothing in the request's own path: only a run is scheduled", () => {
    const { runs, schedule } = heldSchedule();
    const run = vi.fn(async () => {});
    offerSiteUsage({ mutating: true }, { schedule, run, env: SITE });
    expect(run).not.toHaveBeenCalled();
    expect(runs).toHaveLength(1);
  });

  it("merges asks made while a run goes on into one more pass of it", async () => {
    const { runs, schedule } = heldSchedule();
    const seen: SiteUsageAsk[] = [];
    let release = () => {};
    const run = vi.fn(async (ask: SiteUsageAsk) => {
      seen.push(ask);
      if (seen.length === 1) await new Promise<void>(r => (release = r));
    });
    offerSiteUsage({ mutating: false }, { schedule, run, env: SITE });
    const first = runs[0]?.();
    // Two more requests arrive while the first run waits on the network.
    offerSiteUsage(
      { mutating: true, firstAdmin: { heardFrom: "friend" } },
      { schedule, run, env: SITE }
    );
    offerSiteUsage({ mutating: false }, { schedule, run, env: SITE });
    // Their own runs find one already going, and leave the asks to it.
    await Promise.all(runs.slice(1).map(next => next()));
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(seen).toEqual([
      { mutating: false },
      { mutating: true, firstAdmin: { heardFrom: "friend" } },
    ]);
  });

  it("takes no ask into a run before that ask's own response has gone", async () => {
    const { runs, schedule } = heldSchedule();
    const seen: SiteUsageAsk[] = [];
    let release = () => {};
    const run = vi.fn(async (ask: SiteUsageAsk) => {
      seen.push(ask);
      if (seen.length === 1) await new Promise<void>(r => (release = r));
    });
    offerSiteUsage({ mutating: false }, { schedule, run, env: SITE });
    const first = runs[0]?.();
    // Setup offers the first administrator while its own response is still
    // being made: the run going for another request must not take it.
    offerSiteUsage(
      { mutating: true, firstAdmin: { heardFrom: "search" } },
      { schedule, run, env: SITE }
    );
    release();
    await first;
    expect(seen).toEqual([{ mutating: false }]);
    // Its response gone, its own run takes it.
    await runs[1]?.();
    expect(seen).toEqual([
      { mutating: false },
      { mutating: true, firstAdmin: { heardFrom: "search" } },
    ]);
  });

  it("keeps a failed run's first administrator for the next request, not this run", async () => {
    const { runs, schedule } = heldSchedule();
    const seen: SiteUsageAsk[] = [];
    let fails = true;
    const run = vi.fn(async (ask: SiteUsageAsk) => {
      seen.push(ask);
      if (fails) throw new Error("the database went away");
    });
    offerSiteUsage(
      { mutating: true, firstAdmin: { heardFrom: "friend" } },
      { schedule, run, env: SITE }
    );
    await runs[0]?.();
    expect(seen).toHaveLength(1);
    fails = false;
    offerSiteUsage({ mutating: false }, { schedule, run, env: SITE });
    await runs[1]?.();
    expect(seen[1]).toEqual({
      mutating: false,
      firstAdmin: { heardFrom: "friend" },
    });
  });

  it.each([
    ["a test runner", { VITEST: "true" }],
    ["CI", { CI: "1" }],
  ])(
    "schedules nothing under %s, where a site sends and records nothing",
    (_, env) => {
      const { runs, schedule } = heldSchedule();
      const run = vi.fn(async () => {});
      offerSiteUsage({ mutating: true }, { schedule, run, env });
      expect(runs).toHaveLength(0);
      // The control: the same offer from a site outside a test run schedules.
      offerSiteUsage({ mutating: true }, { schedule, run, env: SITE });
      expect(runs).toHaveLength(1);
    }
  );

  it("never lets a failing run reach the request", async () => {
    const { runs, schedule } = heldSchedule();
    const run = vi.fn(async () => {
      throw new Error("the database went away");
    });
    expect(() =>
      offerSiteUsage({ mutating: true }, { schedule, run, env: SITE })
    ).not.toThrow();
    await expect(runs[0]?.()).resolves.toBeUndefined();
  });

  it("never throws when scheduling itself fails", () => {
    expect(() =>
      offerSiteUsage(
        { mutating: true },
        {
          schedule: () => {
            throw new Error("no request scope");
          },
          env: SITE,
        }
      )
    ).not.toThrow();
  });
});

describe("this process's note of what is left", () => {
  const now = new Date("2026-12-10T08:00:00.000Z");
  const fresh: SiteUsageNote = {
    summaryDoneOn: null,
    milestonesSettled: false,
    quietUntil: 0,
  };

  it("owes a run for today's summary, and none once it is done", () => {
    expect(runOwed(fresh, { mutating: false }, now)).toBe(true);
    const done = noteAfter(
      fresh,
      { sharing: true, summaryDone: true, milestonesSettled: true },
      now
    );
    expect(runOwed(done, { mutating: false }, now)).toBe(false);
    expect(runOwed(done, { mutating: true }, now)).toBe(false);
    // The next day's first request owes one again.
    expect(
      runOwed(done, { mutating: false }, new Date("2026-12-11T00:00:01.000Z"))
    ).toBe(true);
  });

  it("asks a site found not sharing again only after a change or a few minutes", () => {
    const off = noteAfter(
      fresh,
      { sharing: false, summaryDone: false, milestonesSettled: false },
      now
    );
    expect(runOwed(off, { mutating: false }, now)).toBe(false);
    expect(runOwed(off, { mutating: true }, now)).toBe(true);
    expect(
      runOwed(off, { mutating: false }, new Date(now.getTime() + 11 * 60_000))
    ).toBe(true);
  });

  it("asks about milestones after a change until they are settled", () => {
    const summaryDone = noteAfter(
      fresh,
      { sharing: true, summaryDone: true, milestonesSettled: false },
      now
    );
    expect(runOwed(summaryDone, { mutating: false }, now)).toBe(false);
    expect(runOwed(summaryDone, { mutating: true }, now)).toBe(true);
  });

  it("always runs for the first administrator", () => {
    const done = noteAfter(
      fresh,
      { sharing: false, summaryDone: true, milestonesSettled: true },
      now
    );
    expect(
      runOwed(
        done,
        { mutating: true, firstAdmin: { heardFrom: "skipped" } },
        now
      )
    ).toBe(true);
  });
});
