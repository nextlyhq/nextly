/**
 * Who owns what, and the refusals that need no walk of a statement: the ownership view,
 * claims, core tables and the elements a list leaves out.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { NextlyError } from "../../../../errors/nextly-error";
import { CORE_TABLE_NAMES } from "../../../../schemas/core-table-names";
import type { ContributedElements } from "../../pipeline/diff/types";
import type { OwnerRecord } from "../owner-registry";

import type {
  DescendantAct,
  TakenElement,
  TakenElementKind,
} from "./drop-reader-types";
import type { LiveElements } from "./live-catalog";
import type { RebuiltTable } from "./rebuild";
import { UNMODELLED_ACT, storedNameKey } from "./words";

/** Which migration stream is running: `core`, `app`, or `plugin:<name>`. */
export type MigrationStream = string;

/** The stream the application's own migration files run in. */
const APP_STREAM = "app";

/**
 * The tables the core stream carries, which no owner row records: core
 * reconciles them itself. Judged as if a row named the core stream.
 */
const CORE_TABLES = new Set(CORE_TABLE_NAMES);

/** The owner a core table would have, had core recorded one. */
function coreOwner(tableName: string): OwnerRecord {
  return {
    tableName,
    ownerKind: "core",
    ownerId: "nextly",
    migratedBy: "core",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
}

/**
 * Who holds a table or a column, from the stream's point of view: another
 * stream (`foreign`, with the record that says so), this stream (`own`), or
 * no record at all (`unclaimed`).
 */
type Claim =
  | { kind: "foreign"; owner: OwnerRecord }
  | { kind: "own" }
  | { kind: "unclaimed" };

/** The claim a set of records makes, any foreign one deciding it. */
function claimOf(
  records: readonly OwnerRecord[] | undefined,
  stream: MigrationStream
): Claim | undefined {
  if (records === undefined || records.length === 0) return undefined;
  const foreign = records.find(record => record.migratedBy !== stream);
  return foreign ? { kind: "foreign", owner: foreign } : { kind: "own" };
}

/** Records grouped by a key, folded by `fold`. */
function groupFolded(
  records: Iterable<readonly [string, OwnerRecord]>,
  fold: (key: string) => string
): Map<string, OwnerRecord[]> {
  const grouped = new Map<string, OwnerRecord[]>();
  for (const [key, record] of records) {
    const folded = fold(key);
    grouped.set(folded, [...(grouped.get(folded) ?? []), record]);
  }
  return grouped;
}

/** The key a column's element row is grouped under. */
function columnKey(table: string, column: string): string {
  return `${table}\u0000${column}`;
}

/** What judging the element rows on a table needs. */
export interface ElementJudging {
  stream: MigrationStream;
  source: string;
  elementOwners: readonly OwnerRecord[];
  liveIndexTables?: ReadonlyMap<string, string>;
  dialect: SupportedDialect;
}

/**
 * Refuses a change to each of `tables` when another owner has a column,
 * index, foreign key or check recorded on it that the change may reach.
 */
export function refuseElementsOn(
  tables: ReadonlySet<string>,
  holders: OwnershipView,
  args: ElementJudging
): void {
  // The rows' names are compared as the reader's are, cut to what the
  // dialect stores (`storedNameKey`): the reading and `OwnershipView` both
  // key every name that way, so a long name compared lower-cased alone
  // would match no row and the element would go unjudged.
  const fold = (name: string) => storedNameKey(name, args.dialect);
  for (const table of tables) {
    for (const row of args.elementOwners) {
      if (fold(row.tableName) !== table) continue;
      if (row.elementName == null) continue;
      const name = fold(row.elementName);
      if (row.elementKind === "column") {
        refuseUnreadOn(holders.column(table, name), {
          ...args,
          table,
          column: name,
        });
      } else if (ELEMENT_ROW_KINDS.has(row.elementKind ?? "")) {
        const kind = row.elementKind as TakenElementKind;
        refuseUnreadOn(
          holders.element({ table, name, kind }, table, args.liveIndexTables),
          { ...args, table, element: name }
        );
      }
    }
  }
}

/**
 * Throws the refusal of a change the guard cannot follow to each element it
 * reaches, on a table holding a column or element the stream does not hold
 * (`refuseElementsOn`).
 */
function refuseUnreadOn(
  claim: Claim,
  args: {
    stream: MigrationStream;
    source: string;
    table: string;
    column?: string;
    element?: string;
  }
): void {
  if (claim.kind === "own") return;
  throw new NextlyError({
    code: "DROP_OF_FOREIGN_TABLE",
    publicMessage: `A migration alters ${args.table} in a way the schema guard cannot follow to each column, index and constraint it changes, and ${takenThing(args)} on that table belongs to a different owner. It has been refused, and nothing was applied. Rewrite it as plain ALTER TABLE clauses on the table it names, with ONLY where other tables inherit from it.`,
    logContext: {
      ...knownNames({
        table: args.table,
        column: args.column,
        element: args.element,
      }),
      changedBy: args.stream,
      belongsTo: claim.kind === "foreign" ? claim.owner.migratedBy : null,
      source: args.source,
    },
  });
}

/** What a refusal says a statement does to a descendant, by its act. */
export const DESCENDANT_ACTS: Record<DescendantAct, string> = {
  alter: "alter, through a table it inherits from,",
  truncate: "empty, through a table it inherits from,",
  drop: "drop, through a table it inherits from,",
};

/**
 * The names an `ALTER INDEX ... RENAME` renames that may be a table's,
 * judged as a table rename. A name the live database has an index under is
 * that index, judged as one. Otherwise the name is a table's — an owner row
 * or a core table claims it, or the live database has a table of that name
 * — or names nothing that existed before the list ran, and so nothing to
 * take. Where the live tables were not read, every such name is judged.
 */
export function relationRenamesOfTables(
  names: readonly string[],
  holders: OwnershipView,
  args: {
    liveIndexTables?: ReadonlyMap<string, string>;
    liveTables?: ReadonlySet<string>;
  }
): string[] {
  return names.filter(
    name =>
      args.liveIndexTables?.has(name) !== true &&
      (holders.table(name).kind !== "unclaimed" ||
        args.liveTables === undefined ||
        args.liveTables.has(name))
  );
}

/**
 * The indexes, foreign keys and checks on each table a rebuild keeps that
 * the block does not put back: the table's live ones, and those an element
 * row records on it. Dropping the old table took them all, so each is judged
 * as a drop of it by name would be — SQLite has no other way to remove a
 * check or a foreign key, and a twin that leaves out another owner's is that
 * owner's element gone. A table's live elements are read for every block
 * that keeps it (`readStatements`); the rows count as well, so an element
 * the reading missed is still judged when a row names it.
 */
export function elementsLeftOut(
  rebuilt: readonly RebuiltTable[],
  liveElements: LiveElements | undefined,
  elementOwners: readonly OwnerRecord[]
): TakenElement[] {
  return rebuilt.flatMap(({ table, recreated }) => {
    const live = liveElements?.get(table);
    const had = ELEMENT_ROW_KIND_LIST.flatMap(kind => [
      ...[...(live?.[kind] ?? [])].map(name => ({ name, kind })),
      ...elementOwners
        .filter(
          record =>
            record.elementKind === kind &&
            record.tableName.toLowerCase() === table
        )
        .map(record => ({
          name: (record.elementName ?? "").toLowerCase(),
          kind,
        })),
    ]);
    const leftOut = new Map(
      had
        .filter(({ name, kind }) => !recreated[kind].has(name))
        .map(({ name, kind }) => [`${kind}\u0000${name}`, { name, kind }])
    );
    return [...leftOut.values()].map(({ name, kind }) => ({
      table,
      name,
      kind,
    }));
  });
}

/** Who holds each table and column, for one stream. */
export class OwnershipView {
  private readonly tables: Map<string, OwnerRecord[]>;
  private readonly columns: Map<string, OwnerRecord[]>;
  /** Index, foreign-key and check rows, by lower-cased element name. */
  private readonly elements: Map<string, OwnerRecord[]>;
  private readonly contributed: Set<string>;
  /**
   * The indexes, foreign keys and checks this stream's own migrations
   * contributed, as `columnKey(table, name)`, lower-cased.
   */
  private readonly contributedElements: Set<string>;
  private readonly stream: MigrationStream;
  /** The key a recorded name is compared under (`storedNameKey`). */
  private readonly fold: (name: string) => string;

  constructor(args: {
    stream: MigrationStream;
    owners: ReadonlyMap<string, OwnerRecord>;
    elementOwners: readonly OwnerRecord[];
    ownedElements?: Readonly<Record<string, ContributedElements>>;
    dialect: SupportedDialect;
  }) {
    this.stream = args.stream;
    // Looked up case-insensitively. PostgreSQL folds an unquoted
    // `DROP TABLE APP_NOTES` to `app_notes`, and an exact lookup of the name
    // as written found no owner and approved it. Folding every name can only
    // match MORE owner rows than the database's own rules would. On
    // PostgreSQL a recorded name is also cut to the length the database
    // stores, as the names a statement writes are (`nameAt`).
    const fold = (name: string) => storedNameKey(name, args.dialect);
    this.fold = fold;
    const partKey = (table: string, name: string) =>
      columnKey(fold(table), fold(name));
    this.tables = groupFolded(args.owners, fold);
    this.columns = groupFolded(
      args.elementOwners
        .filter(record => record.elementKind === "column")
        .map(record => [
          partKey(record.tableName, record.elementName ?? ""),
          record,
        ]),
      key => key
    );
    this.contributed = new Set(
      Object.entries(args.ownedElements ?? {}).flatMap(([table, elements]) =>
        elements.columns.map(column => partKey(table, column))
      )
    );
    this.elements = groupFolded(
      args.elementOwners
        .filter(record => ELEMENT_ROW_KINDS.has(record.elementKind ?? "table"))
        .map(record => [record.elementName ?? "", record]),
      fold
    );
    this.contributedElements = new Set(
      Object.entries(args.ownedElements ?? {}).flatMap(([table, elements]) =>
        [...elements.indexes, ...elements.foreignKeys, ...elements.checks].map(
          name => partKey(table, name)
        )
      )
    );
  }

  /** Who holds a table. */
  table(name: string): Claim {
    const recorded = claimOf(this.tables.get(name), this.stream);
    if (recorded) return recorded;
    if (CORE_TABLES.has(name)) {
      return this.stream === "core"
        ? { kind: "own" }
        : { kind: "foreign", owner: coreOwner(name) };
    }
    return this.stream === APP_STREAM ? { kind: "own" } : { kind: "unclaimed" };
  }

  /** Who holds a column. */
  column(table: string, column: string): Claim {
    const key = columnKey(table, column);
    const recorded = claimOf(this.columns.get(key), this.stream);
    if (recorded) return recorded;
    if (this.contributed.has(key)) return { kind: "own" };
    return this.partOf(table);
  }

  /**
   * Who holds a part of `table` — a column, index or constraint — that no row
   * records and this stream did not contribute: whoever holds the table, save
   * that what is contributed to a core table rides the app's migrations, so
   * the app may drop such a part; nothing tells it apart from core's own.
   */
  private partOf(table: string): Claim {
    const held = this.table(table);
    if (held.kind === "foreign" && CORE_TABLES.has(table)) {
      return this.stream === APP_STREAM ? { kind: "own" } : held;
    }
    return held;
  }

  /**
   * Who holds an index or constraint on `table` — the table the statement
   * names, or the one the live database has the index on; undefined when
   * neither says.
   *
   * Judged as a column is: an owner row naming the element decides, then
   * what this stream's own migrations contributed, then the table's holder,
   * whose own indexes and constraints carry no element row. A row is matched
   * by name and by every kind the statement's word can mean — `DROP
   * CONSTRAINT` names a foreign key, a check or a unique index alike — so
   * folding can only match MORE rows than the database's own rules would.
   */
  element(
    taken: TakenElement,
    table: string | undefined,
    liveIndexTables: ReadonlyMap<string, string> | undefined
  ): Claim {
    const recorded = this.recordedElement(taken, table);
    if (recorded) return recorded;
    if (table === undefined) return this.unlocated(liveIndexTables);
    if (this.contributedElements.has(columnKey(table, taken.name))) {
      return { kind: "own" };
    }
    return this.partOf(table);
  }

  /** The claim the element rows naming `taken` make, if any do. */
  private recordedElement(
    taken: TakenElement,
    table: string | undefined
  ): Claim | undefined {
    const kinds = ELEMENT_KINDS_BY_WORD[taken.kind];
    const rows = (this.elements.get(taken.name) ?? []).filter(
      record =>
        kinds.has(record.elementKind ?? "table") &&
        (table === undefined || this.fold(record.tableName) === table)
    );
    return claimOf(rows, this.stream);
  }

  /**
   * Who holds an index no row records, named without its table and not
   * found on any: when the database was read, it does not have the index,
   * and the drop takes nothing; when it was not, the index may be on any
   * table, judged as one on a table no record claims.
   */
  private unlocated(
    liveIndexTables: ReadonlyMap<string, string> | undefined
  ): Claim {
    if (liveIndexTables !== undefined) return { kind: "own" };
    return this.stream === APP_STREAM ? { kind: "own" } : { kind: "unclaimed" };
  }
}

/** The element row kinds an index or constraint is recorded under. */
const ELEMENT_ROW_KIND_LIST = ["index", "fk", "check"] as const;

const ELEMENT_ROW_KINDS: ReadonlySet<string> = new Set(ELEMENT_ROW_KIND_LIST);

/** The element row kinds each word that takes an element can mean. */
const ELEMENT_KINDS_BY_WORD: Record<TakenElementKind, ReadonlySet<string>> = {
  index: new Set(["index"]),
  fk: new Set(["fk"]),
  check: new Set(["check"]),
  constraint: ELEMENT_ROW_KINDS,
};

/** What a refusal says was taken: an element, a column or a table. */
function takenThing(args: { column?: string; element?: string }): string {
  if (args.element !== undefined) return "an index or constraint";
  return args.column === undefined ? "a table" : "a column";
}

/**
 * The names a refusal is about, each only when it is known: an index named
 * without its table and found on none has no table to log.
 */
function knownNames(
  names: Record<string, string | undefined>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(names).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );
}

