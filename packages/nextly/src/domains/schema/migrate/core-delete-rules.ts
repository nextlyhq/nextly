/**
 * The core foreign keys whose delete rule changed after databases were made
 * with the earlier one, and the change each still needs on a live database.
 *
 * The core comparison judges a core table's columns, indexes and checks, but
 * never its foreign keys: the declared side carries none. A delete rule that
 * changed is therefore invisible to it. An existing database would keep the
 * old rule for good, and a run stopped after changing everything else (on
 * MySQL each statement commits as it runs) would never be asked to finish.
 * Here each such key is read from the live database by its COLUMN, never by
 * its name, since SQLite's keys have no name of their own, and set against
 * the rule the table declares, so the rule has one source.
 *
 * Listed rather than derived for every core key on purpose: comparing them
 * all would also find whatever older difference a site's keys carry, and
 * change it unasked. A key joins this list in the release that changes its
 * rule.
 *
 * @module domains/schema/migrate/core-delete-rules
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getTableName, isTable, sql, type Table } from "drizzle-orm";
import { getTableConfig as mysqlTableConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as pgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteTableConfig } from "drizzle-orm/sqlite-core";

import { getDialectTables } from "../../../database/index";
import type {
  ChangeForeignKeyActionOp,
  NextlySchemaSnapshot,
  Operation,
} from "../pipeline/diff/types";
import {
  assertSchemaLockHeld,
  markedForSchemaLock,
} from "../pipeline/schema-lock";
import { changeForeignKeyActionStatements } from "../pipeline/sql-templates/foreign-key-action";

/**
 * The keys whose delete rule changed: a user's uploads and the folders they
 * made used to be deleted with the user, and now stay with the uploader or
 * creator emptied.
 */
export const CHANGED_DELETE_RULES = [
  { table: "media", key: "media", column: "uploaded_by" },
  { table: "media_folders", key: "mediaFolders", column: "created_by" },
] as const;

/** A key's two rules as a table declares them, in Drizzle's spelling. */
interface DeclaredRules {
  onDelete: string;
  onUpdate: string;
}

/**
 * The rules the table declares for the key on `column`, or undefined where
 * it declares none. A rule left out is the database's default, `no action`.
 *
 * A switch rather than a lookup, because each dialect's accessor is generic
 * over its own table type and the three share no callable signature.
 */
export function declaredRules(
  table: Table,
  dialect: SupportedDialect,
  column: string
): DeclaredRules | undefined {
  const keys =
    dialect === "postgresql"
      ? pgTableConfig(table as never).foreignKeys
      : dialect === "mysql"
        ? mysqlTableConfig(table).foreignKeys
        : sqliteTableConfig(table as never).foreignKeys;
  for (const key of keys) {
    const columns = key.reference().columns.map(each => each.name);
    if (columns.length === 1 && columns[0] === column) {
      return {
        onDelete: key.onDelete ?? "no action",
        onUpdate: key.onUpdate ?? "no action",
      };
    }
  }
  return undefined;
}

/**
 * Each listed key the live database holds with another delete rule than its
 * table declares, as the change that brings it in line. A key the database
 * does not hold has no rule to compare: `core-missing-keys` puts it back.
 */
export function deleteRuleChanges(
  live: NextlySchemaSnapshot,
  dialect: SupportedDialect
): ChangeForeignKeyActionOp[] {
  const tables = getDialectTables(dialect) as unknown as Record<string, Table>;
  const changes: ChangeForeignKeyActionOp[] = [];
  for (const { table, key, column } of CHANGED_DELETE_RULES) {
    // A bundle without the table declares no rule for it to compare.
    const declaredTable = tables[key];
    if (declaredTable === undefined) continue;
    const declared = declaredRules(declaredTable, dialect, column);
    const held = live.tables
      .find(each => each.name === table)
      ?.foreignKeys?.find(
        each => each.columns.length === 1 && each.columns[0] === column
      );
    if (declared === undefined || held === undefined) continue;
    if (held.onDelete === declared.onDelete) continue;
    changes.push({
      type: "change_foreign_key_action",
      tableName: table,
      constraintName: held.name,
      columnName: column,
      referencesTable: held.referencesTable,
      referencesColumn: held.referencesColumns[0] ?? "id",
      fromOnDelete: held.onDelete.toUpperCase(),
      fromOnUpdate: held.onUpdate.toUpperCase(),
      toOnDelete: declared.onDelete.toUpperCase(),
      toOnUpdate: declared.onUpdate.toUpperCase(),
    });
  }
  return changes;
}

/** How one change still needed reads in a message: `media.uploaded_by: ON DELETE CASCADE`. */
export function describeDeleteRuleLeft(
  change: ChangeForeignKeyActionOp
): string {
  return `${change.tableName}.${change.columnName}: ON DELETE ${change.fromOnDelete}, not ${change.toOnDelete}`;
}

