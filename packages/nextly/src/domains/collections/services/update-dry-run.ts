/**
 * A dry run of an entry update: the update made in full, its gates, hooks and
 * row lock included, then rolled back, so it answers what the same update
 * would store without storing it.
 *
 * The answer is the one the real update would give, because it is the real
 * update: a publish promotes the held working draft, a translated save writes
 * its language, and every refusal is the write's own. Nothing commits, and
 * nothing that only follows a commit runs: no `afterUpdate` or `afterChange`
 * hook, collection-level or field-level, no event, no revalidation.
 *
 * What still runs is everything before the commit: `beforeOperation`, the
 * `beforeUpdate`, `beforeValidate` and `beforeChange` hooks, and the
 * in-transaction handlers. Each is handed {@link DRY_RUN_CONTEXT} in its hook
 * context, so a hook with an effect a rollback cannot undo, a message sent or
 * a write on another connection, can leave it to the update that commits.
 *
 * @module domains/collections/services/update-dry-run
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";

/**
 * @experimental The hook context key a dry run's hooks are handed, `true`
 * while the update they run for will be rolled back. A hook whose effect a
 * rollback cannot undo checks it and does nothing:
 *
 * ```ts
 * beforeChange: [({ context, data }) => {
 *   if (context[DRY_RUN_CONTEXT] !== true) notifyEditors(data);
 *   return data;
 * }]
 * ```
 */
export const DRY_RUN_CONTEXT = "nextly.dryRun";

/**
 * @experimental A dry run of an update: `true`, or the work to do inside it.
 *
 * `within` runs inside the update's transaction, after everything the update
 * writes and before it rolls back, with the transaction and the entry as the
 * update stored it. It reads what the update would leave, on `tx`, and what
 * it answers is handed back as the result's `judged`. Its own writes on `tx`
 * roll back with the update's.
 *
 * The entry `within` is handed, like the result's `data`, is the entry as
 * stored, before any field-level `afterChange` hook would have run.
 */
export type UpdateDryRun =
  | true
  | {
      within?: (
        tx: TransactionContext,
        written: Record<string, unknown>
      ) => Promise<unknown>;
    };

/** The work a dry run does inside its transaction, where it names any. */
export function dryRunWithin(
  dryRun: UpdateDryRun | undefined
):
  | ((
      tx: TransactionContext,
      written: Record<string, unknown>
    ) => Promise<unknown>)
  | undefined {
  return dryRun === undefined || dryRun === true ? undefined : dryRun.within;
}

/**
 * The refusal of a dry run asked inside a transaction its caller opened. The
 * dry run ends its transaction by rolling it back, and inside a caller's
 * transaction it would take the caller's work with it.
 */
export function dryRunInTransactionRefusal(): NextlyError {
  return NextlyError.invalidInput({
    message:
      "A dry run of an update can't be made inside a transaction, as it rolls its own back. Make it outside the transaction.",
    logContext: { reason: "update-dry-run-in-transaction" },
  });
}

/**
 * Thrown at the end of a dry run's transaction to roll it back. The adapter
 * wraps what a transaction throws, so the update recognises the rollback by
 * the outcome it recorded before throwing, never by this class.
 */
export class DryRunRolledBack extends Error {
  constructor() {
    super("dry run rolled back");
    this.name = "DryRunRolledBack";
  }
}
