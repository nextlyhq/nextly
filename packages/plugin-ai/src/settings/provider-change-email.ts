import { createHash } from "node:crypto";

import {
  defineSuperAdminEmail,
  type PluginContext,
  type SuperAdminEmailDeclaration,
  type SuperAdminEmailResult,
} from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";

import {
  namedList,
  type NamedProvider,
  type ProviderChange,
  type SeenSet,
} from "./provider-changes";

/**
 * The email the site's owners get when the config adds an AI provider or
 * changes one's address: content may now go somewhere it didn't before.
 *
 * Core sends it through `ctx.notify`, and core decides everything about who
 * gets it and when: production only, never while the site is held, active
 * super admins only, limited, recorded in the Activity log, and turned off
 * where an owner turned it off. The package only names the change, by each
 * provider's id and kind, never an address or a key.
 *
 * @module settings/provider-change-email
 */

/**
 * The declaration, listed in `contributes.superAdminEmails` and in the
 * package's declaration under `access.superAdminEmails` in the same words.
 * Three a day: each names a change no earlier email named (see the dedupe
 * key), so a second deploy in a day that adds another provider is still told.
 */
export const PROVIDER_CHANGE_EMAIL: SuperAdminEmailDeclaration<"providers-changed"> =
  defineSuperAdminEmail({
    event: "providers-changed",
    label: "AI providers changed in the config",
    why: "Content may now be sent to an AI provider or address it was not sent to before.",
    perDay: 3,
  });

/** The subject, after core's `[<plugin label>] ` prefix. */
const SUBJECT = "AI providers changed in the config";

/** Where the change's own row is: core makes it the email's one link. */
const ADMIN_PATH = "/admin/settings/activity-log";

/** A list as the email names it: `mistral (mistral)`, or `none`. */
function listed(providers: readonly NamedProvider[]): string {
  return providers.length === 0
    ? "none"
    : namedList(providers, each => each.id);
}

/**
 * The email's words: which providers were added, re-addressed and removed,
 * by id and kind, as the change's activity row names them. Provider ids are
 * lowercase letters, digits and dashes, so no name reads as a link. With
 * `earlier`, for an email an earlier start could not send, it says so.
 */
export function providerChangeEmailBody(
  change: ProviderChange,
  earlier = false
): string {
  return [
    earlier
      ? "The AI providers named in nextly.config.ts changed at an earlier start. This email could not be sent then."
      : "The AI providers named in nextly.config.ts changed at the latest start.",
    "",
    `Added: ${listed(change.added)}`,
    `Address changed: ${listed(change.readdressed)}`,
    `Removed: ${listed(change.removed)}`,
    "",
    "Content the site sends to AI may now go to a provider or address it did not go to before. If you did not expect this, check the providers in the config and the AI settings.",
  ].join("\n");
}

/**
 * The key that names the change, so the same change is never emailed twice:
 * each added or re-addressed provider's id and kind with the hash of the
 * address it is now called at, hashed together. A set that goes back and
 * forth (a provider removed, then added again at the same address) names the
 * same change again, which the owners were already told of; a new address
 * is a new key. Hashed once more, so no address hash leaves the package:
 * core passes the key to the email provider as its idempotency key.
 */
export function providerChangeDedupeKey(
  change: ProviderChange,
  now: SeenSet
): string {
  const addressOf = new Map(now.providers.map(each => [each.id, each.address]));
  const named = [...change.added, ...change.readdressed]
    .map(each => `${each.id}\u241f${each.kind}\u241f${addressOf.get(each.id)}`)
    .sort();
  const digest = createHash("sha256")
    .update(named.join("\n"), "utf8")
    .digest("hex");
  return `providers-changed:${digest}`;
}

/** Results the package did nothing wrong to get: no warning for these. */
function expected(result: SuperAdminEmailResult): boolean {
  return result.status === "queued" || result.status === "skipped";
}

/**
 * Asks core to email the owners about `change`. Never throws: core's send
 * never does, and a result that means the email should have gone and didn't
 * (refused by the limit, invalid, or core unavailable) is logged as a
 * warning, by its status and reason or problem, never the email's words.
 * Unavailable is the one a later start tries again (`sendOwedNotices`), which
 * asks with `earlier`.
 */
export async function sendProviderChangeEmail(
  ctx: PluginContext,
  change: ProviderChange,
  now: SeenSet,
  earlier = false
): Promise<SuperAdminEmailResult> {
  // Present whenever the plugin declares the email, as it always does; read
  // defensively, as a missing one is reported, not thrown.
  const result: SuperAdminEmailResult = (await ctx.notify?.superAdmins({
    event: PROVIDER_CHANGE_EMAIL,
    subject: SUBJECT,
    body: providerChangeEmailBody(change, earlier),
    dedupeKey: providerChangeDedupeKey(change, now),
    adminPath: ADMIN_PATH,
  })) ?? { status: "unavailable" };
  if (!expected(result)) {
    ctx.logger.warn(
      `${AI_PLUGIN_NAME}: the email telling the site's owners the AI providers changed wasn't sent.`,
      {
        reason: "ai-provider-change-email-not-sent",
        status: result.status,
        ...("reason" in result ? { why: result.reason } : {}),
        ...("problem" in result ? { problem: result.problem } : {}),
      }
    );
  }
  return result;
}
