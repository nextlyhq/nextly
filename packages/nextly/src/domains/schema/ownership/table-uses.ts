/**
 * What uses a table besides the entity a change is made to.
 *
 * A collection, a Single or a field group stores in its own table and its translations table, and
 * a collection or a Single in the link table of each of its many-to-many fields. The last two are
 * only names: one can be another entity's own table, or the link table of another's field. So
 * before a change takes a table it asks here who else uses it, and the one answer serves every
 * change that may take one: a delete, a field removed or pointed elsewhere, and a save that would
 * make a table shared.
 *
 * Names meet by the server's own rule for upper and lower case (`tableKeyAmong`).
 *
 * @module domains/schema/ownership/table-uses
 */
import { NextlyError } from "../../../errors/nextly-error";
import type {
  EntityKind,
  FieldOwner,
} from "../../collections/services/collection-dependents";
import { COMPANION_KEY_COLUMNS } from "../../i18n/companion-columns";
import { tableKeyAmong } from "../migrate/entity-coverage";
import {
  junctionLinkColumnsOf,
  junctionTableTo,
  usesJunctionTable,
} from "../services/field-column-descriptor";
import type { IdentifierCase } from "../utils/resolve-catalog-name";

/** An entity using a table: as its own, for its translations, or for a field's links. */
export interface TableUse {
  readonly entityType: EntityKind;
  readonly entitySlug: string;
  /** The many-to-many field whose links the table holds; absent where it is not a link table. */
  readonly field?: string;
}

/** A many-to-many field's links, as the table that holds them is made. */
export interface LinkTable {
  readonly use: TableUse;
  readonly table: string;
  /** The table of the entity declaring the field, and the column naming its entries. */
  readonly source: { readonly table: string; readonly column: string };
  /** The table of the collection it points at, and the column naming its entries. */
  readonly target: { readonly table: string; readonly column: string };
}

type JunctionField = Parameters<typeof junctionTableTo>[2];

/** The table an entity stores in. One that is not known answers nothing about what it uses. */
function tableOf(owner: FieldOwner): string {
  if (owner.table !== undefined) return owner.table;
  throw NextlyError.internal({
    logContext: {
      reason: "entity-table-unknown",
      entityType: owner.entityType,
      entitySlug: owner.entitySlug,
    },
  });
}

/**
 * The collection a many-to-many field links to, as reads and writes of its links take it:
 * `options.target`, and `relationTo` only where that is absent.
 */
function linkTargetOf(field: JunctionField): string {
  const { target } = (field.options ?? {}) as { target?: unknown };
  if (typeof target === "string" && target !== "") return target;
  const { relationTo } = field as { relationTo?: unknown };
  const named: unknown = Array.isArray(relationTo) ? relationTo[0] : relationTo;
  return typeof named === "string" ? named : "";
}

/**
 * The link table of each of `owner`'s many-to-many fields. None for a field group, whose rows hold
 * such a list themselves. `tables` is each collection's table by its slug, since a renamed
 * collection keeps the one it had.
 */
export function linkTablesOf(
  owner: FieldOwner,
  tables: ReadonlyMap<string, string>
): LinkTable[] {
  if (owner.entityType === "fieldGroup") return [];
  const source = tableOf(owner);
  return (owner.fields as readonly JunctionField[])
    .filter(usesJunctionTable)
    .map(field => {
      const target = linkTargetOf(field);
      const columns = junctionLinkColumnsOf(source, target);
      return {
        use: {
          entityType: owner.entityType,
          entitySlug: owner.entitySlug,
          field: field.name ?? "",
        },
        table: junctionTableTo(source, target, field),
        source: { table: source, column: columns.sourceColumn },
        target: {
          table: tables.get(target) ?? `dc_${target}`,
          column: columns.targetColumn,
        },
      };
    });
}

/** Each collection's table, by its slug. */
export function collectionTables(
  owners: readonly FieldOwner[]
): Map<string, string> {
  return new Map(
    owners
      .filter(owner => owner.entityType === "collection")
      .map(owner => [owner.entitySlug, tableOf(owner)])
  );
}

/**
 * Whether two fields are the two sides of one relation, and so share one link table by right: the
 * same name in two collections that point at each other, each side's entries named by the column
 * the other names them by. Any other two fields on one table read each other's links as their own.
 */
export function areMirrored(
  a: LinkTable,
  b: LinkTable,
  identifierCase: IdentifierCase = "preserve"
): boolean {
  const key = tableKeyAmong(
    [a, b].flatMap(each => [each.table, each.source.table, each.target.table]),
    identifierCase
  );
  const same = (
    one: { table: string; column: string },
    other: { table: string; column: string }
  ) => key(one.table) === key(other.table) && one.column === other.column;
  return (
    key(a.table) === key(b.table) &&
    a.use.field === b.use.field &&
    key(a.source.table) !== key(b.source.table) &&
    same(a.source, b.target) &&
    same(a.target, b.source)
  );
}

/** A use of a table, with how its links are kept where it is a field's. */
export interface FoundUse {
  readonly table: string;
  readonly use: TableUse;
  readonly link?: LinkTable;
  /** Whether it is the entity's translations table, which its name alone makes it. */
  readonly translations?: true;
}

/** Every use `owners` make of a table, an entity's own table first and its links last. */
function usesOf(
  owners: readonly FieldOwner[],
  slugs: ReadonlyMap<string, string>
): FoundUse[] {
  const whole = (owner: FieldOwner): TableUse => ({
    entityType: owner.entityType,
    entitySlug: owner.entitySlug,
  });
  return [
    ...owners.map(owner => ({ table: tableOf(owner), use: whole(owner) })),
    ...owners.map(owner => ({
      table: `${tableOf(owner)}_locales`,
      use: whole(owner),
      translations: true as const,
    })),
    ...owners.flatMap(owner =>
      linkTablesOf(owner, slugs).map(link => ({
        table: link.table,
        use: link.use,
        link,
      }))
    ),
  ];
}

