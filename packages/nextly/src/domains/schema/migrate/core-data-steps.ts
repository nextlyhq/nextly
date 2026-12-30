/**
 * The core rows a reconcile fills in, once the columns are there: what a column added to the core
 * schema leaves without a value it can state.
 *
 * @module domains/schema/migrate/core-data-steps
 */
import {
  bindIssuedTokens,
  countUnboundTokens,
} from "../../auth/services/token-account-binding";
import {
  countNoticesToCarry,
  fillExistingNotices,
} from "../../notices/fill-existing-notices";
import {
  countUnrecordedVerifications,
  markUnrecordedVerifications,
} from "../../users/services/email-verification-write";
import {
  countUnsealedWebhookUrls,
  sealStoredWebhookUrls,
} from "../../webhooks/seal-stored-urls";

import type { ReconcileCoreDeps } from "./core-reconcile";

/**
 * Fill in the core rows a column added to the core schema leaves without a
 * value it can state, and report whether any row changed.
 *
 * Run on every reconcile rather than only when the diff adds the column: a dev
 * push or `db:sync` can add a column without coming through here, and each
 * step only touches rows still missing their value, so a second run changes
 * nothing.
 *
 * Four steps:
 * - `users.email_verified_via` for addresses verified before that column
 *   existed, marked `"legacy"` so a later decision keyed on how an address was
 *   verified can tell an unknown origin from a known one;
 * - the `user_id` of reset and verification tokens issued before that column
 *   existed: each is bound to the account it was issued for, or removed when
 *   that cannot be established (`domains/auth/services/token-account-binding`);
 * - the notices written before the Inbox had tabs: release notices become
 *   alerts, and each notice's place in the list starts at when it was written
 *   (`domains/notices/fill-existing-notices`).
 * - the webhook addresses stored before addresses were sealed: each is sealed
 *   with the site's main secret and given its prefix
 *   (`domains/webhooks/seal-stored-urls`).
 */
export async function fillCoreData(deps: ReconcileCoreDeps): Promise<boolean> {
  const { inDataTransaction, leaveRows } = deps;
  if (leaveRows !== undefined) {
    leaveRows(
      inDataTransaction === undefined
        ? await rowsToFill(deps)
        : await inDataTransaction(db => rowsToFill({ ...deps, db }))
    );
    return false;
  }
  return runDataSteps(deps);
}

/** What `fillCoreData`'s steps would change, one line each with its count, none where nothing. */
async function rowsToFill({
  db,
  dialect,
}: ReconcileCoreDeps): Promise<string[]> {
  const found: string[] = [];
  const say = (n: number, one: string, many: string) => {
    if (n > 0) found.push(`${n} ${n === 1 ? one : many}`);
  };
  say(
    await countUnsealedWebhookUrls(db, dialect),
    "webhook address not sealed with NEXTLY_SECRET",
    "webhook addresses not sealed with NEXTLY_SECRET"
  );
  say(
    await countUnboundTokens(db, dialect),
    "password-reset or email-verification link that names no account",
    "password-reset or email-verification links that name no account"
  );
  say(
    await countUnrecordedVerifications(db, dialect),
    "verified email address with no record of how",
    "verified email addresses with no record of how"
  );
  say(
    await countNoticesToCarry(db, dialect),
    "Inbox item from before the Inbox's tabs",
    "Inbox items from before the Inbox's tabs"
  );
  return found;
}

/**
 * `fillCoreData`'s steps; whether any changed a row. Each on a transaction of its own where the
 * caller bounds them, so a step that cannot be finished takes back none before it.
 */
async function runDataSteps(deps: ReconcileCoreDeps): Promise<boolean> {
  let changed = false;
  // In order, each to the end: a step's line is what it changed, or null when
  // it found nothing to do.
  const run = deps.inDataTransaction ?? (work => work(deps.db));
  for (const step of coreDataSteps(deps)) {
    const line = await run(step);
    if (line === null) continue;
    deps.logger?.info?.(line);
    changed = true;
  }
  return changed;
}

/** `fillCoreData`'s steps, each given its handle and answering with its log line or null. */
function coreDataSteps(
  deps: ReconcileCoreDeps
): Array<(db: unknown) => Promise<string | null>> {
  const { dialect } = deps;
  const plural = (n: number, one: string, many: string) =>
    n === 1 ? one : many;
  return [
    async db => {
      const mark =
        deps.markUnrecordedVerifications ?? markUnrecordedVerifications;
      const marked = await mark(db, dialect);
      return marked === 0
        ? null
        : `Marked ${marked} previously verified email ${plural(marked, "address", "addresses")} as verified by "legacy" (no record of how).`;
    },
    async db => {
      const bind = deps.bindIssuedTokens ?? bindIssuedTokens;
      const { bound, removed } = await bind(db, dialect);
      return bound + removed === 0
        ? null
        : `Bound ${bound} outstanding password-reset or email-verification ${plural(bound, "link", "links")} to ${plural(bound, "its account", "their accounts")}; removed ${removed} that could not be tied to one safely.`;
    },
    async db => {
      const fill = deps.fillExistingNotices ?? fillExistingNotices;
      const notices = await fill(db, dialect);
      return notices === 0
        ? null
        : `Carried ${notices} existing Inbox ${plural(notices, "item", "items")} over to the Inbox's tabs.`;
    },
    async db => {
      const seal = deps.sealStoredWebhookUrls ?? sealStoredWebhookUrls;
      // The environment the command loaded (`cli/environment`), read here
      // rather than through `lib/env`, whose validation is the running site's.
      const sealed = await seal(
        db,
        dialect,
        deps.mainSecret ?? process.env.NEXTLY_SECRET
      );
      return sealed === 0
        ? null
        : `Sealed ${sealed} webhook ${plural(sealed, "address", "addresses")} with NEXTLY_SECRET; screens and logs now show only the start of each.`;
    },
  ];
}
