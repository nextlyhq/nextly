/**
 * What both restore seams do before anything else: refuse a caller that does
 * not hand over the restore write's key, before any read; refuse a write to a
 * collection or Single its code no longer defines, or one a Builder save left
 * part-way holds a field of, as every write does; and name the answer that
 * refuses this entry.
 *
 * @module domains/data/restore-write/open-seam
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { refuseWriteIfRemovedFromCode } from "../../dynamic-collections/services/removed-from-code-writes";
import { refuseWriteOverLeftSave } from "../../schema/builder-save/left-save-fields";

import { assertRestoreWriteKey } from "./restore-write-key";
import { refusalOf } from "./restored-columns";
import type {
  RestoredEntityKind,
  RestoredEntry,
  RestoreIssue,
  RestoreWriteAnswer,
} from "./types";

/** What a seam carries on with once it is open. */
export interface OpenedSeam {
  slug: string;
  /** The transaction's own executor, for every read the seam makes. */
  executor: unknown;
  /** The answer refusing this entry with the issues it is handed. */
  refused: (issues: RestoreIssue[]) => RestoreWriteAnswer;
}

/** Open a restore seam for `entry`, or refuse before reading anything. */
export async function openRestoreSeam(
  adapter: DrizzleAdapter,
  tx: TransactionContext,
  kind: RestoredEntityKind,
  entry: RestoredEntry,
  key: unknown
): Promise<OpenedSeam> {
  assertRestoreWriteKey(key);
  const executor = tx.getDrizzle();
  await refuseWriteIfRemovedFromCode(kind, entry.slug, { executor });
  // A restore writes the whole document, so it sets every field a Builder save
  // left part-way holds. What one holds was compared before the transaction
  // opened (`prepareRestore`); one not compared then holds every field.
  await refuseWriteOverLeftSave({
    adapter,
    kind,
    slug: entry.slug,
    data: {},
    tx: executor,
    wholeDocument: true,
  });
  return {
    slug: entry.slug,
    executor,
    refused: refusalOf(kind, entry.slug, entry.id),
  };
}
