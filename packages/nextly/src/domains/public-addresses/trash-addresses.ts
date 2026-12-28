/**
 * The public addresses of entries the trash moves: those a delete takes with
 * the deleted entry, which the database removes through a relation that
 * deletes its entries with their target, and those a restore puts back.
 *
 * The database removes such an entry without a save of it, so no save's
 * address question runs for it and every participant would keep its claim.
 * A delete therefore tells every participant, on its own transaction, that
 * each entry it took holds nothing now. A restore works out what the entry
 * and each entry put back with it hold, from the rows it has just written
 * back, asks every participant whether another page holds any of it, and
 * records it where none does. No other handler of those entries runs: only
 * the addresses, which core keeps to one page, are put in step.
 *
 * Loaded only while a plugin takes part (`trash-address-calls`), so a site
 * with none loads nothing of it and does no address work.
 *
 * @module domains/public-addresses/trash-addresses
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors/nextly-error";
import { markWriteIntegrityFailure } from "../../shared/write-integrity";

import { addressHolderOf, typeHasAddress } from "./address-phase";
import { heldIn, readEveryLanguage, typeOfWrite } from "./held-addresses";
import {
  firstHolder,
  newSaveKey,
  recordEverywhere,
  type AddressHolder,
  type HeldAddress,
  type HeldAddressUpdate,
} from "./participants";

/** An entry by the collection it is in and its id. */
export interface TrashedEntryRef {
  collection: string;
  entryId: string;
}

/**
 * Whether each type can hold an address, asked once per type on `tx` however
 * many of its entries there are.
 */
function addressTypes(tx: TransactionContext) {
  const known = new Map<string, Promise<boolean>>();
  return (collection: string): Promise<boolean> => {
    let answer = known.get(collection);
    if (answer === undefined) {
      answer = typeHasAddress(collection, tx.getDrizzle());
      known.set(collection, answer);
    }
    return answer;
  };
}

/**
 * Tell every participant, on the delete's transaction, that each entry in
 * `taken` holds no address now: the database deleted them with the entry the
 * delete names, and no save of theirs let their addresses go. Only entries
 * whose type can hold an address are named, and all of them in one question,
 * sorted so two deletes take each holder's lock in the same order. An update
 * holding nothing cannot clash, so no participant is asked who holds anything.
 */
export async function releaseTaken(
  tx: TransactionContext,
  taken: readonly TrashedEntryRef[]
): Promise<void> {
  const holdsAddress = addressTypes(tx);
  const batch: HeldAddressUpdate[] = [];
  for (const entry of taken) {
    if (!(await holdsAddress(entry.collection))) continue;
    batch.push({
      holder: { collection: entry.collection, id: entry.entryId },
      holds: [],
    });
  }
  if (batch.length === 0) return;
  batch.sort((a, b) => holderKey(a.holder).localeCompare(holderKey(b.holder)));
  await recordEverywhere(batch, tx, newSaveKey());
}

function holderKey(holder: AddressHolder): string {
  return `${holder.collection}:${holder.id}`;
}

/** An entry a restore has just written back, as the re-claim reads it. */
export interface RestoredEntry {
  collection: string;
  id: string;
  /**
   * The entry in the shape a read gives it, read on the restore's
   * transaction from the rows written back; undefined where none is there,
   * which fails the restore. Read only where its type can hold an address.
   */
  read(): Promise<Record<string, unknown> | undefined>;
}

/**
 * An address a restored entry would hold that another page holds now: the
 * entry, the document it was read as, the address and who holds it.
 */
export interface RestoreAddressClash {
  entry: { collection: string; id: string };
  document: Record<string, unknown>;
  address: HeldAddress;
  heldBy: AddressHolder;
}

/** What each restored entry whose type can hold an address holds now. */
async function heldNow(
  tx: TransactionContext,
  entries: readonly RestoredEntry[]
): Promise<{ update: HeldAddressUpdate; document: Record<string, unknown> }[]> {
  const holdsAddress = addressTypes(tx);
  const found: {
    update: HeldAddressUpdate;
    document: Record<string, unknown>;
  }[] = [];
  for (const entry of entries) {
    if (!(await holdsAddress(entry.collection))) continue;
    const document = await entry.read();
    // An entry of a type that can hold an address, written back yet read as
    // nothing, cannot be judged: read as holding nothing it would come back
    // live with its address unclaimed. The restore fails instead, naming
    // nothing to the caller.
    if (document === undefined) {
      throw markWriteIntegrityFailure(
        NextlyError.internal({
          logContext: {
            reason: "restored-entry-not-read-for-addresses",
            collection: entry.collection,
            entryId: entry.id,
          },
        })
      );
    }
    // Read as a create reads what it wrote: each language's values and
    // status from the rows on `tx`, so an entry put back as a draft holds
    // nothing, and one of a type without Draft/Published holds its address.
    const languages = await readEveryLanguage(tx, {
      collection: entry.collection,
      id: entry.id,
      data: document,
      operation: "create",
    });
    found.push({
      update: {
        // Labelled as a save labels it, so a later refusal names it alike.
        holder: addressHolderOf(entry.collection, entry.id, document),
        holds: await heldIn(typeOfWrite(entry.collection), languages, tx),
      },
      document,
    });
  }
  return found;
}

/**
 * Re-claim, on the restore's transaction, the addresses of every entry in
 * `entries`, once their rows are back. Each is judged with the others as if
 * the whole batch were applied, so two entries of one restore holding one
 * address clash too. Answers the first address another page holds, with
 * nothing recorded, for the restore to refuse; otherwise records what each
 * holds, entries holding nothing included, so a claim kept from before is
 * let go of.
 */
export async function reclaimRestored(
  tx: TransactionContext,
  entries: readonly RestoredEntry[]
): Promise<RestoreAddressClash | null> {
  const held = await heldNow(tx, entries);
  if (held.length === 0) return null;
  const batch = held.map(each => each.update);
  // One question: every `holderOf` and the `record` after them share it.
  const saveKey = newSaveKey();
  for (const { update, document } of held) {
    if (update.holds.length === 0) continue;
    const clash = await firstHolder(update, batch, tx, saveKey);
    if (clash !== null) {
      return {
        entry: { collection: update.holder.collection, id: update.holder.id },
        document,
        address: clash.address,
        heldBy: clash.heldBy,
      };
    }
  }
  await recordEverywhere(batch, tx, saveKey);
  return null;
}
