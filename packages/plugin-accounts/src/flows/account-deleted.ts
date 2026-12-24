import type { AccountsDb } from "../storage/accounts";

import type { FlowDeps } from "./deps";

/**
 * Tells the listeners in this process an account is gone, best-effort, once
 * the deletion has committed: the plain event a handler that throws, or a
 * server that stops, loses. What other plugins must not miss is the durable
 * event `accountDeletedInTransaction` recorded with the deletion. Every path
 * that announces a deletion calls both: the holder's own deletion, staff's,
 * the "this wasn't me" link, the sweep of accounts nobody verified and an
 * uninstall that drops the tables. An account a site lets sign in unverified
 * may hold data elsewhere by the time the link or the sweep removes it.
 */
export function accountDeleted(
  deps: Pick<FlowDeps, "events">,
  accountId: string
): void {
  deps.events.emit("nextlyhq-plugin-accounts.account.deleted", { accountId });
}

/**
 * Announces the account deleted inside the transaction that deletes it: the
 * durable event recorded in `tx`, so it commits or rolls back with the
 * deletion and core then hands it to every `onDurable` subscriber at least
 * once, retried across failures and restarts; and the account reported to
 * core, as `reportAccountDeleted` does. A subscriber may be handed the same
 * event again, so it de-duplicates on the event's id.
 */
export async function accountDeletedInTransaction(
  deps: Pick<FlowDeps, "events" | "principals">,
  tx: AccountsDb,
  accountId: string
): Promise<void> {
  await deps.events.emitDurable(
    "nextlyhq-plugin-accounts.account.deleted",
    { accountId },
    { tx }
  );
  await reportAccountDeleted(deps, tx, accountId);
}

/**
 * Reports the account deleted to core, inside the transaction that deletes
 * it, so core erases it from the audit trail with the deletion. Every path
 * that deletes an account calls it.
 */
export async function reportAccountDeleted(
  deps: Pick<FlowDeps, "principals">,
  tx: AccountsDb,
  accountId: string
): Promise<void> {
  await deps.principals.reportDeleted(accountId, tx);
}
