/**
 * The restore write: one entry or Single written back exactly as it was,
 * inside the caller's transaction. Its id, dates, author, status marker,
 * revision and last changer are kept as given, in every language, and its
 * version history only grows: the versions the target lacks are added, and
 * one the target holds is kept. It runs no collection, Single or field hook,
 * before, after or inside the transaction; validation and field access are
 * judged as for a person's write.
 *
 * Internal to core. The import engine is its only caller, and judges
 * permissions and approvals before it writes; nothing exports this from the
 * package, and the seams it calls refuse anyone without its key.
 *
 * @module domains/data/restore-write/restore-entry
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../../../di/service-access";
import { compareBeforeTransaction } from "../../schema/builder-save/left-save-fields";
import { holdingFor } from "../held-effects/held-run";

import { restoreWriteKey } from "./restore-write-key";
import type { RestoredEntry, RestoreRun, RestoreWriteAnswer } from "./types";

/**
 * Make ready, before the transaction the restores run in opens, what a write
 * inside it can only read as it was made ready: each collection's translation
 * table and its field groups' (`warmLocalizedReadiness`), and each Single's
 * table and translation table (`prepareSingleRestore`). A restore into a
 * collection or Single with languages that was not prepared is refused, since inside the
 * transaction its translations cannot be told usable. What a Builder save left part-way holds of
 * each is compared here too (`compareBeforeTransaction`), as inside the transaction the tables are
 * not read for it.
 */
export async function prepareRestore(
  targets: Iterable<Pick<RestoredEntry, "kind" | "slug">>
): Promise<void> {
  const entries = getService("collectionsHandler").getEntryService();
  const singles = getService("singleEntryService");
  const adapter = getService("adapter");
  const prepared = new Set<string>();
  for (const target of targets) {
    const key = `${target.kind}:${target.slug}`;
    if (prepared.has(key)) continue;
    prepared.add(key);
    await compareBeforeTransaction({
      adapter,
      kind: target.kind,
      slug: target.slug,
    });
    if (target.kind === "collection") {
      await entries.warmLocalizedReadiness(target.slug);
    } else {
      await singles.prepareSingleRestore(target.slug);
    }
  }
}

/**
 * Write `entry` back as it was, for `run`: written, or refused with every
 * field it was refused for and nothing of it written. What it writes over is
 * read under locks (`lockingReads`), as it stands when the write takes it,
 * whatever isolation `tx` was opened with.
 *
 * Held for the run (`holdingFor`): nothing the write records is sent per
 * entry. Its webhook events are not recorded, and what it would expire or
 * announce once it commits is kept for the run's end (`held-effects`).
 * Validation and field access are judged as for any write.
 */
export async function restoreEntry(
  tx: TransactionContext,
  entry: RestoredEntry,
  run: RestoreRun
): Promise<RestoreWriteAnswer> {
  return holdingFor({ runId: run.runId }, () => {
    if (entry.kind === "collection") {
      return getService("collectionsHandler")
        .getEntryService()
        .restoreEntryOnTx(tx, entry, run, restoreWriteKey());
    }
    return getService("singleEntryService").restoreSingleOnTx(
      tx,
      entry,
      run,
      restoreWriteKey()
    );
  });
}
