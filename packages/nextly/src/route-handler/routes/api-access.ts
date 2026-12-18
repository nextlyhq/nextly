/**
 * The routes that give tools access: API keys, and signing the CLI in.
 */

import type { OperationType, ServiceType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

export function parseApiKeyRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "GET") {
    // GET /api/api-keys → list all keys for authenticated user
    return {
      service: "apiKeys",
      operation: "list",
      method: "listApiKeys",
      routeParams,
    };
  }

  if (!id && httpMethod === "POST") {
    // POST /api/api-keys → create a new API key (session-only)
    return {
      service: "apiKeys",
      operation: "create",
      method: "createApiKey",
      routeParams,
    };
  }

  if (id === "abilities" && !subresource && httpMethod === "GET") {
    // GET /api/api-keys/abilities → what a key of the asked type and role
    // would be able to do, before it is created (@experimental). Matched
    // before `:id`, which would otherwise read "abilities" as a key's id,
    // and only with nothing after it: a longer path is not this endpoint.
    return {
      service: "apiKeys",
      operation: "single",
      method: "getApiKeyAbilities",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/api-keys/:id → get single key metadata
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "single",
      method: "getApiKeyById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/api-keys/:id → update name or description (session-only)
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "update",
      method: "updateApiKey",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/api-keys/:id → revoke key (session-only)
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "delete",
      method: "revokeApiKey",
      routeParams,
    };
  }

  return null;
}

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

/** The `:name` parts of `path` read from `params`, or null when it does not match. */
function matchRoutePath(
  path: readonly string[],
  params: readonly string[]
): Record<string, string> | null {
  if (path.length !== params.length) return null;
  const named: Record<string, string> = {};
  for (const [index, part] of path.entries()) {
    const value = params[index];
    if (part.startsWith(":") && value !== "") {
      named[part.slice(1)] = value;
    } else if (part !== value) {
      return null;
    }
  }
  return named;
}

/**
 * The route of `table` that `params` and `httpMethod` name, as `service`'s,
 * or null: only a path of exactly a row's length matches, so a longer path
 * is not mistaken for a shorter route.
 */
export function parseRouteTable(
  service: ServiceType,
  table: RouteTable,
  params: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  for (const route of table) {
    if (route.verb !== httpMethod) continue;
    const named = matchRoutePath(route.path, params);
    if (named === null) continue;
    // The path's own parts win over a query parameter of the same name.
    Object.assign(routeParams, named);
    return {
      service,
      operation: route.operation,
      method: route.method,
      routeParams,
    };
  }
  return null;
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
