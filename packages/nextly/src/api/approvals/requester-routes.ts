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
import { z } from "zod";

import { acceptedOwnOrigin } from "../../auth/csrf/validate";
import type { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import {
  APPROVAL_REQUESTS_PAGE_MOST,
  approvalRequestView as viewOf,
} from "../../domains/agent-access/approvals/request-view";
import { genericPublicMessage } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import type { CommandDoorCaller } from "../command-door/authenticate";
import { respondAction, respondDoc, respondList } from "../response-shapes";

/** The first path segment the routes answer under `{api}/command`. */
const APPROVALS = "approvals";

/**
 * The most requests one list answers, and the page size when none is asked:
 * the most a page of a caller's requests holds, however it is read.
 */
const LIST_LIMIT = APPROVAL_REQUESTS_PAGE_MOST;

/** A list's page and size, from its query: page 1 of 50 unless asked. */
const LIST_QUERY = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT).default(LIST_LIMIT),
});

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

function notFound(): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "approval-request-not-the-callers" },
  });
}

/** A known address asked with a method it does not take, as the door answers it. */
function methodNotAllowed(): NextlyError {
  return new NextlyError({
    code: "METHOD_NOT_ALLOWED",
    publicMessage: genericPublicMessage("METHOD_NOT_ALLOWED"),
  });
}

/** The method each address under the routes takes, or null for an address that is not one. */
function methodFor(
  id: string | undefined,
  action: string | undefined,
  rest: readonly string[]
): "GET" | "POST" | null {
  if (rest.length > 0) return null;
  if (id === undefined || action === undefined) return "GET";
  return action === "withdraw" ? "POST" : null;
}

/** Page `page` of the caller's family's requests, in the list's canonical shape. */
async function familyList(
  req: Request,
  family: string | null,
  approvals: () => ApprovalRequests
): Promise<Response> {
  const query = LIST_QUERY.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!query.success) {
    throw NextlyError.invalidInput({
      message: "Give page as a whole number from 1, and limit from 1 to 50.",
    });
  }
  const { page, limit } = query.data;
  const { rows, total } =
    family === null
      ? { rows: [], total: 0 }
      : await approvals().listForFamily(family, {
          limit,
          offset: (page - 1) * limit,
        });
  const origin = acceptedOwnOrigin(req);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return respondList(
    rows.map(row => viewOf(row, origin, Date.now())),
    {
      total,
      page,
      limit,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    }
  );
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
  const method = methodFor(id, action, rest);
  if (method === null) throw notFound();
  if (req.method !== method) throw methodNotAllowed();
  if (id === undefined) return familyList(req, family, approvals);
  if (action === undefined) {
    // A key has no family, so no request is its own.
    if (family === null) throw notFound();
    const row = await approvals().getForFamily(id, { familyId: family });
    return respondDoc(viewOf(row, origin, Date.now()));
  }
  // The withdrawal, the one address left.
  if (family === null) throw notFound();
  const row = await approvals().withdraw(id, { familyId: family });
  return respondAction("The approval request was withdrawn.", {
    item: viewOf(row, origin, Date.now()),
  });
}
