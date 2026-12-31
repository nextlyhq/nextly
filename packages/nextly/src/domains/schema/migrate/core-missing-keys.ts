/**
 * The keys whose delete rule changed (`CHANGED_DELETE_RULES`), where an existing table has none.
 *
 * MySQL commits each statement as it runs, so an upgrade stopped between a key's drop and its add
 * leaves the table without the key, and nothing else says so: the core comparison never reads a
 * core table's foreign keys. A site can also lack one for a reason of its own, such as a database
 * that keeps no foreign keys. Both are read the same way here, and both get the same repair.
 *
 * The repair is a step of its own after the push, which is planned without the key. So a site the
 * key cannot be added to is told why on each run, and is never refused its upgrade over a key it
 * did not have; and the step runs once each column may be empty, whatever the push found.
 *
 * That holds for each question asked on the way too. A count of the ids that name nobody compares
 * the two columns, which MySQL refuses where their collations differ, and that is itself a reason
 * for a site to lack the key: a refused count is a refused key, in the run and in its plan.
 *
 * SQLite is left out: its push runs in one transaction, so no stop leaves this state, and it adds
 * no key to a table that stands.
 *
 * @module domains/schema/migrate/core-missing-keys
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getTableName, isTable, type Table } from "drizzle-orm";
import { getTableConfig as mysqlTableConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as pgTableConfig } from "drizzle-orm/pg-core";

import {
  isDatabaseBusy,
  isUnreachedDbErrorKind,
  toDbError,
} from "../../../database/errors";
import { getDialectTables } from "../../../database/index";
import { NextlyError } from "../../../errors";
import { describeError } from "../../../errors/describe-error";
import { countDanglingReferences } from "../pipeline/classifier/count-helpers";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";
import {
  addForeignKeySql,
  type ForeignKeyActionDialect,
} from "../pipeline/sql-templates/foreign-key-action";
import { quoteIdent } from "../pipeline/sql-templates/identifier-quoting";

import { CHANGED_DELETE_RULES, declaredRules } from "./core-delete-rules";
import { endsTheRun } from "./stop-points";

/** A listed key an existing table does not have. Each refers to `users.id`. */
export interface MissingKey {
  readonly table: string;
  readonly column: string;
  readonly onDelete: string;
  readonly onUpdate: string;
}

/** The listed keys `live` lacks, on tables and columns it has: the rest the push creates. */
export function missingKeys(
  live: NextlySchemaSnapshot,
  dialect: SupportedDialect
): MissingKey[] {
  if (dialect === "sqlite") return [];
  const tables = getDialectTables(dialect) as unknown as Record<string, Table>;
  return CHANGED_DELETE_RULES.flatMap(({ table, key, column }) => {
    const declaredTable = tables[key];
    const held = live.tables.find(each => each.name === table);
    if (
      declaredTable === undefined ||
      held === undefined ||
      !held.columns.some(each => each.name === column) ||
      // A table read without its keys says nothing of them.
      held.foreignKeys === undefined ||
      held.foreignKeys.some(each => each.columns.includes(column))
    ) {
      return [];
    }
    const rules = declaredRules(declaredTable, dialect, column);
    return rules === undefined ? [] : [{ table, column, ...rules }];
  });
}

/** What puts one missing key back. */
export interface KeyRepair {
  /** Run in order as one unit. */
  readonly statements: readonly string[];
  /** How many rows name a user who no longer exists. */
  readonly dangling: number;
  /** How many of those the statements empty. */
  readonly emptied: number;
  /**
   * What the database answered where it would not compare the column with a user's id, which it
   * would not add the key over either; nothing is run then, and no row is counted.
   */
  readonly refused?: string;
}

/** The database's own words for refusing something, without what nextly adds to them. */
const refusalOf = (error: unknown): string =>
  describeError(error, { context: false });

/**
 * The statements that put `key` back. A user deleted while it was missing left their id behind,
 * which no database adds a key over, so each such id is emptied first: what the key itself does
 * when a user goes. No row is removed, and no other value changes.
 */
async function keyRepair(
  db: unknown,
  dialect: ForeignKeyActionDialect,
  key: MissingKey
): Promise<KeyRepair> {
  const dangling = await danglingRows(db, dialect, key);
  const add = addForeignKeySql(
    {
      type: "change_foreign_key_action",
      tableName: key.table,
      constraintName: `${key.table}_${key.column}_users_id_fk`,
      columnName: key.column,
      referencesTable: "users",
      referencesColumn: "id",
      fromOnDelete: key.onDelete.toUpperCase(),
      fromOnUpdate: key.onUpdate.toUpperCase(),
      toOnDelete: key.onDelete.toUpperCase(),
      toOnUpdate: key.onUpdate.toUpperCase(),
    },
    dialect
  );
  return {
    dangling,
    emptied: dangling,
    statements: dangling === 0 ? [add] : [emptyDangling(key, dialect), add],
  };
}

/** How many rows' `key` value names no user. */
function danglingRows(
  db: unknown,
  dialect: SupportedDialect,
  key: Pick<MissingKey, "table" | "column">
): Promise<number> {
  return countDanglingReferences(db, dialect, key.table, key.column, {
    table: "users",
    column: "id",
  });
}

