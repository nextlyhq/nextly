/**
 * The command door's routes for the caller of an approval request, by the
 * bearer token the door already authenticated:
 *
 * - `GET {api}/command/approvals`: the requests made through the caller's
 *   sign-in and the agent passes made from it, newest first;
 * - `GET {api}/command/approvals/<id>`: one of them, with its result once it
 *   ran;
 * - `POST {api}/command/approvals/<id>/withdraw`: take a waiting one back.
 *
 * A request is the caller's only within the sign-in family it was made
 * through, so another person, another of the same person's sign-ins, or an
 * API key gets the not-found any unknown id gets, and learns nothing of it.
 * Deciding a request is not here: only the approval page decides.
 *
 * @module api/approvals/requester-routes
 * @experimental
 */
import { acceptedOwnOrigin } from "../../auth/csrf/validate";
import { approvalPagePath } from "../../domains/agent-access/approvals/approval-notice";
import type { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import { stateAt } from "../../domains/agent-access/approvals/request-states";
import type { ApprovalRequestRow } from "../../domains/agent-access/approvals/types";
import { NextlyError } from "../../errors/nextly-error";
import type { ApprovalRequestState } from "../../schemas/approval-requests/types";
import type { CommandDoorCaller } from "../command-door/authenticate";
import { respondAction, respondDoc, respondList } from "../response-shapes";

/** The first path segment the routes answer under `{api}/command`. */
const APPROVALS = "approvals";

/** The most requests one list answers. */
const LIST_LIMIT = 50;

/** Each stored state as the caller reads it: running is still approved. */
const STATE_WORDS: Readonly<Record<ApprovalRequestState, string>> = {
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
 * Whether `params` (the path below the API's base) names these routes.
 *
 * @experimental
 */
export function isApprovalsPath(params: readonly string[]): boolean {
  return params[0] === "command" && params[1] === APPROVALS;
}

/** The sign-in family a caller's requests are kept under, or null for a key. */
function familyOf(caller: CommandDoorCaller): string | null {
  return caller.kind === "cli" ? caller.credential.familyId : null;
}

/**
 * A request as its caller reads it: what it holds and where it stands, the
 * page's link, and its result. Never the inputs: the caller sent them.
 */
function viewOf(row: ApprovalRequestRow, origin: string, now: number) {
  return {
    id: row.id,
    state: STATE_WORDS[stateAt(row, now)],
    link: `${origin}${approvalPagePath(row.id)}`,
    summary: row.summary,
    agent: row.agentName,
    operations: row.items.map(item => ({
      operation: item.operation,
      command: item.command,
      level: item.level,
      steps: item.steps,
      summary: item.summary,
    })),
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.endsAt).toISOString(),
    decidedAt:
      row.decidedAt === null ? null : new Date(row.decidedAt).toISOString(),
    decidedVia: row.decidedVia,
    result: row.result,
    errorCode: row.errorCode,
    ranAt: row.ranAt === null ? null : new Date(row.ranAt).toISOString(),
  };
}

function notFound(): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "approval-request-not-the-callers" },
  });
}

/**
 * Answer a call under `{api}/command/approvals` from an admitted `caller`.
 *
 * @experimental
 */
export async function answerApprovals(
  req: Request,
  params: readonly string[],
  caller: CommandDoorCaller,
  approvals: () => ApprovalRequests
): Promise<Response> {
  const [, , id, action, ...rest] = params;
  const family = familyOf(caller);
  const origin = acceptedOwnOrigin(req);
  if (rest.length > 0) throw notFound();
  if (id === undefined && req.method === "GET") {
    const rows =
      family === null
        ? []
        : await approvals().listForFamily(family, LIST_LIMIT + 1);
    const items = rows.slice(0, LIST_LIMIT);
    return respondList(
      items.map(row => viewOf(row, origin, Date.now())),
      {
        total: items.length,
        page: 1,
        limit: LIST_LIMIT,
        totalPages: 1,
        hasNext: rows.length > LIST_LIMIT,
        hasPrev: false,
      }
    );
  }
  if (id !== undefined && action === undefined && req.method === "GET") {
    const row = await approvals().get(id);
    if (row === null || row.credentialFamilyId !== family) throw notFound();
    return respondDoc(viewOf(row, origin, Date.now()));
  }
  if (id !== undefined && action === "withdraw" && req.method === "POST") {
    if (family === null) throw notFound();
    const row = await approvals().withdraw(id, { familyId: family });
    return respondAction("The approval request was withdrawn.", {
      item: viewOf(row, origin, Date.now()),
    });
  }
  throw notFound();
}
