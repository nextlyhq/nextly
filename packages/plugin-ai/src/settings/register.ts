import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { FolderRegister } from "../plugin-builder";

import { PROVIDER_CHANGE_AUDIT, providerChangeMetadata } from "./audit";
import { sendOwedNotices } from "./owed-notices";
import {
  PROVIDER_CHANGE_EMAIL,
  sendProviderChangeEmail,
} from "./provider-change-email";
import { noticeProviderChanges, type ProviderChange } from "./provider-changes";
import { owedNoticeStore, seenSetStore } from "./store";

/**
 * Changes the config makes to the AI settings between starts: at each start,
 * the providers are compared with those the last start saw, and the one start
 * that claims a change writes its activity row (which providers were added,
 * re-addressed or removed, by name and kind, never an address or a key), and
 * where a provider was added or re-addressed, owes the site's owners an email
 * about it, asked of core (`provider-change-email.ts`). A start sends every
 * email still owed, so one that could not be sent is tried again
 * (`owed-notices.ts`).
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
    // Inside the promises, so even a store that can't be built is caught.
    const notice = async () => {
      const notices = owedNoticeStore(ctx.db);
      await noticeProviderChanges(seenSetStore(ctx.db), runtime.options, {
        record: change => recordChange(ctx, change),
        owe: (generation, change, now) =>
          notices.owe({
            generation,
            tries: 0,
            triedAt: Date.now(),
            change,
            now,
          }),
        forget: generation => notices.forget(generation),
      });
    };
    void notice()
      .catch((error: unknown) => {
        ctx.logger.warn(
          `${AI_PLUGIN_NAME}: the providers in the config couldn't be compared with the last start's.`,
          { reason: "ai-provider-changes-unread", error: String(error) }
        );
      })
      // Whatever came of the comparison: what an earlier start owes is owed.
      .then(() => sendOwed(ctx))
      .catch((error: unknown) => {
        ctx.logger.warn(
          `${AI_PLUGIN_NAME}: the emails owed to the site's owners couldn't be read or kept.`,
          { reason: "ai-provider-change-emails-unread", error: String(error) }
        );
      });
  });
};

/** Sends the owners' emails still owed, the one this start owes among them. */
function sendOwed(ctx: PluginContext): Promise<void> {
  return sendOwedNotices(owedNoticeStore(ctx.db), {
    send: ({ change, now, tries }) =>
      sendProviderChangeEmail(ctx, change, now, tries > 1),
    gaveUp: ({ tries }) => {
      ctx.logger.error(
        `${AI_PLUGIN_NAME}: gave up emailing the site's owners that the AI providers changed. The change is in the Activity log.`,
        { reason: "ai-provider-change-email-given-up", tries }
      );
    },
    clock: () => Date.now(),
  });
}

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
