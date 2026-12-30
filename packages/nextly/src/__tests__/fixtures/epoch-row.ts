/**
 * The permission epoch's shared row as a connection reads it: the pool's, or
 * a transaction's own handle, so a test can tell where a bump was written and
 * when another connection sees it.
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { eq } from "drizzle-orm";

import { RBAC_EPOCH_ROW_ID, rbacEpochTables } from "../../schemas/rbac-epoch";

interface RevisionSelect {
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(n: number): Promise<Array<{ revision: unknown }>>;
      };
    };
  };
}

/**
 * The epoch row's revision as `on` reads it (the adapter's pool, or a
 * transaction's handle); 0 where the row does not exist yet.
 */
export async function storedEpochRevision(
  adapter: { getCapabilities(): { dialect: string } },
  on: { getDrizzle(): unknown }
): Promise<number> {
  const table = rbacEpochTables(
    adapter.getCapabilities().dialect as SupportedDialect
  ).nextlyRbacEpoch;
  const rows = await (on.getDrizzle() as RevisionSelect)
    .select({ revision: table.revision })
    .from(table)
    .where(eq(table.id, RBAC_EPOCH_ROW_ID))
    .limit(1);
  return Number(rows[0]?.revision ?? 0);
}
