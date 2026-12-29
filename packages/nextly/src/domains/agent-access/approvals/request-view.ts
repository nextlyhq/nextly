/**
 * An approval request as its caller reads it, wherever they read it: the
 * command door's routes (`api/approvals/requester-routes`) and the
 * `approvals` operations (`operations/core/approvals`) both answer this one
 * view, so the two can't come to show a request differently. The approval
 * page's view (`approvalPageView`) is this view with what only its person
 * reads added, so the page can't show a request differently either.
 *
 * The view holds what the request asks for and where it stands, the approval
 * page's link, and its result once it ran. Never the inputs: the caller sent
 * them, and they may hold personal data the request clears when it ends.
 *
 * @module domains/agent-access/approvals/request-view
 * @experimental
 */
import { z } from "zod";

import { RISK_LEVELS } from "../../../operations/definition";
import type { ApprovalRequestState } from "../../../schemas/approval-requests/types";

import { stateAt } from "./request-states";
import type { ApprovalRequestRow } from "./types";

/**
 * The most requests one page of a caller's list holds, whichever way it is
 * read.
 *
 * @experimental
 */
export const APPROVAL_REQUESTS_PAGE_MOST = 50;

/**
 * The approval page of a request, in the admin.
 *
 * @experimental
 */
export function approvalPagePath(id: string): string {
  return `/admin/approvals/${id}`;
}

/** The words a caller reads a request's state as. */
const STATE_WORD_LIST = [
  "waiting",
  "approved",
  "ran",
  "failed",
  "out of date",
  "refused",
  "withdrawn",
  "expired",
] as const;

type StateWord = (typeof STATE_WORD_LIST)[number];

/** Each stored state as the caller reads it: running is still approved. */
const STATE_WORDS: Readonly<Record<ApprovalRequestState, StateWord>> = {
  waiting: "waiting",
  approved: "approved",
  running: "approved",
  ran: "ran",
  failed: "failed",
  out_of_date: "out of date",
  refused: "refused",
  withdrawn: "withdrawn",
  expired: "expired",
};

/**
 * The state `request` reads as to its caller at `now`: a waiting one past its
 * hour as expired, and a running one as approved.
 *
 * @experimental
 */
function stateWordAt(
  request: Pick<ApprovalRequestRow, "state" | "endsAt">,
  now: number
): StateWord {
  return STATE_WORDS[stateAt(request, now)];
}

/**
 * How `request` stands at `now`, as the rest of a sentence that names it: "is
 * withdrawn", "has already run".
 */
export function stateClauseAt(
  request: Pick<ApprovalRequestRow, "state" | "endsAt">,
  now: number
): string {
  const word = stateWordAt(request, now);
  if (word === "ran") return "has already run";
  return word === "failed" ? "has failed" : `is ${word}`;
}

/** The words for what a count counts, as one and as several. */
const UNIT = z.object({ one: z.string(), other: z.string() });

/**
 * An approval request as its caller reads it, as a schema: the operations'
 * declared output, and the type the view is made to.
 *
 * @experimental
 */
