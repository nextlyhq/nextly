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
import type { OperationDefinition } from "../../operations/definition";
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

/** What decides whether a held run is followed here. */
export interface FollowFacts {
  readonly stdinIsTerminal: boolean;
  readonly stdoutIsTerminal: boolean;
  /** The output mode resolved as the renderer resolves it (`--json` or `NEXTLY_OUTPUT`). */
  readonly outputMode: "text" | "json";
  /** False under `--no-wait`. */
  readonly wait: boolean;
  readonly ci: boolean;
  /** The agent the site names the run's credential for (an agent pass or a marked key), or null. */
  readonly siteAgent: string | null;
  /** The coding agent detected running the command line, or null. */
  readonly localAgent: string | null;
}

/**
 * Whether a held run is followed here until it is decided: only a person's own run (no agent
 * pass, no coding agent detected) in a terminal they can answer at (standard input and output
 * both one), outside CI, with text output and without `--no-wait`. Anywhere else the run ends
 * with 5 and the request's link, for its caller to follow: an agent is never kept waiting on a
 * person, even in a terminal.
 *
 * @experimental
 */
export function followsHeldRun(facts: FollowFacts): boolean {
  return (
    facts.stdinIsTerminal &&
    facts.stdoutIsTerminal &&
    facts.outputMode === "text" &&
    facts.wait &&
    !facts.ci &&
    facts.siteAgent === null &&
    facts.localAgent === null
  );
}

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

/** The code of a run that stopped at a changed target, its earlier writes kept. */
const STOPPED_AT_CHANGED_TARGET = "OPERATION_STOPPED_AT_CHANGED_TARGET";

/** How each operation of a request's run ended, one line each. */
function itemLines(approval: SiteApproval): string[] {
  return (approval.result ?? []).map(
    item =>
      `  ${item.operation}: ${item.status}${item.error === undefined ? "" : `: ${item.error.message}`}`
  );
}

/**
 * A request that ended out of date: what it would change changed since it was asked. Nothing ran
 * where it stopped before its first operation; where it stopped part-way, what ran before stays.
 */
function outOfDateLines(approval: SiteApproval): string[] {
  // Changes stay where an operation ran, or wrote before it stopped at a changed target (which
  // ends it refused with that code, its earlier writes kept).
  const ran = (approval.result ?? []).some(
    item =>
      item.status === "done" || item.error?.code === STOPPED_AT_CHANGED_TARGET
  );
  if (!ran) {
    return [
      "Approved, but what it would change changed since it was asked, so nothing ran. Run the command again to ask again.",
    ];
  }
  return [
    "Approved, but it stopped where what it would change had changed since it was asked. What ran before that stays:",
    ...itemLines(approval),
  ];
}

/**
 * The lines a person reads for one operation's run that is done, from its result, as the
 * operation's own `text` writes them; null where the command line has no words of its own for it.
 *
 * @experimental
 */
export type ItemText = (
  operation: string,
  result: unknown
) => readonly string[] | null;

/**
 * The words a followed request's done run of `operation` reads in: its own `text`, once the result
 * the site sent parses as the operation's output (which keeps only the fields it declares), and
 * only where the output's schema answers at once. Null for another operation, a result that does
 * not parse, or an operation with no words of its own.
 *
 * @experimental
 */
export function operationItemText(
  operation: Pick<OperationDefinition, "id" | "output" | "text">
): ItemText {
  return (id, result) => {
    if (id !== operation.id || operation.text === undefined) return null;
    const parsed = operation.output["~standard"].validate(result);
    if (parsed instanceof Promise || parsed.issues !== undefined) return null;
    return operation.text(parsed.value, { color: false, again: [] });
  };
}

/** Each done operation of a request that ran, in its own words, where `itemText` has them. */
function ranLines(approval: SiteApproval, itemText: ItemText | undefined) {
  if (itemText === undefined) return [];
  return (approval.result ?? []).flatMap(item =>
    item.status === "done" && item.result !== undefined
      ? (itemText(item.operation, item.result) ?? [])
      : []
  );
}

/**
 * What a followed request's end prints: how it ended, with what each operation that ran says it
 * did (`itemText`), and, for a run that failed, how each operation ended.
 *
 * @experimental
 */
export function decidedLines(
  approval: SiteApproval,
  itemText?: ItemText
): string[] {
  switch (approval.state) {
    case "ran":
      return ["Approved, and it ran.", ...ranLines(approval, itemText)];
    case "failed":
      return [
        `Approved, but its run failed${approval.errorCode === null ? "." : ` (${approval.errorCode}).`}`,
        ...itemLines(approval),
      ];
    case "out of date":
      return outOfDateLines(approval);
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
  /** Reads the request, ended early once `signal` is aborted. */
  read(signal: AbortSignal): Promise<SiteApproval>;
  /** Resolves after `ms`, or early once `signal` is aborted. */
  pause(ms: number, signal: AbortSignal): Promise<void>;
  /** Aborted when the person stops following (Ctrl-C): the request still waits. */
  readonly signal: AbortSignal;
  /** Told of each state it moves to, such as "approved" while a long plan runs. */
  moved?(approval: SiteApproval): void;
}

/**
 * How following a request ended. A stop or a lost request carries the last state read
 * (`waiting`, or `approved` while its run goes on).
 */
export type Followed =
  | { readonly kind: "decided"; readonly approval: SiteApproval }
  | { readonly kind: "stopped"; readonly state: ApprovalState }
  | {
      readonly kind: "lost";
      readonly state: ApprovalState;
      readonly error: unknown;
    };

/** One turn's read: the request, or that following ends (stopped or lost), or that it goes on. */
type Turn =
  | { readonly kind: "read"; readonly approval: SiteApproval }
  | { readonly kind: "again" }
  | { readonly kind: "stopped" }
  | { readonly kind: "lost"; readonly error: unknown };

/**
 * One turn of following: a pause, then a read. A read the person's stop ended, or one that came
 * back after it, ends as stopped; a failed read goes on unless it was the last of
 * {@link READS_THAT_MAY_FAIL} in a row.
 */
async function turn(deps: FollowDeps, failures: number): Promise<Turn> {
  await deps.pause(APPROVAL_POLL_MS, deps.signal);
  if (deps.signal.aborted) return { kind: "stopped" };
  try {
    const approval = await deps.read(deps.signal);
    // Stopped while the read was in flight: stopped, whatever the read said.
    return deps.signal.aborted
      ? { kind: "stopped" }
      : { kind: "read", approval };
  } catch (error) {
    // A read ended by the person stopping is their stop, not a lost request.
    if (deps.signal.aborted) return { kind: "stopped" };
    return failures + 1 >= READS_THAT_MAY_FAIL
      ? { kind: "lost", error }
      : { kind: "again" };
  }
}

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
    const read = await turn(deps, failures);
    if (read.kind === "stopped" || read.kind === "lost") {
      return { ...read, state: last };
    }
    if (read.kind === "again") {
      failures += 1;
      continue;
    }
    failures = 0;
    if (read.approval.state !== last) {
      last = read.approval.state;
      deps.moved?.(read.approval);
    }
    if (DECIDED.has(read.approval.state)) {
      return { kind: "decided", approval: read.approval };
    }
  }
}
