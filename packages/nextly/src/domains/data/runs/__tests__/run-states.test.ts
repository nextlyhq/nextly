/**
 * Every pair of run states, against the moves the run record allows.
 *
 * The expected moves are written out here rather than read from
 * `DATA_RUN_MOVES`, so a change to the table shows up as a failing pair
 * instead of passing because the test asked the table about itself.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors";
import {
  DATA_RUN_STATES,
  type DataRunState,
} from "../../../../schemas/data-runs/types";
import { assertRunMove, canMoveRun, isFinalRunState } from "../run-states";

const ALLOWED = new Set<string>([
  "queued>running",
  "queued>paused",
  "queued>cancelled",
  "running>done",
  "running>failed",
  "running>cancelled",
  "running>paused",
  "running>waiting_for_approval",
  // Resumed once its runner stopped part-way; `DataRuns.resume` checks that.
  "running>queued",
  "waiting_for_approval>queued",
  "waiting_for_approval>cancelled",
  "paused>queued",
  "paused>cancelled",
  "failed>queued",
]);

const pairs = DATA_RUN_STATES.flatMap(from =>
  DATA_RUN_STATES.map(to => [from, to] as [DataRunState, DataRunState])
);

describe("data run states", () => {
  it("has the seven states the run record names", () => {
    expect([...DATA_RUN_STATES].sort()).toEqual(
      [
        "cancelled",
        "done",
        "failed",
        "paused",
        "queued",
        "running",
        "waiting_for_approval",
      ].sort()
    );
  });

  it.each(pairs)("%s → %s is allowed only where listed", (from, to) => {
    expect(canMoveRun(from, to)).toBe(ALLOWED.has(`${from}>${to}`));
  });

  it.each(pairs)(
    "%s → %s is refused by assertRunMove where not listed",
    (from, to) => {
      if (ALLOWED.has(`${from}>${to}`)) {
        expect(() => assertRunMove(from, to)).not.toThrow();
        return;
      }
      let thrown: unknown;
      try {
        assertRunMove(from, to);
      } catch (error) {
        thrown = error;
      }
      expect(NextlyError.isCode(thrown, "CONFLICT")).toBe(true);
      expect((thrown as NextlyError).publicMessage).toBe(
        `A data run that is ${from.replaceAll("_", " ")} cannot become ${to.replaceAll("_", " ")}.`
      );
    }
  );

  it("treats only cancelled and done as over", () => {
    expect(DATA_RUN_STATES.filter(isFinalRunState).sort()).toEqual([
      "cancelled",
      "done",
    ]);
  });
});
