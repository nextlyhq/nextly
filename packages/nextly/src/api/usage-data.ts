/**
 * The site's "Share anonymous usage data" switch, for Settings.
 *
 *   GET   /api/usage-data → how the switch reads
 *   PATCH /api/usage-data → turn it on or off: `{ "enabled": boolean }`
 *   GET   /api/usage-data/notice → the usage data notice owed to the person
 *         asking: `{ "version": number | null }`
 *   POST  /api/usage-data/notice/dismiss → keep that they dismissed it:
 *         `{ "version": number }`
 *
 * Reading asks `read-settings` and changing asks `update-settings`, as the
 * general settings do, and only a signed-in person may do either: an API key
 * or an agent pass never reads or turns a site's usage data. A change must
 * come from the site's own pages, and is refused while `NEXTLY_TELEMETRY_DISABLED`
 * or `DO_NOT_TRACK` locks the switch on the server.
 *
 * The read is the stored choice, the variable locking it, and when and how it
 * last changed: never the site ID, the install ID or who changed it (each
 * change's activity row names them, to whoever may read settings).
 *
 * The notice is for the people who may change the switch, so both of its
 * routes ask `update-settings`, of a signed-in person only, and a dismissal
 * must come from the site's own pages. Each person dismisses it for
 * themselves; it is owed again only when a release sends more.
 *
 * @module api/usage-data
 * @experimental
 */

import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import {
  isErrorResponse,
  requireAnyPermission,
  type AuthContext,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../domains/auth/system-write-policy";
import { recordUsageSwitchChange } from "../domains/usage-data/activity";
import {
  markNoticeSeen,
  pendingUsageNotice,
} from "../domains/usage-data/notice";
import { siteNoticeVersionInForce } from "../domains/usage-data/notice-version";
import {
  changeUsageSwitch,
  readUsageSwitch,
  usageSwitchTransaction,
} from "../domains/usage-data/switch";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { readJsonBody } from "./read-json-body";
import { respondData, respondMutation } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** The one change the route takes. */
const ChangeUsageData = z.object({ enabled: z.boolean() }).strict();

/** The one dismissal the notice route takes: the version the person read. */
const DismissUsageNotice = z
  .object({ version: z.number().int().positive() })
  .strict();

/**
 * The caller, if it may `permissions` and is a signed-in person. Asked as the
 * general settings ask, then refused for anything but a session: whether the
 * site shares usage data is a person's decision.
 */
async function signedInPersonWith(
  req: Request,
  permissions: ReadonlyArray<{ action: string; resource: string }>
): Promise<AuthContext> {
  const auth = await requireAnyPermission(req, [...permissions]);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  if (auth.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing: "manage usage data",
      logContext: { reason: "session-only", route: "usage-data" },
    });
  }
  return auth;
}

/**
 * GET /api/usage-data
 *
 * @experimental
 */
export const getUsageData = withErrorHandler(async (req: Request) => {
  await signedInPersonWith(req, SYSTEM_READ_POLICY.settings.read.anyOf);
  await getCachedNextly();
  const state = await readUsageSwitch(getService("metaService"), process.env);
  return respondData({ ...state });
});

/**
 * PATCH /api/usage-data
 *
 * @experimental
 */
export const updateUsageData = withErrorHandler(async (req: Request) => {
  const auth = await signedInPersonWith(
    req,
    SYSTEM_WRITE_POLICY.settings.update.anyOf
  );
  // A precondition, before the body is read or anything moves: a change the
  // session cookie authenticated must come from the site's own pages.
  const crossSite = crossSiteSessionWrite(
    req,
    req.method,
    auth,
    "usage-data-cross-site"
  );
  if (crossSite !== null) throw crossSite;

  const body = await readJsonBody(req, { route: "usage-data" });
  const parsed = ChangeUsageData.safeParse(body);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);

  await getCachedNextly();
  const { changed, state } = await changeUsageSwitch(
    {
      meta: getService("metaService"),
      // One transaction for the switch and its activity row, so the row
      // commits with the change and one that cannot be written undoes it,
      // run again by the adapter when it loses a deadlock.
      transaction: usageSwitchTransaction(getService("adapter")),
      recordChange: recordUsageSwitchChange,
    },
    {
      enabled: parsed.data.enabled,
      actor: actorFromAuthContext(auth),
      env: process.env,
    }
  );
  const word = parsed.data.enabled ? "on" : "off";
  return respondMutation(
    changed ? `Usage data turned ${word}.` : `Usage data is already ${word}.`,
    state
  );
});

/**
 * The notice owed to `auth`'s person now, as both notice routes answer it:
 * `{ version }`, `null` when none is owed.
 */
async function noticeFor(
  auth: AuthContext
): Promise<{ version: number | null }> {
  const notice = await pendingUsageNotice({
    meta: getService("metaService"),
    env: process.env,
    userId: auth.userId,
    inForce: await siteNoticeVersionInForce(),
  });
  return { version: notice?.version ?? null };
}

/**
 * GET /api/usage-data/notice
 *
 * @experimental
 */
export const getUsageNotice = withErrorHandler(async (req: Request) => {
  const auth = await signedInPersonWith(
    req,
    SYSTEM_WRITE_POLICY.settings.update.anyOf
  );
  await getCachedNextly();
  return respondData(await noticeFor(auth));
});

/**
 * POST /api/usage-data/notice/dismiss
 *
 * Keeps that the person asking dismissed `version`, and answers what is owed
 * to them after it. Dismissing a version already dismissed, or one below it,
 * changes nothing and answers the same.
 *
 * @experimental
 */
export const dismissUsageNotice = withErrorHandler(async (req: Request) => {
  const auth = await signedInPersonWith(
    req,
    SYSTEM_WRITE_POLICY.settings.update.anyOf
  );
  // A precondition, before the body is read or anything is kept: a dismissal
  // the session cookie authenticated must come from the site's own pages.
  const crossSite = crossSiteSessionWrite(
    req,
    req.method,
    auth,
    "usage-notice-cross-site"
  );
  if (crossSite !== null) throw crossSite;

  const body = await readJsonBody(req, { route: "usage-data-notice" });
  const parsed = DismissUsageNotice.safeParse(body);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);

  await getCachedNextly();
  await markNoticeSeen({
    meta: getService("metaService"),
    userId: auth.userId,
    version: parsed.data.version,
    inForce: await siteNoticeVersionInForce(),
  });
  return respondMutation("Usage data notice dismissed.", await noticeFor(auth));
});
