/**
 * `nextly_schema_owners`, read and written.
 *
 * A repository in the same shape as `SchemaEventsRepository`: constructed with
 * a Drizzle handle and a dialect, resolving its table from the dialect barrel.
 * The policy — what a transfer means, which states are reachable — stays in
 * `owner-registry.ts`, which is testable without a database. This is the half
 * that has to be right about three dialects.
 *
 * @module domains/schema/ownership/schema-owners-repository
 * @since 1.0.0
 */
import { and, eq, inArray, or } from "drizzle-orm";

import type { SupportedDialect } from "../../../database/schema-registry";
import {
  SCHEMA_OWNERS_TABLE,
  schemaOwnersTables,
} from "../../../schemas/schema-owners";
import { asRepositoryDb, type RepositoryDb } from "../events/repository-db";
import { assertSchemaLockHeld } from "../pipeline/schema-lock";
import { elementNameKey } from "../utils/resolve-catalog-name";

import {
  ownerRecordKey,
  type OwnerKind,
  type OwnerRecord,
  type OwnerRegistryStore,
  type OwnerState,
} from "./owner-registry";

function toRecord(row: Record<string, unknown>): OwnerRecord {
  return {
    tableName: String(row.tableName),
    elementKind:
      typeof row.elementKind === "string"
        ? (row.elementKind as OwnerRecord["elementKind"])
        : undefined,
    elementName:
      typeof row.elementName === "string" ? row.elementName : undefined,
    ownerKind: String(row.ownerKind) as OwnerKind,
    ownerId: String(row.ownerId),
    migratedBy: String(row.migratedBy),
    // Narrowed rather than stringified: the column is nullable text, and
    // `String()` on an unexpected shape yields "[object Object]" — a value
    // that would be written back to the database on the next upsert.
    ownerVersion:
      typeof row.ownerVersion === "string" ? row.ownerVersion : null,
    schemaVersion:
      typeof row.schemaVersion === "number" ? row.schemaVersion : null,
    state: String(row.state) as OwnerState,
  };
}

/**
 * Owner records by table, for the drop guard.
 *
 * TABLE-level rows only. Ownership became element-granular, so one table
 * carries a row for itself and a row for every column or index another owner
 * contributed — all with the same `tableName`. Keyed by that name alone, the
 * last row read won: an app element on a plugin's table made the map say the
 * TABLE was app-owned, and the drop guard then let an app migration drop it.
 *
 * An element row says who may change that element, never who owns the table,
 * which is the only question a drop asks.
 */
export function tableOwnersByName(
  records: readonly OwnerRecord[]
): Map<string, OwnerRecord> {
  return new Map(
    records
      .filter(record => (record.elementKind ?? "table") === "table")
      .map(record => [record.tableName, record])
  );
}

/**
 * Whether the owner registry's table exists yet.
 *
 * `nextly migrate` creates it, so a database upgraded from a release before
 * it has none until that first run. A reader finding none reads the registry
 * as empty — nothing claimed — and a writer leaves it to `nextly migrate`.
 */
export async function schemaOwnersTableExists(adapter: {
  listTables(): Promise<string[]>;
}): Promise<boolean> {
  return (await adapter.listTables()).includes(SCHEMA_OWNERS_TABLE);
}

export class SchemaOwnersRepository {
  private readonly db: RepositoryDb;
  private readonly dialect: SupportedDialect;
  private readonly table: ReturnType<
    typeof schemaOwnersTables
  >["nextlySchemaOwners"];

  constructor(db: unknown, dialect: SupportedDialect) {
    this.db = asRepositoryDb(db);
    this.dialect = dialect;
    this.table = schemaOwnersTables(dialect).nextlySchemaOwners;
  }

  /**
   * Rows for the named tables, or every row when none are named.
   *
   * `inArray` with an EMPTY list is avoided: some dialects render it as a
   * predicate that matches nothing and others reject it outright, and "no
   * names given" means "all rows" here rather than "no rows".
   */
  async read(tableNames?: readonly string[]): Promise<OwnerRecord[]> {
    const query = this.db.select().from(this.table);
    const rows =
      tableNames === undefined
        ? await query
        : tableNames.length === 0
          ? []
          : await query.where(inArray(this.table.tableName, [...tableNames]));
    return rows.map(toRecord);
  }

  /**
   * Insert or update each row.
   *
   * Done as a read-then-write per row rather than a dialect-specific upsert:
   * the three disagree about `ON CONFLICT` / `ON DUPLICATE KEY`, and this runs
   * inside the caller's transaction where a race cannot interleave. Keyed by
   * (table, element kind, element name) — a table-level row and an element
   * row on the same table are different claims.
   */
  async upsert(rows: readonly OwnerRecord[]): Promise<void> {
    if (rows.length === 0) return;
    const existing = new Set(
      (await this.read([...new Set(rows.map(row => row.tableName))])).map(row =>
        ownerRecordKey(row)
      )
    );
    const now = new Date();

    for (const row of rows) {
      const values = {
        ownerKind: row.ownerKind,
        ownerId: row.ownerId,
        migratedBy: row.migratedBy,
        ownerVersion: row.ownerVersion,
        schemaVersion: row.schemaVersion,
        state: row.state,
        updatedAt: now,
      };
      if (existing.has(ownerRecordKey(row))) {
        await this.db
          .update(this.table)
          .set(values)
          .where(
            and(
              eq(this.table.tableName, row.tableName),
              eq(this.table.elementKind, row.elementKind ?? "table"),
              eq(this.table.elementName, row.elementName ?? "")
            )
          );
        continue;
      }
      await this.insertRow(row, now);
    }
  }

