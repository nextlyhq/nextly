import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { ResolvedOptions } from "../options";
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
 * Changes the config makes to the AI settings between starts: at each
 * production start, the providers are compared with those the last one saw,
 * and the one start that claims a change writes its activity row (which
 * providers were added, re-addressed or removed, by name and kind, never an
 * address or a key), and where a provider was added or re-addressed, owes the
 * site's owners an email about it, asked of core (`provider-change-email.ts`). A start sends every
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
    void noticeAtStart(ctx, runtime.options);
  });
};

/**
 * Compares the providers and sends what the owners are owed, on a production
 * start that serves and is not held. Any other start reads and writes nothing
 * here: a preview or a copy on production's database, a `next build` or a
 * `nextly migrate` before the deploy is live, or a dry run. The change it saw
 * would be taken as seen, and the start that puts it live would find none.
 */
async function noticeAtStart(
  ctx: PluginContext,
  options: ResolvedOptions
): Promise<void> {
  if (ctx.startMode === "plan-only") return;
  if ((ctx.startPurpose ?? "serve") !== "serve") return;
  let production = false;
  try {
    const { environment, held } = await ctx.site.read();
    production = environment === "production" && !held;
    if (!production) return;
    await noticeProviderChanges(seenSetStore(ctx.db), options, {
      record: change => recordChange(ctx, change),
      clock: () => Date.now(),
    });
  } catch (error) {
    ctx.logger.warn(
      `${AI_PLUGIN_NAME}: the providers in the config couldn't be compared with the last start's.`,
      { reason: "ai-provider-changes-unread", error: String(error) }
    );
  }
  if (!production) return;
  // Whatever came of the comparison: what an earlier start owes is owed.
  try {
    await sendOwed(ctx);
  } catch (error) {
    ctx.logger.warn(
      `${AI_PLUGIN_NAME}: the emails owed to the site's owners couldn't be read or kept.`,
      { reason: "ai-provider-change-emails-unread", error: String(error) }
    );
  }
}

/** Sends the owners' emails still owed, the one this start owes among them. */
function sendOwed(ctx: PluginContext): Promise<void> {
  return sendOwedNotices(owedNoticeStore(ctx.db), {
    send: ({ change, now }) => sendProviderChangeEmail(ctx, change, now),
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