/** Empties each `key` value that names no user. */
function emptyDangling(
  key: MissingKey,
  dialect: ForeignKeyActionDialect
): string {
  const [table, column, users, id] = [key.table, key.column, "users", "id"].map(
    name => quoteIdent(name, dialect)
  );
  return (
    `UPDATE ${table} SET ${column} = NULL WHERE ${column} IS NOT NULL ` +
    `AND NOT EXISTS (SELECT 1 FROM ${users} WHERE ${users}.${id} = ${table}.${column})`
  );
}

/** Where each dialect's table keeps the keys its columns declare. */
const INLINE_KEYS = {
  postgresql: Symbol.for("drizzle:PgInlineForeignKeys"),
  mysql: Symbol.for("drizzle:MySqlInlineForeignKeys"),
} as const;

/** `bundle` with each of `keys` left off its table (a copy), so the push neither adds nor needs it. */
export function bundleWithoutKeys(
  bundle: Record<string, unknown>,
  keys: readonly MissingKey[],
  dialect: SupportedDialect
): Record<string, unknown> {
  if (keys.length === 0 || dialect === "sqlite") return bundle;
  return Object.fromEntries(
    Object.entries(bundle).map(([name, table]) => {
      if (!isTable(table)) return [name, table];
      const own = new Set(
        keys
          .filter(key => key.table === getTableName(table))
          .map(key => key.column)
      );
      if (own.size === 0) return [name, table];
      const declared =
        dialect === "postgresql"
          ? pgTableConfig(table as never).foreignKeys
          : mysqlTableConfig(table).foreignKeys;
      const kept = declared.filter(
        key => !key.reference().columns.some(column => own.has(column.name))
      );
      const copy = Object.assign(
        Object.create(Object.getPrototypeOf(table) as object) as object,
        table,
        { [INLINE_KEYS[dialect]]: kept }
      );
      return [name, copy];
    })
  );
}

/** `count` rows whose uploader or creator is gone, in words. */
function rowsNamingNoUser(count: number): string {
  return `${count} ${count === 1 ? "row" : "rows"} naming a user who no longer exists`;
}

/**
 * What a site whose database refused `key` is told: which key, what became of its rows, what the
 * missing key means, and what adds it. `left` is undefined where the database would not say how
 * many rows still name nobody; what was emptied is then a possibility, never a claim.
 */
function keyNotAddedMessage(
  key: MissingKey,
  reason: string,
  rows: { emptied: number; left: number | undefined }
): string {
  return [
    `${key.table}.${key.column} has no foreign key to users, and the database refused to add one (${reason}).`,
    ...(rows.emptied > 0
      ? [
          rows.left === undefined
            ? `Before that, ${rowsNamingNoUser(rows.emptied)} may have had it emptied.`
            : `Before that, ${rowsNamingNoUser(rows.emptied)} had it emptied, and stay so.`,
        ]
      : []),
    ...(rows.left !== undefined && rows.left > 0
      ? [
          `${rows.left} ${rows.left === 1 ? "row names" : "rows name"} a user who no longer exists, which \`nextly migrate\` empties first.`,
        ]
      : []),
    "The rest of the upgrade went through. Until the key is there, a user deleted straight in the database leaves their id behind; deleting them in Nextly does not.",
    "The next `nextly migrate` adds it (`nextly db:sync` on a development database without migration files), once the database accepts it.",
  ].join(" ");
}

/** What a start or a sync that leaves `key` off a live site's database says. */
function keyLeftMessage(key: MissingKey): string {
  return (
    `${key.table}.${key.column} has no foreign key to users, and it was left so: this may be a live site's database, and adding the key holds up its reads and writes of media. ` +
    "`nextly migrate` adds it. If this is your development database, run `nextly db:sync --production-database`."
  );
}

/** A missing key's repair, planned: the key, its statements and the rows it empties. */
export type PlannedKeyRepair = MissingKey & KeyRepair;

/**
 * `keyRepair`, or, where the database refuses to count for it, the repair that runs nothing and
 * says why. What ends a run ends the reading of its plan as well.
 */
async function keyRepairOrRefusal(
  read: KeyRepairRun["read"],
  dialect: ForeignKeyActionDialect,
  key: MissingKey
): Promise<KeyRepair> {
  try {
    return await read(db => keyRepair(db, dialect, key));
  } catch (error) {
    if (stopsTheRun(error, dialect)) throw error;
    return {
      statements: [],
      dangling: 0,
      emptied: 0,
      refused: refusalOf(error),
    };
  }
}

/** What `repairMissingKeys` would run for each of `keys`, read-only. */
export async function plannedKeyRepairs(
  db: unknown,
  dialect: SupportedDialect,
  keys: readonly MissingKey[]
): Promise<PlannedKeyRepair[]> {
  if (dialect === "sqlite") return [];
  const planned: PlannedKeyRepair[] = [];
  for (const key of keys) {
    const repair = await keyRepairOrRefusal(read => read(db), dialect, key);
    planned.push({ ...key, ...repair });
  }
  return planned;
}

