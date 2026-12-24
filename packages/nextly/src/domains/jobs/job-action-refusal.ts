/**
 * The reasons a person's Retry or Cancel of a background job can be refused,
 * as `job-person-actions` (the rule) gives them. Declared beside the rule
 * rather than in it, as a leaf with no imports: the error types
 * (`errors/public-data`) and the jobs list's published types name it, and the
 * admin compiles those from source, where the rule's own graph doesn't resolve.
 *
 * @module domains/jobs/job-action-refusal
 */

/**
 * Why a Retry or a Cancel was refused, as a client reads it in the error's
 * `data.reason` (and the log records it): one list, so a client can tell the
 * refusals apart without reading their words. Each says no more than its
 * message does: `run-as-inactive` and `run-as-missing` name nobody.
 *
 * - `sweep`: one of the site's recurring sweeps, which every pass queues again
 *   (a Stuck sweep may still be retried now; it is never cancelled);
 * - `running`: "Retry now" of a Stuck job a runner is trying at that moment;
 * - `not-failed`: Retry of a job that is not failed;
 * - `run-as-inactive`, `run-as-missing`: Retry of a job whose run-as person is
 *   deactivated, or no longer exists;
 * - `finished`: Cancel of a job that already succeeded;
 * - `not-cancellable`: Cancel of a job in a state no rule covers;
 * - `superseded`: Retry of a job whose dedupe key a newer outstanding job of
 *   the same work now holds;
 * - `changed`: the job kept changing under the action; read it again.
 *
 * @experimental
 */
export type JobActionRefusalReason =
  | "sweep"
  | "running"
  | "not-failed"
  | "run-as-inactive"
  | "run-as-missing"
  | "finished"
  | "not-cancellable"
  | "superseded"
  | "changed";
