/**
 * Work run on the transaction the calling flow holds, as a part of it that
 * can fail alone.
 *
 * For a write that belongs with the caller's change but must not decide it: a
 * bookkeeping row (the permission epoch's bump, the emptying of stored
 * answers) whose failure has a fallback of its own. Failing, such a part is
 * undone alone, and the caller goes on to its fallback with the transaction
 * still usable.
 *
 * @module database/flow-transaction-part
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { SupportedDialect } from "../types/database";

import { isRetryableConflict } from "./retryable-conflict";

/** What {@link onFlowTransactionPart} answers: `work`'s value, or what it failed with. */
export type PartOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown };

/** The savepoint calls of a transaction's context that sets them. */
type Savepoints = Required<
  Pick<
    TransactionContext,
    "savepoint" | "rollbackToSavepoint" | "releaseSavepoint"
  >
>;

/** Whether `tx` sets savepoints: every call a part makes of them, or none. */
function setsSavepoints(
  tx: TransactionContext
): tx is TransactionContext & Savepoints {
  return (
    tx.savepoint !== undefined &&
    tx.rollbackToSavepoint !== undefined &&
    tx.releaseSavepoint !== undefined
  );
}

/** How many parts were named, so no two of one transaction share a savepoint's name. */
let parts = 0;

/** A savepoint name no other part of the same transaction holds. */
function partName(): string {
  parts += 1;
  return `nextly_part_${parts}`;
}

/** Undoes what the part did, back to its savepoint, where it has one. */
async function undoPart(held: Savepoints | null, name: string): Promise<void> {
  if (held === null) return;
  await held.rollbackToSavepoint(name);
  await held.releaseSavepoint(name);
}

/**
 * Run `work` on the transaction the calling flow holds open on `adapter`:
 * joined (`transaction` inside one joins it), inside a savepoint of its own
 * where the transaction's context sets one. A failure of `work` is rolled
 * back to that savepoint and answered rather than thrown, so the transaction
 * goes on. Thrown, a joined part's failure would fail the whole transaction
 * on MySQL, which joins flat; and on PostgreSQL a statement that failed
 * leaves the transaction unusable until it is rolled back to a savepoint.
 * Where the context sets none (TiDB before 6.2), the server undoes a failed
 * statement alone on MySQL, and the failure is answered the same way.
 *
 * Thrown, though, where the database ended the whole transaction itself: on
 * MySQL a deadlock or a serialization failure rolls the transaction back,
 * whatever savepoint it holds, so going on would run the rest outside any
 * transaction. The change then fails whole, as any change a deadlock ends
 * does, and nothing of it commits.
 */
export async function onFlowTransactionPart<T>(
  adapter: Pick<DrizzleAdapter, "transaction" | "getCapabilities">,
  work: (tx: TransactionContext) => Promise<T>
): Promise<PartOutcome<T>> {
  const dialect: SupportedDialect = adapter.getCapabilities().dialect;
  return adapter.transaction(async tx => {
    // Called on the context itself, so each runs as its own method.
    const held = setsSavepoints(tx) ? tx : null;
    const name = partName();
    await held?.savepoint(name);
    try {
      const value = await work(tx);
      await held?.releaseSavepoint(name);
      return { ok: true, value } as const;
    } catch (error) {
      if (dialect === "mysql" && isRetryableConflict(dialect, error)) {
        throw error;
      }
      await undoPart(held, name);
      return { ok: false, error } as const;
    }
  });
}
