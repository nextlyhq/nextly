/**
 * Reading the deletion facts from the live database, in rounds, until the
 * answers settle.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { LiveColumns } from "../../ownership/drop-guard";
import {
  introspectLiveColumns,
  introspectTableNames,
} from "../../pipeline/diff/introspect-live";
import {
  readHiddenCode,
  readTakenRelationNames,
  readMysqlOtherCharsets,
  readPgDescendants,
  readForeignKeyTargets,
  readReferencingKeys,
  readUserFunctions,
  type HiddenCode,
  type RelationRef,
} from "../../pipeline/live-table-facts";
import type { PgRelationName } from "../../pipeline/pg-visible-relation";
import { reachedName, relationKey, walkStart } from "../key-walk-names";

import { mayDeleteThrough } from "./facts";
import type { DeletionFacts, FactSource, NulledColumn } from "./facts";
import { walk } from "./walk";

/** A read that answers undefined rather than throwing. */
async function settle<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/** What a removal of a table's rows reaches through foreign keys: the tables whose rows go, and the columns blanked. */
interface Reached {
  rows: string[];
  nulled: NulledColumn[];
}

/**
 * What a removal of `root`'s rows reaches, followed transitively and by
 * relation identity (`readReferencingKeys`), so a child in another schema or
 * database is never confused with a same-named table the search path shows:
 * the tables whose rows go, lower-cased and sorted, `root` excluded, through
 * every referencing key when `every` (PostgreSQL's TRUNCATE CASCADE) and
 * through ON DELETE CASCADE keys otherwise; and, for a delete, each column a
 * SET NULL or SET DEFAULT key on a reached table blanks.
 */
async function reachedFrom(
  db: unknown,
  dialect: "postgresql" | "mysql",
  root: PgRelationName,
  every: boolean
): Promise<Reached> {
  const rows = new Set<string>();
  const nulled: NulledColumn[] = [];
  const start = await walkStart(db, dialect, root);
  const queue: RelationRef[] = [start];
  const seen = new Set([relationKey(start)]);
  for (
    let parent = queue.shift();
    parent !== undefined;
    parent = queue.shift()
  ) {
    for (const key of await readReferencingKeys(db, dialect, parent)) {
      if (every || key.onDelete === "cascade") {
        if (seen.has(relationKey(key.ref))) continue;
        seen.add(relationKey(key.ref));
        rows.add(key.child.toLowerCase());
        queue.push(key.ref);
      } else if (
        key.onDelete === "set null" ||
        key.onDelete === "set default"
      ) {
        const table = key.child.toLowerCase();
        nulled.push(
          ...key.columns.map(column => ({
            table,
            column: column.toLowerCase(),
          }))
        );
      }
    }
  }
  rows.delete(reachedName(start));
  return { rows: [...rows].sort(), nulled };
}

/** The questions a walk asked that no reading has answered yet. */
interface Questions {
  cascade: Set<string>;
  truncate: Set<string>;
  rebuilt: Set<string>;
  /** Tables a row change reaches, asked what code they carry. */
  hidden: Set<string>;
  descendants: Set<string>;
  /** Tables the list creates, or writes to where the run makes them first, asked whether they exist already. */
  live: Set<string>;
  /** Tables asked what their foreign keys reference. */
  keys: Set<string>;
  /** Names a conditional create would make, asked whether any relation has them. */
  free: Set<string>;
  calls: boolean;
}

/** Whether a walk asked nothing new. */
export function answered(asked: Questions): boolean {
  return (
    !asked.calls &&
    [
      asked.cascade,
      asked.truncate,
      asked.rebuilt,
      asked.hidden,
      asked.descendants,
      asked.live,
      asked.keys,
      asked.free,
    ].every(set => set.size === 0)
  );
}

/** A known answer, or the question recorded in `pending` when there is none yet. */
function lookup<T>(
  known: ReadonlyMap<string, T>,
  key: string,
  pending: Set<string>
): { value: T } | undefined {
  if (known.has(key)) return { value: known.get(key) as T };
  pending.add(key);
  return undefined;
}

/**
 * The live facts read so far, by lower-cased table: a walk asks them, and
 * what it asks beyond them is recorded, read, and answered on the next walk.
 * An answer that could not be read is undefined, which the walk fails closed on.
 */
