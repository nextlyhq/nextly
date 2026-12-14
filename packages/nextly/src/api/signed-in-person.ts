/**
 * The signed-in person behind a request, refusing an API key.
 *
 * For a route whose resource is a person's own (their notices, their dashboard
 * pins): a key has none, so it is refused before anything is read, for every
 * method, since reading such a thing is as personal as changing it.
 *
 * And for a site-wide setting that only a person decides
 * ({@link signedInPersonWith}): the permission is asked first, then anything
 * but a session is refused.
 *
 * @module api/signed-in-person
 */
import type { AuthContext } from "../auth/middleware";
import {
  isErrorResponse,
  requireAnyPermission,
  requireAuthentication,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { NextlyError } from "../errors/nextly-error";

/**
 * The signed-in person, or a refusal: unauthenticated as such, an API key as
 * "Only a signed-in person can `doing`".
 */
export async function signedInPerson(
  req: Request,
  doing: string
): Promise<AuthContext> {
  const auth = await requireAuthentication(req);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  if (auth.authMethod === "api-key") {
    throw NextlyError.personOnly({
      doing,
      logContext: { reason: `an api key cannot ${doing}` },
    });
  }
  return auth;
}

/**
 * The signed-in person, if they hold any of `permissions`, or a refusal: no
 * one signed in and a missing permission as such; anything but a session (an
 * API key, any other bearer) as "Only a signed-in person can `doing`". For a
 * site-wide setting that is a person's decision, never a key's or an
 * agent's, such as whether the site shares usage data or lets AI agents in.
 */
export async function signedInPersonWith(
  req: Request,
  permissions: ReadonlyArray<{ action: string; resource: string }>,
  refusal: { doing: string; route: string }
): Promise<AuthContext> {
  const auth = await requireAnyPermission(req, [...permissions]);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  if (auth.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing: refusal.doing,
      logContext: { reason: "session-only", route: refusal.route },
    });
  }
  return auth;
}
