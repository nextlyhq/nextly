/**
 * Signing the command line in, and the declared route tables the router reads.
 * API keys' routes are rows of the operations table (`api/rest-operations`).
 */

import type { OperationType, ServiceType } from "@nextly/services/dispatcher";

import { matchRoute } from "../../api/rest-operations/match";

import type { ParsedRoute } from "./parsed-route";

/**
 * Routes as data: each row a verb, a path whose `:name` parts are read into
 * the route's params, the handler's method and the dispatcher's operation
 * word.
 */
export type RouteTable = ReadonlyArray<{
  verb: string;
  path: readonly string[];
  method: string;
  operation: OperationType;
  /** The service whose method answers it, where the table names one per row. */
  service?: ServiceType;
  /** Whether a longer path is answered too, its further segments ignored. */
  trailing?: boolean;
}>;

/**
 * The command line's sign-in routes and a person's list of their sign-ins
 * (@experimental), as data: each row a verb, a path whose `:name` parts are
 * read into the route's params, the handler's method and the dispatcher's
 * operation word. Only a path of exactly a row's length matches, so a longer
 * path is not mistaken for a shorter route.
 *
 * - `POST /cli-sign-in/browser` starts a browser sign-in (the command line);
 *   `GET /cli-sign-in/browser/:requestId` shows it, and `POST …/approve` and
 *   `…/deny` decide it (the signed-in person's page); `POST …/token`
 *   exchanges its code (the command line).
 * - `POST /cli-sign-in/phone` starts a phone sign-in (the command line);
 *   `POST /cli-sign-in/phone/find`, `…/approve` and `…/deny` take the typed
 *   code (the signed-in person's page); `POST …/token` polls (the command
 *   line).
 * - `POST /cli-sign-in/renew` renews the command line's sign-in with its
 *   refresh token; `POST /cli-sign-in/sign-out` ends it;
 *   `POST /cli-sign-in/agent-pass` makes an agent pass from it.
 * - `GET /cli-sign-ins` lists the person's sign-ins and agent passes, and
 *   `DELETE /cli-sign-ins/:credentialId` ends one.
 */
const CLI_SIGN_IN_ROUTES: RouteTable = [
  {
    verb: "POST",
    path: ["cli-sign-in", "browser"],
    method: "startBrowserSignIn",
    operation: "create",
  },
  {
    verb: "GET",
    path: ["cli-sign-in", "browser", ":requestId"],
    method: "describeBrowserSignIn",
    operation: "single",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "approve"],
    method: "approveBrowserSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "deny"],
    method: "denyBrowserSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "token"],
    method: "exchangeBrowserSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone"],
    method: "startPhoneSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "find"],
    method: "findPhoneSignIn",
    operation: "single",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "approve"],
    method: "approvePhoneSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "deny"],
    method: "denyPhoneSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "token"],
    method: "pollPhoneSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "sign-out"],
    method: "signOutCli",
    operation: "delete",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "renew"],
    method: "renewCliSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "agent-pass"],
    method: "issueAgentPass",
    operation: "create",
  },
  {
    verb: "GET",
    path: ["cli-sign-ins"],
    method: "listCliSignIns",
    operation: "list",
  },
  {
    verb: "DELETE",
    path: ["cli-sign-ins", ":credentialId"],
    method: "revokeCliSignIn",
    operation: "delete",
  },
];

/**
 * The route of `table` that `params` and `httpMethod` name, as its row's
 * service or else `service`'s, or null. The shared matcher decides: a path of
 * exactly a row's length, or longer for a row marked `trailing`, and of several
 * matches the most specific (`api/rest-operations/match`).
 */
export function parseRouteTable(
  service: ServiceType | undefined,
  table: RouteTable,
  params: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // The one matcher every declared route table uses: exact length, the most specific route.
  const matched = matchRoute(table, params, httpMethod);
  if (matched === null) return null;
  // The path's own parts win over a query parameter of the same name.
  Object.assign(routeParams, matched.named);
  return {
    service: matched.route.service ?? service,
    operation: matched.route.operation,
    method: matched.route.method,
    routeParams,
  };
}

export function parseCliSignInRoutes(
  params: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  return parseRouteTable(
    "cliSignIn",
    CLI_SIGN_IN_ROUTES,
    params,
    httpMethod,
    routeParams
  );
}