export class FactReading {
  private readonly cascades = new Map<string, Reached | undefined>();
  private readonly truncates = new Map<string, readonly string[] | undefined>();
  private readonly hidden = new Map<string, HiddenCode | undefined>();
  private readonly liveTables = new Map<string, boolean | undefined>();
  /** Per name asked, whether no relation has it; undefined where the catalog could not say. */
  private readonly freeNames = new Map<string, boolean | undefined>();
  private readonly keyTargets = new Map<
    string,
    ReadonlyMap<string, readonly string[]> | undefined
  >();
  /** Set once the tables could not be read: whether one exists is then unknown. */
  private spellFailed = false;
  private readonly descendants = new Map<
    string,
    readonly string[] | undefined
  >();
  private readonly columnTypes = new Map<
    string,
    Map<string, string> | undefined
  >();
  /** MySQL: per table read with its column types, its columns of another character set. */
  private readonly charsets = new Map<string, Set<string> | undefined>();
  /** Per table read with its column types, its NOT NULL columns, from the same reading. */
  private readonly notNulls = new Map<string, Set<string> | undefined>();
  /** MySQL: per table read with its column types, each text column's collation, from the same reading. */
  private readonly collations = new Map<
    string,
    Map<string, string> | undefined
  >();
  private readonly spellings = new Map<string, string>();
  /**
   * Lower-cased names two live tables share but for case ("Posts" beside posts, which
   * PostgreSQL's quoted names and MySQL on a case-sensitive file system allow): which one a
   * statement means cannot be told, so every fact for such a name reads unknown.
   */
  private readonly twins = new Set<string>();
  /** Null until a walk calls a function; undefined when they could not be read. */
  private userFunctions: ReadonlySet<string> | undefined | null = null;

  constructor(
    private readonly db: unknown,
    private readonly dialect: SupportedDialect,
    /** See `DeletionFacts.madeBeforeTheFiles`: handed on with the facts read. */
    private readonly madeBeforeTheFiles: ReadonlySet<string> | undefined
  ) {}

  /** What a walk of `statements` asks that is not answered yet. */
  ask(statements: readonly string[]): Questions {
    const asked: Questions = {
      cascade: new Set(),
      truncate: new Set(),
      rebuilt: new Set(),
      hidden: new Set(),
      descendants: new Set(),
      live: new Set(),
      keys: new Set(),
      free: new Set(),
      calls: false,
    };
    walk(statements, this.dialect, this.answering(asked));
    return asked;
  }

  /** Facts answering from what is known, recording into `asked` what is not. */
  private answering(asked: Questions): FactSource {
    const reached = (table: string) =>
      lookup(this.cascades, table, asked.cascade);
    return {
      cascadeFrom: table => {
        const known = reached(table);
        return known === undefined ? [] : known.value?.rows;
      },
      nulledBy: table => {
        const known = reached(table);
        return known === undefined ? [] : known.value?.nulled;
      },
      truncateCascadeFrom: table => {
        const known = lookup(this.truncates, table, asked.truncate);
        return known === undefined ? [] : known.value;
      },
      hiddenCode: (table, on) => {
        const known = lookup(this.hidden, table, asked.hidden);
        return known === undefined ? false : known.value?.[on];
      },
      descendantsOf: table => {
        const known = lookup(this.descendants, table, asked.descendants);
        return known === undefined ? [] : known.value;
      },
      liveTable: table => {
        const known = lookup(this.liveTables, table, asked.live);
        return known === undefined ? false : known.value;
      },
      madeFirst: table => this.madeBeforeTheFiles?.has(table) === true,
      // Not known until read: a name is never taken for free on a guess.
      nameFree: name => lookup(this.freeNames, name, asked.free)?.value,
      mayDeleteThrough: name => {
        if (this.userFunctions !== null)
          return mayDeleteThrough(name, this.userFunctions);
        asked.calls = true;
        return false;
      },
      unseenRebuild: "drop",
      keyTargets: table => lookup(this.keyTargets, table, asked.keys)?.value,
      liveColumns: table => {
        const known = lookup(this.columnTypes, table, asked.rebuilt);
        return known?.value === undefined
          ? undefined
          : new Set(known.value.keys());
      },
      // Asked for a column whose type a statement changes: its table's
      // column types (and, on MySQL, character sets) are read with a
      // rebuilt table's, in one reading.
      liveType: (table, column) =>
        lookup(this.columnTypes, table, asked.rebuilt)?.value?.get(column),
      keepsCharacterSet: (table, column) => {
        const other = lookup(this.charsets, table, asked.rebuilt)?.value;
        return other === undefined ? undefined : !other.has(column);
      },
      liveNotNull: (table, column) =>
        lookup(this.notNulls, table, asked.rebuilt)?.value?.has(column),
      liveCollation: (table, column) =>
        lookup(this.collations, table, asked.rebuilt)?.value?.get(column),
      unseenCollation: "column",
    };
  }