/**
 * Whether a change of one element kind may be credited to an addition of
 * another. `ALTER CONSTRAINT` and `VALIDATE CONSTRAINT` reach a check, a
 * foreign key or a constraint, never an index.
 */
export function kindsCompatible(
  change: TakenElementKind,
  added: TakenElementKind
): boolean {
  if (change === "constraint") return added !== "index";
  return change === added;
}

/**
 * Refuses an ALTER TABLE that names an index: PostgreSQL accepts index
 * changes through ALTER TABLE, and this guard does not route them to the
 * index's owner, so they are refused by design.
 */
export function refuseIndexNamed(
  table: string,
  args: {
    stream: MigrationStream;
    source: string;
    liveIndexTables?: ReadonlyMap<string, string>;
  }
): void {
  if (args.liveIndexTables?.has(table.toLowerCase()) !== true) return;
  throw new NextlyError({
    code: "DROP_OF_FOREIGN_TABLE",
    publicMessage: `A migration runs ALTER TABLE on ${table}, which is an index. The schema guard does not accept this form, so the migration has been refused and nothing was applied. Rewrite the statement as ALTER INDEX.`,
    logContext: {
      table,
      changedBy: args.stream,
      belongsTo: null,
      source: args.source,
    },
  });
}

/** Whether the app has recorded its override of this column's storage. */
export function overridden(
  args: {
    stream: MigrationStream;
    columnOverrides?:
      | ReadonlyArray<{ table: string; column: string }>
      | undefined;
  },
  table: string,
  column: string
): boolean {
  if (args.stream !== APP_STREAM || args.columnOverrides === undefined) {
    return false;
  }
  const key = columnKey(table, column);
  return args.columnOverrides.some(
    override => columnKey(override.table, override.column) === key
  );
}

