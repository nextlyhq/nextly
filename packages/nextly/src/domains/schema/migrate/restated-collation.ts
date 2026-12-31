/**
 * The collation a MySQL `MODIFY` or `CHANGE` names, as the snapshot proof reads it
 * (`snapshot-proof.ts`).
 *
 * `migrate:create` restates a slug with its exact collation (`COLLATE utf8mb4_0900_bin`), which
 * the file's end snapshot records for that column. A database a development start already brought
 * to the file's end holds that collation, so recording the file without running it leaves it as a
 * run would: the snapshot comparison reads the collation, and the restatement puts back nothing it
 * does not state. A collation the end snapshot does not record for the column is a setting no
 * snapshot shows, and stays unproven.
 *
 * @module domains/schema/migrate/restated-collation
 */
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";

import type { StatementCursor, StatementToken } from "./statement-cursor";

/** A column's key in `recordedCollations`: its table and its name, lower-cased. */
const columnKey = (table: string, column: string): string =>
  `${table.toLowerCase()}\0${column.toLowerCase()}`;

/** The collation each column of `snapshot` records, lower-cased (`collationRecordedFor`). */
export function recordedCollations(
  snapshot: NextlySchemaSnapshot
): ReadonlyMap<string, string> {
  const collations = new Map<string, string>();
  for (const table of snapshot.tables) {
    for (const column of table.columns) {
      if (!column.collation) continue;
      collations.set(
        columnKey(table.name, column.name),
        column.collation.toLowerCase()
      );
    }
  }
  return collations;
}

/** The collation `recorded` holds for a column, or undefined where it holds none. */
export function collationRecordedFor(
  recorded: ReadonlyMap<string, string> | undefined,
  table: string | undefined,
  column: string
): string | undefined {
  return table === undefined
    ? undefined
    : recorded?.get(columnKey(table, column));
}

/**
 * Reads a `COLLATE <name>` at `rest`'s position: `absent` where none stands there, `recorded`
 * (and past it) where it names `recorded`, `other` for any other collation, or one where nothing
 * is recorded.
 */
export function recordedCollationRead(
  rest: StatementCursor,
  recorded: string | undefined
): "absent" | "recorded" | "other" {
  if (!rest.accept("COLLATE")) return "absent";
  const named = rest.peek();
  if (
    recorded === undefined ||
    typeof named !== "string" ||
    named.toLowerCase() !== recorded
  ) {
    return "other";
  }
  rest.at += 1;
  return "recorded";
}

/**
 * The collation a restated column's definition names at its top level, lower-cased, each
 * parenthesised group read as one token; undefined where it names none.
 */
export function collationStatedIn(
  definition: readonly StatementToken[]
): string | undefined {
  const at = definition.indexOf("COLLATE");
  const named = at === -1 ? undefined : definition[at + 1];
  return typeof named === "string" ? named.toLowerCase() : undefined;
}

/**
 * The settings a live column holds that a restatement naming `stated` would reset: its collation
 * is not among them where the restatement names that same collation, which it puts back itself.
 */
export function settingsResetBy(
  settings: readonly string[],
  stated: string | undefined
): readonly string[] {
  return stated === undefined
    ? settings
    : settings.filter(setting => setting.toLowerCase() !== `collate ${stated}`);
}
