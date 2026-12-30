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

/**
 * A refusal at the route gate, before dispatch. For a method whose answers
 * belong to one caller, the refusal does too: a shared cache replaying one
 * person's 401 or 403 to another hides from them what they may read.
 */
/**
 * The answer for a route whose gate threw an answer meant for its caller,
 * built and RETURNED as the refusals beside it are, since the gate runs
 * outside the dispatcher's error mapping and a throw would surface as the
 * framework's bare 500:
 *
 * - a rule that could not run, its own query having waited out the bound for
 *   a database connection: 503 with the rule's subject and the retry hint;
 * - a departed plugin's collection or Single refused to a caller holding the
 *   permission: 409 `ENTITY_REMOVED_FROM_CODE`, its sentence and its
 *   `{ kind, slug }`, as the write guard answers a write, which the admin's
 *   write hooks read.
 *
 * Anything else the gate throws is rethrown as before.
 */
export function gateRuleCouldNotRun(req: Request, error: unknown): Response {
  const answer = ruleCouldNotRunIn(error) ?? removedWithPluginIn(error);
  if (!answer) throw error;
  // Who asked decides which rule ran, and whether the refusal names its
  // plugin, so no shared cache may replay it.
  return withSessionCacheHeaders(
    buildErrorResponse(answer, {
      requestId: readOrGenerateRequestId(req),
    })
  );
}

/** The departed plugin's refusal `error` is, where it is that refusal. */
function removedWithPluginIn(error: unknown): NextlyError | undefined {
  return NextlyError.is(error) && error.code === "ENTITY_REMOVED_FROM_CODE"
    ? error
    : undefined;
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
