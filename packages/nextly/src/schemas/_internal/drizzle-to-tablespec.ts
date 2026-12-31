/**
 * Convert a Drizzle table object (compile-time definition) into a TableSpec
 * (runtime snapshot type used by the diff engine).
 *
 * The emitted type tokens MUST eventually match what `introspectLiveSnapshot`
 * returns for the same column so that `diff(desired, live)` finds zero
 * differences when the schema is in sync. See build-from-fields.ts for the
 * type-token alignment contract (Phase 5 / 2026-05-01 note).
 *
 * Produces the shape `getCoreSchema()` needs: table name, columns, and — when
 * the caller names a dialect — the table's declared INDEXES.
 *
 * 🔴 Indexes are why the dialect argument exists. Omitting them does not make
 * the comparison conservative, it makes it blind: `diffIndexes` skips a table
 * whose `indexes` is `undefined`, so an index-only release produced no
 * operations at all, `reconcileCore` returned `changed: false` before reaching
 * the push, and the index reached fresh databases only. Every upgraded
 * installation kept the table scan the new index existed to remove, with
 * nothing anywhere reporting a difference.
 *
 * Reading them needs the dialect because the accessor is per dialect —
 * `getTableConfig` is exported separately by pg-core, mysql-core and
 * sqlite-core, and a `Table` does not say which one it came from. A caller
 * with no dialect to give still gets the columns-only spec, which is what
 * `undefined` has always meant here.
 *
 * @module schemas/_internal/drizzle-to-tablespec
 * @since v0.0.3-alpha (Plan A — schemas consolidation)
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getColumns, getTableName, type Table } from "drizzle-orm";
import { getTableConfig as mysqlTableConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as pgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteTableConfig } from "drizzle-orm/sqlite-core";

import type {
  ColumnSpec,
  IndexSpec,
  TableSpec,
} from "../../domains/schema/pipeline/diff/types";

/**
 * One declared index, read from whichever dialect described it.
 *
 * Narrowed from `unknown` rather than asserted into a shared interface: the
 * three `getTableConfig` functions each return their OWN `Index` type, and the
 * column entries differ enough between them that no single assertion satisfies
 * all three without lying about at least one.
 */
function indexSpecOf(candidate: unknown): IndexSpec | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const config = (candidate as { config?: unknown }).config;
  if (typeof config !== "object" || config === null) return undefined;
  const { name, unique, columns, where, method } = config as {
    name?: unknown;
    unique?: unknown;
    columns?: unknown;
    where?: unknown;
    method?: unknown;
  };
  if (typeof name !== "string") return undefined;
  // 🔴 PARTIAL indexes are dropped, because `IndexSpec` cannot express one: it
  // is a name, a column list and a uniqueness flag, with nowhere to put the
  // predicate. Including one asserts an UNCONDITIONAL index the database does
  // not have, so the diff proposes adding it, the push writes nothing new, and
  // the next run proposes it again -- measured on PostgreSQL as four indexes
  // re-proposed forever, which made `reconcileCore` report a change on every
  // run against a database it had just written.
  //
  // Omitting them is the honest reading rather than a workaround: an index this
  // type cannot describe is one the diff does not track, which is what leaving
  // it out has always meant here. Nothing is put at risk -- `diffIndexes` only
  // drops names it manages (`idx_`/`uq_` prefixes), and no core index is named
  // that way.
  if (where !== undefined && where !== null) return undefined;
  const names = columnNamesOf(columns);
  // A PostgreSQL hash index keeps its method, so an index the reconcile adds
  // to an existing database is the one a fresh database gets; a B-tree, the
  // default, carries none.
  return method === "hash"
    ? { name, columns: names, unique: unique === true, method: "hash" }
    : { name, columns: names, unique: unique === true };
}

/**
 * A table's indexes and unique constraints as its own dialect's accessor reads them, or undefined
 * for a dialect none reads.
 *
 * A switch rather than a lookup, because the three accessors are generic over their own dialect's
 * table type: as a union they share no callable signature, and each `case` is one concrete
 * function applied to one handle. Each returns its own entry types, read here as `unknown`.
 */
function tableConfigOf(
  table: Table,
  dialect: SupportedDialect
): { indexes: unknown[]; uniqueConstraints: unknown[] } | undefined {
  switch (dialect) {
    case "postgresql":
      return pgTableConfig(table as never);
    // No `as never` here, unlike its neighbours: the MySQL accessor takes a
    // plain `Table`, while the PostgreSQL and SQLite ones are generic over
    // their own dialect's table type and reject a bare `Table`.
    case "mysql":
      return mysqlTableConfig(table);
    case "sqlite":
      return sqliteTableConfig(table as never);
    default:
      return undefined;
  }
}

/** The SQL names of a list of Drizzle columns, each read by its `name`. */
function columnNamesOf(columns: unknown): string[] {
  return Array.isArray(columns)
    ? columns.flatMap(column => {
        const columnName = (column as { name?: unknown } | null)?.name;
        return typeof columnName === "string" ? [columnName] : [];
      })
    : [];
}

