/**
 * What the removal of collections the code no longer declares leaves, since something registered
 * still uses it: the one answer of `nextly prune` and of `nextly db:sync --remove-orphaned`.
 *
 * Both find a collection's translations table by name, and a collection can keep its own entries
 * under such a name. That table stays. So does an orphan whose own table is another's too, as its
 * translations table for one: a database from before such a pair was refused can hold it. Where a
 * table that stays has a foreign key into an orphan's table, the orphan stays too, registry row and
 * all: its table can't go without cutting the key, and a table no row names would be nobody's.
 * Nothing is refused for any of this: the rest goes, and what was left is named.
 *
 * @module domains/schema/ownership/orphans-kept
 */
import type { Logger } from "../../../shared/types";
import { fieldsPointingAt } from "../../collections/services/collection-dependents";
import { tableIdentifierCase, tableKeyAmong } from "../migrate/entity-coverage";
import { readReferencingTables } from "../pipeline/live-table-facts";

import {
  judgeSharedCompanions,
  ownTablesOthersUse,
  type SharedCompanionsAdapter,
} from "./shared-companions";

/** A table that is left, and what it is left for, as the command says it. */
export interface KeptTable {
  table: string;
  because: string;
}

/** An orphaned collection, as far as this reads one. */
interface Orphan {
  slug: string;
  tableName: string;
  fields?: unknown;
}

/** What is left: tables by name, and the orphans that stay whole, by slug. */
export interface OrphansKept {
  tables: KeptTable[];
  orphans: ReadonlySet<string>;
}

/**
 * What of `orphans` and of `strays`, the translations tables whose main table is gone, a removal
 * leaves. Link tables are not asked about: neither command drops one.
 */
export async function tablesOrphansKeep({
  adapter,
  logger,
  orphans,
  strays,
}: {
  adapter: SharedCompanionsAdapter & {
    tableExists(table: string): Promise<boolean>;
  };
  logger: Pick<Logger, "warn">;
  orphans: readonly Orphan[];
  strays: readonly string[];
}): Promise<OrphansKept> {
  if (orphans.length + strays.length === 0) {
    return { tables: [], orphans: new Set() };
  }
  const going = (entitySlug: string, table: string) => ({
    entityType: "collection" as const,
    entitySlug,
    table,
    fields: [],
  });
  const { stays } = await judgeSharedCompanions({
    adapter,
    logger,
    going: [
      ...orphans.map(({ slug, tableName }) => going(slug, tableName)),
      // No entity is registered for one of these, so it goes under no address.
      ...strays.map(table => going("", table.replace(/_locales$/, ""))),
    ],
  });
  const tables: KeptTable[] = [];
  const held = new Set<string>();
  for (const [table, { entitySlug }] of stays) {
    if (await adapter.tableExists(table)) {
      tables.push({ table, because: `used by ${entitySlug}` });
    }
  }
  // An orphan's own table can be another's too, and then the orphan stays with it.
  const own = await ownTablesOthersUse({ adapter, logger, going: orphans });
  for (const { slug, tableName } of orphans) {
    const found = own.get(tableName);
    if (found === undefined) continue;
    held.add(slug);
    if (!stays.has(tableName)) {
      tables.push({
        table: tableName,
        because: `used by ${found.use.entitySlug}`,
      });
    }
  }
  if (tables.length === 0) return { tables, orphans: held };

  const db: unknown = adapter.getDrizzle();
  const identifierCase = await tableIdentifierCase(db, adapter.dialect);
  const pointing = new Map<string, readonly string[]>();
  for (const { slug, tableName } of orphans) {
    pointing.set(
      slug,
      await readReferencingTables(db, adapter.dialect, tableName)
    );
  }
  const key = tableKeyAmong(
    [
      ...tables.map(({ table }) => table),
      ...orphans.map(({ tableName }) => tableName),
      ...[...pointing.values()].flat(),
    ],
    identifierCase
  );
  /** The table left so far that `orphan` can't go without, or undefined. */
  const holderOf = (orphan: Orphan): string | undefined =>
    tables.find(({ table }) =>
      (pointing.get(orphan.slug) ?? []).some(from => key(from) === key(table))
    )?.table ??
    // A field of an orphan that stays, keyed in the database or not, still points at it.
    orphans.find(
      other =>
        held.has(other.slug) &&
        other.slug !== orphan.slug &&
        fieldsPointingAt(other.fields, orphan.slug).length > 0
    )?.tableName;
  // Each that stays can hold another in turn.
  for (let found = true; found; ) {
    found = false;
    for (const orphan of orphans) {
      const holder = held.has(orphan.slug) ? undefined : holderOf(orphan);
      if (holder === undefined) continue;
      held.add(orphan.slug);
      tables.push({
        table: orphan.tableName,
        because: `which ${holder} points at`,
      });
      found = true;
    }
  }
  return { tables, orphans: held };
}

/** What a command says of the tables it leaves. */
export const keptTablesLine = (tables: readonly KeptTable[]): string =>
  `Kept ${String(tables.length)} table(s) something else still uses: ${tables
    .map(({ table, because }) => `${table}, ${because}`)
    .join("; ")}`;
