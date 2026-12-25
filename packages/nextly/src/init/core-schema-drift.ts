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
 * This module compares and words what it finds. A development start and
 * `nextly db:sync` then add what is missing
 * (`domains/schema/migrate/core-in-development`); on a production database
 * upgrades are an explicit step (`nextly migrate`). What stays missing is said
 * in a startup message rather than left to a downstream feature quietly doing
 * nothing.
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
}

/** Whether nothing is missing or still to change. */
export function coreIsComplete(missing: MissingCore): boolean {
  return coreElementNames(missing).length === 0;
}

/**
 * Each missing table by name, each missing column as `table.column`, and each
 * change in words.
 *
 * The one spelling every message below gives a column. A table's name and a
 * colon before its columns (`api_keys: for_agent`) reads as a key and its
 * value, which the logger takes out.
 */
export function coreElementNames(missing: MissingCore): string[] {
  return [
    ...missing.tables,
    ...missing.columns.flatMap(columnNames),
    ...missing.changes,
  ];
}

function columnNames({ table, missingColumns }: CoreTableDrift): string[] {
  return missingColumns.map(column => `${table}.${column}`);
}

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
 * What adds the missing tables and columns. `nextly migrate` refuses a project
 * that has no migration files; `nextly db:sync` is for a development database
 * only, and a command run against a live one prints this too.
 */
const HOW_TO_ADD_THEM =
  "Run `nextly migrate` to add them. On a development database without migration files, run `nextly db:sync` instead.";

/**
 * The warning shown when the database is behind the code.
 *
 * Names the columns, because "your schema is out of date" sends someone
 * hunting while "audit_log.metadata is missing" points at the fix. Names the
 * command too: a start that did not add them must say what does.
 */
export function formatCoreSchemaDriftWarning(
  drift: readonly CoreTableDrift[]
): string {
  const lines = [
    "[nextly] Your database is missing columns this version of Nextly expects.",
    "",
    ...drift.map(d => `  ${columnNames(d).join(", ")}`),
    "",
    `  ${HOW_TO_ADD_THEM}`,
    "  Until then, features using these columns will fail or silently do nothing.",
  ];
  return lines.join("\n");
}

/**
 * Core tables the code expects that the live database does not have at all.
 *
 * A database is set up once, and a core table a later release adds reaches it
 * through `nextly migrate`, or on a development database through its next start
 * or `nextly db:sync`. Until then the boot succeeds and whatever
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
    `  ${HOW_TO_ADD_THEM}`,
    "  Until then, anything that reads or writes these tables fails; deleting a document may be one.",
  ];
  return lines.join("\n");
}

/** The line a development start says once it has brought the tables up to date. */
export function formatCoreTablesUpdated(added: MissingCore): string {
  return `[nextly] Brought Nextly's own tables up to date with this version. Added: ${coreElementNames(added).join(", ")}.`;
}

/**
 * The one warning of a development start that could not do everything: why,
 * what is still to be done, and what to do about it.
 */
export function formatCoreTablesNotUpdated(
  missing: MissingCore,
  reason: string
): string {
  const lines = [
    `[nextly] Nextly's own tables could not be brought up to date: ${reason}`,
  ];
  if (!coreIsComplete(missing)) {
    lines.push(
      "",
      "  Not up to date:",
      ...missing.tables.map(table => `  ${table}`),
      ...missing.columns.map(d => `  ${columnNames(d).join(", ")}`),
      ...missing.changes.map(change => `  ${change}`),
      "",
      "  Until then, features using them may fail or silently do nothing; background jobs may be one."
    );
  }
  lines.push(
    "  Fix the cause, then restart the dev server or run `nextly db:sync`. The database user needs the right to create and alter tables."
  );
  return lines.join("\n");
}
