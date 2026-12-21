/**
 * The approval page's routes (@experimental), for the signed-in person a
 * request is for. A route group of its own, dispatched to its own branch,
 * never the command door's bearer routes under `/command/approvals`:
 *
 * - `GET /approvals/:requestId` reads the request as the page shows it;
 * - `POST /approvals/:requestId/decision` approves or refuses it.
 */
import { parseRouteTable, type RouteTable } from "./api-access";
import type { ParsedRoute } from "./parsed-route";

const APPROVAL_PAGE_ROUTES: RouteTable = [
  {
    verb: "GET",
    path: ["approvals", ":requestId"],
    method: "readApproval",
    operation: "single",
  },
  {
    verb: "POST",
    path: ["approvals", ":requestId", "decision"],
    method: "decideApproval",
    operation: "update",
  },
];

export function parseApprovalPageRoutes(
  params: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  return parseRouteTable(
    "approvalPage",
    APPROVAL_PAGE_ROUTES,
    params,
    httpMethod,
    routeParams
  );
}
