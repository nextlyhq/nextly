/**
 * The one rule for keeping an id a write was given for a new field group instance or list row.
 *
 * @module domains/field-groups/services/usable-given-instance-id
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { isUuid } from "../../collections/services/collection-id";

/**
 * The id to insert a new row of `tableName` under: `given` where it is a UUID that no row of the
 * table holds, under any document, and a fresh UUID otherwise. A given id is kept so every language
 * of a document finds the same row; one another row already holds, such as an id copied from
 * another document's instance, would collide with that row's key or attach another document's row.
 *
 * Read on `store`, the write's own transaction, so it sees the rows the write has inserted.
 */
export async function usableGivenInstanceId(
  store: Pick<TransactionContext, "selectOne">,
  tableName: string,
  given: unknown
): Promise<string> {
  if (!isUuid(given)) return crypto.randomUUID();
  const holder = await store.selectOne<{ id: string }>(tableName, {
    where: { and: [{ column: "id", op: "=", value: given }] },
    columns: ["id"],
  });
  return holder ? crypto.randomUUID() : given;
}
