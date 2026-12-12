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
 * One check, used by every route that needs it (an identity's unlink, a
 * person's Retry and Cancel of a background job), so they cannot drift.
 *
 * @module auth/csrf/cross-site-session-write
 */

import { NextlyError } from "../../errors";
import { env } from "../../lib/env";
import type { AuthContext } from "../middleware";

import { isUnsafeMethod, validateOrigin } from "./validate";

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
    validateOrigin(req, env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? [])
  ) {
    return null;
  }
  return NextlyError.csrfFailed({ logContext: { reason, httpMethod } });
}
