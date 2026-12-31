/**
 * A run as code outside core is shown it: a plugin reading its own runs, and
 * a kind's steer check. Derived from the full view core's own readers get
 * (`DataRunView`), keeping what a run says about itself and its progress and
 * leaving out how core holds it (its runner, its hold, its fences) and what
 * core keeps on its input for itself (`run-as`).
 *
 * @module domains/data/runs/run-view
 */

import type { DataRunState } from "../../../schemas/data-runs/types";

import type { DataRunView, NoRunner } from "./data-runs";
import { inputWithoutRunAs } from "./run-as";
import type { RunCounts, RunJson } from "./run-kinds";

/**
 * @experimental One run, as a plugin reads it and a kind's steer check is
 * told it.
 */
export interface RunView {
  id: string;
  kind: string;
  state: DataRunState;
  /**
   * Where it has got to, in words; for a paused run, why it paused, as
   * `<code>: <text>`.
   */
  stage: string | null;
  counts: RunCounts | null;
  /** How many steps it has saved, a pause among them. */
  step: number;
  /** Where its next step starts. */
  position: RunJson | null;
  /** The input it was started with. */
  input: RunJson | null;
  /** What it produced, once done. */
  result: RunJson | null;
  /** Why it failed, once failed. */
  error: string | null;
  /** The person who started it, by id, where one did. */
  startedBy: string | null;
  /** Whether someone asked it to stop: it stops at the end of its current step. */
  cancelRequested: boolean;
  /** Whether its runner stopped part-way: it can be resumed or cancelled at once. */
  runnerStopped: boolean;
  /** Set while it waits on a jobs runner that is not running. */
  noRunner: NoRunner | null;
  queuedAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  updatedAt: Date;
}

/** `run` as a {@link RunView}. */
export function runViewOf(run: DataRunView): RunView {
  return {
    id: run.id,
    kind: run.kind,
    state: run.state,
    stage: run.stage,
    counts: run.counts,
    step: run.step,
    position: run.position,
    input: run.input === null ? null : inputWithoutRunAs(run.input),
    result: run.result,
    error: run.error,
    startedBy: run.startedBy,
    cancelRequested: run.cancelRequestedAt !== null,
    runnerStopped: run.runnerStopped,
    noRunner: run.noRunner,
    queuedAt: run.queuedAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    updatedAt: run.updatedAt,
  };
}
