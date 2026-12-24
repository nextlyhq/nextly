/**
 * The cross-site check a session-authenticated write takes where no CSRF
 * token travels: an unsafe request the session cookie authenticated is
 * refused unless it came from the app's own origin, or one the app allows.
 *
 * A `SameSite=Lax` cookie already stays off a cross-site write from another
 * site; this holds where the cookie does travel, from a sibling subdomain or
 * a browser that ignores the attribute. An API key carries no ambient cookie
 * and sends no browser origin, so it is exempt, as everywhere else.
 *
 * One check. The built-in REST router and the media handlers ask it of every
 * write they serve, before any work (`route-handler/request/session-write-checks`);
 * the routes that also ask it once their caller is known (an identity's
 * unlink, a person's Retry and Cancel of a background job, and the others)
 * ask the same decision of the same request, so the two cannot disagree.
 *
 * @module auth/csrf/cross-site-session-write
 */

import { NextlyError } from "../../errors";
import { env } from "../../lib/env";
import { readAccessTokenCookie } from "../cookies/access-token-cookie";
import type { AuthContext } from "../middleware";
import { getSession } from "../session/get-session";

import { isUnsafeMethod, validateOrigin } from "./validate";

/** Whether the request comes from the app's own origin or one it allows. */
function originAccepted(req: Request): boolean {
  return validateOrigin(req, env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? []);
}

/** The refusal, naming the route in the log. */
function refusal(reason: string, httpMethod: string): NextlyError {
  return NextlyError.csrfFailed({ logContext: { reason, httpMethod } });
}

/**
 * The refusal for this request, or `null` when it may go on: a safe method,
 * a caller that is not a session, or an origin the app accepts. `reason`
 * names the route in the log.
 */
export function crossSiteSessionWrite(
  req: Request,
  httpMethod: string,
  caller: AuthContext | undefined,
  reason: string
): NextlyError | null {
  if (
    !isUnsafeMethod(httpMethod) ||
    caller?.authMethod !== "session" ||
    originAccepted(req)
  ) {
    return null;
  }
  return refusal(reason, httpMethod);
}

/**
 * The same check, asked before the caller is resolved: the refusal when the
 * method is unsafe, the request's session cookie authenticates someone, and
 * its origin is not one the app accepts; `null` otherwise.
 *
 * Whether the cookie authenticates is asked as authentication asks it
 * (`getSession`, which a session wins with over any `Authorization` header),
 * so this refuses exactly the requests {@link crossSiteSessionWrite} would
 * refuse once the caller is known. It is asked last, and only for a request
 * carrying the cookie from an origin the app does not accept, so a write
 * from the app's own pages costs no session read here. A session that cannot
 * be read is taken as one: the request is refused rather than let through.
 */
export async function crossSiteSessionCookieWrite(
  req: Request,
  httpMethod: string,
  reason: string
): Promise<NextlyError | null> {
  if (
    !isUnsafeMethod(httpMethod) ||
    readAccessTokenCookie(req) === null ||
    originAccepted(req)
  ) {
    return null;
  }
  return (await sessionAuthenticates(req)) ? refusal(reason, httpMethod) : null;
}

/** Whether the request's session cookie authenticates anyone. */
async function sessionAuthenticates(req: Request): Promise<boolean> {
  try {
    return (await getSession(req, env.NEXTLY_SECRET || "")).authenticated;
  } catch {
    return true;
  }
}