/** Rows whose `column` names a user who no longer exists, beside a key that still stands. */
export interface IdsOfNobody {
  readonly table: string;
  readonly column: string;
  readonly rows: number;
}

/**
 * Of the keys whose rule is still to change, those whose column names users who no longer exist,
 * as rows loaded with the checks off do. The database may refuse the changed key over them, so a
 * plan names them. One it refuses to count is left out: this only warns ahead of the run.
 */
export async function idsOfNobodyIn(
  db: unknown,
  dialect: SupportedDialect,
  changes: readonly { tableName: string; columnName: string }[]
): Promise<IdsOfNobody[]> {
  const found: IdsOfNobody[] = [];
  for (const { tableName: table, columnName: column } of changes) {
    try {
      const rows = await danglingRows(db, dialect, { table, column });
      if (rows > 0) found.push({ table, column, rows });
    } catch (error) {
      if (stopsTheRun(error, dialect)) throw error;
    }
  }
  return found;
}

/** How the run that repairs reads, writes and speaks. */
export interface KeyRepairRun {
  readonly dialect: SupportedDialect;
  /**
   * Whether a live site may be on this database, so that the run leaves each key as it is and
   * says so: adding one empties rows, and holds up the site's reads and writes of media.
   */
  readonly leaveKeys: boolean;
  read<T>(work: (db: unknown) => Promise<T>): Promise<T>;
  /**
   * Runs statements in one transaction, bounded as the run bounds its waits. `name` is what a run
   * stopped on a busy table calls them, and `repaired` the keys put back before them.
   */
  runAsUnit(
    statements: readonly string[],
    step: { name: string; repaired: readonly string[] }
  ): Promise<void>;
  record(statementsExecuted: number): Promise<void>;
  /**
   * Says to whoever runs the upgrade what it changed in their rows, and a key it could not put
   * back. Never at a level a run keeps to itself.
   */
  say(message: string): void;
  /** A repair that changed no row: detail. */
  detail(message: string): void;
}

/** Whether `error` says the run cannot go on, rather than that the database will not have the key. */
function stopsTheRun(error: unknown, dialect: SupportedDialect): boolean {
  return (
    endsTheRun(error) ||
    NextlyError.isCode(error, "NEXTLY_TABLE_BUSY") ||
    isDatabaseBusy(error) ||
    isUnreachedDbErrorKind(toDbError(dialect, error).kind)
  );
}

/**
 * Puts back each of `keys`, and answers whether any was. One the database refuses is said, and
 * fails nothing: the site ran without it. A busy table, a database not reached and a lost lock
 * end the run as they do anywhere else in it.
 */
export async function repairMissingKeys(
  keys: readonly MissingKey[],
  run: KeyRepairRun
): Promise<boolean> {
  const { dialect } = run;
  if (dialect === "sqlite") return false;
  const repaired: string[] = [];
  for (const key of keys) {
    if (run.leaveKeys) {
      run.say(keyLeftMessage(key));
      continue;
    }
    const name = `the foreign key on ${key.table}.${key.column}`;
    if (await repairKey(key, dialect, run, { name, repaired: [...repaired] })) {
      repaired.push(name);
    }
  }
  return repaired.length > 0;
}

/** Puts back one key and says what that changed, or says why the database refused it: whether it is back. */
async function repairKey(
  key: MissingKey,
  dialect: ForeignKeyActionDialect,
  run: KeyRepairRun,
  step: { name: string; repaired: readonly string[] }
): Promise<boolean> {
  const read = <T>(work: (db: unknown) => Promise<T>) => run.read(work);
  const { statements, emptied, refused } = await keyRepairOrRefusal(
    read,
    dialect,
    key
  );
  if (refused !== undefined) {
    run.say(keyNotAddedMessage(key, refused, { emptied: 0, left: undefined }));
    return false;
  }
  try {
    await run.runAsUnit(statements, step);
  } catch (error) {
    if (stopsTheRun(error, dialect)) throw error;
    const left = await rowsStillLeft(read, dialect, key);
    run.say(
      keyNotAddedMessage(key, refusalOf(error), {
        emptied: emptied - (left ?? 0),
        left,
      })
    );
    return false;
  }
  await run.record(statements.length);
  const done = `Put back ${step.name}`;
  if (emptied === 0) run.detail(`${done}.`);
  else run.say(`${done}, and emptied it on ${rowsNamingNoUser(emptied)}.`);
  return true;
}

/**
 * How many rows still name nobody after a refused key, or undefined where the database will not
 * say. MySQL commits the emptying as the add runs, so it may stand without the key: asked of the
 * database rather than of the dialect.
 */
async function rowsStillLeft(
  read: KeyRepairRun["read"],
  dialect: ForeignKeyActionDialect,
  key: MissingKey
): Promise<number | undefined> {
  try {
    return await read(db => danglingRows(db, dialect, key));
  } catch (error) {
    if (stopsTheRun(error, dialect)) throw error;
    return undefined;
  }
}