  /**
   * Insert each row no row names yet, and leave every row already there as it is: one naming the
   * same owner needs nothing, and one naming another owner is never replaced. Returns each row left
   * for that second reason, with the owner the record names, for the caller to tell. Read just
   * before the writes, so a row another run wrote since the caller's own read is kept. A run that
   * can no longer show it holds the schema lock is refused before the first write.
   */
  async recordAbsent(
    rows: readonly OwnerRecord[]
  ): Promise<Array<{ row: OwnerRecord; recordedOwner: string }>> {
    if (rows.length === 0) return [];
    // Keyed by the element's name as the database compares it (`elementNameKey`), so a row for
    // `idx_stamp` is found for `idx_STAMP` where the two name one index (SQLite, MySQL).
    const keyOf = (row: OwnerRecord) =>
      ownerRecordKey({
        ...row,
        elementName: elementNameKey(this.dialect, row.elementName ?? ""),
      });
    const existing = new Map(
      (await this.read([...new Set(rows.map(row => row.tableName))])).map(
        row => [keyOf(row), row]
      )
    );
    // A run that lost the schema lock since its read writes none of them (`assertSchemaLockHeld`):
    // another run may have changed the elements they name.
    await assertSchemaLockHeld();
    const now = new Date();
    const kept: Array<{ row: OwnerRecord; recordedOwner: string }> = [];
    for (const row of rows) {
      const found = existing.get(keyOf(row));
      if (found === undefined) {
        await this.insertRow(row, now);
      } else if (
        found.ownerKind !== row.ownerKind ||
        found.ownerId !== row.ownerId
      ) {
        kept.push({ row, recordedOwner: found.ownerId });
      }
    }
    return kept;
  }

  /** Insert one row as new, stamped `now`. */
  private async insertRow(row: OwnerRecord, now: Date): Promise<void> {
    await this.db.insert(this.table).values({
      tableName: row.tableName,
      elementKind: row.elementKind ?? "table",
      elementName: row.elementName ?? "",
      ownerKind: row.ownerKind,
      ownerId: row.ownerId,
      migratedBy: row.migratedBy,
      ownerVersion: row.ownerVersion,
      schemaVersion: row.schemaVersion,
      state: row.state,
      updatedAt: now,
      createdAt: now,
    });
  }

  /**
   * Remove one element row — never a table-level one, which is keyed with an
   * empty element name and removed only with its owner.
   */
  async deleteElement(
    tableName: string,
    elementKind: "column" | "index" | "fk" | "check",
    elementName: string
  ): Promise<void> {
    await this.db
      .delete(this.table)
      .where(
        and(
          eq(this.table.tableName, tableName),
          eq(this.table.elementKind, elementKind),
          eq(this.table.elementName, elementName)
        )
      );
  }

  /** Remove every row an owner holds. Used by uninstall. */
  async deleteByOwner(ownerId: string): Promise<void> {
    await this.db.delete(this.table).where(eq(this.table.ownerId, ownerId));
  }

  /**
   * Delete a plugin's owner rows and nothing else's. Scoped by kind as well
   * as id, because a plugin may share its name with another owner (one
   * called `app`, or a collection's slug), whose rows must stay.
   */
  async deletePluginOwner(pluginName: string): Promise<void> {
    await this.deletePluginRows(pluginName);
  }

  /**
   * Delete the plugin's rows that its own modules account for: its tables, and the elements its
   * modules carry (`carriedByPlugin`). What it added to a collection's, Single's, field group's or
   * core table rides the app's migrations, which no module of the plugin undoes, so those elements
   * stay, and so do the rows that say whose they are.
   */
  async deletePluginOwnStream(pluginName: string): Promise<void> {
    await this.deletePluginRows(
      pluginName,
      or(
        eq(this.table.elementKind, "table"),
        eq(this.table.migratedBy, `plugin:${pluginName}`)
      )
    );
  }

  /** Delete the plugin's rows, those `only` matches where given. */
  private async deletePluginRows(
    pluginName: string,
    only?: ReturnType<typeof or>
  ): Promise<void> {
    await this.db
      .delete(this.table)
      .where(
        and(
          eq(this.table.ownerKind, "plugin"),
          eq(this.table.ownerId, pluginName),
          only
        )
      );
  }
}

/**
 * The repository IS the store the policy layer expects.
 *
 * Asserted at compile time rather than left to coincidence: the two are
 * written apart so the policy can be tested without a database, and nothing
 * else would notice if they drifted.
 */
const _satisfiesStore: OwnerRegistryStore =
  null as unknown as SchemaOwnersRepository;
void _satisfiesStore;