  /** Reads what `asked` asks, read-only; a fact that cannot be read is recorded as undefined. */
  async answer(asked: Questions): Promise<void> {
    await this.spell([
      ...asked.cascade,
      ...asked.truncate,
      ...asked.rebuilt,
      ...asked.descendants,
      ...asked.live,
      ...asked.hidden,
      ...asked.keys,
    ]);
    for (const table of asked.keys) {
      this.keyTargets.set(table, await this.readKeyTargets(table));
    }
    for (const table of asked.live) {
      this.liveTables.set(
        table,
        this.spellFailed ? undefined : this.spellings.has(table)
      );
    }
    if (asked.free.size > 0) {
      const names = [...asked.free];
      const taken = await settle(() =>
        readTakenRelationNames(this.db, this.dialect, names)
      );
      for (const name of names) {
        this.freeNames.set(
          name,
          taken === undefined ? undefined : !taken.has(name)
        );
      }
    }
    for (const table of asked.cascade)
      this.cascades.set(table, await this.readCascade(table));
    for (const table of asked.truncate)
      this.truncates.set(table, await this.readTruncate(table));
    for (const table of asked.hidden) {
      this.hidden.set(table, await this.readHidden(table));
    }
    for (const table of asked.descendants) {
      this.descendants.set(table, await this.readDescendants(table));
    }
    await this.readColumnTypes([...asked.rebuilt]);
    if (asked.calls)
      this.userFunctions = await settle(() =>
        readUserFunctions(this.db, this.dialect)
      );
  }

  /** The live spelling of each table not spelled yet; a table the database lacks has none. */
  private async spell(tables: readonly string[]): Promise<void> {
    const unspelled = [...new Set(tables)].filter(
      table => !this.spellings.has(table)
    );
    if (unspelled.length === 0) return;
    const live = await settle(() =>
      introspectTableNames(this.db, this.dialect, unspelled)
    );
    if (live === undefined) this.spellFailed = true;
    for (const name of live ?? []) {
      const key = name.toLowerCase();
      const spelled = this.spellings.get(key);
      if (spelled !== undefined && spelled !== name) this.twins.add(key);
      this.spellings.set(key, name);
    }
  }

  /**
   * How a table is named to the catalog reads: its live spelling, a stored name, or on PostgreSQL a
   * name already qualified (a descendant's), which is regclass text and is read as written.
   */
  private relation(table: string): PgRelationName | undefined {
    // A name two live tables share but for case names neither for certain.
    if (this.twins.has(table)) return undefined;
    const spelled = this.spellings.get(table);
    if (spelled !== undefined) return spelled;
    return this.dialect === "postgresql" && table.includes(".")
      ? { regclass: table }
      : undefined;
  }

  /** `relation` as text, for the reads that take a table's name as the catalog lists it. */
  private live(table: string): string | undefined {
    const relation = this.relation(table);
    return typeof relation === "object" ? relation.regclass : relation;
  }

  private async readCascade(table: string): Promise<Reached | undefined> {
    // The runner applies every SQLite unit with foreign-key enforcement off
    // (`withSqliteForeignKeysOff`), so no cascade fires there, whatever the
    // connection's own setting: a removal that would orphan rows is refused
    // by the unit's `PRAGMA foreign_key_check` instead.
    if (this.dialect === "sqlite") return { rows: [], nulled: [] };
    const live = this.relation(table);
    const dialect = this.dialect;
    return live === undefined
      ? undefined
      : await settle(() => reachedFrom(this.db, dialect, live, false));
  }

  private async readKeyTargets(
    table: string
  ): Promise<ReadonlyMap<string, readonly string[]> | undefined> {
    const live = this.relation(table);
    const dialect = this.dialect;
    return live === undefined
      ? undefined
      : await settle(() => readForeignKeyTargets(this.db, dialect, live));
  }

  private async readTruncate(
    table: string
  ): Promise<readonly string[] | undefined> {
    const live = this.relation(table);
    if (live === undefined || this.dialect !== "postgresql") return undefined;
    return (await settle(() => reachedFrom(this.db, "postgresql", live, true)))
      ?.rows;
  }

  private async readHidden(table: string): Promise<HiddenCode | undefined> {
    const live = this.relation(table);
    if (live === undefined) return undefined;
    return settle(() => readHiddenCode(this.db, this.dialect, live));
  }