/** Every use `others` make of the table `link` names, by the server's rule for names. */
export function usesOfTable(
  link: LinkTable,
  others: readonly FieldOwner[],
  identifierCase: IdentifierCase
): FoundUse[] {
  // The entity `link` belongs to is among the collections a field of theirs can point at.
  const uses = usesOf(
    others,
    new Map([
      ...collectionTables(others),
      ...(link.use.entityType === "collection"
        ? [[link.use.entitySlug, link.source.table] as const]
        : []),
    ])
  );
  const key = tableKeyAmong(
    [link.table, ...uses.map(({ table }) => table)],
    identifierCase
  );
  return uses.filter(({ table }) => key(table) === key(link.table));
}

/**
 * Which of `tables` any of `others` uses, each with what uses it. An entity's own table is named
 * before a use of it for translations or links, as the one whose loss would be greatest. Told by
 * name alone: whether a link table really holds a field's links is `judgeCompanions`'s to say.
 */
export function usedByOthers(
  tables: readonly string[],
  others: readonly FieldOwner[],
  identifierCase: IdentifierCase = "preserve"
): Map<string, TableUse> {
  const uses = usesOf(others, collectionTables(others));
  const key = tableKeyAmong(
    [...tables, ...uses.map(({ table }) => table)],
    identifierCase
  );
  const byKey = new Map<string, TableUse>();
  for (const { table, use } of uses) {
    if (!byKey.has(key(table))) byKey.set(key(table), use);
  }
  return new Map(
    tables.flatMap(table => {
      const use = byKey.get(key(table));
      return use === undefined ? [] : [[table, use] as const];
    })
  );
}

/** What becomes of the translations and link tables of entities that go, where others name them. */
export interface SharedCompanions {
  /** Those that stay, each with what uses it. */
  readonly stays: ReadonlyMap<string, TableUse>;
  /** Those that go with their entity, each with a field that stays and names it in vain. */
  readonly goes: ReadonlyMap<string, TableUse>;
  /** Those of `stays` kept only because nothing tells whose links they hold. */
  readonly unclear: ReadonlySet<string>;
}

/**
 * Judges each translations and link table of `going` that something in `others` names too.
 *
 * As an entity's own table, or for its translations, a table is used whatever it holds. A link
 * table is used by a field whose two columns it has, whoever made it: one that only names a table
 * made for other columns can store nothing there. So a table with the columns of what goes, its
 * translations' or its links', and not of any field that stays, goes too; and one whose columns
 * are not known, or are neither's, stays.
 *
 * @param columnsOf each table's columns in the database, asked only for the link tables to judge; a
 *   table it cannot answer for is left out
 */
export async function judgeCompanions(args: {
  going: readonly FieldOwner[];
  others: readonly FieldOwner[];
  identifierCase: IdentifierCase;
  columnsOf: (
    tables: readonly string[]
  ) => Promise<ReadonlyMap<string, readonly string[]>>;
}): Promise<SharedCompanions> {
  const slugs = collectionTables([...args.going, ...args.others]);
  const own = usesOf(args.going, slugs);
  const theirs = usesOf(args.others, slugs);
  const key = tableKeyAmong(
    [...own, ...theirs].map(({ table }) => table),
    args.identifierCase
  );
  // An entity's own table always goes with it.
  const mains = new Set(args.going.map(owner => key(tableOf(owner))));
  const shared = new Map<string, { table: string; named: FoundUse[] }>();
  for (const { table } of own) {
    const named = theirs.filter(use => key(use.table) === key(table));
    if (!mains.has(key(table)) && named.length > 0) {
      shared.set(key(table), { table, named });
    }
  }
  const linkTables = [...shared.values()].filter(({ named }) =>
    named.every(({ link }) => link !== undefined)
  );
  const live =
    linkTables.length === 0
      ? new Map<string, readonly string[]>()
      : await args.columnsOf(linkTables.map(({ table }) => table));

  // The database may answer a name in another case than the one it was asked by.
  const liveKey = tableKeyAmong(
    [...linkTables.map(({ table }) => table), ...live.keys()],
    args.identifierCase
  );
  const columnsByKey = new Map(
    [...live].map(([table, columns]) => [liveKey(table), columns])
  );

  const stays = new Map<string, TableUse>();
  const goes = new Map<string, TableUse>();
  const unclear = new Set<string>();
  for (const { table, named } of shared.values()) {
    const whole = named.find(({ link }) => link === undefined);
    // A link table's columns differ by the slugs in them, never by case alone.
    const has = new Set(
      (columnsByKey.get(liveKey(table)) ?? []).map(name => name.toLowerCase())
    );
    const fits = ({ link, translations }: FoundUse) =>
      link === undefined
        ? translations === true &&
          COMPANION_KEY_COLUMNS.every(column => has.has(column))
        : [link.source, link.target].every(({ column }) =>
            has.has(column.toLowerCase())
          );
    const using = whole ?? named.find(fits);
    if (using !== undefined) {
      stays.set(table, using.use);
    } else if (own.some(use => key(use.table) === key(table) && fits(use))) {
      goes.set(table, named[0].use);
    } else {
      stays.set(table, named[0].use);
      unclear.add(table);
    }
  }
  return { stays, goes, unclear };
}
