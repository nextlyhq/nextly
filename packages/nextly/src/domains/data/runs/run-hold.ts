/**
 * How long a runner holds a running data run, and when it counts as stopped.
 *
 * A running run names the one runner taking its steps (`runner_id`) and
 * until when it holds the run (`held_until`). The holder renews the hold as
 * it takes the run up and at every saved step, so a hold that has lapsed
 * means its runner went quiet for longer than any step may take: the process
 * crashed, was killed at a host's time limit, or the pass that should have
 * taken the next step never ran. Such a run has no step in flight, so a
 * person may cancel it at once or resume it from its stored position.
 *
 * Both numbers come from one fact: every step ends well inside the shortest
 * time limit a serverless host gives a function, 300 seconds on Vercel's
 * free plan. A step is given at most a fifth of it, and a hold lasts twice
 * it, so a runner part-way through a step is never taken for one that
 * stopped. A queued run handed to a pass carries a hold too: a pass that
 * never comes (its job cancelled) lets it lapse.
 *
 * @module domains/data/runs/run-hold
 */

import type { DataRunRow } from "./runs-repository";

/** The shortest time limit a serverless host gives one function call. */
const SHORTEST_HOST_LIMIT_MS = 300_000;

/** The most time one step is given, whatever a caller asks for. */
export const LONGEST_STEP_MS = SHORTEST_HOST_LIMIT_MS / 5;

/** How long a runner holds a run past its last saved step. */
export const RUN_HOLD_MS = SHORTEST_HOST_LIMIT_MS * 2;

/** When a hold renewed at `now` lapses. */
export function holdUntil(now: Date): Date {
  return new Date(now.getTime() + RUN_HOLD_MS);
}

/**
 * Whether a run's runner has stopped: the run is running, or queued and
 * handed to a pass, and its hold has lapsed. A held run with no hold recorded
 * counts as stopped, since no runner said it holds it. A queued run handed to
 * nobody is waiting for any runner, which is the scheduled-work rule's
 * question, not this one.
 */
export function runnerStopped(
  run: Pick<DataRunRow, "state" | "runnerId" | "heldUntil">,
  now: Date
): boolean {
  const held =
    run.state === "running" ||
    (run.state === "queued" && run.runnerId !== null);
  if (!held) return false;
  return run.heldUntil === null || run.heldUntil.getTime() <= now.getTime();
}
