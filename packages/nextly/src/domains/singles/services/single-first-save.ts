/**
 * Whether anyone has saved a Single yet, told from its stored row, and telling
 * plugins at the save that is the first.
 *
 * A row alone does not say so: a Single's first read stores its defaults. So
 * that read marks the row it stores with when it was stored and leaves who
 * changed it empty, which no save does: a save names its changer, always.
 *
 * Every other row stays unknown, and is never told of: one stored before the
 * columns existed holds neither, and so does one a script inserted. Its times
 * cannot answer instead, since a database that keeps whole seconds gives a row
 * saved as it was created equal ones.
 *
 * @module domains/singles/services/single-first-save
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../../auth/request-actor";
import type { AfterCommitAdapter } from "../../../shared/lib/run-adapter-transaction";
import {
  CHANGED_AT_COLUMN,
  changerColumns,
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
export function neverSaved(row: Record<string, unknown> | undefined): boolean {
  if (row === undefined) return false;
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
 * What the first save over a read's defaults adds to its UPDATE: who saved it,
 * and when. A save of translated values alone leaves the row's counter and
 * changer as they are, and the row would read as never saved at the next one.
 * The counter is not among them: the row's own content did not change.
 */
export function firstSaveColumns(
  actor: RequestActor,
  at: Date
): Record<string, unknown> {
  return { ...changerColumns(actor), [CHANGED_AT_COLUMN]: at };
}

/** Tell plugins of a Single's first save, from inside the transaction that makes it. */
export function tellFirstSave(
  document: { slug: string; id: string },
  tx: TransactionContext,
  adapter: AfterCommitAdapter
): Promise<void> {
  return tellSingleChange({ kind: "firstSaved", ...document }, tx, adapter);
}
