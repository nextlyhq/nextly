/**
 * The site's AI access setting, for Settings.
 *
 *   GET   /api/ai-access → how it reads: the level in force and whether AI is
 *         turned off where the site is deployed, for anyone who may use the
 *         admin; and for a holder of `manage-ai-access` also the level stored,
 *         the switch holding it at Off, and when it last changed
 *   PATCH /api/ai-access → change it: `{ "from": level, "to": level }`, where
 *         `from` is the level the person saw, so a change made from a level
 *         someone else has changed since is refused rather than applied
 *
 * Levels are `off`, `read-only`, `drafts` and `full`. Only a signed-in person
 * may read or change it: an API key, an agent pass or any other caller is
 * refused, whatever it holds. Reading asks for a role in force now, as using
 * the admin does; changing asks `manage-ai-access`, which only owners hold
 * unless a role is given it. A change must come from the site's own
 * pages, and is refused while `NEXTLY_AI=off` or the config's `ai: "off"`
 * holds the level at Off. This route is the only way the setting changes:
 * no config key, CLI command, Direct API call or operation writes it.
 *
 * @module api/ai-access
 * @experimental
 */

import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import {
  authorizeCallerForAny,
  isErrorResponse,
  requireAuthentication,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import {
  AI_ACCESS_LEVEL_LABELS,
  AI_ACCESS_LEVELS,
} from "../domains/ai/ai-contract";
import { recordAIAccessChange } from "../domains/command-door/ai-access-activity";
import type { AIAccessState } from "../domains/command-door/ai-access-level";
import {
  ownerEmailAudience,
  queueOwnerEmails,
} from "../domains/command-door/ai-access-owner-email";
import {
  changeAIAccess,
  readAIAccess,
  type AIAccessChange,
} from "../domains/command-door/ai-access-setting";
import { getCachedNextly } from "../init";
import { directRoleIdsOfUsers } from "../services/lib/permissions";
import { getPublicOrigin } from "../shared/lib/get-base-url";

import { readJsonBody } from "./read-json-body";
import { respondData, respondMutation } from "./response-shapes";
import { personHolding, signedInPersonWith } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** The permission that changes the setting, as stored: `manage-ai-access`. */
const MANAGE_AI_ACCESS = { action: "manage", resource: "ai-access" } as const;

/**
 * What a caller who isn't a signed-in person with a role is asked, so that
 * their refusal is the permission check's own.
 */
const READ_AI_ACCESS = [
  { action: "read", resource: "settings" },
  MANAGE_AI_ACCESS,
] as const;

/** The one change the route takes. */
const ChangeAIAccess = z
  .object({ from: z.enum(AI_ACCESS_LEVELS), to: z.enum(AI_ACCESS_LEVELS) })
  .strict();

/**
 * How many times a change that lost to one made at the same moment is run
 * again, after the adapter's wait, by when the winner has committed.
 */
const LOST_RACE_RETRIES = 3;

/**
 * How a caller that is not a signed-in person is refused, reading and
 * changing: who may open the AI doors is a person's decision, never a key's
 * or an agent's, and only a person sees where it stands.
 */
const PERSON_ONLY_TO_READ = { doing: "see AI access", route: "ai-access" };
const PERSON_ONLY_TO_CHANGE = { doing: "manage AI access", route: "ai-access" };

/** How the setting reads to anyone who may use the admin: nothing of its record. */
interface AIAccessShown {
  /** The level in force: Off while AI is turned off. */
  level: AIAccessState["level"];
  /** Whether AI is turned off where the site is deployed, or in its config. */
  turnedOff: boolean;
}

/** What anyone who may use the admin is told of `state`. */
function shownOf(state: AIAccessState): AIAccessShown {
  return { level: state.level, turnedOff: state.lockedBy !== null };
}

/** What a holder of `manage-ai-access` is told: the record, and what others see. */
function recordOf(state: AIAccessState): AIAccessState & AIAccessShown {
  return { ...state, ...shownOf(state) };
}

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
 * Whether the caller may read the setting's whole record, refusing anyone who
 * may not read it at all: a holder of `manage-ai-access` may, a person with
 * any role reads what it shows alone, and everyone else is refused.
 */
async function readsTheRecord(req: Request): Promise<boolean> {
  const caller = await requireAuthentication(req);
  if (isErrorResponse(caller)) throw toNextlyAuthError(caller);
  if (caller.authMethod === "session") {
    const manages = await authorizeCallerForAny(caller, [MANAGE_AI_ACCESS]);
    if (!isErrorResponse(manages)) return true;
    if (await holdsARole(caller.userId)) return false;
  }
  await personHolding(caller, READ_AI_ACCESS, PERSON_ONLY_TO_READ);
  return false;
}

/**
 * GET /api/ai-access
 *
 * @experimental
 */
export const getAIAccess = withErrorHandler(async (req: Request) => {
  const whole = await readsTheRecord(req);
  await getCachedNextly();
  const state = await readAIAccess(getService("metaService"));
  return respondData({ ...(whole ? recordOf(state) : shownOf(state)) });
});

/**
 * PATCH /api/ai-access
 *
 * @experimental
 */
export const updateAIAccess = withErrorHandler(async (req: Request) => {
  const auth = await signedInPersonWith(
    req,
    [MANAGE_AI_ACCESS],
    PERSON_ONLY_TO_CHANGE
  );
  // A precondition, before the body is read or anything moves: a change the
  // session cookie authenticated must come from the site's own pages.
  const crossSite = crossSiteSessionWrite(
    req,
    req.method,
    auth,
    "ai-access-cross-site"
  );
  if (crossSite !== null) throw crossSite;

  const body = await readJsonBody(req, { route: "ai-access" });
  const parsed = ChangeAIAccess.safeParse(body);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);
  const change: AIAccessChange = parsed.data;

  await getCachedNextly();
  const adapter = getService("adapter");
  // Read on the pool before the transaction opens, so it holds its lock for
  // the change alone: who the owners are, and the changer's name.
  const audience = await ownerEmailAudience(adapter, auth.userId);
  const settings = await getService("generalSettingsService").getSettings();
  const site = {
    name: settings.applicationName,
    origin: getPublicOrigin(),
    timezone: settings.timezone,
  };
  const email = getService("emailService");
  const { changed, state } = await changeAIAccess(
    {
      meta: getService("metaService"),
      // The adapter's own transaction, so a deadlock between two changes at
      // once is run again under its one retry policy.
      transaction: work =>
        adapter.transaction(work, { retryCount: LOST_RACE_RETRIES }),
      recordChange: recordAIAccessChange,
      notifyOwners: (moved, tx) =>
        queueOwnerEmails(email, tx, { change: moved, audience, site }),
    },
    { ...change, actor: actorFromAuthContext(auth) }
  );
  const label = AI_ACCESS_LEVEL_LABELS[state.level];
  return respondMutation(
    changed
      ? `AI access changed to ${label}.`
      : `AI access is already ${label}.`,
    recordOf(state)
  );
});
