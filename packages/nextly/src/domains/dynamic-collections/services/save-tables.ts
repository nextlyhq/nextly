/**
 * The tables a save's statements are written against: each collection's table by its slug
 * (`collectionTablesBySlug`), and with it which of the saved entity's link tables another entity
 * keeps links in too. Read once by every road that writes a save's statements, so the schema
 * service answers them all alike, and the way back with the way there.
 *
 * Reading it also refuses a save that would make a link table shared. Two fields on one table read
 * each other's links as their own, unless they are the two sides of one relation (`areMirrored`).
 * A field that already shared one, left as it is, goes on.
 *
 * @module domains/dynamic-collections/services/save-tables
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { NextlyError } from "../../../errors/nextly-error";
import type { FieldOwner } from "../../collections/services/collection-dependents";
import type { LinkTable, TableUse } from "../../schema/ownership/table-uses";
import {
  fieldsStoredOnRow,
  usesJunctionTable,
} from "../../schema/services/field-column-descriptor";
import type { IdentifierCase } from "../../schema/utils/resolve-catalog-name";

import {
  collectionTablesBySlug,
  type CollectionTables,
} from "./collection-tables";

/** An entity's save, as far as its link tables go. */
export interface SavedLinks {
  /** The entity's own table, which tells it from every other. */
  tableName: string;
  /** What it is, for one no registry holds yet. */
  entityType: "collection" | "single";
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
}

/** See the module's own description. Undefined where no field names a target. */
export async function saveTables(
  adapter: DrizzleAdapter,
  save: SavedLinks,
  options: { builder?: boolean } = {}
): Promise<CollectionTables | undefined> {
  const tables = await collectionTablesBySlug(
    adapter,
    fieldsStoredOnRow([...save.before, ...save.after]),
    options
  );
  if (tables === undefined) return undefined;
  const usedElsewhere = await linkTablesUsedElsewhere(adapter, save);
  return usedElsewhere.size === 0
    ? tables
    : Object.assign(tables, { usedElsewhere });
}

/**
 * The link tables of a save, before it and after it, that another entity's field keeps links in.
 *
 * @throws NextlyError (validation, `JUNCTION_TABLE_SHARED`) where the save puts a field on a table
 *   something else names and the two are not mirrored
 */
async function linkTablesUsedElsewhere(
  adapter: DrizzleAdapter,
  { tableName, entityType, before, after }: SavedLinks
): Promise<ReadonlySet<string>> {
  // Most saves have no such field, and read nothing.
  if (![...before, ...after].some(usesJunctionTable)) return new Set();
  // Loaded where a save has one: they reach every registry.
  const [
    { collectionTables, judgeCompanions, linkTablesOf },
    { readFieldOwners },
    { tableIdentifierCase },
    { introspectLiveSnapshot },
  ] = await Promise.all([
    import("../../schema/ownership/table-uses"),
    import("../../collections/services/collection-dependents"),
    import("../../schema/migrate/entity-coverage"),
    import("../../schema/pipeline/diff/introspect-live"),
  ]);
  const owners = await readFieldOwners(adapter);
  const others = owners.filter(owner => owner.table !== tableName);
  const stored = owners.find(owner => owner.table === tableName);
  const saved = (fields: readonly FieldDefinition[]) => ({
    entityType: stored?.entityType ?? entityType,
    entitySlug: stored?.entitySlug ?? tableName.replace(/^(dc|single)_/, ""),
    table: tableName,
    fields,
  });
  const db: unknown = adapter.getDrizzle();
  const { dialect } = adapter.getCapabilities();
  const identifierCase = await tableIdentifierCase(db, dialect);

  const slugs = collectionTables([saved([]), ...others]);
  await refuseNewlyShared({
    before: linkTablesOf(saved(before), slugs),
    after: linkTablesOf(saved(after), slugs),
    others,
    identifierCase,
  });

  const { stays } = await judgeCompanions({
    going: [saved([...before, ...after])],
    others,
    identifierCase,
    columnsOf: async tables =>
      new Map(
        (await introspectLiveSnapshot(db, dialect, [...tables])).tables.map(
          table => [table.name, table.columns.map(column => column.name)]
        )
      ),
  });
  return new Set(stays.keys());
}

/**
 * Refuses a field the save puts on a table something else names. The other side of a mirrored pair
 * is no such use, so a table only the two sides name passes.
 */
async function refuseNewlyShared({
  before,
  after,
  others,
  identifierCase,
}: {
  before: readonly LinkTable[];
  after: readonly LinkTable[];
  others: readonly FieldOwner[];
  identifierCase: IdentifierCase;
}): Promise<void> {
  const { areMirrored, usesOfTable } = await import(
    "../../schema/ownership/table-uses"
  );
  for (const link of after) {
    const held = before.some(
      was =>
        was.table === link.table &&
        was.use.field === link.use.field &&
        was.target.table === link.target.table
    );
    if (held) continue;
    const other = usesOfTable(link, others, identifierCase).find(
      use =>
        use.link === undefined || !areMirrored(link, use.link, identifierCase)
    );
    if (other !== undefined) throw sharedLinkTable(link, other.use);
  }
}

/** The refusal of a field whose links would share a table. */
function sharedLinkTable(link: LinkTable, other: TableUse): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: `fields.${link.use.field ?? ""}`,
        code: "JUNCTION_TABLE_SHARED",
        message:
          `Field "${link.use.field ?? ""}" would store its links in the table "${link.table}", ` +
          `which something else already uses. Give this field another name, or a link table of ` +
          `its own.`,
      },
    ],
    logContext: { junctionTable: link.table, usedBy: other },
  });
}
