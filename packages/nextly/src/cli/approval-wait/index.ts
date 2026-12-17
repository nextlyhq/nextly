/**
 * What the command line shows, and does, while a run on a live site waits for
 * a person's approval (exit 5).
 *
 * The request is answered on the approval page only: nothing here can approve
 * it. In a terminal the command line prints what it asks, the page's link and
 * a QR code to open it on a phone, opens the page in a person's own browser,
 * and follows the request until it is decided, then ends as the request did.
 * Anywhere else (piped output, `--json`, an agent's run) it prints the summary
 * and the link and ends at once with 5, for the caller to follow.
 *
 * @module cli/approval-wait
 */
import type { SiteApproval } from "../door-client/approval-on-site";
import type { ApprovalState } from "../render/json-document";

/** How often a followed request is read again. */
const APPROVAL_POLL_MS = 3000;

/** Reads in a row that may fail before following stops: one lost read is not a lost request. */
const READS_THAT_MAY_FAIL = 3;

/** The states a request does not leave: following ends at the first. */
const DECIDED: ReadonlySet<ApprovalState> = new Set<ApprovalState>([
  "ran",
  "failed",
  "out of date",
  "refused",
  "withdrawn",
  "expired",
]);

/** A request as the held run's answer names it. */
export interface HeldApproval {
  readonly id: string;
  readonly link: string;
  readonly expiresAt: string;
  readonly summary?: string | null;
}

/**
 * What a held run prints: what the request asks, where to answer it, and
 * until when it waits.
 *
 * @experimental
 */
export function heldLines(approval: HeldApproval): string[] {
  const asks =
    approval.summary === undefined || approval.summary === null
      ? "Waiting for approval."
      : `Waiting for approval: ${approval.summary}`;
  return [
    asks,
    `Approve or refuse it at ${approval.link}`,
    `Request ${approval.id}, open until ${approval.expiresAt}.`,
  ];
}

/**
 * `address` as a QR code, one line of text per two rows of modules, to open
 * the page on a phone. Loaded here, on the one path that prints it, so no
 * other command loads the encoder.
 *
 * @experimental
 */
export async function qrLines(address: URL): Promise<string[]> {
  const { renderUnicodeCompact } = await import("uqr");
  return renderUnicodeCompact(address.href, { border: 1 }).split("\n");
}

/**
 * The exit code a followed request ends the run with: 0 where it ran, 1
 * where its run failed, and 2 where it never ran (refused, withdrawn,
 * expired, or out of date: what it would change had changed).
 *
 * @experimental
 */
export function decidedExitCode(state: ApprovalState): 0 | 1 | 2 {
  if (state === "ran") return 0;
  if (state === "failed") return 1;
  return 2;
}

/**
 * What a followed request's end prints: how it ended, and, for a run that
 * failed, how each operation ended.
 *
 * @experimental
 */
export function decidedLines(approval: SiteApproval): string[] {
  switch (approval.state) {
    case "ran":
      return ["Approved, and it ran."];
    case "failed":
      return [
        `Approved, but its run failed${approval.errorCode === null ? "." : ` (${approval.errorCode}).`}`,
        ...(approval.result ?? []).map(
          item =>
            `  ${item.operation}: ${item.status}${item.error === undefined ? "" : `: ${item.error.message}`}`
        ),
      ];
    case "out of date":
      return [
        "Approved, but what it would change changed since it was asked, so nothing ran. Run the command again to ask again.",
      ];
    case "refused":
      return ["Refused on the approval page. Nothing ran."];
    case "withdrawn":
      return ["Withdrawn. Nothing ran."];
    case "expired":
      return [
        "No one answered it in time, so it expired and nothing ran. Run the command again to ask again.",
      ];
    default:
      return [`The approval request is ${approval.state}.`];
  }
}

/** What following a request needs: reading it, waiting between reads, and being told to stop. */
export interface FollowDeps {
  read(): Promise<SiteApproval>;
  /** Resolves after `ms`, or early once `signal` is aborted. */
  pause(ms: number, signal: AbortSignal): Promise<void>;
  /** Aborted when the person stops following (Ctrl-C): the request still waits. */
  readonly signal: AbortSignal;
  /** Told of each state it moves to, such as "approved" while a long plan runs. */
  moved?(approval: SiteApproval): void;
}

/** How following a request ended. */
export type Followed =
  | { readonly kind: "decided"; readonly approval: SiteApproval }
  | { readonly kind: "stopped" }
  | { readonly kind: "lost"; readonly error: unknown };

/**
 * Follows a request until it is decided, the person stops following, or it
 * can no longer be read. A read that fails is tried again on the next turn,
 * up to {@link READS_THAT_MAY_FAIL} in a row.
 *
 * @experimental
 */
export async function followApproval(deps: FollowDeps): Promise<Followed> {
  let last: ApprovalState = "waiting";
  let failures = 0;
  for (;;) {
    await deps.pause(APPROVAL_POLL_MS, deps.signal);
    if (deps.signal.aborted) return { kind: "stopped" };
    let approval: SiteApproval;
    try {
      approval = await deps.read();
      failures = 0;
    } catch (error) {
      failures += 1;
      if (failures >= READS_THAT_MAY_FAIL) return { kind: "lost", error };
      continue;
    }
    if (approval.state !== last) {
      last = approval.state;
      deps.moved?.(approval);
    }
    if (DECIDED.has(approval.state)) return { kind: "decided", approval };
  }
}
