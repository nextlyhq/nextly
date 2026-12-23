/**
 * The site's "Email system alerts" setting, for Settings › Background Jobs.
 *
 *   GET   /api/jobs/alert-emails → how the setting reads
 *   PATCH /api/jobs/alert-emails → turn it on or off: `{ "enabled": boolean }`
 *
 * Both ask what a system alert's recipients hold: "Receive system alerts"
 * and `manage-background-jobs`, so the people the emails go to, and nobody
 * else, decide whether they go (super admins always may). Only a signed-in
 * person may do either: whether a site emails its failures is a person's
 * decision, never an API key's or an agent's, since one turning the emails
 * off could hide a failure from the people who would fix it. A change must
 * come from the site's own pages, and is refused while
 * `NEXTLY_SYSTEM_ALERT_EMAILS=off` holds the emails off.
 *
 * @module api/system-alert-emails
 * @experimental
 */

import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import type { AuthContext } from "../auth/middleware";
import { isErrorResponse, requireAllPermissions } from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import { recordSettingsActivity } from "../domains/audit/record-settings-activity";
import {
  changeSystemAlertEmails,
  readSystemAlertEmails,
} from "../domains/notices/system-alert-emails";
import {
  JOBS_SCREEN,
  SYSTEM_ALERTS_AUDIENCE,
} from "../domains/notices/system-alerts";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION as SETTINGS_ACTIVITY_COLLECTION } from "../domains/plugins/settings-activity";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { readJsonBody } from "./read-json-body";
import { respondData, respondMutation } from "./response-shapes";
import { siteSwitchChangeDeps } from "./site-switch-change-deps";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** The one change the route takes. */
const ChangeAlertEmails = z.object({ enabled: z.boolean() }).strict();

/** What the setting's readers and changers hold, every one of them. */
const ALERT_EMAILS_GRANTS = [SYSTEM_ALERTS_AUDIENCE, JOBS_SCREEN] as const;

/** How a caller that is not a signed-in person is refused. */
const DOING = "change whether system alerts are emailed";

/**
 * The signed-in person, if they hold every grant, or a refusal: no one
 * signed in and a missing permission as such, the first one lacking named;
 * anything but a session as "Only a signed-in person can …".
 */
async function alertEmailsPerson(req: Request): Promise<AuthContext> {
  const auth = await requireAllPermissions(req, ALERT_EMAILS_GRANTS);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  if (auth.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing: DOING,
      logContext: { reason: "session-only", route: "jobs-alert-emails" },
    });
  }
  return auth;
}

/**
 * The activity row a change writes, on the change's own transaction: filed
 * under the site's settings with the area `system-alert-emails`, naming the
 * setting's `enabled` and who changed it, never a value.
 */
async function recordAlertEmailsChange(
  actor: ReturnType<typeof actorFromAuthContext>,
  tx: unknown
): Promise<void> {
  await recordSettingsActivity(
    {
      action: "update",
      collection: SETTINGS_ACTIVITY_COLLECTION,
      entityId: "system-alert-emails",
      entityTitle: "Email system alerts",
      changedFields: ["enabled"],
      metadata: { area: "system-alert-emails" },
      actor,
      required: true,
    },
    { tx }
  );
}

/**
 * GET /api/jobs/alert-emails
 *
 * @experimental
 */
export const getSystemAlertEmails = withErrorHandler(async (req: Request) => {
  await alertEmailsPerson(req);
  await getCachedNextly();
  const state = await readSystemAlertEmails(
    getService("metaService"),
    process.env
  );
  return respondData({ ...state });
});

/**
 * PATCH /api/jobs/alert-emails
 *
 * @experimental
 */
export const updateSystemAlertEmails = withErrorHandler(
  async (req: Request) => {
    const auth = await alertEmailsPerson(req);
    // A precondition, before the body is read or anything moves: a change
    // the session cookie authenticated must come from the site's own pages.
    const crossSite = crossSiteSessionWrite(
      req,
      req.method,
      auth,
      "jobs-alert-emails-cross-site"
    );
    if (crossSite !== null) throw crossSite;

    const body = await readJsonBody(req, { route: "jobs-alert-emails" });
    const parsed = ChangeAlertEmails.safeParse(body);
    if (!parsed.success) throw nextlyValidationFromZod(parsed.error);

    await getCachedNextly();
    const { changed, state } = await changeSystemAlertEmails(
      // One transaction for the setting and its activity row.
      siteSwitchChangeDeps(recordAlertEmailsChange),
      {
        enabled: parsed.data.enabled,
        actor: actorFromAuthContext(auth),
        env: process.env,
      }
    );
    const word = parsed.data.enabled ? "on" : "off";
    return respondMutation(
      changed
        ? `System alert emails turned ${word}.`
        : `System alert emails are already ${word}.`,
      state
    );
  }
);
