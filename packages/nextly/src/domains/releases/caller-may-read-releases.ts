/**
 * Whether a caller outside the releases service may read releases, asked of
 * that service, which owns the decision: a reader that withholds what releases
 * hold from a caller who may not read them asks this one rule rather than
 * keeping a second, which would drift from it (a grant to create or publish
 * releases lets a person read them; a scoped key's own scope decides first).
 *
 * @module domains/releases/caller-may-read-releases
 */
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { container } from "../../di/container";
import type { UserContext } from "../collections/services/collection-types";

import type { ReleasesService } from "./services/releases-service";

/**
 * Whether `caller` may read releases. Trusted server work has already decided
 * who is asking. Without the releases service there is no one to ask, and the
 * answer is no: what releases hold is withheld rather than shown unjudged.
 */
export async function callerMayReadReleases(caller: {
  overrideAccess?: boolean;
  user?: UserContext;
  authenticatedScope?: AuthenticatedScope;
}): Promise<boolean> {
  if (caller.overrideAccess === true) return true;
  if (!container.has("releasesService")) return false;
  const user = caller.user;
  return container.get<ReleasesService>("releasesService").mayRead({
    userId: user?.id ?? null,
    // Forwarded so a code-defined rule judges the real person, as every
    // other constructor of a release actor does.
    ...(user?.roles !== undefined && { userRoles: user.roles }),
    ...(caller.authenticatedScope !== undefined && {
      authenticatedScope: caller.authenticatedScope,
    }),
  });
}
