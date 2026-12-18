import {
  respondDoc,
  respondMutation,
  type PluginAuditKindDeclaration,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { changeBy, jsonBody, MANAGE_AI_SETTINGS } from "../keys/routes";

import { createNeverSendStore } from "./never-send-store";
import { siteOf } from "./site";

/**
 * The activity-log kind a never-send save writes: who saved the list, through
 * which door, and how many fields it holds. Not which fields: the list is the
 * settings', read there by those who manage them.
 */
export const NEVER_SEND_AUDIT_KIND: PluginAuditKindDeclaration = {
  kind: "nextlyhq-plugin-ai.never-send-saved",
  type: "settings",
  label: "AI never-send list saved",
  metadataKeys: ["fields", "via"],
};

/** The body a never-send list is saved with: the whole list, replacing the last. */
const BODY = z.strictObject({ fields: z.unknown() });

/**
 * The AI settings' routes for the never-send list: the fields of the site's
 * collections the owner never sends to a model, on top of what is never sent
 * whatever the list says (passwords, keys and tokens, users' email addresses
 * and form submissions). Each asks for "Manage AI settings" in the route
 * itself.
 */
export function neverSendRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/never-send",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (_req, ctx) =>
        respondDoc(
          { fields: await createNeverSendStore(ctx.db).read() },
          { headers: { "Cache-Control": "private, no-store" } }
        ),
    },
    {
      method: "PUT",
      path: "/never-send",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = BODY.safeParse(await jsonBody(req));
        const by = changeBy(ctx, req);
        const site = siteOf(ctx);
        const fields = await createNeverSendStore(ctx.db).save(
          body.success ? body.data.fields : undefined,
          by.actorUserId,
          collection => site.collectionFacts(collection)
        );
        await ctx.audit?.write({
          kind: NEVER_SEND_AUDIT_KIND.kind,
          actorUserId: by.actorUserId,
          ...(by.request === undefined ? {} : { request: by.request }),
          metadata: { fields: fields.length, via: by.via },
        });
        return respondMutation("The never-send list is saved.", { fields });
      },
    },
  ];
}
