/**
 * The restore write: one entry or Single written back exactly as it was,
 * inside the caller's transaction. Its id, dates, author, status marker,
 * revision and last changer are kept as given, in every language, and its
 * version history is stored as given.
 *
 * Internal to core. The import engine is its only caller, and judges
 * permissions and approvals before it writes; nothing exports this from the
 * package, and the seams it calls refuse anyone without its key.
 *
 * @module domains/data/restore-write/restore-entry
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors/nextly-error";

import { restoreWriteKey } from "./restore-write-key";
import type { RestoredEntry, RestoreRun, RestoreWriteAnswer } from "./types";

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
  throw NextlyError.internal({
    logContext: { reason: "single-restore-not-built", slug: entry.slug },
  });
}
