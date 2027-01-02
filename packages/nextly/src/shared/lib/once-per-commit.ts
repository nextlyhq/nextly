/**
 * Work that several changes made in one transaction owe once it commits, done
 * once for all of them.
 *
 * What other connections read changes only when a transaction commits, so what
 * is kept from such reads is retired as it commits. Each change says what it
 * owes as it is made, through the adapter's `afterCommit`: a change that is
 * rolled back owes nothing, alone or with the whole transaction, and the first
 * change that stands does the work for every one of them.
 *
 * @module shared/lib/once-per-commit
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { readsOnTransaction } from "./read-transaction-scope";
import {
  afterCommit,
  type AfterCommitAdapter,
} from "./run-adapter-transaction";

/** What is asked of an adapter; one recording no transactions holds nothing. */
type CommitAwareAdapter = AfterCommitAdapter &
  Partial<Pick<DrizzleAdapter, "transactionInFlow">>;

/**
 * Hold what one change owes until the transaction the calling flow is inside
 * commits. Resolves whether it was held: false outside a transaction, where
 * the change has committed and the caller does the work itself.
 */
export type HoldUntilCommit<Owed> = (
  adapter: CommitAwareAdapter,
  owed: Owed
) => Promise<boolean>;

/**
 * A {@link HoldUntilCommit} whose `settle` runs once after the commit, handed
 * what every change of the transaction owes, a rolled-back part's included.
 *
 * An adapter that is a view of one transaction (`adapterForReads`) holds
 * nothing: what its caller writes, the retirement among it, is on that
 * transaction and takes effect with it.
 */
export function oncePerCommit<Owed>(
  settle: (owed: readonly Owed[]) => Promise<void>
): HoldUntilCommit<Owed> {
  const owedBy = new WeakMap<object, Owed[]>();
  return async (adapter, owed) => {
    if (readsOnTransaction(adapter)) return false;
    const open = adapter.transactionInFlow?.();
    if (open === undefined) return false;
    const all = owedBy.get(open.transaction) ?? [];
    owedBy.set(open.transaction, all);
    all.push(owed);
    await afterCommit(adapter, async () => {
      const due = all.splice(0);
      if (due.length > 0) await settle(due);
    });
    return true;
  };
}
