/**
 * What a hand-written migration does when it runs: changes rows alone, changes the schema, or
 * nothing. A hand-written migration has no snapshot of its own, so what its SQL makes is known to
 * no snapshot until one accounts for it. One that changes rows alone (a backfill) leaves every
 * snapshot true, and one that changes the schema does not (`hand-written-history.ts`).
 *
 * Read from its UP section, statement by statement, as `nextly migrate` splits it
 * (`parseSqlSections`, `splitSqlStatements`). Only `INSERT`, `UPDATE` and `DELETE` change rows
 * alone. Every other statement counts as changing the schema, one this cannot classify included:
 * a `WITH` or a PL/pgSQL `DO` block may hold anything, and calling a schema change a backfill
 * would let the next `migrate:create` write it a second time. A transaction's brackets and
 * savepoints change neither.
 *
 * @module domains/schema/pending/classify-hand-written
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import {
  leadingWords,
  marksNoTransaction,
  splitSqlStatements,
  transactionControlOf,
} from "../migrate/split-sql";
import { parseSqlSections } from "../migrate/sql-sections";

/** What a hand-written migration does: `schema` wherever any one statement may. */
export type HandWrittenEffect = "schema" | "data" | "nothing";

/** The statements that change rows and nothing else, by their leading keyword. */
const ROWS_ONLY = new Set(["INSERT", "UPDATE", "DELETE"]);

/**
 * What one statement does: rows alone where it is an `INSERT`, `UPDATE` or `DELETE`, nothing
 * where it opens, closes or marks a transaction, and the schema otherwise.
 */
function statementEffect(
  statement: string,
  dialect: SupportedDialect
): Exclude<HandWrittenEffect, "nothing"> | "neither" {
  const [first] = leadingWords(statement, dialect, 1);
  if (first !== undefined && ROWS_ONLY.has(first)) return "data";
  const control = transactionControlOf(statement, dialect);
  if (control === "bracket" || control === "savepoint") return "neither";
  return "schema";
}

/**
 * What the migration file `content` does when it runs on `dialect`: the UP section's statements,
 * split as the runner splits them, `schema` where any one may change the schema, `data` where
 * some change rows and none does more, and `nothing` where none runs at all.
 */
export function handWrittenEffect(
  content: string,
  dialect: SupportedDialect
): HandWrittenEffect {
  const { upSql } = parseSqlSections(content);
  // Split in the mode the runner runs it in, so a bracket pair wrapping the whole of an
  // in-transaction file is left out as the runner leaves it out, and any other is read.
  const statements = splitSqlStatements(upSql, dialect, {
    transaction: !marksNoTransaction(content),
  });
  let effect: HandWrittenEffect = "nothing";
  for (const statement of statements) {
    const each = statementEffect(statement, dialect);
    if (each === "schema") return "schema";
    if (each === "data") effect = "data";
  }
  return effect;
}
