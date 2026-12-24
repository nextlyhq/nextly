/**
 * Whether a trashed entry held unpublished edits (a working draft) when it
 * was deleted: a version row of it that is not a recovery point (an
 * autosave). Asked of the entry deleted, by its kept version rows, and of
 * each entry a cascade deleted with it, at the delete, whose version rows
 * are not kept since the cascade leaves them where they are.
 *
 * @module domains/trash/pending-edits
 */
import type { KeptRow, TrashedEntry } from "../../schemas/trash";
import { VERSIONS_TABLE } from "../../schemas/versions/types";

import { keptColumn } from "./kept-values";

/** Whether a kept version row is a recovery point (an autosave). */
function isRecoveryPoint(row: KeptRow): boolean {
  const value = keptColumn(row, "isAutosave");
  return value === true || value === 1;
}

/** Whether `stored`'s version rows hold unpublished edits. */
export function holdsPendingEdits(
  stored: Pick<TrashedEntry, "tables">
): boolean {
  return (
    stored.tables
      .find(kept => kept.table === VERSIONS_TABLE)
      ?.rows.some(row => !isRecoveryPoint(row)) ?? false
  );
}
