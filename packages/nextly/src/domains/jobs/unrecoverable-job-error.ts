/**
 * What a handler throws when no later attempt could do the job's work.
 *
 * Every other error is taken to be one a retry may mend, since the runner
 * cannot tell a mail server that is down from work that can never be done.
 * The handler can, and this is how it says so: the job ends as failed at
 * once, whatever attempts it had left, through the same write and alert any
 * failure for good goes through.
 *
 * @module domains/jobs/unrecoverable-job-error
 */

/**
 * Found by this mark rather than by `instanceof`, which is false for an
 * error made by a second loaded copy of this module: a plugin's bundle and
 * the app's can each carry one.
 */
const UNRECOVERABLE_JOB: unique symbol = Symbol.for(
  "nextly/UnrecoverableJobError"
);

/**
 * Thrown by a job's handler to end the job as failed now, with no retry.
 *
 * It takes a code, not a sentence: the code is what the job's row, its
 * activity entry and the failed-job alert keep, so nothing a handler holds
 * (a recipient, a link) can reach them through this error. Log anything more
 * an operator needs, without secrets, before throwing.
 *
 * @experimental
 */
export class UnrecoverableJobError extends Error {
  readonly [UNRECOVERABLE_JOB] = true;

  /**
   * @param code - Why, as an identifier of letters, digits, `_`, `.` and
   *   `-`, such as `EXPORT_SOURCE_DELETED`. Anything else is recorded as
   *   `UnrecoverableJobError` instead.
   */
  constructor(readonly code: string) {
    super(`The job can't be done, and won't be tried again: ${code}`);
    this.name = "UnrecoverableJobError";
  }
}

/** Whether a handler's error says its job can never be done. */
export function isUnrecoverableJobError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as Record<symbol, unknown>)[UNRECOVERABLE_JOB] === true
  );
}
