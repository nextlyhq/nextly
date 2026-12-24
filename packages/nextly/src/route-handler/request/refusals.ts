/**
 * The answers a request is refused with at the route gate, before dispatch.
 */

import {
  authorizeCaller,
  createJsonErrorResponse,
  isErrorResponse,
  type AuthContext,
} from "@nextly/auth/middleware";

import { buildErrorResponse } from "../../api/error-response";
import { readOrGenerateRequestId } from "../../api/request-id";
// canonical respondX wire shapes (spec §5.1) instead of the
// hand-rolled `{ data: <payload> }` envelope.
import { withSessionCacheHeaders } from "../../api/response-shapes";
import { crossSiteSessionWrite } from "../../auth/csrf/cross-site-session-write";
import { NextlyError } from "../../errors/nextly-error";
import { ruleCouldNotRunIn } from "../../errors/rule-could-not-run";
import { getNextlyLogger } from "../../observability/logger";

/**
 * A refusal at the route gate, before dispatch. For a method whose answers
 * belong to one caller, the refusal does too: a shared cache replaying one
 * person's 401 or 403 to another hides from them what they may read.
 */
/**
 * The answer for a route whose gate asked a rule that could not run, its own
 * query having waited out the bound for a database connection: 503 with the
 * rule's subject and the retry hint, built and RETURNED as the refusals beside
 * it are, since the gate runs outside the dispatcher's error mapping and a
 * throw would surface as the framework's bare 500. Anything else the gate
 * throws is rethrown as before.
 */
export function gateRuleCouldNotRun(req: Request, error: unknown): Response {
  const couldNotRun = ruleCouldNotRunIn(error);
  if (!couldNotRun) throw error;
  // Who asked decides which rule ran, so no shared cache may replay it.
  return withSessionCacheHeaders(
    buildErrorResponse(couldNotRun, {
      requestId: readOrGenerateRequestId(req),
    })
  );
}

/**
 * The answer for a request whose body is not JSON: 400 `INVALID_INPUT` in the
 * one envelope, saying so, for every route that reads a JSON body itself.
 */
export function bodyNotJson(req: Request): Response {
  return buildErrorResponse(
    NextlyError.invalidInput({
      message: "The request body is not valid JSON.",
      logContext: { reason: "body-not-json" },
    }),
    { requestId: readOrGenerateRequestId(req) }
  );
}

/**
 * The answer for a failure a directly served route caught: a `NextlyError`
 * as itself, anything else as the one envelope's `INTERNAL_ERROR`, logged as
 * a server fault under `kind` with what went wrong, which the body never
 * carries. Built and RETURNED as the refusals beside it are, since these
 * routes run outside the dispatcher's error mapping.
 */
export function failureAnswer(
  req: Request,
  error: unknown,
  kind: string
): Response {
  const requestId = readOrGenerateRequestId(req);
  if (NextlyError.is(error) && error.code !== "INTERNAL_ERROR") {
    return buildErrorResponse(error, { requestId });
  }
  const fault = NextlyError.is(error)
    ? error
    : NextlyError.internal({
        ...(error instanceof Error ? { cause: error } : {}),
      });
  try {
    getNextlyLogger().error({
      kind,
      ...fault.toLogJSON(requestId),
      route: new URL(req.url).pathname,
      method: req.method,
    });
  } catch {
    // A logger that cannot write must not change the answer.
  }
  return buildErrorResponse(fault, { requestId });
}

/**
 * The answer for an operation name a directly served route's handler does not
 * know. The route parser hands a handler only the names its tables hold, and
 * a path naming any other operation is answered not found before it reaches
 * one, so a name reaching a handler's default is the parser's table and the
 * handler disagreeing: a server fault, answered and logged as one
 * ({@link failureAnswer}).
 */
export function operationNotDispatched(
  req: Request,
  service: string,
  operation: string
): Response {
  return failureAnswer(
    req,
    NextlyError.internal({
      logContext: { reason: "operation-not-dispatched", service, operation },
    }),
    "rest-operation-not-dispatched"
  );
}

