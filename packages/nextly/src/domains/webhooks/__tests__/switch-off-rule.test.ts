/**
 * The switch-off rule at its edges, and the failing mark's date.
 *
 * An endpoint is switched off by the delivery that fails for good when at
 * least five in a row have, and the run began a whole day before or more.
 * Time before the run counts for nothing; a delivery that arrives ends it.
 */
import { describe, expect, it } from "vitest";

import {
  FAILING_MARK_AFTER_MS,
  SWITCH_OFF_AFTER_MS,
  failingMark,
  runAfterFailure,
  switchesOff,
  type FailureRun,
} from "../delivery-policy";
import { storedFailingMark, storedSwitchOffRun } from "../failure-run";

const HOUR = 60 * 60 * 1000;
const START = new Date("2026-11-25T21:10:00.000Z");

function at(hours: number): Date {
  return new Date(START.getTime() + hours * HOUR);
}

/** The run after failures for good at each of these hours, in order. */
function runOf(hours: number[]): FailureRun | null {
  let run: FailureRun | null = null;
  for (const hour of hours) run = runAfterFailure(run, at(hour));
  return run;
}

describe("the switch-off rule", () => {
  it("counts the run from its first failure", () => {
    expect(runOf([0, 1, 2])).toEqual({ count: 3, since: at(0) });
  });

  it("keeps an endpoint with 4 failures on, however long the run", () => {
    const run = runOf([0, 10, 20, 30]);
    expect(run?.count).toBe(4);
    expect(switchesOff(run as FailureRun, at(30))).toBe(false);
  });

  it("keeps an endpoint with 5 failures inside 24 hours on", () => {
    const run = runOf([0, 1, 2, 3, 23.99]) as FailureRun;
    expect(run.count).toBe(5);
    expect(switchesOff(run, at(23.99))).toBe(false);
  });

  it("switches off at a run exactly 24 hours old", () => {
    const run = runOf([0, 1, 2, 3, 24]) as FailureRun;
    expect(at(24).getTime() - run.since.getTime()).toBe(SWITCH_OFF_AFTER_MS);
    expect(switchesOff(run, at(24))).toBe(true);
  });

  it("starts again after a success: the earlier failures are gone", () => {
    // Four failures, then a delivery arrives (the run ends: null), then the
    // run restarts at hour 20.
    let run: FailureRun | null = runOf([0, 1, 2, 3]);
    run = null;
    for (const hour of [20, 21, 22, 23, 25])
      run = runAfterFailure(run, at(hour));
    expect(run).toEqual({ count: 5, since: at(20) });
    expect(switchesOff(run as FailureRun, at(25))).toBe(false);
  });

  it("does not count days of idleness before a burst of 5", () => {
    // Idle for days (no run), then five failures within an hour.
    const burst = runOf([72, 72.2, 72.4, 72.6, 72.8]) as FailureRun;
    expect(burst.since).toEqual(at(72));
    expect(switchesOff(burst, at(72.8))).toBe(false);
    // Not until the run itself is a day old.
    const later = runAfterFailure(burst, at(95.9));
    expect(switchesOff(later, at(95.9))).toBe(false);
    const dayOld = runAfterFailure(burst, at(96));
    expect(switchesOff(dayOld, at(96))).toBe(true);
  });
});

describe("the failing mark", () => {
  it("is absent before 12 hours and for no run", () => {
    expect(failingMark(null, at(30))).toBeNull();
    expect(failingMark({ since: at(0) }, at(11.99))).toBeNull();
  });

  it("dates the earliest switch-off a day after the run began", () => {
    expect(failingMark({ since: at(0) }, at(12))).toEqual({
      since: at(0),
      switchOffAt: at(24),
    });
    expect(at(12).getTime() - at(0).getTime()).toBe(FAILING_MARK_AFTER_MS);
  });

  it("never dates the switch-off in the past: past the day, it is now", () => {
    expect(failingMark({ since: at(0) }, at(25))?.switchOffAt).toEqual(at(25));
  });

  it("dates a run of 2 failures over 30 hours to now, the earliest it can go", () => {
    const run = runOf([0, 30]) as FailureRun;
    expect(run.count).toBe(2);
    // The day is up, but 3 more failures are needed; the next one could be
    // the first of them at the earliest.
    expect(failingMark(run, at(30))).toEqual({
      since: at(0),
      switchOffAt: at(30),
    });
    expect(switchesOff(run, at(30))).toBe(false);
  });
});

describe("the run, as an endpoint read gives it", () => {
  it("counts a failing endpoint's failures in a row beside its mark", () => {
    const row = { enabled: true, failureCount: 7, failingSince: at(0) };
    expect(storedFailingMark(row, at(13))).toEqual({
      since: at(0),
      switchOffAt: at(24),
      count: 7,
    });
    // Before hour 12 there is no mark, count or not.
    expect(storedFailingMark(row, at(11))).toBeNull();
  });

  it("keeps the run that ended in the switch-off while it is still off", () => {
    const off = {
      failureCount: 9,
      failingSince: at(0),
      switchedOffAt: at(25),
      switchedOffUntil: null,
    };
    expect(storedSwitchOffRun(off)).toEqual({ count: 9, since: at(0) });
  });

  it("gives no run once it was turned back on, or for one never switched off", () => {
    // A run read after it was turned back on would be a later one.
    expect(
      storedSwitchOffRun({
        failureCount: 2,
        failingSince: at(30),
        switchedOffAt: at(25),
        switchedOffUntil: at(28),
      })
    ).toBeNull();
    expect(
      storedSwitchOffRun({
        failureCount: 3,
        failingSince: at(0),
        switchedOffAt: null,
        switchedOffUntil: null,
      })
    ).toBeNull();
  });
});
