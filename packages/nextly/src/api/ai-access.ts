/**
 * The site's AI access setting, for Settings.
 *
 *   GET   /api/ai-access → how it reads: the level in force, the level
 *         stored, the switch holding it at Off, and when it last changed
 *   PATCH /api/ai-access → change it: `{ "from": level, "to": level }`, where
 *         `from` is the level the person saw, so a change made from a level
 *         someone else has changed since is refused rather than applied
 *
 * Levels are `off`, `read-only`, `drafts` and `full`. Only a signed-in person
 * may read or change it: an API key, an agent pass or any other caller is
 * refused, whatever it holds. Reading asks `read-settings` or
 * `manage-ai-access`; changing asks `manage-ai-access`, which only owners
 * hold unless a role is given it. A change must come from the site's own
 * pages, and is refused while `NEXTLY_AI=off` or the config's `ai: "off"`
 * holds the level at Off. This route is the only way the setting changes:
 * no config key, CLI command, Direct API call or operation writes it.
 *
 * @module api/ai-access
 * @experimental
 */

import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import type { AuthContext } from "../auth/middleware";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import { recordAIAccessChange } from "../domains/command-door/ai-access-activity";
import {
  AI_ACCESS_LEVEL_LABELS,
  AI_ACCESS_LEVELS,
} from "../domains/command-door/ai-access-level";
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
import { getPublicOrigin } from "../shared/lib/get-base-url";

import { readJsonBody } from "./read-json-body";
import { respondData, respondMutation } from "./response-shapes";
import { signedInPersonWith } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** The permission that changes the setting, as stored: `manage-ai-access`. */
const MANAGE_AI_ACCESS = { action: "manage", resource: "ai-access" } as const;

/** The permissions either of which reads it. */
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
 * How a caller that is not a signed-in person is refused: who may open the
 * AI doors is a person's decision, never a key's or an agent's.
 */
const PERSON_ONLY = { doing: "manage AI access", route: "ai-access" };

/** What each check before a change's write is handed. */
interface ChangeAttempt {
  req: Request;
  auth: AuthContext;
  change: AIAccessChange;
}

/**
 * The checks a change passes once the person, the site and the body are
 * known, and before anything is written, in order; each throws its refusal.
 * A step that must come between the request and the write (such as asking
 * the person to confirm who they are before the level is raised) joins this
 * list, and the route keeps its shape. None today: the person's permission,
 * the cross-site check and the body come before it, and the lock and the
 * compare-and-set are the write's own.
 */
const CHANGE_CHECKS: ReadonlyArray<
  (attempt: ChangeAttempt) => Promise<void> | void
> = [];

/**
 * GET /api/ai-access
 *
 * @experimental
 */
export const getAIAccess = withErrorHandler(async (req: Request) => {
  await signedInPersonWith(req, READ_AI_ACCESS, PERSON_ONLY);
  await getCachedNextly();
  return respondData({ ...(await readAIAccess(getService("metaService"))) });
});

/**
 * PATCH /api/ai-access
 *
 * @experimental
 */
export const updateAIAccess = withErrorHandler(async (req: Request) => {
  const auth = await signedInPersonWith(req, [MANAGE_AI_ACCESS], PERSON_ONLY);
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
  for (const check of CHANGE_CHECKS) await check({ req, auth, change });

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
    state
  );
});
