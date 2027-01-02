/**
 * A stored job as the jobs list and the person actions answer with it: the
 * one mapping both use, so a field a screen reads arrives the same from
 * either.
 *
 * @module domains/jobs/job-list-row
 */

import type { JobListRow } from "../../api/jobs-list-types";
import { withoutQueryValues } from "../../errors/failure-text";

import { jobDisplayStatus } from "./job-display-status";
import { readPersonActions } from "./job-person-action-record";
import { isSweepJob, type JobRegistry } from "./job-registry";
import type { JobSummaryRow } from "./jobs-repository";

/**
 * The row a client reads: its derived status beside the stored state, whether
 * it is a sweep, and who retried or cancelled it. Never its `input`.
 */
export function toJobListRow(
  row: JobSummaryRow,
  now: Date,
  registry: Pick<JobRegistry, "get">
): JobListRow {
  return {
    id: row.id,
    slug: row.slug,
    state: row.state,
    status: jobDisplayStatus(row, now),
    attemptCount: row.attemptCount,
    lastError:
      row.lastError === null ? null : withoutQueryValues(row.lastError),
    runAt: row.runAt,
    nextAttemptAt: row.nextAttemptAt,
    sweep: isSweepJob(registry, row.slug),
    cancelRequestedAt: row.cancelRequestedAt,
    personActions: readPersonActions(row.personActions),
    stuckSince: row.stuckSince,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
