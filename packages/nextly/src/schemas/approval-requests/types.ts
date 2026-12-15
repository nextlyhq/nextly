/**
 * The approval request vocabulary the table stores.
 *
 * Which state may follow which is the domain's question, answered in
 * `domains/agent-access/approvals/request-states.ts`; this module only names
 * the values a row can hold, so the three dialect schemas and the domain
 * share one list.
 *
 * @module schemas/approval-requests/types
 */

/**
 * The states a request can be in.
 *
 * - `waiting`: made, waiting for its person on the approval page. Read as
 *   `expired` once its hour is over, whether or not that was written yet.
 * - `approved`: its person approved it; nothing has run yet.
 * - `running`: the server is running what it holds.
 * - `ran`: everything it held ran; the result is kept.
 * - `failed`: something it held failed or was refused when it ran, or its
 *   caller no longer stood; the result so far is kept.
 * - `out_of_date`: what it would change changed since it was made, so it
 *   did not run (or stopped where it found that); the caller asks again.
 * - `refused`: its person did not allow it.
 * - `withdrawn`: its caller took it back.
 * - `expired`: nobody answered within its hour.
 */
export const APPROVAL_REQUEST_STATES = [
  "waiting",
  "approved",
  "running",
  "ran",
  "failed",
  "out_of_date",
  "refused",
  "withdrawn",
  "expired",
] as const;

export type ApprovalRequestState = (typeof APPROVAL_REQUEST_STATES)[number];
