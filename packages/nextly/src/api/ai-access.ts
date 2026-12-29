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
 * And who may connect AI apps, read and changed only by a signed-in person
 * holding `manage-ai-access`, since the answer names the site's roles:
 *
 *   GET   /api/ai-access/who-may-connect → the choice in force (`default`,
 *         `chosen` with its roles' ids, or `super-admins`; null for one that
 *         cannot be read, which lets nobody in), its `version`, the roles to
 *         choose from, and by name the site's own roles it leaves out
 *   PATCH /api/ai-access/who-may-connect → change it: `{ "version": seen,
 *         "to": choice }`, refused when it is no longer the version seen
 *
 * @module api/ai-access
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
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
  AI_APP_CONNECTORS_LABELS,
} from "../domains/ai/ai-contract";
import {
  recordAIAccessChange,
  recordAIAppConnectorsChange,
} from "../domains/command-door/ai-access-activity";
import type { AIAccessState } from "../domains/command-door/ai-access-level";
import {
  aiAppConnectorsChangedMessage,
  ownerEmailAudience,
  queueOwnerEmails,
  queueOwnersMessage,
} from "../domains/command-door/ai-access-owner-email";
import {
  changeAIAccess,
  readAIAccess,
  type AIAccessChange,
} from "../domains/command-door/ai-access-setting";
import {
  AI_APP_CONNECTORS_META_KEY,
  AIAppConnectorsChoiceSchema,
  assignableRoles,
  connectorsLabel,
  connectorsStateOf,
  letsIn,
  type AIAppConnectorsState,
  type SiteRole,
} from "../domains/command-door/ai-app-connectors";
import { changeAIAppConnectors } from "../domains/command-door/ai-app-connectors-setting";
import { getCachedNextly } from "../init";
import { SUPER_ADMIN_SLUG } from "../services/access/super-admin";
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
const ChangeAIAccess: z.ZodType<AIAccessChange> = z
  .object({ from: z.enum(AI_ACCESS_LEVELS), to: z.enum(AI_ACCESS_LEVELS) })
  .strict();

/** The one change of who may connect: the version seen, and the new choice. */
const ChangeWhoMayConnect = z.strictObject({
  version: z.string().max(64).nullable(),
  to: AIAppConnectorsChoiceSchema,
});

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
  const { change, actor, store, audience, site, email } = await changeAsked(
    req,
    ChangeAIAccess
  );
  const { changed, state } = await changeAIAccess(
    {
      ...store,
      recordChange: recordAIAccessChange,
      notifyOwners: (moved, tx) =>
        queueOwnerEmails(email, tx, { change: moved, audience, site }),
    },
    { ...change, actor }
  );
  const label = AI_ACCESS_LEVEL_LABELS[state.level];
  return respondMutation(
    changed
      ? `AI access changed to ${label}.`
      : `AI access is already ${label}.`,
    recordOf(state)
  );
});

/**
 * GET /api/ai-access/who-may-connect
 *
 * @experimental
 */
export const getWhoMayConnect = withErrorHandler(async (req: Request) => {
  await signedInPersonWith(req, [MANAGE_AI_ACCESS], PERSON_ONLY_TO_CHANGE);
  await getCachedNextly();
  const state = connectorsStateOf(
    await getService("metaService").getEntry(AI_APP_CONNECTORS_META_KEY)
  );
  return respondData(shown(state, await rolesToChoose()));
});

/**
 * PATCH /api/ai-access/who-may-connect
 *
 * @experimental
 */
export const updateWhoMayConnect = withErrorHandler(async (req: Request) => {
  const { change, actor, store, audience, site, email } = await changeAsked(
    req,
    ChangeWhoMayConnect
  );
  const roles = await rolesToChoose();
  const { changed, state } = await changeAIAppConnectors(
    {
      ...store,
      roles,
      record: async ({ from, at, changeId }, tx) => {
        await recordAIAppConnectorsChange(
          { actor, from: from.choice, to: change.to },
          tx.getDrizzle()
        );
        const words = {
          from: connectorsLabel(from.choice, roles),
          to: connectorsLabel(change.to, roles),
          toInSubject: AI_APP_CONNECTORS_LABELS[change.to.who],
          at,
        };
        await queueOwnersMessage(email, tx, {
          message: aiAppConnectorsChangedMessage(words, audience.changer, site),
          owners: audience.owners,
          changeId,
        });
      },
    },
    { ...change, actor }
  );
  const label = connectorsLabel(state.choice, roles);
  return respondMutation(
    changed
      ? `Who may connect AI apps changed to ${label}.`
      : `Who may connect AI apps is already ${label}.`,
    shown(state, roles)
  );
});

/** The site's roles but super admin, whose holders are always let in. */
const rolesToChoose = async () =>
  (await assignableRoles(getService("adapter"))).filter(
    role => role.slug !== SUPER_ADMIN_SLUG
  );

/**
 * The setting as the API answers it: the choice with the roles the site still
 * has, every role to choose from, and the site's own roles it leaves out.
 */
function shown(state: AIAppConnectorsState, roles: readonly SiteRole[]) {
  const { choice } = state;
  const named = ({ id, name }: SiteRole) => ({ id, name });
  return {
    ...state,
    choice:
      choice?.who === "chosen"
        ? {
            who: choice.who,
            roleIds: roles.filter(role => letsIn(choice, role)).map(r => r.id),
          }
        : choice,
    roles: roles.map(role => ({ ...named(role), builtIn: role.isSystem })),
    leftOut: roles
      .filter(role => !role.isSystem && !(choice && letsIn(choice, role)))
      .map(named),
  };
}

/**
 * A change of either setting as a person asked for it, and what making it
 * needs. Refused here, before the body is read or anything moves, for anyone
 * but a signed-in person who manages AI access, on the site's own pages.
 */
async function changeAsked<Change>(req: Request, schema: z.ZodType<Change>) {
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
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);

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
  return {
    change: parsed.data,
    actor: actorFromAuthContext(auth),
    store: {
      meta: getService("metaService"),
      // The adapter's own transaction, so a deadlock between two changes at
      // once is run again under its one retry policy.
      transaction: <T>(work: (tx: TransactionContext) => Promise<T>) =>
        adapter.transaction(work, { retryCount: LOST_RACE_RETRIES }),
    },
    audience,
    site,
    email: getService("emailService"),
  };
}