/** The changes among a plan's operations that are this step's. */
function deleteRuleChangesIn(
  ops: readonly Operation[]
): ChangeForeignKeyActionOp[] {
  return ops.filter(
    (op): op is ChangeForeignKeyActionOp =>
      op.type === "change_foreign_key_action"
  );
}

/** What the core upgrade does before its push, and what the push then meets. */
export interface BeforeCorePush {
  /** The statements run first, in order, in one transaction. Often none. */
  readonly statements: readonly string[];
  /**
   * The push's tables as a plan made before those statements have run must
   * declare them, so that it plans what the push will: each changed key under
   * the rule the database still holds. Declared with its new rule, the key
   * would read as a change the push has left to make.
   */
  readonly plannedOver: (
    bundle: Record<string, unknown>
  ) => Record<string, unknown>;
}

/**
 * On PostgreSQL, the delete rules among `ops` go before the core push, with
 * nextly's own statements: each key dropped and declared again under the name
 * it holds, all in one transaction, so no key is ever left out. The upgrade
 * and its preview both read this one answer.
 *
 * drizzle-kit names a PostgreSQL key `…_fkey`, where a database an earlier
 * release made holds `…_fk`. It takes such a key for its own while the two
 * agree, but reads a changed rule as one key dropped and another added, and
 * stops on its rename question, refusing the whole upgrade. Changed first,
 * the key it reads agrees with its own, as every unchanged key does. MySQL's
 * and SQLite's pushes carry the change themselves.
 */
export function beforeCorePush(
  dialect: SupportedDialect,
  ops: readonly Operation[]
): BeforeCorePush {
  const changes = dialect === "postgresql" ? deleteRuleChangesIn(ops) : [];
  return {
    statements: changes.flatMap(change => [
      ...changeForeignKeyActionStatements(change, "postgresql"),
    ]),
    plannedOver: bundle =>
      changes.length === 0 ? bundle : withRulesStillHeld(bundle, changes),
  };
}

/** Where a PostgreSQL table keeps the keys its columns declare. */
const PG_INLINE_KEYS = Symbol.for("drizzle:PgInlineForeignKeys");

/**
 * `bundle` with each changed key declared under the rule it has now. The
 * tables are copies: the core definitions themselves are never changed.
 */
function withRulesStillHeld(
  bundle: Record<string, unknown>,
  changes: readonly ChangeForeignKeyActionOp[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(bundle).map(([key, table]) => {
      if (!isTable(table)) return [key, table];
      const own = changes.filter(
        change => change.tableName === getTableName(table)
      );
      return [key, own.length === 0 ? table : withKeysAsHeld(table, own)];
    })
  );
}

/** A copy of `table` whose keys on `changes`' columns have the rule changed from. */
function withKeysAsHeld(
  table: Table,
  changes: readonly ChangeForeignKeyActionOp[]
): object {
  const keys = pgTableConfig(table as never).foreignKeys.map(key => {
    const columns = key.reference().columns.map(column => column.name);
    const change = changes.find(
      each => columns.length === 1 && columns[0] === each.columnName
    );
    if (change === undefined) return key;
    return Object.assign(
      Object.create(Object.getPrototypeOf(key) as object) as object,
      key,
      { onDelete: change.fromOnDelete.toLowerCase() }
    );
  });
  return Object.assign(
    Object.create(Object.getPrototypeOf(table) as object) as object,
    table,
    { [PG_INLINE_KEYS]: keys }
  );
}

/** `statements` in one transaction, bounded where the run bounds its waits for a busy table. */
export async function runAsUnit(
  run: {
    readonly db: unknown;
    runAsUnit?: (statements: readonly string[]) => Promise<unknown>;
  },
  statements: readonly string[]
): Promise<void> {
  if (run.runAsUnit !== undefined) await run.runAsUnit(statements);
  else await runInOneTransaction(run.db, statements);
}

/** Runs `statements` in one transaction of `db`'s, with no bound on a wait for a busy table. */
async function runInOneTransaction(
  db: unknown,
  statements: readonly string[]
): Promise<void> {
  const database = db as {
    transaction: <T>(
      work: (tx: {
        execute: (query: unknown) => Promise<unknown>;
      }) => Promise<T>
    ) => Promise<T>;
  };
  await database.transaction(async tx => {
    for (const statement of statements) {
      await assertSchemaLockHeld();
      await tx.execute(sql.raw(markedForSchemaLock(statement)));
    }
    // The commit is what makes them stand: a lost lock undoes them instead.
    await assertSchemaLockHeld();
  });
}
