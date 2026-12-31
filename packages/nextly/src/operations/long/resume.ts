/**
 * Resuming a background run: the one rule `nextly jobs resume` and the command line's own pick-up
 * both keep.
 *
 * A paused or failed run, or one whose runner stopped part-way, is queued again at its stored
 * position with a new pass (`DataRuns.resume`). On the person's machine a run that still waits on
 * a pass (queued, or between passes, with nothing holding it longer than its lease) is left as it
 * is, for the command line to drive here: a laptop that runs no jobs is never left with a run
 * nothing moves. A run waiting for a person's approval goes on once approved, never by a resume.
 *
 * @module operations/long/resume
 * @experimental
 */
import type { DataRunView } from "../../domains/data/runs/data-runs";
import { NextlyError } from "../../errors/nextly-error";
import type { Door } from "../definition";

import type { OperationRunRecord } from "./runs";

/**
 * Resumes the run `id` as asked through `door`, and answers it as it now stands. With `step`,
 * only while it stands where whoever asked was told it does.
 *
 * @throws NextlyError (`NOT_FOUND`) when there is no such run, and (`CONFLICT`) when it can't be
 *   resumed: done, cancelled, waiting for approval, gone on from `step`, or still run by a runner
 *   elsewhere.
 */
export async function resumeRun(
  record: Pick<OperationRunRecord, "get" | "resume">,
  id: string,
  door: Door,
  { step }: { step?: number } = {}
): Promise<DataRunView> {
  const run = await record.get(id);
  if (run === null) throw NextlyError.notFound({ logContext: { runId: id } });
  if (run.runsIn !== "jobs") {
    // Every run is recorded for the jobs runner; one that is not has no pass for anything to run.
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This background run was recorded to be run by an earlier command line, and no pass can run it.",
      logContext: { runId: id, runsIn: run.runsIn },
    });
  }
  if (run.state === "waiting_for_approval") {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This background run waits for a person's approval. It goes on once approved, not by resuming it.",
      logContext: { runId: id },
    });
  }
  const waitsOnPass =
    (run.state === "queued" || run.state === "running") && !run.runnerStopped;
  if (door === "local" && waitsOnPass) return run;
  return record.resume(id, { step });
}
