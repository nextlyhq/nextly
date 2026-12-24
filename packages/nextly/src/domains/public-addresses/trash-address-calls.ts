/**
 * How a trash delete and a restore call the address work of what they move
 * (`trash-addresses`): the one entry both use, light on purpose. It asks
 * whether any plugin takes part before anything else, and loads the work
 * with `await import()` only then, so a site with none loads nothing new and
 * does no address work.
 *
 * @module domains/public-addresses/trash-address-calls
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { markWriteIntegrityFailure } from "../../shared/write-integrity";

import { hasParticipants } from "./participants";
import type { reclaimRestored, TrashedEntryRef } from "./trash-addresses";

/**
 * Let go, on the delete's transaction, of every address the entries in
 * `taken` held: the entries the database deleted with the one a delete names.
 * A failure is a write-integrity failure, as an in-transaction handler's is:
 * a batch sharing one transaction must stop rather than commit the delete
 * with the claims still standing.
 */
export async function releaseTakenAddresses(
  tx: TransactionContext,
  taken: readonly TrashedEntryRef[]
): Promise<void> {
  if (taken.length === 0 || !hasParticipants()) return;
  try {
    const { releaseTaken } = await import("./trash-addresses");
    await releaseTaken(tx, taken);
  } catch (error) {
    throw markWriteIntegrityFailure(error);
  }
}

/**
 * The re-claim a restore runs once its rows are back, or undefined where no
 * plugin takes part: the restore then does no address work and loads none.
 */
export async function restoreAddressWork(): Promise<
  typeof reclaimRestored | undefined
> {
  if (!hasParticipants()) return undefined;
  const work = await import("./trash-addresses");
  return work.reclaimRestored;
}
