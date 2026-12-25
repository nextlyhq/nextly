/**
 * What a production start read once of the registries and the catalogue, kept
 * for the requests after it, so they read none of it again.
 *
 * A production start reads each registry once (`di/start-reads`), and the
 * process then read the same rows again as its first requests looked each
 * collection, Single and field group up, and again for the work the start
 * leaves running (the translation tables' readiness, the translated-unique
 * check). Every translated entity's translation table was asked about by name
 * on the first request that needed it, although the start had already listed
 * the database's tables.
 *
 * So, before the start's reads close, and in production only:
 * - each registry's rows become its cached listing (`seedRegistryListing`),
 *   filed under the stored count the start read before those reads began, so
 *   they are served until the count moves, as a listing read then would be,
 *   and every lookup by slug answers from them (`listedRegistryRow`);
 * - every translated entity's translation table is recorded there or missing
 *   from the start's catalogue (`recordStartReadiness`), remembered until the
 *   process learns of a schema change.
 *
 * The rows are the start's raw `SELECT *` rows, brought into the shape a
 * Drizzle read of the registry answers with by the registry table's own
 * columns (`getColumns`, each column's `mapFromDriverValue`): one shape, the
 * table's, rather than a second mapping written for this.
 *
 * Nothing here reads the database: the rows and the catalogue are the start's.
 *
 * @module init/keep-start-reads
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Table } from "drizzle-orm";

import type { SchemaRegistry } from "../database/schema-registry";
import { container } from "../di/container";
import { getService } from "../di/service-access";
import { startRegistryNow } from "../di/start-reads";
import { seedRegistryListing } from "../domains/dynamic-collections/services/collection-row-cache";
import { resolveFieldGroupRegistryName } from "../domains/field-groups/storage/resolve-storage-names";
import { recordStartReadiness } from "../domains/i18n/runtime/companion-readiness";
import { storedLocalizableEntities } from "../domains/i18n/runtime/translated-unique-boot-check";
import { tableExistsAtStart } from "../domains/schema/pipeline/diff/start-catalog-scope";

/**
 * A raw row of `table` as a Drizzle read of it answers: each column under its
 * property name, decoded by the column itself. A value already decoded by the
 * driver (a `Date`) is left as it is, as the adapter's own decoding of raw
 * rows leaves it; a stored absence stays one.
 */
async function asDrizzleRow(
  table: unknown,
  raw: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { getColumns } = await import("drizzle-orm");
  const row: Record<string, unknown> = {};
  for (const [property, column] of Object.entries(getColumns(table as Table))) {
    const value = raw[column.name];
    row[property] =
      value === null || value === undefined || value instanceof Date
        ? (value ?? null)
        : column.mapFromDriverValue(value);
  }
  return row;
}

/** Oldest first, then by slug: the registry listing's order (`REGISTRY_ORDER`). */
function inRegistryOrder(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): number {
  const at = (row: Record<string, unknown>): number => {
    const value = row.createdAt;
    return value instanceof Date ? value.getTime() : Number(value ?? 0);
  };
  const byTime = at(a) - at(b);
  if (byTime !== 0) return byTime;
  const slugOf = (row: Record<string, unknown>): string =>
    typeof row.slug === "string" ? row.slug : "";
  const [x, y] = [slugOf(a), slugOf(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Keep the start's registry rows and catalogue answers, as the module comment
 * says: for a production start, while its shared reads are still open, with
 * `seq` the stored count it read before they began. Does nothing where no
 * start's reads are open, or where the count could not be read (a listing
 * with no count would be served for a moment only). Never throws: what it
 * cannot keep, it leaves to be read as it was before anything was kept.
 */
export async function keepStartReads(
  adapter: DrizzleAdapter,
  seq: number | undefined
): Promise<void> {
  const reads = startRegistryNow();
  if (reads === undefined || seq === undefined) return;
  const schemas = container.has("schemaRegistry")
    ? container.get<SchemaRegistry>("schemaRegistry")
    : undefined;
  if (schemas === undefined) return;
  // The field-group registry's name is the database's to decide, so it is
  // asked inside the guard below, as each registry's read is.
  const tables: Array<string | (() => Promise<string>)> = [
    "dynamic_collections",
    "dynamic_singles",
    () => resolveFieldGroupRegistryName(adapter),
  ];
  for (const named of tables) {
    try {
      const name = typeof named === "string" ? named : await named();
      const read = await reads.read(name);
      const table = schemas.getTable(name);
      if (!read.exists || table === undefined || table === null) continue;
      const rows = await Promise.all(
        (await read.rows()).map(raw => asDrizzleRow(table, raw))
      );
      seedRegistryListing(adapter, name, rows.sort(inRegistryOrder), seq);
    } catch {
      // A registry the start could not read keeps no listing, and the start
      // goes on: its lookups read it as they do with nothing kept, as the
      // start's own loader goes on past a registry it cannot read and names
      // it (`unreadRegistries`). Keeping reads is never a start's
      // precondition.
    }
  }
  try {
    // From the listings just kept, so nothing is read; then each entity's
    // translation table as the start's catalogue lists it.
    const entities = await storedLocalizableEntities({
      collections: getService("collectionRegistryService"),
      singles: getService("singleRegistryService"),
      fieldGroups: getService("fieldGroupRegistryService"),
    });
    for (const entity of entities) {
      recordStartReadiness(
        adapter,
        entity.companionTable,
        await tableExistsAtStart(adapter, entity.companionTable)
      );
    }
  } catch {
    // With a registry unread, nothing of the translation tables is recorded:
    // each resolves on use, and the readiness warm-up after the start
    // resolves them and logs a failure of its own.
  }
}
