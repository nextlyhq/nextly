/**
 * A background job's one activity row.
 *
 * A job that is not a sweep is one run (`domains/audit/system-run`): its
 * handler's writes are counted into it rather than recorded a row each, and
 * the job is recorded once, when it ends: done, failed for good or cancelled.
 * An attempt that ends in a retry sets the run aside, keeping what it changed
 * for the attempt that ends the job, which folds it in; so the row's counts
 * are the whole job's, over every attempt.
 *
 * The row is written by the terminal write itself, in its transaction, beside
 * the job's state (`JobsRepository`): a job recorded as ended always has its
 * row, and a write the lease fence refuses writes none. No other code decides
 * when a job has ended.
 *
 * @module domains/jobs/job-run-row
 */

import type { ActivityWriteDb } from "../../services/dashboard/activity-log-service";
import {
  finishSystemRun,
  openSystemRun,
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
  Exclude<FinalizeOutcome, "retry"> | "cancelled",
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
 * A failure reaches the caller, and so rolls back the write it records.
 */
export async function recordJobRunIn(
  tx: JobsTx,
  end: JobRunEnd | undefined,
  ended: FinalizeOutcome | "cancelled",
  attempts: number = end?.attempts ?? 0
): Promise<void> {
  if (end === undefined) return;
  const db = tx.getDrizzle<ActivityWriteDb>();
  if (ended === "retry") {
    await setAsideSystemRun(end.run, { tx: db });
    return;
  }
  await finishSystemRun(end.run, RUN_OUTCOME[ended], {
    tx: db,
    facts: {
      attempts,
      ...(ended === "failed" && end.failedReason !== undefined
        ? { failedReason: end.failedReason }
        : {}),
    },
  });
}
