/**
 * Who asks an AI access route, and what they may see there.
 *
 * Only a signed-in person is answered: an API key, an agent's pass and an AI
 * app's are refused, whatever they hold. A person needs a role in force now,
 * as using the admin does, and a holder of `manage-ai-access` sees and
 * changes what is the site's.
 *
 * @module api/ai-access-caller
 */
import {
  authorizeCallerForAny,
  isErrorResponse,
  requireAuthentication,
  type AuthContext,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { directRoleIdsOfUsers } from "../services/lib/permissions";

import { personHolding } from "./signed-in-person";

/** The permission that changes the setting, as stored: `manage-ai-access`. */
export const MANAGE_AI_ACCESS = {
  action: "manage",
  resource: "ai-access",
} as const;

/**
 * What a caller who isn't a signed-in person with a role is asked, so that
 * their refusal is the permission check's own.
 */
const READ_AI_ACCESS = [
  { action: "read", resource: "settings" },
  MANAGE_AI_ACCESS,
] as const;

/**
 * Whether the person holds a role in force now, which is what using the admin
 * asks. Read from the database rather than from the session's token, so a
 * role taken away counts at once; a read that fails is thrown, never taken
 * for an answer.
 */
async function holdsARole(userId: string): Promise<boolean> {
  const roles = (await directRoleIdsOfUsers([userId])).get(userId);
  return (roles?.size ?? 0) > 0;
}

/**
 * The person asking, and whether they hold `manage-ai-access`. Anyone else is
 * refused: no one signed in, a person with no role, and any caller that is
 * not a person's session, in `refusal`'s words.
 */
export async function aiAccessCaller(
  req: Request,
  refusal: { doing: string; route: string }
): Promise<{ caller: AuthContext; manages: boolean }> {
  const caller = await requireAuthentication(req);
  if (isErrorResponse(caller)) throw toNextlyAuthError(caller);
  if (caller.authMethod === "session") {
    const manages = await authorizeCallerForAny(caller, [MANAGE_AI_ACCESS]);
    if (!isErrorResponse(manages)) return { caller, manages: true };
    if (await holdsARole(caller.userId)) return { caller, manages: false };
  }
  return {
    caller: await personHolding(caller, READ_AI_ACCESS, refusal),
    manages: false,
  };
}