/** What a table declares unique beyond the indexes its `TableSpec` carries. */
export interface DeclaredUniques {
  /**
   * The name of every index and unique constraint the table declares, a partial index's and a
   * column's own `.unique()` included.
   */
  names: ReadonlySet<string>;
  /** The columns, in order, of each unique constraint, a column's own `.unique()` included. */
  columnLists: readonly (readonly string[])[];
  /** Everything it declares unique, its unique indexes included. */
  uniques: readonly DeclaredUnique[];
}

/** One thing a table declares unique: an index, a constraint or a column. */
export interface DeclaredUnique {
  name: string | undefined;
  /** Its columns, in order; none for an expression. */
  columns: readonly string[];
  /** Whether it covers only the rows its condition names. */
  partial: boolean;
}

/** A name a table declares, or undefined where it is none. */
function nameOrNone(name: unknown): string | undefined {
  return typeof name === "string" ? name : undefined;
}

/** An index as its table declares it, unique or not. */
function declaredIndexOf(entry: unknown): DeclaredUnique & { unique: boolean } {
  const { name, unique, columns, where } = ((
    entry as { config?: unknown } | null
  )?.config ?? {}) as {
    name?: unknown;
    unique?: unknown;
    columns?: unknown;
    where?: unknown;
  };
  return {
    name: nameOrNone(name),
    columns: columnNamesOf(columns),
    partial: where !== undefined && where !== null,
    unique: unique === true,
  };
}

/** A table's unique constraints, then each column's own `.unique()`. */
function declaredConstraintsOf(
  table: Table,
  constraints: readonly unknown[]
): { name: string | undefined; columns: string[] }[] {
  const ofTheTable = constraints.map(entry => {
    const { name, columns } = (entry ?? {}) as {
      name?: unknown;
      columns?: unknown;
    };
    return { name: nameOrNone(name), columns: columnNamesOf(columns) };
  });
  const ofItsColumns = Object.values(getColumns(table)).flatMap(column => {
    const { isUnique, uniqueName } = column as {
      isUnique?: unknown;
      uniqueName?: unknown;
    };
    return isUnique === true
      ? [{ name: nameOrNone(uniqueName), columns: [column.name] }]
      : [];
  });
  return [...ofTheTable, ...ofItsColumns];
}

/**
 * The uniqueness a table declares that `drizzleTableToTableSpec` cannot carry: a column's own
 * `.unique()`, a table's unique constraint and a partial index, which the spec leaves out. For a
 * comparison that must tell a unique index the database holds for one of them from one nobody
 * declared. Undefined where the accessor cannot read the table: unknown, not "none".
 */
export function declaredUniquesOf(
  table: Table,
  dialect: SupportedDialect
): DeclaredUniques | undefined {
  try {
    const config = tableConfigOf(table, dialect);
    if (!config) return undefined;
    const indexes = config.indexes.map(declaredIndexOf);
    const constraints = declaredConstraintsOf(table, config.uniqueConstraints);
    return {
      names: new Set(
        [...indexes, ...constraints].flatMap(({ name }) => name ?? [])
      ),
      columnLists: constraints.map(({ columns }) => columns),
      uniques: [
        ...indexes
          .filter(({ unique }) => unique)
          .map(({ name, columns, partial }) => ({ name, columns, partial })),
        // A constraint covers every row; Drizzle can declare none that does not.
        ...constraints.map(each => ({ ...each, partial: false })),
      ],
    };
  } catch {
    return undefined;
  }
}

/**
 * The indexes a table declares, as the diff engine spells them.
 *
 * A table whose accessor cannot be read contributes NO index data rather than
 * an empty list: `[]` asserts "this table has none", which would invite
 * dropping indexes that were merely unreadable, while `undefined` keeps the
 * pre-existing "not tracked" meaning that makes `diffIndexes` skip the table.
 */
function declaredIndexes(
  table: Table,
  dialect: SupportedDialect
): IndexSpec[] | undefined {
  try {
    const declared = tableConfigOf(table, dialect)?.indexes;
    if (!declared) return undefined;
    return declared.flatMap(entry => {
      const spec = indexSpecOf(entry);
      return spec ? [spec] : [];
    });
  } catch {
    // A handle this accessor cannot read is UNKNOWN, not empty.
    return undefined;
  }
}

/**
 * Convert one Drizzle table to a TableSpec.
 *
 * @param table - a Drizzle table object (pgTable, mysqlTable, or sqliteTable result)
 * @param dialect - which dialect's accessor to read indexes with. Omitted, the
 *   spec carries columns alone and the diff skips this table's index dimension.
 * @returns TableSpec with `name` and `columns`, plus `indexes` when a dialect
 *   was given.
 */
