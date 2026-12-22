import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { FolderRegister } from "../plugin-builder";

import { PROVIDER_CHANGE_AUDIT, providerChangeMetadata } from "./audit";
import { noticeProviderChanges, type ProviderChange } from "./provider-changes";
import { seenSetStore } from "./store";

/**
 * Changes the config makes to the AI settings between starts: at each start,
 * the providers are compared with those the last start saw, and the one start
 * that claims a change writes its activity row (which providers were added,
 * re-addressed or removed, by name and kind, never an address or a key).
 *
 * Run after the start, never holding it up: a failure is logged and the next
 * start compares again.
 */
export const registerSettings: FolderRegister = (builder, runtime) => {
  builder.contribute({
    audit: { kinds: [PROVIDER_CHANGE_AUDIT.declaration] },
  });
  builder.onInit(ctx => {
    // Inside the promise, so even a store that can't be built is caught.
    const notice = async () =>
      noticeProviderChanges(seenSetStore(ctx.db), runtime.options, {
        record: change => recordChange(ctx, change),
        notify: emailNotSentYet,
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

/**
 * The email step, deliberately a no-op: nothing is sent. Core gives a plugin
 * no way yet to list the site's super admins, so a change is recorded in the
 * activity log alone. When core offers that, this is the one place to send
 * the email (in production only, to super admins, naming providers and kinds).
 */
function emailNotSentYet(): Promise<void> {
  return Promise.resolve();
}
