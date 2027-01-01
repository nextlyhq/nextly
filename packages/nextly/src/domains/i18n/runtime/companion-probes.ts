/**
 * The companion's physical probes: whether the companion `_locales` table
 * exists, whether an existing one carries a column, and whether a main table
 * still carries its columns (`companionTableExists`, `companionHasColumn`,
 * `mainTableHasColumns`), with the adapter surfaces they take.
 *
 * They live apart from the companion I/O (`./companion-io`), which owns the
 * companion's rows once the schema exists, because the readiness module
 * (`./companion-readiness`) asks these probes on every localized read and
 * write — and the I/O reaches the migration paths that reach the CLI's
 * commands, which a server bundle may not carry. A probe loads none of that:
 * its one non-adapter import is the shared introspection, loaded when a column
 * probe actually runs. The I/O re-exports this module, so its importers are
 * unchanged.
 *
 * @module domains/i18n/runtime/companion-probes
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { asksOnTransaction } from "../../../shared/lib/read-transaction-scope";

/** Minimal adapter surface the write helpers need — matches DrizzleAdapter. */
export interface CompanionWriteAdapter {
  dialect: SupportedDialect;
  executeQuery<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
}

/**
 * Adapter surface for asking about a table's PHYSICAL shape: the Drizzle handle, which the
 * shared introspection helper needs. Separate from {@link CompanionWriteAdapter} so the
 * read/write helpers, which never introspect, keep their narrower contract.
 */
export interface CompanionIntrospectAdapter extends CompanionWriteAdapter {
  getDrizzle<T = unknown>(): T;
  /** Its transaction scope, which a move on SQLite runs in (`inOneSqliteTransaction`). */
  transaction?<T>(work: (tx: unknown) => Promise<T>): Promise<T>;
}

// Whether a probe error is a verified "this TABLE does not exist" for the
// current dialect, as opposed to a transient/connection/permission error or a
// different missing resource (a missing DATABASE, schema, column, or role). The
// match is table-specific on purpose: a bare `does not exist` substring also
// matches `database "x" does not exist`, which must propagate rather than be
// misread as an absent companion table. The wording is the dialect's own:
// Postgres `relation "x" does not exist`, SQLite `no such table: x`, MySQL
// `Table 'db.x' doesn't exist`.
function isMissingTableError(error: unknown): boolean {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase();
  return (
    /relation .* does not exist/.test(message) ||
    message.includes("no such table") ||
    /table .* doesn't exist/.test(message)
  );
}

/** Whether `adapter` can ask the catalog for a table. */
function hasTableExists(
  adapter: object
): adapter is { tableExists(tableName: string): Promise<boolean> } {
  return (
    typeof (adapter as { tableExists?: unknown }).tableExists === "function"
  );
}

/**
 * Whether the companion `_locales` table physically exists (its migration has
 * run). Returns false ONLY for a verified missing-table error; any other probe
 * failure (transient, connection, permission) is rethrown, so a caller gating a
 * write on this never mistakes an unavailable database for an absent table and
 * silently skips the write.
 *
 * Stays a plan-only probe while its column-level sibling reads the catalog, and the difference
 * is the call frequency rather than a preference. This one backs the cached readiness verdict
 * that every localized write consults, so it runs once per entity per cache window on the
 * request path; a catalog read there would reintroduce exactly the per-write introspection cost
 * `companion-readiness` exists to remove. The column probes run on schema changes and
 * migrations, where one extra round trip is not measurable. It is also already safe in the way
 * a bare `catch` is not: {@link isMissingTableError} verifies the dialect's own wording for an
 * absent RELATION, and everything else propagates.
 */