  private async readDescendants(
    table: string
  ): Promise<readonly string[] | undefined> {
    if (this.dialect !== "postgresql") return [];
    const live = this.relation(table);
    if (live === undefined) return undefined;
    const found = await settle(() => readPgDescendants(this.db, live));
    return found?.map(name => name.toLowerCase());
  }

  /**
   * The live columns, types and nullability of the tables asked (a rebuilt
   * table's, or one whose column a statement changes), from one reading.
   */
  private async readColumnTypes(tables: readonly string[]): Promise<void> {
    if (tables.length === 0) return;
    const live = tables.flatMap(table => {
      const name = this.live(table);
      return name === undefined ? [] : [name];
    });
    const snapshot =
      live.length === 0
        ? { tables: [] }
        : await settle(() =>
            introspectLiveColumns(this.db, this.dialect, live)
          );
    const byTable = new Map(
      (snapshot?.tables ?? []).map(found => [
        found.name.toLowerCase(),
        found.columns,
      ])
    );
    for (const table of tables) {
      const columns = byTable.get(table);
      this.columnTypes.set(
        table,
        columns === undefined
          ? undefined
          : new Map(
              columns.map(c => [c.name.toLowerCase(), c.type.toLowerCase()])
            )
      );
      this.notNulls.set(
        table,
        columns === undefined
          ? undefined
          : new Set(
              columns.filter(c => !c.nullable).map(c => c.name.toLowerCase())
            )
      );
      this.collations.set(
        table,
        columns === undefined
          ? undefined
          : new Map(
              columns.flatMap(c =>
                c.collation
                  ? [[c.name.toLowerCase(), c.collation.toLowerCase()]]
                  : []
              )
            )
      );
    }
    // Elsewhere a type change keeps the column's character set, so nothing
    // is read; a MySQL table whose sets could not be read stays unknown.
    const other =
      this.dialect !== "mysql"
        ? new Map<string, Set<string>>()
        : await settle(() => readMysqlOtherCharsets(this.db, live));
    for (const table of tables) {
      this.charsets.set(
        table,
        other === undefined
          ? undefined
          : (other.get(table) ?? new Set<string>())
      );
    }
  }

  /** The facts read, as the walk's judgement takes them. */
  facts(): DeletionFacts {
    // The column names are derived from the one reading of the types, so the
    // two cannot disagree about which columns a table has.
    const liveColumnTypes = new Map<string, Map<string, string>>();
    for (const [table, columns] of this.columnTypes) {
      if (columns !== undefined) liveColumnTypes.set(table, columns);
    }
    const otherCharsets = new Map<string, Set<string>>();
    for (const [table, columns] of this.charsets) {
      if (columns !== undefined) otherCharsets.set(table, columns);
    }
    const liveNotNull = new Map<string, Set<string>>();
    for (const [table, columns] of this.notNulls) {
      if (columns !== undefined) liveNotNull.set(table, columns);
    }
    const liveCollations = new Map<string, Map<string, string>>();
    for (const [table, columns] of this.collations) {
      if (columns !== undefined) liveCollations.set(table, columns);
    }
    const liveColumns: LiveColumns = new Map(
      [...liveColumnTypes].map(([table, columns]) => [
        table,
        new Set(columns.keys()),
      ])
    );
    const userFunctions =
      this.userFunctions === null ? new Set<string>() : this.userFunctions;
    return {
      cascadeFrom: table => this.cascades.get(table.toLowerCase())?.rows,
      nulledBy: table => this.cascades.get(table.toLowerCase())?.nulled,
      truncateCascadeFrom: table => this.truncates.get(table.toLowerCase()),
      hiddenCode: (table, on) => this.hidden.get(table.toLowerCase())?.[on],
      descendantsOf: table => this.descendants.get(table.toLowerCase()),
      liveTable: table => this.liveTables.get(table.toLowerCase()),
      nameFree: name => this.freeNames.get(name.toLowerCase()),
      ...(this.madeBeforeTheFiles === undefined
        ? {}
        : { madeBeforeTheFiles: this.madeBeforeTheFiles }),
      keyTargets: table => this.keyTargets.get(table.toLowerCase()),
      ...(userFunctions === undefined ? {} : { userFunctions }),
      liveColumns,
      liveColumnTypes,
      otherCharsets,
      liveNotNull,
      liveCollations,
    };
  }
}

/**
 * How many times the facts are read before what is still unasked is left
 * unread: each round answers questions earlier answers raised (a
 * descendant's cascades, a cascaded table's triggers), so a list needs one
 * round per level it reaches through.
 */
export const FACT_ROUNDS = 8;