export const APPROVAL_REQUEST_VIEW = z.object({
  id: z.string(),
  state: z.enum(STATE_WORD_LIST),
  /** The request's approval page, on the site it was made on. */
  link: z.string(),
  summary: z.object({
    title: z.string(),
    detail: z.string().nullable(),
    counts: z
      .array(
        z.object({
          action: z.string(),
          count: z.number(),
          unit: UNIT.nullable(),
        })
      )
      .readonly(),
    cannotBeUndone: z.boolean(),
  }),
  /** The agent that asked, or null for the person's own sign-in. */
  agent: z.string().nullable(),
  operations: z
    .array(
      z.object({
        operation: z.string(),
        command: z.array(z.string()).readonly(),
        level: z.enum(RISK_LEVELS),
        /** Null once the request has ended: its steps are cleared with its inputs. */
        steps: z.array(z.string()).readonly().nullable(),
        summary: z
          .object({
            action: z.string(),
            count: z.number(),
            unit: UNIT,
            detail: z.string().optional(),
          })
          .nullable(),
        /**
         * Present, as true, where the operation's run hands a secret over (a
         * new API key), which the approval page answers to its person once:
         * so the page can say a lost hand-over's key may have been made. The
         * secret itself is never part of the view.
         */
        handsOver: z.literal(true).optional(),
      })
    )
    .readonly(),
  createdAt: z.string(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
  decidedVia: z.string().nullable(),
  /** How each operation's run ended, once the request ran. */
  result: z
    .array(
      z.object({
        operation: z.string(),
        status: z.string(),
        exitCode: z.number(),
        result: z.unknown().optional(),
        job: z.string().optional(),
        error: z.object({ code: z.string(), message: z.string() }).optional(),
      })
    )
    .readonly()
    .nullable(),
  errorCode: z.string().nullable(),
  ranAt: z.string().nullable(),
});

/**
 * An approval request as its caller reads it.
 *
 * @experimental
 */
export type ApprovalRequestView = z.infer<typeof APPROVAL_REQUEST_VIEW>;

/** `at` as an ISO time, or null for a time not reached. */
function isoOrNull(at: number | null): string | null {
  return at === null ? null : new Date(at).toISOString();
}

/**
 * `row` as its caller reads it at `now`, its approval page on the site at
 * `origin`. Never the inputs: the caller sent them.
 *
 * @experimental
 */
export function approvalRequestView(
  row: ApprovalRequestRow,
  origin: string,
  now: number
): ApprovalRequestView {
  return {
    id: row.id,
    state: stateWordAt(row, now),
    link: `${origin}${approvalPagePath(row.id)}`,
    summary: row.summary,
    agent: row.agentName,
    operations: row.items.map(item => ({
      operation: item.operation,
      command: item.command,
      level: item.level,
      steps: item.steps,
      summary: item.summary,
      ...(item.handsOver === true ? { handsOver: true as const } : {}),
    })),
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.endsAt).toISOString(),
    decidedAt: isoOrNull(row.decidedAt),
    decidedVia: row.decidedVia,
    result: row.result,
    errorCode: row.errorCode,
    ranAt: isoOrNull(row.ranAt),
  };
}

/**
 * An approval request as its person reads it on the approval page: the
 * caller's view, and what the page shows beside it.
 *
 * @experimental
 */
export type ApprovalPageView = ApprovalRequestView & {
  readonly view: "own";
  /** Approved and still running, so the page reads it again until it ends. */
  readonly running: boolean;
  /** The person it is for, by name: "For <person>". */
  readonly for: string;
  /** The site's environment it would run on. */
  readonly environment: string;
  /** The machine it was asked from, where the caller named one. */
  readonly machine: string | null;
  /** The device it was decided on, as its browser named itself. */
  readonly decidedDevice: string | null;
  /**
   * When its caller took it back, for a withdrawn request: the page says
   * when. A withdrawal records no decision, so its last write is that time.
   */
  readonly withdrawnAt: string | null;
};

/**
 * `row` as its person reads it on the approval page at `now`: the caller's
 * view of it (`approvalRequestView`), with the running mark, the person's
 * name `person`, and the request's environment, machine and decision device,
 * and when it was withdrawn.
 *
 * @experimental
 */
export function approvalPageView(
  row: ApprovalRequestRow,
  origin: string,
  now: number,
  person: string
): ApprovalPageView {
  return {
    ...approvalRequestView(row, origin, now),
    view: "own",
    running: stateAt(row, now) === "running",
    for: person,
    environment: row.environment,
    machine: row.machine,
    decidedDevice: row.decidedDevice,
    withdrawnAt:
      row.state === "withdrawn" ? new Date(row.updatedAt).toISOString() : null,
  };
}
