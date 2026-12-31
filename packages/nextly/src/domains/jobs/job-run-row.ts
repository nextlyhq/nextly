/**
 * A background job's one activity row.
 *
 * A job that is not a sweep is one run (`domains/audit/system-run`): its
 * handler's writes are counted into it rather than recorded a row each, and
 * the job is recorded once, when it ends: done, failed for good or cancelled.
 * An attempt that ends in a retry, or leaves the job Stuck, sets the run aside, keeping what it changed
 * for the attempt that ends the job, which folds it in; so the row's counts
 * are the whole job's, over every attempt.
 *
 * The row is written by the terminal write itself, in its transaction, beside
 * the job's state (`JobsRepository`), and a write the lease fence refuses
 * writes none. No other code decides when a job has ended. The row is never
 * the end's condition: it is written in a savepoint, and one that cannot be
 * written is logged as lost while the job's end commits (`recordRunEndIn`),
 * so a job is never run again for its record.
 *
 * @module domains/jobs/job-run-row
 */

import {
  appSystemRunTarget,
  endSetAsideRunIn,
  finishSystemRun,
  openSystemRun,
  recordRunEndIn,
  setAsideSystemRun,
  type SystemRun,
  type SystemRunOutcome,
  type SystemRunTarget,
} from "../audit/system-run";

import type { FinalizeOutcome, JobRow, JobsTx } from "./jobs-repository";

/** A job's run as the write that ends an attempt of it records it. */
export interface JobRunEnd {
  run: SystemRun;
  /** The job's attempts, as its row says them, should this write end it. */
  attempts: number;
  /** Why the attempt failed, as a code, should it fail the job for good. */
  failedReason?: string;
}

/** How a job's end reads as a run's outcome. */
const RUN_OUTCOME = {
  done: "finished",
  failed: "failed",
  cancelled: "cancelled",
} as const satisfies Record<
  Exclude<FinalizeOutcome, "retry" | "stuck"> | "cancelled",
  SystemRunOutcome
>;

/**
 * Open the run of one attempt at `job`: titled with its type, recorded as the
 * person it runs as (`automation`) or, running as nobody, as the system.
 */
export function openJobRun(
  target: SystemRunTarget,
  job: Pick<JobRow, "id" | "slug" | "runAsUserId">
): Promise<SystemRun> {
  return openSystemRun(
    {
      kind: "job",
      id: job.id,
      title: job.slug,
      actor:
        job.runAsUserId === null
          ? { kind: "system" }
          : { kind: "automation", userId: job.runAsUserId },
    },
    target,
    { marker: "carried" }
  );
}

/**
 * Record, on `tx`, how the write on `tx` ended an attempt: the job's row for
 * an end, the attempt set aside for a retry. Nothing without a run (a sweep's
 * attempt, or a runner with no database to record on).
 *
 * In a savepoint of `tx` (`recordRunEndIn`): a record that cannot be written
 * is logged as lost, and the write it records still commits.
 */
export async function recordJobRunIn(
  tx: JobsTx,
  end: JobRunEnd | undefined,
  ended: FinalizeOutcome | "cancelled",
  attempts: number = end?.attempts ?? 0
): Promise<void> {
  if (end === undefined) return;
  // A Stuck job has not ended: it stays queued and is tried again, so its
  // attempt is set aside as a retry's is.
  if (ended === "retry" || ended === "stuck") {
    await recordRunEndIn(tx, end.run, "set-aside", db =>
      setAsideSystemRun(end.run, { tx: db })
    );
    return;
  }
  const outcome = RUN_OUTCOME[ended];
  await recordRunEndIn(tx, end.run, outcome, db =>
    finishSystemRun(end.run, outcome, {
      tx: db,
      facts: {
        attempts,
        ...(ended === "failed" && end.failedReason !== undefined
          ? { failedReason: end.failedReason }
          : {}),
      },
    })
  );
}

/**
 * Record, on `tx`, the run of job `id` ended outside any attempt (a person
 * cancelling it while it waits for a retry, or the job withdrawn), from what
 * its earlier attempts kept: nothing ran now, so a job none of whose attempts
 * kept anything gets no run row. In a savepoint: a row that cannot be written
 * is logged as lost, and the end still commits. Nothing where the app holds
 * no database to record on.
 */
export async function endSetAsideJobIn(
  tx: JobsTx,
  id: string,
  outcome: "cancelled"
): Promise<void> {
  const target = appSystemRunTarget();
  if (target === undefined) return;
  await endSetAsideRunIn(tx, target, { kind: "job", id }, outcome);
}