/** The log field that names who acted: a rename, a change or a drop. */
function logKey(act: string): string {
  if (act === "rename") return "renamedBy";
  if (
    act === "change in place" ||
    act === "change the storage of" ||
    act === DESCENDANT_ACTS.alter
  ) {
    return "changedBy";
  }
  return "droppedBy";
}

/** Throw the refusal for a table, column or element the stream does not hold. */
export function refuseUnlessHeld(
  claim: Claim,
  args: {
    stream: MigrationStream;
    source: string;
    /** Undefined for an index named without its table and found on none. */
    table: string | undefined;
    column?: string;
    element?: string;
    /** The table a statement acts on, when `table` is reached through it. */
    parent?: string;
    act: string;
  }
): void {
  if (claim.kind === "own") return;
  if (args.act === UNMODELLED_ACT) {
    throw new NextlyError({
      code: "DROP_OF_FOREIGN_TABLE",
      publicMessage: `A migration alters ${args.table ?? "a table"} in a form the schema guard cannot read, and that table belongs to a different owner. It has been refused, and nothing was applied. Rewrite the statement as plain ALTER TABLE clauses, or use the app's override.`,
      logContext: {
        ...knownNames({ table: args.table }),
        changedBy: args.stream,
        belongsTo: claim.kind === "foreign" ? claim.owner.migratedBy : null,
        source: args.source,
      },
    });
  }
  const what = takenThing(args);
  // One code for every case: each takes something from whoever holds it, and
  // the operator's remedy is the same.
  throw new NextlyError({
    code: "DROP_OF_FOREIGN_TABLE",
    publicMessage:
      claim.kind === "foreign"
        ? `A migration would ${args.act} ${what} that belongs to a different owner. It has been refused, and nothing was applied.`
        : `A plugin migration would ${args.act} ${what} that no owner record says is the plugin's. It has been refused, and nothing was applied.`,
    logContext: {
      ...knownNames({
        table: args.table,
        column: args.column,
        element: args.element,
        parent: args.parent,
      }),
      [logKey(args.act)]: args.stream,
      ...(claim.kind === "foreign"
        ? { belongsTo: claim.owner.migratedBy, ownerId: claim.owner.ownerId }
        : { belongsTo: null }),
      source: args.source,
    },
  });
}
