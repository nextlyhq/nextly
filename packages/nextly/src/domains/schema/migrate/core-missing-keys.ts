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
  /** How many rows name a user who no longer exists, and have that name emptied. */
  readonly emptied: number;
}

/**
 * The statements that put `key` back. A user deleted while it was missing left their id behind,
 * which no database adds a key over, so each such id is emptied first: what the key itself does
 * when a user goes. No row is removed, and no other value changes. With `leaveRows` nothing is
 * emptied, and a database that holds such an id refuses the key.
 */
export async function keyRepair(
  db: unknown,
  dialect: ForeignKeyActionDialect,
  key: MissingKey,
  { leaveRows = false }: { leaveRows?: boolean } = {}
): Promise<KeyRepair> {
  const emptied = leaveRows
    ? 0
    : await countDanglingReferences(db, dialect, key.table, key.column, {
        table: "users",
        column: "id",
      });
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
    emptied,
    statements: emptied === 0 ? [add] : [emptyDangling(key, dialect), add],
  };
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

/** What a site whose database refused `key` is told: what it means, and that nothing else waits on it. */
function keyNotAddedMessage(key: MissingKey, reason: string): string {
  return (
    `${key.table}.${key.column} has no foreign key to users, and the database refused to add one (${reason}). ` +
    "The rest of the upgrade went through. Deleting a user in Nextly still empties it; a user deleted " +
    "straight in the database leaves their id there. The next run tries again."
  );
}

/** A missing key's repair, planned: the key, its statements and the rows it empties. */
export type PlannedKeyRepair = MissingKey & KeyRepair;

/** What `repairMissingKeys` would run for each of `keys`, read-only. */
export async function plannedKeyRepairs(
  db: unknown,
  dialect: SupportedDialect,
  keys: readonly MissingKey[]
): Promise<PlannedKeyRepair[]> {
  if (dialect === "sqlite") return [];
  const planned: PlannedKeyRepair[] = [];
  for (const key of keys) {
    planned.push({ ...key, ...(await keyRepair(db, dialect, key)) });
  }
  return planned;
}

/** How the run that repairs reads, writes and speaks. */
export interface KeyRepairRun {
  readonly dialect: SupportedDialect;
  readonly leaveRows: boolean;
  read<T>(work: (db: unknown) => Promise<T>): Promise<T>;
  /** Runs statements in one transaction, bounded as the run bounds its waits. */
  runAsUnit(statements: readonly string[]): Promise<void>;
  record(statementsExecuted: number): Promise<void>;
  readonly logger?: {
    info?: (message: string) => void;
    warn?: (message: string) => void;
  };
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
  const { dialect, leaveRows, logger } = run;
  if (dialect === "sqlite") return false;
  let repaired = false;
  for (const key of keys) {
    const { statements, emptied } = await run.read(db =>
      keyRepair(db, dialect, key, { leaveRows })
    );
    try {
      await run.runAsUnit(statements);
    } catch (error) {
      if (stopsTheRun(error, dialect)) throw error;
      logger?.warn?.(
        keyNotAddedMessage(key, describeError(error, { context: false }))
      );
      continue;
    }
    repaired = true;
    await run.record(statements.length);
    logger?.info?.(
      `Put back the foreign key on ${key.table}.${key.column}` +
        (emptied === 0
          ? "."
          : `, and emptied it on ${emptied} ${emptied === 1 ? "row" : "rows"} naming a user who no longer exists.`)
    );
  }
  return repaired;
}
