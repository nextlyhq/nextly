/**
 * What the collections list says where a selection stops: at the most
 * collections one delete takes, the number the server enforces
 * (`COLLECTION_DELETE_LIMIT`).
 *
 * The words live here alone, so the list's bar and its warning read the same
 * and a change of wording is one edit.
 *
 * @module pages/dashboard/collection/components/collection-delete-limit-copy
 */
import { COLLECTION_DELETE_LIMIT } from "nextly/config";

const LIMIT = COLLECTION_DELETE_LIMIT.toLocaleString("en-US");

/**
 * With the selected count once the selection holds the limit, so the bar reads
 * "500 selected, the most you can delete at a time".
 */
export const COLLECTION_SELECTION_AT_LIMIT =
  "the most you can delete at a time";

/** The warning when a click would select past the limit. */
export const COLLECTION_SELECTION_LIMIT_NOTICE = {
  title: `You can delete up to ${LIMIT} collections at a time`,
} as const;
