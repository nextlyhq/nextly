/**
 * The activity row a person's Retry or Cancel of a background job writes.
 *
 * One row per action that took effect, in the transaction of the write that
 * made it, after the person's account and then the job's row are locked
 * (`job-person-actions`): the action commits with its row or not at all. A
 * request that changed nothing (a repeat, or one refused) writes none.
 *
 * The row is the person's, filed under the jobs' own namespace beside the
 * job's run row (`job-run-row`). The two say different things and may both be
 * written for one Cancel: the run row, written as the job's run-as person or
 * the system, says the job's run ended and what its attempts changed; this
 * one says who cancelled it. A Retry writes no run row: the job runs again,
 * and its run is recorded when it ends.
 *
 * Who the job runs as, its input and its errors are never in the row: it
 * names the job by its id and type, the action, and how many attempts the
 * job had made by then.
 *
 * @module domains/jobs/job-person-action-row
 */

import type { RequestActor } from "../../auth/request-actor";
import {
  recordSettingsActivityIn,
  type SettingsActivityTransaction,
} from "../audit/record-settings-activity";
import { BACKGROUND_JOB_ACTIVITY_COLLECTION } from "../audit/system-run";

import type { JobRow } from "./jobs-repository";

/**
 * What a person did to a job, as its row says it: queued it again, ended it,
 * or asked the attempt running it to be its last.
 */
export type JobPersonActionDone = "retried" | "cancelled" | "cancel-requested";

/**
 * Record, in `tx`, that `actor` took `done` on `job`, the job as read before
 * the action. A row the log refuses fails the action, unless the log is
 * behind the code (`recordSettingsActivityIn`). Nothing for an actor the log
 * names no one by: the site's own trusted code.
 */
export function recordJobPersonActionIn(
  tx: SettingsActivityTransaction,
  job: Pick<JobRow, "id" | "slug" | "attemptCount">,
  done: JobPersonActionDone,
  actor: RequestActor | undefined
): Promise<void> {
  return recordSettingsActivityIn(tx, {
    action: "update",
    collection: BACKGROUND_JOB_ACTIVITY_COLLECTION,
    entityId: job.id,
    entityTitle: job.slug,
    metadata: { operation: done, attempts: job.attemptCount },
    actor: actor ?? null,
  });
}
