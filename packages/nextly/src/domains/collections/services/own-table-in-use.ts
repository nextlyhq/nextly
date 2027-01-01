/**
 * Why a collection whose own table also holds what something else stores is not deleted: dropping
 * the table would take the other's content with it, and the collection can't go without it.
 *
 * Only a database from before such a pair was refused holds one.
 *
 * @module domains/collections/services/own-table-in-use
 */
import { NextlyError } from "../../../errors/nextly-error";
import { describedForReader } from "../../dynamic-collections/services/save-tables";
import type { FoundUse } from "../../schema/ownership/table-uses";

import type { ReadableOwnerSlugs } from "./collection-dependents";

/** The refusal of a delete of `slug`, whose own table `table` is where `found` stores too. */
export async function ownTableInUseRefusal(
  slug: string,
  table: string,
  found: FoundUse,
  /** What the person deleting may know of, where it is known already. */
  readable?: ReadableOwnerSlugs
): Promise<NextlyError> {
  const what =
    found.link !== undefined
      ? "links"
      : found.translations === true
        ? "translations"
        : "entries";
  return NextlyError.conflict({
    reason: "state",
    message: `"${slug}" can't be deleted: its table "${table}" also holds the ${what} of ${await describedForReader(found.use, readable)}, which would be lost.`,
    logContext: {
      reason: "collection-own-table-in-use",
      slug,
      table,
      usedBy: found.use,
    },
  });
}
