/**
 * The admin's calls behind the approval page (@experimental): reading a
 * request an agent, or the person's own command line, asked to run on the
 * site, and approving or refusing it as the signed-in person.
 *
 * Every call carries the person's session and goes through the shared
 * `fetcher`, so a refusal arrives as the canonical error envelope, read with
 * `parseApiError`. The shapes below mirror what the server's page routes
 * answer: the request as its person reads it, or, for someone else, only
 * that it isn't theirs.
 */
import { fetcher } from "../lib/api/fetcher";
import type { ActionResponse } from "../lib/api/response-types";

/** The words for what a count counts, as one and as several. */
export interface ApprovalUnit {
  one: string;
  other: string;
}

/** One kind of change a request makes: "Delete" 40 "form submissions". */
export interface ApprovalCount {
  action: string;
  count: number;
  /** Null for an operation whose plan gave no count, named by its command. */
  unit: ApprovalUnit | null;
}

/** One operation a request holds, as the page reads it. */
export interface ApprovalOperation {
  operation: string;
  /** The command's words: `["posts", "purge"]`. */
  command: readonly string[];
  level: string;
  /** What it would do, a line each; null once the request has ended. */
  steps: readonly string[] | null;
  summary: {
    action: string;
    count: number;
    unit: ApprovalUnit;
    detail?: string;
  } | null;
  /**
   * Present where the operation's run hands a secret over (a new API key),
   * which the decision answers once: so the page can say a lost hand-over's
   * key may have been made. Never the secret itself.
   */
  handsOver?: true;
}

/** How one operation's run ended, once the request ran. */
export interface ApprovalItemResult {
  operation: string;
  /** `done`, `started`, `refused`, `invalid` or `failed`. */
  status: string;
  exitCode: number;
  error?: { code: string; message: string };
}

/** The state a request reads as. Approved covers one still running. */
export type ApprovalState =
  | "waiting"
  | "approved"
  | "ran"
  | "failed"
  | "out of date"
  | "refused"
  | "withdrawn"
  | "expired";

/** A request as its own person reads it on the page. */
export interface ApprovalPageView {
  view: "own";
  id: string;
  state: ApprovalState;
  /** The page's own address, on the site the request was made on. */
  link: string;
  summary: {
    /** "Delete 40 form submissions". */
    title: string;
    /** "From 'Contact', older than 2025-01-01". */
    detail: string | null;
    counts: readonly ApprovalCount[];
    cannotBeUndone: boolean;
  };
  /** The agent that asked, or null for the person's own command line. */
  agent: string | null;
  operations: readonly ApprovalOperation[];
  /** ISO 8601 times. */
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  /** Where it was decided: `phone` or `browser`. */
  decidedVia: string | null;
  result: readonly ApprovalItemResult[] | null;
  errorCode: string | null;
  ranAt: string | null;
  /** Approved and still running: the page reads it again until it ends. */
  running: boolean;
  /** The person it is for, by name. */
  for: string;
  environment: string;
  /** The machine it was asked from, where the caller named one. */
  machine: string | null;
  decidedDevice: string | null;
  /** When it was taken back, for a withdrawn request. */
  withdrawnAt: string | null;
}

/** What someone other than the request's person reads: no part of it. */
export interface ApprovalNotYoursView {
  view: "not-you";
  /** Who is signed in, by name. */
  signedInAs: string;
}

/** A request read for the page. */
export type ApprovalRead = ApprovalPageView | ApprovalNotYoursView;

/**
 * A secret an approved run handed over to the person deciding: a new API
 * key, answered once in the decision and never again, so the page keeps it
 * in its own state only.
 */
export interface ApprovalHandOver {
  key: string;
}

/**
 * A decision's answer: the request as it then stands, and, for a request
 * whose run made a key, the key, as POST /api-keys answers a new key inside
 * its item.
 */
export type ApprovalDecided = ApprovalPageView & {
  handOver?: ApprovalHandOver;
};

/** The request `id`, as the signed-in person may read it. */
export function readApproval(id: string): Promise<ApprovalRead> {
  return fetcher<ApprovalRead>(
    `/approvals/${encodeURIComponent(id)}`,
    {},
    true
  );
}

/**
 * Approve or refuse the request `id`: the request as it then stands, ran or
 * failed for a short plan, still running for a long one, with the key its
 * run handed over where it made one. Never cached: the fetcher keeps no
 * answer, and the caller holds the key in its own state.
 */
export async function decideApproval(
  id: string,
  approve: boolean
): Promise<ApprovalDecided> {
  const answer = await fetcher<ActionResponse<{ item: ApprovalDecided }>>(
    `/approvals/${encodeURIComponent(id)}/decision`,
    { method: "POST", body: JSON.stringify({ approve }) },
    true
  );
  return answer.item;
}
