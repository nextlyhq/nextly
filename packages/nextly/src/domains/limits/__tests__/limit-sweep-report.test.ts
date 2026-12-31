/**
 * A sweep that fails because the database was away is told once, at `info`,
 * and the next sweep tries again; any other failure stays a warning each time.
 *
 * Swept through `sweepAndReport`, as the job runner's pass sweeps, with a store
 * whose connection fails as a cut one does: the store answers "unreachable"
 * over the adapter's connection error.
 *
 * @module domains/limits/__tests__/limit-sweep-report.test
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import { limitStoreUnavailable } from "../limit-store";
import { limitSweepSucceeded, sweepAndReport } from "../limit-sweep-report";

/** Every line logged, with its level. */
function captureLog() {
  const lines: { level: string; kind?: unknown }[] = [];
  const at = (level: string) => (payload: object) =>
    lines.push({ level, ...(payload as { kind?: unknown }) });
  setNextlyLogger({
    error: at("error"),
    warn: at("warn"),
    info: at("info"),
    debug: at("debug"),
  });
  return lines;
}

/** The adapter's error for a connection cut under a statement. */
function connectionCut(): Error {
  return Object.assign(new Error("Connection terminated unexpectedly"), {
    name: "DatabaseError",
    kind: "connection",
  });
}

/** A store whose sweeps answer with `outcomes`, one each, in turn. */
function storeAnswering(outcomes: Array<number | Error>) {
  let swept = 0;
  return {
    sweeps: () => swept,
    sweep: async () => {
      const outcome = outcomes[swept];
      swept += 1;
      if (outcome instanceof Error) throw outcome;
      return outcome ?? 0;
    },
  };
}

/** The store's own answer for a failure it met: unreachable, over what it met. */
const unreachable = (met: Error) =>
  limitStoreUnavailable("unreachable", { cause: met });

beforeEach(() => {
  limitSweepSucceeded();
});

afterEach(() => {
  setNextlyLogger(undefined);
});

describe("a limit store sweep that failed", () => {
  it("is told once, at info, when its connection was cut, and the next sweep goes ahead", async () => {
    const log = captureLog();
    const store = storeAnswering([
      unreachable(connectionCut()),
      unreachable(connectionCut()),
      3,
    ]);

    await sweepAndReport(store);
    await sweepAndReport(store);
    await sweepAndReport(store);

    // Each sweep ran: a failure stops none of the ones after it.
    expect(store.sweeps()).toBe(3);
    expect(log).toEqual([
      expect.objectContaining({
        level: "info",
        kind: "limit-store-sweep-failed",
      }),
    ]);
  });

  it("is told again after a sweep in between succeeded", async () => {
    const log = captureLog();
    const store = storeAnswering([
      unreachable(connectionCut()),
      1,
      unreachable(connectionCut()),
    ]);

    for (let i = 0; i < 3; i += 1) await sweepAndReport(store);

    expect(log.map(line => line.level)).toEqual(["info", "info"]);
  });

  it("counts a call over its time as the database away", async () => {
    const log = captureLog();

    await sweepAndReport(storeAnswering([limitStoreUnavailable("timeout")]));

    expect(log.map(line => line.level)).toEqual(["info"]);
  });

  it("stays a warning every time for a fault the next sweep would meet too", async () => {
    // The control: a store that answers "unreachable" over a bug is not the
    // database away, and is never quieted.
    const log = captureLog();
    const fault = () =>
      unreachable(new TypeError("cannot read rows of undefined"));
    const store = storeAnswering([fault(), fault()]);

    await sweepAndReport(store);
    await sweepAndReport(store);

    expect(log.map(line => line.level)).toEqual(["warn", "warn"]);
  });
});
