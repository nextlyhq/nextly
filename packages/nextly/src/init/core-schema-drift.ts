/**
 * Detecting a database whose core tables are behind the running code.
 *
 * Nextly's own tables are created once, on first run. Nothing updates them
 * afterwards, so a column added to a core table in a later release never
 * reaches a database that already exists. The failure is silent and arrives
 * far from its cause: queries that name the new column fail at runtime, and
 * anything that swallows its own errors — retention, the audit log — simply
 * stops working without saying so.
 *
 * This compares and words what it finds, so the operator learns from a message
 * rather than from a downstream feature quietly doing nothing. A development
 * start and `nextly db:sync` then add it
 * (`domains/schema/migrate/core-in-development`); on a production database
 * upgrades are an explicit step (`nextly migrate`).
 *
 * @module init/core-schema-drift
 */

import { createHash } from "crypto";

import type { NextlySchemaSnapshot } from "../domains/schema/pipeline/diff/types";

/** Key under which the applied core-schema fingerprint is recorded. */
export const CORE_SCHEMA_FINGERPRINT_KEY = "core_schema_fingerprint";

/** A core table that exists but is missing columns the code expects. */
export interface CoreTableDrift {
  table: string;
  missingColumns: string[];
}

/** Where the live database is behind the core tables this version declares. */
export interface MissingCore {
  tables: string[];
  columns: CoreTableDrift[];
  /** Each column whose type changes or that becomes required, in words. */
  changes: string[];
  /** Each key still under the delete rule an earlier release gave it, in words. */
  rules: string[];
  /**
   * Each of those keys the database lacks altogether, in words. Looked for and
   * put back, but never among what is not up to date (`coreElementNames`): a
   * database may refuse one, and the site then runs without it as before.
   */
  keys: string[];
}

/** A comparison that found nothing. */
export const NOTHING_MISSING: MissingCore = {
  tables: [],
  columns: [],
  changes: [],
  rules: [],
  keys: [],
};

/** Whether a comparison found nothing to do, a key to put back included. */
export function nothingToBringUpToDate(missing: MissingCore): boolean {
  return coreElementNames(missing).length === 0 && missing.keys.length === 0;
}

/**
 * Each missing table, each missing column as `table.column`, and each change.
 * Never a table, a colon and its columns: `api_keys: for_agent` reads as a key
 * and its value, which the logger takes out.
 */
export function coreElementNames(missing: MissingCore): string[] {
  return [
    ...missing.tables,
    ...missing.columns.flatMap(columnNames),
    ...missing.changes,
    ...missing.rules,
  ];
}

const columnNames = ({ table, missingColumns }: CoreTableDrift): string[] =>
  missingColumns.map(column => `${table}.${column}`);

/** A project without migration files is refused by `nextly migrate`; a live database is no place for `db:sync`. */
const HOW_TO_ADD_THEM =
  "  Run `nextly migrate` to add them. On a development database without migration files, run `nextly db:sync` instead.";

/**
 * A stable fingerprint of the core schema's shape.
 *
 * Covers table and column names only. Types and defaults are deliberately
 * excluded: they do not round-trip cleanly between the desired and live sides
 * yet, so including them would make the fingerprint change for reasons that
 * are not drift and train operators to ignore the warning.
 */
