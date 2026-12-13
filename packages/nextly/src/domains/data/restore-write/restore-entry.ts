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
import type {
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../../../di/service-access";

import { restoreWriteKey } from "./restore-write-key";
import type { RestoredEntry, RestoreRun, RestoreWriteAnswer } from "./types";

/**
 * The options the transaction restores run in opens with: it reads what
 * committed before each statement, so a restore judges and writes over a
 * document as it is stored once it holds the document's lock. On MySQL, at
 * its default REPEATABLE READ, a plain read answers from the snapshot the
 * transaction's first read took, so a save committed since (after an earlier
 * entry of the run was written) is missed by the reads a restore judges by:
 * those of a document's translations held by a Single, its counters and its
 * history are made under a lock whatever the level, the rest are not.
 * PostgreSQL reads committed by default, and SQLite runs one writer at a time.
 */
export const RESTORE_TRANSACTION_OPTIONS: TransactionOptions = {
  isolationLevel: "read committed",
};

/**
 * Make ready, before the transaction the restores run in opens, what a write
 * inside it can only read as it was made ready: each collection's translation
 * table and its field groups' (`warmLocalizedReadiness`), and each Single's
 * table and translation table (`prepareSingleRestore`). A restore into a
 * collection or Single with languages that was not prepared is refused, since inside the
 * transaction its translations cannot be told usable.
 */
export async function prepareRestore(
  targets: Iterable<Pick<RestoredEntry, "kind" | "slug">>
): Promise<void> {
  const entries = getService("collectionsHandler").getEntryService();
  const singles = getService("singleEntryService");
  const prepared = new Set<string>();
  for (const target of targets) {
    const key = `${target.kind}:${target.slug}`;
    if (prepared.has(key)) continue;
    prepared.add(key);
    if (target.kind === "collection") {
      await entries.warmLocalizedReadiness(target.slug);
    } else {
      await singles.prepareSingleRestore(target.slug);
    }
  }
}

/**
 * Write `entry` back as it was, for `run`: written, or refused with every
 * field it was refused for and nothing of it written.
 */
export async function restoreEntry(
  tx: TransactionContext,
  entry: RestoredEntry,
  run: RestoreRun
): Promise<RestoreWriteAnswer> {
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
}
