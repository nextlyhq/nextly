/**
 * What a dev push may drop, and the tables a plugin's migrations made.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { SCHEMA_OWNERS_TABLE } from "../../../../schemas/schema-owners";
import type { OwnerRecord } from "../owner-registry";
import { SchemaOwnersRepository } from "../schema-owners-repository";

import { canonicalTableName } from "./lexer";

/**
 * Whether dev push may drop this table.
 *
 * A plugin-migrated table is never dropped by dev push, whatever the desired
 * set says. Dev push reconciles what the CONFIG describes, and a plugin table
 * removed from config is exactly the moment its data is most at risk — removing
 * it is a decision for a migration rather than a side effect of a reload.
 */
export function pushMayDropTable(
  table: string,
  owners: ReadonlyMap<string, OwnerRecord>
): boolean {
  const owner = owners.get(canonicalTableName(table));
  if (!owner) return true;
  return !owner.migratedBy.startsWith("plugin:");
}

/**
 * The plugin-migrated table set dev push refuses to drop, from the owner
 * registry. Undefined when the registry cannot be read (a database that
 * predates it, or a fresh install before core reconcile), which callers read
 * as "nothing is claimed" — the pre-registry behaviour exactly.
 *
 * Whether the registry exists is asked of the catalog first, never learned
 * from a failed read: `db` may be a schema apply's open transaction, and on
 * PostgreSQL a statement that fails there aborts it, so every statement the
 * apply runs after it would be refused.
 */
export async function pluginMigratedTableSet(
  db: unknown,
  dialect: SupportedDialect
): Promise<ReadonlySet<string> | undefined> {
  try {
    const { introspectTableNames } = await import(
      "../../pipeline/diff/introspect-live"
    );
    const registry = await introspectTableNames(db, dialect, [
      SCHEMA_OWNERS_TABLE,
    ]);
    if (registry.length === 0) return undefined;
    return pluginMigratedTablesOf(
      await new SchemaOwnersRepository(db, dialect).read()
    );
  } catch {
    return undefined;
  }
}

/**
 * The tables whose own owner row names a plugin's migration stream,
 * lower-cased.
 *
 * Table-level rows only. An element row says who added a column, index, key
 * or check to a table, not who carries the table: read as a table claim, a
 * plugin's column on the app's table made every drop of that table count as a
 * plugin table's, the drop inside a SQLite rebuild of it included, which then
 * left the rebuild's twin with nowhere to be renamed to.
 */
export function pluginMigratedTablesOf(
  rows: readonly OwnerRecord[]
): Set<string> {
  return new Set(
    rows
      .filter(
        row =>
          (row.elementKind ?? "table") === "table" &&
          row.migratedBy.startsWith("plugin:")
      )
      .map(row => row.tableName.toLowerCase())
  );
}
