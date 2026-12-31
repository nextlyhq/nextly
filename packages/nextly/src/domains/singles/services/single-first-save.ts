/**
 * Whether anyone has saved a Single yet, told from its stored row, and telling
 * plugins at the save that is the first.
 *
 * A row alone does not say so: a Single's first read stores its defaults. So
 * that read marks the row it stores: when it was stored, and nobody as who
 * changed it. No save leaves a row so. One that moves the row's counter names
 * its changer beside the time, and any other takes the mark off.
 *
 * Nothing shows the mark: every reader of the two takes who and when together,
 * and answers neither where nobody is named.
 *
 * Every other row stays unknown, and is never told of: one stored before the
 * columns existed holds neither, and so does one a script inserted. Its times
 * cannot answer instead, since a database that keeps whole seconds gives a row
 * saved as it was created equal ones.
 *
 * @module domains/singles/services/single-first-save
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { AfterCommitAdapter } from "../../../shared/lib/run-adapter-transaction";
import {
  CHANGED_AT_COLUMN,
  DOCUMENT_REVISION_COLUMN,
  revisionOf,
} from "../../versions/document-revision";

import { tellSingleChange } from "./single-change-notices";

/** What a read adds to the row it stores a Single's defaults in: stored at `at`, changed by nobody. */
export function storedByReadColumns(at: Date): Record<string, unknown> {
  return { [CHANGED_AT_COLUMN]: at };
}

/**
 * Whether `row` is the defaults a read stored, and nobody has saved since.
 *
 * The counter is asked as well as the changer: it only goes up, so a row whose
 * changer a script cleared is not taken for one nobody saved.
 */
export function neverSaved(
  row: Record<string, unknown> | null | undefined
): boolean {
  if (row === null || row === undefined) return false;
  const stored = row[CHANGED_AT_COLUMN];
  const changer = row._changed_by_kind;
  return (
    stored !== null &&
    stored !== undefined &&
    (changer === null || changer === undefined) &&
    revisionOf(row[DOCUMENT_REVISION_COLUMN]) === 1
  );
}

/**
 * What the first save over a read's defaults adds to its UPDATE: the read's
 * mark, taken off. A save that moves the row's counter writes over it with who
 * saved it and when; one of translated values alone leaves the counter and the
 * changer as they are, and without this the row would read as never saved at
 * the next. It names nobody: such a save is recorded on its language's row, and
 * the document's own did not change.
 */
export function savedColumns(): Record<string, unknown> {
  return { [CHANGED_AT_COLUMN]: null };
}

/** Tell plugins of a Single's first save, from inside the transaction that makes it. */
export function tellFirstSave(
  document: { slug: string; id: string },
  tx: TransactionContext,
  adapter: AfterCommitAdapter
): Promise<void> {
  return tellSingleChange({ kind: "firstSaved", ...document }, tx, adapter);
}
