/**
 * What an approval request holds, as the domain reads and writes it.
 *
 * @module domains/agent-access/approvals/types
 */
import type { JsonValue } from "../../../direct-api/types/jobs";
import type {
  Door,
  OperationPlanSummary,
  OperationPlanUnit,
  RiskLevel,
} from "../../../operations/definition";
import type { ApprovalRequestState } from "../../../schemas/approval-requests/types";
import type { ApprovalGroup } from "../policy/approval-list";
import type { PolicyEnvironment } from "../policy/policy";

/**
 * The callers whose runs wait for the approval page: a person's own
 * command-line sign-in, an agent pass made from one, and (once keys can be
 * marked) an agent's key.
 *
 * @experimental
 */
export type ApprovalCallerKind = "cli-sign-in" | "agent-pass" | "agent-key";

/**
 * Who asked: the credential, the sign-in it descends from (its family), the
 * person it acts for, and the agent and machine it names.
 *
 * @experimental
 */
export interface ApprovalCaller {
  readonly kind: ApprovalCallerKind;
  readonly credentialId: string;
  /** The sign-in the credential descends from: its own id for a sign-in. */
  readonly familyId: string;
  readonly personId: string;
  readonly agentName: string | null;
  readonly machine: string | null;
}

/**
 * One operation a request holds, as it runs once approved: the operation and
 * the input its caller sent, bound to the plan its approval covers.
 *
 * `input` and `steps` are null once the request has ended: they may hold
 * personal data, which is kept only while it may still run.
 *
 * @experimental
 */
export interface ApprovalItem {
  readonly operation: string;
  /** The command's words, `["posts", "purge"]`, for the page and the Inbox. */
  readonly command: readonly string[];
  /**
   * The input as the call sent it. Absent where the call sent none, which an
   * operation's schema may tell apart from `null` (a default applies only to
   * a missing input), so the approved run is asked exactly as the call was.
   */
  readonly input?: JsonValue | null;
  readonly planId: string;
  readonly fingerprint: string;
  readonly level: RiskLevel;
  /** Whether running it can't be undone: it destroys data, or acts outside the site. */
  readonly cannotBeUndone: boolean;
  readonly group: ApprovalGroup | null;
  readonly steps: readonly string[] | null;
  readonly summary: OperationPlanSummary | null;
  /**
   * Set where the operation's run hands a secret over (a new API key): the
   * request holds this item alone, it runs only while its approval is
   * answered on the page, and the page answers the secret to the approving
   * person once. Kept after the request ends, so the page can say a lost
   * hand-over's key may have been made.
   */
  readonly handsOver?: true;
}

/**
 * A count of one kind of change: "delete" 40 "form submissions". `unit` is
 * null for an item whose plan gave no summary, counted by its command alone.
 *
 * @experimental
 */
export interface ApprovalCount {
  readonly action: string;
  readonly count: number;
  readonly unit: OperationPlanUnit | null;
}

/**
 * The one line a request is shown as, its counts per kind, and whether any
 * of it can't be undone. Kept after the request ends.
 *
 * @experimental
 */
export interface ApprovalSummary {
  readonly title: string;
  readonly detail: string | null;
  readonly counts: readonly ApprovalCount[];
  readonly cannotBeUndone: boolean;
}

/**
 * How one held operation's run ended once the request ran.
 *
 * @experimental
 */
export interface ApprovalItemResult {
  readonly operation: string;
  /** The run path's outcome: `done`, `started`, `refused`, `invalid` or `failed`. */
  readonly status: string;
  readonly exitCode: number;
  readonly result?: JsonValue;
  /** The background run a long operation started. */
  readonly job?: string;
  readonly error?: { readonly code: string; readonly message: string };
}

/**
 * Whether the caller's credential stood when a request was approved, or
 * when it ran: standing, ended at its natural end, or ended early.
 *
 * @experimental
 */
export type CallerStanding =
  | "standing"
  | "ended"
  | "revoked"
  | "signed-out"
  | "deactivated"
  | "gone";

/**
 * One request as stored.
 *
 * @experimental
 */
export interface ApprovalRequestRow {
  readonly id: string;
  readonly state: ApprovalRequestState;
  readonly personId: string;
  readonly callerKind: ApprovalCallerKind;
  readonly credentialId: string;
  readonly credentialFamilyId: string;
  readonly agentName: string | null;
  readonly door: Door;
  readonly machine: string | null;
  readonly environment: PolicyEnvironment;
  readonly items: readonly ApprovalItem[];
  readonly summary: ApprovalSummary;
  readonly dedupeKey: string | null;
  readonly runId: string | null;
  readonly createdAt: number;
  readonly endsAt: number;
  readonly decidedAt: number | null;
  readonly decidedBy: string | null;
  readonly decidedVia: string | null;
  readonly decidedDevice: string | null;
  readonly decidedPlace: string | null;
  readonly passAtApproval: CallerStanding | null;
  readonly result: readonly ApprovalItemResult[] | null;
  readonly errorCode: string | null;
  readonly ranAt: number | null;
  readonly inputsClearedAt: number | null;
  readonly updatedAt: number;
}
