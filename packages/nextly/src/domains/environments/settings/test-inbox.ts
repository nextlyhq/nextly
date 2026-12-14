/**
 * Changing the test inbox: the catch-all address a staging site sends every
 * email to, set on Settings › Environments.
 *
 * The address and its activity row are written in one transaction, so the
 * row commits with the change and a row that cannot be written undoes it.
 * The address is read again under the transaction, locked where the database
 * can lock it, so a change that sets what is already there writes no row: an
 * entry means something moved.
 *
 * @module domains/environments/settings/test-inbox
 * @experimental
 */

import type { RequestActor } from "../../../auth/request-actor";
import type { MetaService } from "../../meta/services/meta-service";
import { readCatchAllAddress, setCatchAllAddress } from "../catch-all/store";

import { recordTestInboxChange } from "./activity";

/** What changing the test inbox reads and writes through. */
export interface TestInboxChangeDeps {
  meta: Pick<MetaService, "getEntry" | "upsert" | "delete">;
  /** One transaction, run again by the adapter where it loses a deadlock. */
  transaction: <T>(work: (tx: unknown) => Promise<T>) => Promise<T>;
  recordChange?: (actor: RequestActor, tx: unknown) => Promise<void>;
}

/**
 * Set the test inbox to `address`, or remove it with null or an empty value,
 * for `actor`.
 *
 * @returns whether it changed, and the address now set (null for none)
 * @throws NextlyError (validation) when the value is not one mailbox
 * @experimental
 */
export async function changeTestInbox(
  deps: TestInboxChangeDeps,
  input: { address: string | null; actor: RequestActor }
): Promise<{ changed: boolean; address: string | null }> {
  const record = deps.recordChange ?? recordTestInboxChange;
  return deps.transaction(async tx => {
    // The address as it stands, read on the transaction and locked, through
    // the store's own reading of the row.
    const before = await readCatchAllAddress({
      get: async <T>(key: string): Promise<T | null> => {
        const entry = await deps.meta.getEntry<T>(key, tx, { lock: true });
        return entry.present ? entry.value : null;
      },
    });
    const after = await setCatchAllAddress(deps.meta, input.address, tx);
    if (after === before) return { changed: false, address: after };
    await record(input.actor, tx);
    return { changed: true, address: after };
  });
}
