/**
 * What both restore seams do before anything else: refuse a caller that does
 * not hand over the restore write's key, before any read; refuse a write to a
 * collection or Single its code no longer defines, as every write does; and
 * name the answer that refuses this entry.
 *
 * @module domains/data/restore-write/open-seam
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { refuseWriteIfRemovedFromCode } from "../../dynamic-collections/services/removed-from-code-writes";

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
  tx: TransactionContext,
  kind: RestoredEntityKind,
  entry: RestoredEntry,
  key: unknown
): Promise<OpenedSeam> {
  assertRestoreWriteKey(key);
  const executor = tx.getDrizzle();
  await refuseWriteIfRemovedFromCode(kind, entry.slug, { executor });
  return {
    slug: entry.slug,
    executor,
    refused: refusalOf(kind, entry.slug, entry.id),
  };
}