export function drizzleTableToTableSpec(
  table: Table,
  dialect?: SupportedDialect
): TableSpec {
  const name = getTableName(table);
  // Drizzle v1 exposes table column metadata through getColumns()
  // (the pre-v1 accessor is deprecated); the TableSpec conversion below is
  // unchanged — only the metadata accessor moved.
  const drizzleColumns = getColumns(table);

  const columns: ColumnSpec[] = Object.values(drizzleColumns).map(col => ({
    name: col.name,
    type: normalizeDrizzleType(col),
    nullable: !col.notNull,
    default: extractDefault(col),
    // Recorded so the diff can exempt primary keys from the nullability
    // comparison. Drizzle sets `primary` on the column for `.primaryKey()`
    // in every dialect; a composite key declared through the table's extra
    // config leaves it false, which is correct here — this exemption is
    // about the single-column form the dialects render inconsistently.
    ...(col.primary === true ? { primaryKey: true } : {}),
  }));

  const indexes = dialect ? declaredIndexes(table, dialect) : undefined;
  return { name, columns, ...(indexes ? { indexes } : {}) };
}

/**
 * Normalize a Drizzle column's type to a lowercase token.
 *
 * Prefer `getSQLType()` when available — it returns the rendered SQL type
 * (`"text"`, `"varchar(255)"`, `"timestamp"` etc.) that matches what the live
 * introspector reads back from `information_schema`. Fall back to `dataType`
 * (Drizzle's coarse-grained category: `"string"`, `"number"`, `"boolean"`,
 * `"date"`, `"json"`, `"bigint"`) when no SQL renderer is available.
 *
 * Plan C may need finer-grained mapping per dialect; for now this is enough
 * for the public-API contract and downstream snapshot emission.
 */
function normalizeDrizzleType(col: {
  columnType: string;
  dataType: string;
  dimensions?: number;
  getSQLType?: () => string;
}): string {
  let base: string | undefined;
  if (typeof col.getSQLType === "function") {
    try {
      base = col.getSQLType().toLowerCase();
    } catch {
      // Some column subclasses throw if called without a configured table;
      // fall through to the dataType fallback below.
    }
  }
  base ??= col.dataType.toLowerCase();

  // Array-ness lives in `dimensions`, not in the rendered type: Drizzle marks
  // `text("tags").array()` as PgText with dimensions 1, so getSQLType() returns
  // "text" for both a text column and a text[] column. Live introspection
  // reads PostgreSQL's `_text` for the array, which normalises to "text[]", so
  // omitting this reports a type change on a column nobody touched — and a
  // type change is destructive, which refuses the entire core reconcile.
  //
  // One suffix regardless of depth: PostgreSQL's udt_name is `_text` for any
  // dimensionality, so the live side cannot distinguish text[] from text[][]
  // and matching that keeps both sides comparable.
  const dimensions = col.dimensions ?? 0;
  return dimensions > 0 ? `${base}[]` : base;
}

/**
 * Extract a column's default expression as a string, if any.
 *
 * Drizzle's `default` property holds the raw value (`"now()"`, `0`, `false`,
 * or an SQL function reference). For Plan A we stringify it and rely on the
 * diff engine's tolerance for token equivalence; finer-grained default
 * canonicalisation is Plan C scope.
 */
function extractDefault(col: { default?: unknown }): string | undefined {
  const value = col.default;
  if (value === undefined || value === null) return undefined;
  // Primitive defaults (`"now()"`, 0, false, …) stringify directly as before.
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  // A Drizzle `sql` default renders to the text the database will store, so
  // the desired side can be compared with what introspection reads back. A
  // column declared `.default(sql`(unixepoch())`)` is reported by SQLite as
  // `(unixepoch())`; serialising the object instead produced a JSON blob that
  // could never equal it, so the column emitted a default change on every
  // diff and the reconcile never converged.
  const rendered = renderSqlChunks(value);
  if (rendered !== undefined) return rendered;

  // Anything else (functions, symbols, parameterised SQL) has no meaningful
  // primitive coercion, so serialize deterministically. That will not match
  // the live side, which costs a spurious op — the direction this pipeline
  // chooses over silently treating two different defaults as equal.
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/**
 * The SQL text of a Drizzle `sql` template, when it is entirely static.
 *
 * Drizzle holds a template as `queryChunks`; a chunk carrying a `value` array
 * of strings is literal SQL. Every chunk being literal means the whole
 * template is the text it spells, which is what the database stores and what
 * introspection reads back.
 *
 * Returns `undefined` for a template with a bound parameter. Those cannot be
 * rendered to the stored text without knowing how the dialect inlines them,
 * and guessing would compare two different defaults equal.
 */
function renderSqlChunks(value: object): string | undefined {
  const chunks = (value as { queryChunks?: unknown }).queryChunks;
  if (!Array.isArray(chunks) || chunks.length === 0) return undefined;

  const parts: string[] = [];
  for (const chunk of chunks) {
    const chunkValue = (chunk as { value?: unknown }).value;
    if (!Array.isArray(chunkValue)) return undefined;
    if (!chunkValue.every(part => typeof part === "string")) return undefined;
    parts.push(chunkValue.join(""));
  }
  return parts.join("");
}