export function coreSchemaFingerprint(schema: NextlySchemaSnapshot): string {
  const shape = [...schema.tables]
    .map(table => ({
      name: table.name,
      columns: [...table.columns].map(c => c.name).sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(t => `${t.name}(${t.columns.join(",")})`)
    .join(";");
  return createHash("sha256").update(shape).digest("hex").slice(0, 32);
}

/**
 * Columns the code expects that the live database does not have.
 *
 * Only additions are reported. A live table carrying columns the code no
 * longer declares is not something an upgrade needs to act on, and reporting
 * it would turn a precise message into noise.
 *
 * A table missing entirely is not drift of its columns: `findMissingCoreTables`
 * reports it, under its own warning.
 */
export function findCoreSchemaDrift(
  live: NextlySchemaSnapshot,
  desired: NextlySchemaSnapshot
): CoreTableDrift[] {
  const liveByTable = new Map(
    live.tables.map(t => [
      t.name.toLowerCase(),
      new Set(t.columns.map(c => c.name.toLowerCase())),
    ])
  );

  const drift: CoreTableDrift[] = [];
  for (const table of desired.tables) {
    const liveColumns = liveByTable.get(table.name.toLowerCase());
    if (!liveColumns) continue;

    const missing = table.columns
      .map(c => c.name)
      .filter(name => !liveColumns.has(name.toLowerCase()));

    if (missing.length > 0) {
      drift.push({ table: table.name, missingColumns: missing.sort() });
    }
  }

  return drift.sort((a, b) => a.table.localeCompare(b.table));
}

/**
 * The warning shown when the database is behind the code.
 *
 * Names the columns, because "your schema is out of date" sends someone
 * hunting while "audit_log is missing metadata" points at the fix. Names the
 * command too: the whole point of an explicit upgrade step is that the
 * operator must be told what to run.
 */
export function formatCoreSchemaDriftWarning(
  drift: readonly CoreTableDrift[]
): string {
  const lines = [
    "[nextly] Your database is missing columns this version of Nextly expects.",
    "",
    ...drift.map(d => `  ${columnNames(d).join(", ")}`),
    "",
    HOW_TO_ADD_THEM,
    "  Until then, features using these columns will fail or silently do nothing.",
  ];
  return lines.join("\n");
}

/**
 * Core tables the code expects that the live database does not have at all.
 *
 * A database is set up once, and a core table a later release adds reaches it
 * only through an upgrade step. Until then the boot succeeds and whatever
 * reads or writes the table fails far from the cause: a document delete, for
 * one, sweeps tables of this kind and rolls back. Every core table is checked,
 * so a table added later is covered without remembering to be.
 */
export function findMissingCoreTables(
  live: NextlySchemaSnapshot,
  desired: NextlySchemaSnapshot
): string[] {
  const liveTables = new Set(live.tables.map(t => t.name.toLowerCase()));
  return desired.tables
    .map(t => t.name)
    .filter(name => !liveTables.has(name.toLowerCase()))
    .sort();
}

/**
 * The warning shown when core tables are missing: every table by name, and
 * the command that creates them.
 */
export function formatMissingCoreTablesWarning(
  tables: readonly string[]
): string {
  const lines = [
    "[nextly] Your database is missing tables this version of Nextly expects.",
    "",
    ...tables.map(table => `  ${table}`),
    "",
    HOW_TO_ADD_THEM,
    "  Until then, anything that reads or writes these tables fails; deleting a document may be one.",
  ];
  return lines.join("\n");
}

/** Why the core tables of a database were left as they are. */
export interface CoreLeftAlone {
  /** What the database's stamp says, as a clause. */
  because: string;
  /** Each change that could break a site running an earlier version, or hold it up, in words. */
  changes: string[];
}

/** What is not there yet beside `left`'s own changes, by name. */
export function missingBeside(
  { changes }: CoreLeftAlone,
  missing: MissingCore
): string[] {
  return [
    ...coreElementNames({ ...missing, changes: [], rules: [] }),
    ...missing.keys,
  ].filter(name => !changes.some(change => change.startsWith(`${name} `)));
}

/** The line that says which rows were left as they are, with their counts and never a value. */
export function formatCoreRowsLeft(
  because: string,
  found: readonly string[]
): string {
  return [
    `[nextly] Left as they are, since ${because} and a site running an earlier version may read them: ${found.join("; ")}.`,
    "  A live site's database gets them brought up to date by `nextly migrate`, with the deploy that brings the new version.",
    "  If this is your development database, run `nextly db:sync --production-database`.",
  ].join("\n");
}

/** The line of a change to the core tables that stands, and could not be written to the ledger. */
export function formatCoreChangeNotRecorded(reason: string): string {
  return [
    "[nextly] Nextly's own tables were brought up to date, but the change could not be recorded in nextly_schema_events, the history of schema changes.",
    `  Why:  ${reason}`,
    "  Nothing is left to do: the next start compares the tables themselves.",
  ].join("\n");
}

/** The warning of a start that left the core tables as they are, naming each change. */
export function formatCoreTablesLeftAlone(
  left: CoreLeftAlone,
  missing: MissingCore
): string {
  const absent = missingBeside(left, missing);
  return [
    `[nextly] Nextly's own tables are behind this version, and this start left them as they are: ${left.because}, and a site running an earlier version on it could break or be held up.`,
    "",
    "  Would change:",
    ...left.changes.map(change => `  ${change}`),
    ...(absent.length > 0
      ? ["", "  Not added either:", ...absent.map(name => `  ${name}`)]
      : []),
    "",
    "  Until then, features using them may fail or silently do nothing; background jobs may be one.",
    "  A live site's database gets them from `nextly migrate`, with the deploy that brings the new version.",
    "  If this is your development database, run `nextly db:sync --production-database`.",
  ].join("\n");
}

/**
 * The one warning of a development start that could not bring everything up to
 * date. With nothing left out, the next start has nothing to notice, so only
 * `nextly db:sync` helps.
 */
export function formatCoreTablesNotUpdated(
  missing: MissingCore,
  reason: string
): string {
  const left = coreElementNames(missing);
  const restart = left.length > 0 ? "restart the dev server or " : "";
  return [
    `[nextly] Nextly's own tables could not be brought up to date: ${reason}`,
    ...(left.length > 0
      ? [
          "",
          "  Not up to date:",
          ...left.map(name => `  ${name}`),
          "",
          "  Until then, features using them may fail or silently do nothing; background jobs may be one.",
        ]
      : []),
    `  Fix the cause, then ${restart}run \`nextly db:sync\`.`,
  ].join("\n");
}
