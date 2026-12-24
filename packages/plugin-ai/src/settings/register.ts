import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { FolderRegister } from "../plugin-builder";

import { PROVIDER_CHANGE_AUDIT, providerChangeMetadata } from "./audit";
import {
  PROVIDER_CHANGE_EMAIL,
  sendProviderChangeEmail,
} from "./provider-change-email";
import { noticeProviderChanges, type ProviderChange } from "./provider-changes";
import { seenSetStore } from "./store";

/**
 * Changes the config makes to the AI settings between starts: at each start,
 * the providers are compared with those the last start saw, and the one start
 * that claims a change writes its activity row (which providers were added,
 * re-addressed or removed, by name and kind, never an address or a key), and
 * where a provider was added or re-addressed, asks core to email the site's
 * owners (`provider-change-email.ts`).
 *
 * Run after the start, never holding it up: a failure is logged and the next
 * start compares again.
 */
export const registerSettings: FolderRegister = (builder, runtime) => {
  builder.contribute({
    audit: { kinds: [PROVIDER_CHANGE_AUDIT.declaration] },
    superAdminEmails: [PROVIDER_CHANGE_EMAIL],
  });
  builder.onInit(ctx => {
    // Inside the promise, so even a store that can't be built is caught.
    const notice = async () =>
      noticeProviderChanges(seenSetStore(ctx.db), runtime.options, {
        record: change => recordChange(ctx, change),
        notify: async (change, now) => {
          await sendProviderChangeEmail(ctx, change, now);
        },
      });
    void notice().catch((error: unknown) => {
      ctx.logger.warn(
        `${AI_PLUGIN_NAME}: the providers in the config couldn't be compared with the last start's.`,
        { reason: "ai-provider-changes-unread", error: String(error) }
      );
    });
  });
};

/** Writes a change's activity row, made by the config rather than a person. */
async function recordChange(
  ctx: PluginContext,
  change: ProviderChange
): Promise<void> {
  await ctx.audit?.write({
    kind: PROVIDER_CHANGE_AUDIT.kind,
    actorUserId: null,
    metadata: providerChangeMetadata(change),
  });
}