/**
 * The grant an API key needs for its own account's identities at
 * `/api/me/identities`: the user read to list, the user update to unlink —
 * the gates `/api/users/:id/identities` asks. Only a session's own person
 * manages their identities with no permission; a key is a credential its
 * holder scoped, and acting on its maker's account does not lift that
 * scope, as it does not for any other route a key reaches.
 *
 * The caller the `/api/me` gate already authenticated is judged as it is,
 * so the key is authenticated, and its rate limit spent, once.
 */
export async function refuseKeyWithoutIdentityGrant(
  req: Request,
  service: string,
  method: string,
  caller: AuthContext
): Promise<Response | null> {
  if (service !== "identities" || caller.authMethod !== "api-key") {
    return null;
  }
  const action = method === "listUserIdentities" ? "read" : "update";
  const granted = await authorizeCaller(caller, action, "users");
  return isErrorResponse(granted) ? refuseRequest(req, method, granted) : null;
}

/**
 * The cross-site check an identity's unlink takes: the origin half of the
 * check the plugin route dispatcher gives an authenticated route's cookie
 * writes, held in `auth/csrf/cross-site-session-write` with every other route
 * that takes it.
 */
export function refuseCrossSiteIdentityWrite(
  req: Request,
  service: string,
  httpMethod: string,
  caller: AuthContext | undefined
): Response | null {
  if (service !== "identities") return null;
  const refusal = crossSiteSessionWrite(
    req,
    httpMethod,
    caller,
    "identity-write-cross-site"
  );
  return refusal === null
    ? null
    : buildErrorResponse(refusal, { requestId: readOrGenerateRequestId(req) });
}

export function refuseRequest(
  req: Request,
  method: string,
  refusal: Parameters<typeof createJsonErrorResponse>[0]
): Response {
  // Answered with the request's own id, as every other error is.
  const response = createJsonErrorResponse(refusal, req);
  // A named entry answered as missing depends on who asked, unlike a missing
  // entry's 404, and a 404 is cacheable by default: kept private, so a shared
  // cache never replays one caller's answer to another who may read it.
  return SESSION_PRIVATE_METHODS.has(method) || refusal.statusCode === 404
    ? withSessionCacheHeaders(response)
    : response;
}

/**
 * Mark a response as belonging to one session.
 *
 * A session-gated GET is otherwise an ordinary cacheable response, so a shared
 * proxy may retain one caller's payload and serve it to the next request
 * without the authentication check running again. `Vary: Cookie` states what
 * the response depends on, for any cache that stores it regardless.
 *
 * Applied to the REFUSAL as well as the answer. A cached 401 replayed to a
 * request that does carry a session is the same defect pointing the other way,
 * and it is the direction that looks like a working gate.
 */
/**
 * Methods whose responses are scoped to ONE caller's session, success or
 * failure alike.
 *
 * A recovery point belongs to a person rather than to a document, so both the
 * snapshot and the refusal are caller-specific: a cached 404 replayed to an
 * authorized reader hides their own unsaved work.
 */
export const SESSION_PRIVATE_METHODS = new Set([
  "getEntryAutosave",
  "getSingleAutosave",
  // A history page marks where the caller last looked, and a comparison can
  // start from it, so both answer one person.
  "listEntryVersions",
  "listSingleVersions",
  "getEntryVersionDiff",
  "getSingleVersionDiff",
  // Whether a document's events are readable depends on who asks, so neither
  // the list nor the refusal is shared between callers.
  "listEntryEvents",
  "listSingleEvents",
  // Which fields a caller may read decides what they are told of a source,
  // and which texts they are listed.
  "getEntrySourceChange",
  "getSingleSourceChange",
  "getEntryTranslationUnits",
  "getSingleTranslationUnits",
  // What a publish of every language would do is told only to a caller who
  // may publish, naming only the fields they may read.
  "previewPublishAllSingleLocales",
  "previewPublishAllLocales",
  // An account's linked identities are told to that account's person, or to
  // someone allowed to manage it, so neither the list nor its refusal is
  // shared between callers.
  "listUserIdentities",
]);