export async function companionTableExists(
  adapter: CompanionWriteAdapter,
  companionTableName: string
): Promise<boolean> {
  // Inside a read routed to a transaction, asked of the catalog: on
  // PostgreSQL a statement naming a missing table aborts the transaction it
  // runs in, and the read's caller holds that transaction open for its write.
  // The same while the calling flow holds a transaction open on the adapter:
  // a read inside a plugin's transaction (a Single's runtime table resolved
  // there) reaches this through the adapter itself, and its statement lands
  // on that transaction's connection.
  if (asksOnTransaction(adapter) && hasTableExists(adapter)) {
    return adapter.tableExists(companionTableName);
  }
  const q =
    adapter.dialect === "mysql"
      ? `\`${companionTableName}\``
      : `"${companionTableName}"`;
  try {
    await adapter.executeQuery(`SELECT 1 FROM ${q} LIMIT 0`);
    return true;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/**
 * Whether an EXISTING companion physically carries `column`.
 *
 * Answered by reading the table's column list, through the same introspection the companion
 * reconcile uses. The alternative — a plan-only `SELECT … LIMIT 0` and a `catch` — is cheaper by
 * one round trip and wrong in two ways that matter here.
 *
 * 🔴 A `catch` cannot tell ABSENT from UNREACHABLE, and the two want opposite behaviour. A
 * transient connection failure, or a role that may write but not select, would answer `false` —
 * "this companion has no such column" — and every caller treats that as a fact about the schema.
 * The archive replay is where it bites: `false` makes it choose `"omit"` over `"clear"`, so an
 * existing locale row keeps its NEWER timestamp while its content is replaced with OLDER archived
 * material, and the translation reads as current when it is not. A column list has no such
 * ambiguity — the column is in it or it is not — and anything that stops the question being
 * answered at all propagates instead of being flattened into a schema claim.
 *
 * The second reason is the repository's: database access is Drizzle only, and this was the last
 * hand-built statement on the localization write path.
 *
 * 🔴 MUST NOT be called inside an open transaction. A failed query marks the whole PostgreSQL
 * transaction aborted, after which the real statement dies with `current transaction is aborted`
 * and the error names an innocent one. That is the same hazard `companion-readiness` documents,
 * and it is why callers probe BEFORE they open one.
 *
 * A companion that does not exist has no columns, so it answers `false` — unchanged from the
 * probe this replaces, where the statement failed on the missing relation.
 */
export async function companionHasColumn(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  column: string
): Promise<boolean> {
  return (
    await companionTableColumnNames(adapter, companionTableName)
  ).includes(column);
}

/**
 * Every column the companion physically carries, in one read of its column list. Empty for a
 * table that is not there. Not caught, as `companionHasColumn` is not: a list that cannot be read
 * is a failure, not an answer about the schema.
 */
export async function companionTableColumnNames(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string
): Promise<string[]> {
  // The columns alone: the question is which columns the table has, and the full snapshot reads
  // its indexes and constraints too, several more statements for each table.
  const { introspectLiveColumns } = await import(
    "../../schema/pipeline/diff/introspect-live"
  );
  const snapshot = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [companionTableName]
  );
  return (
    snapshot.tables
      .find(t => t.name === companionTableName)
      ?.columns.map(c => c.name) ?? []
  );
}

/**
 * Whether the main table still physically carries ALL of `columnNames`.
 *
 * This answers one question for every entity type: **can the pre-companion fallback actually
 * persist anything?** While the companion is missing, a write in the default language is meant
 * to stay on the main table — but that is only true for an entity whose columns are still
 * there. An entity localized from creation (or one whose migration has run) keeps them only on
 * the companion, and its registered runtime table omits them, so the write carries keys the
 * table has no columns for. Measured on all three dialects, that surfaces as a driver error
 * and a 500 rather than a wrong value — the write does not quietly commit. Answering the
 * question up front turns that opaque failure into a refusal the caller can act on.
 *
 * Goes through the same introspection the schema pipeline uses rather than a `SELECT ... LIMIT 0`
 * probe. That matters beyond convention: a probe cannot tell "this column does not exist" from
 * "the database is unreachable", so a transient failure would read as a missing column and
 * produce a misleading "translations are not ready" refusal instead of the real error.
 * Introspection fails loudly, and this deliberately does not catch.
 *
 * MUST be called before the caller opens its transaction. It borrows a connection from the pool,
 * so running it inside one waits for a connection that cannot be released until that transaction
 * finishes — starvation on a small pool. Resolving it first also keeps a refusal exactly as
 * raised: errors leaving a transaction callback pass through the adapter's error classification,
 * which rewraps anything that is not already a `DatabaseError`.
 */
export async function mainTableHasColumns(
  adapter: CompanionIntrospectAdapter,
  tableName: string,
  columnNames: readonly (string | undefined)[]
): Promise<boolean> {
  const wanted = columnNames.filter((c): c is string => Boolean(c));
  if (wanted.length === 0) return false;
  const { introspectLiveSnapshot } = await import(
    "../../schema/pipeline/diff/introspect-live"
  );
  const snapshot = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName]
  );
  const table = snapshot.tables.find(t => t.name === tableName);
  if (!table) return false;
  const present = new Set(table.columns.map(c => c.name));
  // EVERY column, not just one. A partially migrated main table — an older field keeping its
  // legacy column while a newer localized field never had one — would otherwise pass on the
  // first column and then fail at the driver on a later one, which is the opaque 500 this
  // check exists to replace with an actionable refusal.
  return wanted.every(c => present.has(c));
}
