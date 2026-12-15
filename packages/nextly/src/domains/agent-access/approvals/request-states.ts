/**
 * Where an approval request may go from where, and when a waiting one is
 * over by its clock alone.
 *
 * One table answers it for every writer: the hold, a decision, a withdrawal,
 * the lazy expiry and the server's run of an approved request. A move not in
 * the table is never written, so a request that ended stays ended and a
 * request runs only once it was approved.
 *
 * @module domains/agent-access/approvals/request-states
 */
import type { ApprovalRequestState } from "../../../schemas/approval-requests/types";

/**
 * How long a request waits for its person: one hour from when it was made.
 *
 * @experimental
 */
export const APPROVAL_REQUEST_LIFETIME_MS: number = 60 * 60 * 1000;

/**
 * Each state's allowed next states.
 *
 * - A waiting request is approved or refused by its person, withdrawn by its
 *   caller, or expires.
 * - An approved request starts running; or, when its caller no longer
 *   stands, fails before anything runs.
 * - A running request ran, failed, or found its target changed.
 * - Every other state is final.
 */
const REQUEST_MOVES: Readonly<
  Record<ApprovalRequestState, readonly ApprovalRequestState[]>
> = {
  waiting: ["approved", "refused", "withdrawn", "expired"],
  approved: ["running", "failed"],
  running: ["ran", "failed", "out_of_date"],
  ran: [],
  failed: [],
  out_of_date: [],
  refused: [],
  withdrawn: [],
  expired: [],
};

/**
 * The states a request may move to `to` from.
 *
 * @experimental
 */
export function statesBefore(
  to: ApprovalRequestState
): readonly ApprovalRequestState[] {
  return (Object.keys(REQUEST_MOVES) as ApprovalRequestState[]).filter(from =>
    REQUEST_MOVES[from].includes(to)
  );
}

/**
 * Whether a request in `state` is over: nothing moves it again.
 *
 * @experimental
 */
export function isEndedState(state: ApprovalRequestState): boolean {
  return REQUEST_MOVES[state].length === 0;
}

/**
 * Whether a request made at `createdAt` that still waits is over by its clock
 * at `now`: at its end and after, it reads as expired, written or not.
 *
 * @experimental
 */
export function waitIsOver(
  request: { readonly state: ApprovalRequestState; readonly endsAt: number },
  now: number
): boolean {
  return request.state === "waiting" && now >= request.endsAt;
}

/**
 * The state a request reads as at `now`: its stored state, but `expired` for
 * a waiting one whose hour is over, before that is written.
 *
 * @experimental
 */
export function stateAt(
  request: { readonly state: ApprovalRequestState; readonly endsAt: number },
  now: number
): ApprovalRequestState {
  return waitIsOver(request, now) ? "expired" : request.state;
}
