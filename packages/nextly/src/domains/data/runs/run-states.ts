/**
 * Which state a data run may move to from which.
 *
 * One table answers it for every caller: the step runner, cancel, resume,
 * and the readers that only ask whether a run is over. A move not in the
 * table is refused, so a run cannot come back from `done` or `cancelled`,
 * and a run cannot finish without having run.
 *
 * @module domains/data/runs/run-states
 */

import { NextlyError } from "../../../errors";
import type { DataRunState } from "../../../schemas/data-runs/types";

/**
 * Each state's allowed next states.
 *
 * - A queued run starts running, or is paused or cancelled before it starts.
 * - A running run finishes (`done`), fails, is cancelled at the end of a
 *   step, pauses, or stops to wait for a person's approval. One whose runner
 *   stopped part-way (its hold lapsed, see `run-hold`) is resumed: back to
 *   `queued`, at its stored position. Resuming checks the runner stopped.
 * - Waiting for approval goes on (back to `queued`) once approved, or is
 *   cancelled.
 * - A paused run is resumed (back to `queued`) or cancelled.
 * - A failed run may be resumed from where it stopped (back to `queued`).
 * - `cancelled` and `done` are final.
 */
const DATA_RUN_MOVES: Readonly<Record<DataRunState, readonly DataRunState[]>> =
  {
    queued: ["running", "paused", "cancelled"],
    running: [
      "done",
      "failed",
      "cancelled",
      "paused",
      "waiting_for_approval",
      "queued",
    ],
    waiting_for_approval: ["queued", "cancelled"],
    paused: ["queued", "cancelled"],
    failed: ["queued"],
    cancelled: [],
    done: [],
  };

/** Whether a run in `from` may move to `to`. */
export function canMoveRun(from: DataRunState, to: DataRunState): boolean {
  return DATA_RUN_MOVES[from].includes(to);
}

/**
 * Refuse a move the table does not allow, naming both states so the caller
 * learns what the run is in now.
 */
export function assertRunMove(from: DataRunState, to: DataRunState): void {
  if (canMoveRun(from, to)) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `A data run that is ${from.replaceAll("_", " ")} cannot become ${to.replaceAll("_", " ")}.`,
    logContext: { from, to },
  });
}

/**
 * Whether a run is over: nothing moves it again. Derived from the table, so
 * the two cannot disagree about which states are final.
 */
export function isFinalRunState(state: DataRunState): boolean {
  return DATA_RUN_MOVES[state].length === 0;
}

/**
 * The states from which a cancel stops the run at once, because no step is
 * in flight: it is waiting for a runner, for a person, or for a resume.
 * A running run is asked instead, and stops at the end of its current step.
 */
export const CANCEL_AT_ONCE_STATES: readonly DataRunState[] = [
  "queued",
  "waiting_for_approval",
  "paused",
];
