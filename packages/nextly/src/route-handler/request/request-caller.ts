/**
 * The caller a request is served as, with the identity parameters a request
 * may not set for itself removed first.
 */

import { admittedActionOf, type AuthContext } from "@nextly/auth/middleware";
import { actorFromAuthContext } from "@nextly/auth/request-actor";

import { ensureServicesInitialized } from "..";
import type { RequestCaller } from "../../auth/caller-scope";
import { resolveRoleSlugs } from "../../services/lib/permissions";

/**
 * The route param names identity used to travel under. Nothing writes or reads
 * them any more, but `parseRestRoute` copies every query-string key into
 * `routeParams`, so a client can still send them; they are dropped before
 * dispatch, so a handler that ever read one again would find nothing forged.
 */
const RESERVED_IDENTITY_PARAMS = [
  "_authenticatedUserId",
  "_authenticatedUserName",
  "_authenticatedUserEmail",
  "_authenticatedUserRoles",
  "_authenticatedActorType",
  "_authenticatedActorId",
  "_authenticatedPermissions",
  "_authenticatedClaims",
] as const;

export function stripReservedIdentityParams(
  routeParams: Record<string, string> | undefined
): void {
  if (!routeParams) return;
  for (const name of RESERVED_IDENTITY_PARAMS) delete routeParams[name];
}

/**
 * Who the authorized caller is, for the handlers dispatched on its behalf,
 * carried in request context (`runWithRequestCaller`) rather than in params.
 *
 * The acting identity is resolved here, the only place that knows how the
 * request authenticated: a write attributes to the API key itself when one was
 * used, rather than silently to the user that owns the key. Verified extra
 * claims travel with it, so a rule decides on the same identity over HTTP that
 * it gets through the Direct API.
 */
export async function requestCallerFor(
  authorizedUser: AuthContext | undefined,
  // Whether the handler hands roles to access rules, per
  // {@link needsResolvedRoles}. Roles are resolved (a DB query for session auth)
  // only when needed, so routes that never read them don't pay for a lookup.
  needsRoles: boolean
): Promise<RequestCaller | undefined> {
  if (!authorizedUser) return undefined;
  // The role lookup reads the app's services, which a route signed-in alone
  // has not started yet (its gate reads none): started first, as the
  // dispatch would only later. Idempotent where a gate already started them.
  if (needsRoles) await ensureServicesInitialized();
  const roles = needsRoles
    ? ((await resolveRoleSlugs(authorizedUser)) ?? [])
    : undefined;
  return Object.freeze({
    userId: authorizedUser.userId,
    ...(authorizedUser.userName ? { name: authorizedUser.userName } : {}),
    ...(authorizedUser.userEmail ? { email: authorizedUser.userEmail } : {}),
    ...(authorizedUser.claims
      ? { claims: Object.freeze({ ...authorizedUser.claims }) }
      : {}),
    actor: Object.freeze(actorFromAuthContext(authorizedUser)),
    ...(roles ? { roles: Object.freeze([...roles]) } : {}),
    // The action a write route admitted the caller on, where it accepts
    // several, so the dispatch attests only an update the route ran.
    ...(admittedActionOf(authorizedUser)
      ? { routeAction: admittedActionOf(authorizedUser) }
      : {}),
  });
}

export const _requestCallerForTest = requestCallerFor;

export const _stripReservedIdentityParamsForTest = stripReservedIdentityParams;
