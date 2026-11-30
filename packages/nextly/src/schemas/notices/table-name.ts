/**
 * The notices table's physical name.
 *
 * @module schemas/notices/table-name
 */

/** The physical table name, spelled once and read everywhere. */
export const NOTICES_TABLE = "nextly_notices";

/**
 * `updated_at`'s database default: the epoch, which no notice is written at.
 * Only the rows already there when the column is added take it, so it marks
 * the rows the upgrade still has to carry over (`fill-existing-notices`).
 */
export const NOTICE_UPDATED_AT_UNSET = new Date(0);
