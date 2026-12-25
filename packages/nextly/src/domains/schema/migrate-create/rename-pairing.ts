/**
 * Which renames may be applied when a change removes and adds fields on one table: one rule for a
 * main-table column, a column of an entity's translations table and a field-group field.
 *
 * Every field removed from a table is offered as a rename of every field added to it
 * (`RegexRenameDetector`), so where more than one is removed or added, a field has more than one
 * candidate, and which old field a new one continues cannot be told from their names. A rename
 * carries the stored values to the new name, so applying one of those by order (the alphabetical
 * pairing, as accepting every pair once did) puts values under the wrong field without a word. So a
 * field is paired by at most one accepted rename; answers pairing a field twice are refused, and at
 * a terminal a field once paired is not asked about again.
 *
 * @module domains/schema/migrate-create/rename-pairing
 */
import { NextlyError } from "../../../errors/nextly-error";
import type { RenameCandidate } from "../pipeline/pushschema-pipeline-interfaces";

type Pair = Pick<RenameCandidate, "tableName" | "fromColumn" | "toColumn">;

/** The two fields a pair joins, each keyed by its table and its side. */
function fieldsOf(pair: Pair): [string, string] {
  return [
    `${pair.tableName}\u0000from\u0000${pair.fromColumn}`,
    `${pair.tableName}\u0000to\u0000${pair.toColumn}`,
  ];
}

/** How many of `pairs` name each field. */
function countByField(pairs: readonly Pair[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const pair of pairs) {
    for (const field of fieldsOf(pair)) {
      count.set(field, (count.get(field) ?? 0) + 1);
    }
  }
  return count;
}

/**
 * The pairs of `pairs` that share a field with another: the removed field offered with two added
 * ones, or the added one with two removed. Asked of the candidates, these are the ambiguous ones;
 * asked of the accepted renames, these are the answers that give one field two names.
 */
export function pairsSharingAField<T extends Pair>(pairs: readonly T[]): T[] {
  return pairs.filter(sharesAField(pairs));
}

/**
 * A reader of whether a candidate's field has another candidate, asked of the full list once, for
 * the question a terminal asks: such a pair is suggested as a new field, not a rename.
 */
export function sharesAField(
  candidates: readonly Pair[]
): (pair: Pair) => boolean {
  const count = countByField(candidates);
  return pair => fieldsOf(pair).some(field => (count.get(field) ?? 0) > 1);
}

/**
 * Tracks the fields an accepted answer has paired, so the questions still to come skip a pair
 * whose field is taken: a field is renamed once.
 */
export function pairedFields(): {
  taken: (pair: Pair) => boolean;
  take: (pair: Pair) => void;
} {
  const taken = new Set<string>();
  return {
    taken: pair => fieldsOf(pair).some(field => taken.has(field)),
    take: pair => {
      for (const field of fieldsOf(pair)) taken.add(field);
    },
  };
}

/**
 * Refuses accepted renames that give one column more than one name, or two columns one name, before
 * anything is written. Happens where `--accept-renames` accepts every pair of a table that removes
 * or adds more than one field, or where a caller's answers pair a field twice; at a terminal, a
 * field once paired is not asked about again.
 */
export function refuseColumnRenamedTwice(accepted: readonly Pair[]): void {
  const shared = pairsSharingAField(accepted);
  if (shared.length === 0) return;
  const tables = [...new Set(shared.map(pair => pair.tableName))];
  const pairs = shared.map(pair => `"${pair.fromColumn}" → "${pair.toColumn}"`);
  const message =
    `The renames accepted for ${tables.map(t => `"${t}"`).join(", ")} give a field more than one ` +
    `name (${pairs.join(", ")}). A rename carries the column's stored values to its new name, so ` +
    `only one can be applied per field, and which removed field an added one continues cannot be ` +
    `told from their names. Nothing was written. Run nextly migrate:create at a terminal and ` +
    `accept one pair for each field, or rename one field per migration.`;
  throw new NextlyError({
    code: "VALIDATION_ERROR",
    publicMessage: message,
    publicData: {
      errors: [{ path: "fields", code: "FIELD_RENAME_AMBIGUOUS", message }],
    },
    logContext: { tables, renames: pairs },
  });
}
