/**
 * The emails plugins may send the site's owners, for Settings.
 *
 *   GET   /api/plugin-super-admin-emails → every event each running plugin
 *         declares in `contributes.superAdminEmails`: the plugin and its
 *         label, the event's label, why owners must know, how many may go in
 *         24 hours, and whether the owners left it on
 *   PATCH /api/plugin-super-admin-emails → turn one off or back on:
 *         `{ "plugin": name, "event": event, "enabled": boolean }`
 *
 * Owners only: a signed-in super admin, with a session. An API key, an
 * agent pass or any other caller is refused, whatever it holds, as is anyone
 * who is not a super admin: the emails go to owners alone, so they alone
 * choose. A change must come from the site's own pages, is recorded in the
 * Activity log (owners only) in the same transaction, and names an event a
 * running plugin declares; any other is refused.
 *
 * @module api/plugin-super-admin-emails
 * @experimental
 */
import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import { recordSettingsActivity } from "../domains/audit/record-settings-activity";
import { PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION } from "../domains/email/plugin-super-admin-email";
import {
  setSuperAdminEmailEnabled,
  superAdminEmailTurnedOff,
} from "../domains/email/plugin-super-admin-email-choices";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { pluginDisplayLabel } from "../plugins/plugin-label";
import { publishedSuperAdminEmails } from "../plugins/validate-super-admin-emails";
import { isSuperAdmin } from "../services/lib/permissions";

import { readJsonBody } from "./read-json-body";
import { respondList, respondMutation } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** One declared event, as Settings lists it. */
interface PluginSuperAdminEmailSetting {
  plugin: string;
  pluginLabel: string;
  event: string;
  label: string;
  why: string;
  perDay: number;
  enabled: boolean;
}

/** The one change the route takes. */
const ChangeChoice = z
  .object({
    plugin: z.string().min(1),
    event: z.string().min(1),
    enabled: z.boolean(),
  })
  .strict();

/**
 * The signed-in owner behind `req`, or a refusal: a key or any other bearer
 * as person-only, anyone else as forbidden.
 */
async function signedInOwner(req: Request, doing: string) {
  const auth = await signedInPerson(req, doing);
  if (auth.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing,
      logContext: {
        reason: "session-only",
        route: "plugin-super-admin-emails",
      },
    });
  }
  if (!(await isSuperAdmin(auth.userId))) {
    throw NextlyError.forbidden({
      logContext: { reason: "plugin-super-admin-emails-not-owner" },
    });
  }
  return auth;
}

/** Every declared event, with whether it is on. */
async function settings(): Promise<PluginSuperAdminEmailSetting[]> {
  const meta = getService("metaService");
  const listed: PluginSuperAdminEmailSetting[] = [];
  for (const [plugin, declared] of publishedSuperAdminEmails()) {
    for (const declaration of declared.values()) {
      listed.push({
        plugin,
        pluginLabel: pluginDisplayLabel(plugin),
        event: declaration.event,
        label: declaration.label,
        why: declaration.why,
        perDay: declaration.perDay ?? 1,
        enabled: !(await superAdminEmailTurnedOff(
          meta,
          plugin,
          declaration.event
        )),
      });
    }
  }
  return listed;
}

/**
 * GET /api/plugin-super-admin-emails
 *
 * @experimental
 */
export const getPluginSuperAdminEmails = withErrorHandler(
  async (req: Request) => {
    await signedInOwner(req, "see plugin emails to owners");
    await getCachedNextly();
    const items = await settings();
    return respondList(items, {
      total: items.length,
      page: 1,
      limit: items.length,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });
  }
);

/**
 * PATCH /api/plugin-super-admin-emails
 *
 * @experimental
 */
export const updatePluginSuperAdminEmail = withErrorHandler(
  async (req: Request) => {
    const auth = await signedInOwner(req, "change plugin emails to owners");
    // A precondition, before the body is read or anything moves.
    const crossSite = crossSiteSessionWrite(
      req,
      req.method,
      auth,
      "plugin-super-admin-emails-cross-site"
    );
    if (crossSite !== null) throw crossSite;

    const parsed = ChangeChoice.safeParse(
      await readJsonBody(req, { route: "plugin-super-admin-emails" })
    );
    if (!parsed.success) throw nextlyValidationFromZod(parsed.error);
    const choice = parsed.data;

    await getCachedNextly();
    const declaration = publishedSuperAdminEmails()
      .get(choice.plugin)
      ?.get(choice.event);
    if (declaration === undefined) {
      throw NextlyError.notFound({
        logContext: {
          reason: "plugin-super-admin-email-undeclared",
          plugin: choice.plugin,
          event: choice.event,
        },
      });
    }

    const meta = getService("metaService");
    const changed = await getService("adapter").transaction(async tx => {
      const db = tx.getDrizzle();
      const moved = await setSuperAdminEmailEnabled(meta, choice, db);
      if (moved) {
        // In the change's transaction, and required: a choice about a
        // security email is never made unrecorded.
        await recordSettingsActivity(
          {
            action: "update",
            collection: PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
            entityId: choice.event,
            entityTitle: `${pluginDisplayLabel(choice.plugin)}: ${declaration.label}`,
            changedFields: ["enabled"],
            metadata: {
              plugin: choice.plugin,
              event: choice.event,
              enabled: choice.enabled,
            },
            actor: actorFromAuthContext(auth),
            required: true,
          },
          { tx: db }
        );
      }
      return moved;
    });

    const item = (await settings()).find(
      setting =>
        setting.plugin === choice.plugin && setting.event === choice.event
    );
    const state = choice.enabled ? "on" : "off";
    return respondMutation(
      changed
        ? `The email "${declaration.label}" is now ${state}.`
        : `The email "${declaration.label}" is already ${state}.`,
      item
    );
  }
);
